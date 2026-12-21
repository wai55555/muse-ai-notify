// Service-worker core: state-machine driving, dedupe, notifications, badge, health, and diagnostics.

(function defineCore(globalScope) {
  'use strict';
  const Muse = globalScope.Muse;
  const {
    KIND, STATE, HEALTH_CODE, SUPPRESS, MSG, STORAGE_KEY, SESSION_KEY, ROUTE
  } = Muse.constants;

  const DEDUPE_TTL_MS = 24 * 60 * 60 * 1000;
  const SEEN_LIMIT = 1500;
  const APPROVAL_PSEUDO = '__approvals__';
  const TASK_PSEUDO = '__tasks__';

  function createRuntime(deps) {
    const chromeApi = deps.chrome;
    const cfg = deps.config || Muse.config;
    const now = deps.now || (() => Date.now());
    const lang = deps.lang || Muse.i18n.detectLanguage(globalScope);
    const urlPattern = deps.urlPattern || 'https://muse.ai/*';
    const museOrigin = deps.museOrigin || 'https://muse.ai';

    const memory = {
      settings: Muse.settings.defaults(),
      journal: { version: 1, sessions: {}, seen: {} },
      tabSnapshots: {},
      tabSnapshotAt: {},
      attribution: {},
      pendingByTab: {},
      healthByTab: {},
      rpcState: {},
      notificationMap: {},
      aggregation: {},
      playbackLog: [],
      suppressLog: [],
      suppressedApprovals: {},
      failureCandidates: {},
      domApprovalsByTab: {},
      rpcApprovals: {},
      rpcTasks: {},
      approvalConversation: {},
      tabStopSeq: {},
      tabPillBusy: {},
      tabMissingSince: {},
      tabFailures: {},
      reinjectAt: {},
      reinjectCount: {},
      reinjectError: null,
      lastScanAt: null,
      tabLastPing: {},
      tabContentGeneration: {},
      tabOrphan: {},
      tabDiscarded: {},
      tabSnapshotMeta: {},
      notificationErrors: [],
      snapshotErrors: [],
      tabVisual: {},
      rpcTaskRunningSince: {},
      undiscardableTabs: {},
      autoApproveState: { lastEvent: null, lastRun: null, approvedTotal: 0 },
      autoRetry: new Map(),
      autoBusy: false,
      autoFollowUp: null,
      autoDiscardableTabs: new Set(),
      initialized: false
    };

    let journalSaveTimer = null;
    let refreshScheduled = false;
    let scanPromise = null;
    let lastPopupError = null;
    const audio = deps.audio || Muse.audio.createPlayer({ chrome: chromeApi, config: cfg, now });

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    function storageArea(name) {
      if (!chromeApi || !chromeApi.storage) return null;
      return chromeApi.storage[name] || null;
    }

    async function storageGet(area, keys) {
      const target = storageArea(area);
      if (!target) return {};
      try {
        return (await target.get(keys)) || {};
      } catch (err) {
        return {};
      }
    }

    async function storageSet(area, values) {
      const target = storageArea(area);
      if (!target) return;
      try {
        await target.set(values);
      } catch (err) {  }
    }

    function sessionGet(keys) { return storageGet('session', keys); }
    function sessionSet(values) { return storageSet('session', values); }
    function localGet(keys) { return storageGet('local', keys); }
    function localSet(values) { return storageSet('local', values); }

    function safeDivergence(err) {
      lastPopupError = err && err.message ? String(err.message) : 'unknown';
    }

    function isShareUrl(url) {
      if (typeof url !== 'string' || url.indexOf(museOrigin) !== 0) return false;
      return /^\/s(?:\/|$|\?|#)/.test(url.slice(museOrigin.length));
    }

    function isMuseUrl(url) {
      if (typeof url !== 'string') return false;
      if (url !== museOrigin && url.indexOf(museOrigin + '/') !== 0) return false;
      return !isShareUrl(url);
    }

    async function tabsQueryResult(query) {
      if (!chromeApi.tabs || typeof chromeApi.tabs.query !== 'function') return { ok: false, tabs: [] };
      try {
        const tabs = await chromeApi.tabs.query(query || {});
        return { ok: true, tabs: Array.isArray(tabs) ? tabs : [] };
      } catch (err) {
        return { ok: false, tabs: [] };
      }
    }

    async function tabsQuery(query) {
      return (await tabsQueryResult(query)).tabs;
    }

    async function museTabsResult() {
      const result = await tabsQueryResult({ url: urlPattern });
      if (!result.ok) return { ok: false, tabs: [] };
      return { ok: true, tabs: result.tabs.filter((tab) => isMuseUrl(tab.url)) };
    }

    async function museTabs() {
      return (await museTabsResult()).tabs;
    }

    async function tabGet(tabId) {
      if (!chromeApi.tabs || typeof chromeApi.tabs.get !== 'function') return null;
      try {
        return await chromeApi.tabs.get(tabId);
      } catch (err) {
        return null;
      }
    }

    function tabSendDetailed(tabId, message, timeoutMs) {
      return new Promise((resolve) => {
        if (!chromeApi.tabs || typeof chromeApi.tabs.sendMessage !== 'function') {
          resolve({ response: null, reason: 'ping-unavailable' });
          return;
        }
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          resolve({ response: null, reason: 'ping-timeout' });
        }, timeoutMs || 2000);
        try {
          chromeApi.tabs.sendMessage(tabId, message, (response) => {
            const lastError = chromeApi.runtime && chromeApi.runtime.lastError;
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (lastError) {
              resolve({ response: null, reason: 'no-receiver' });
              return;
            }
            if (!response) {
              resolve({ response: null, reason: 'empty-response' });
              return;
            }
            resolve({ response, reason: 'ok' });
          });
        } catch (err) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ response: null, reason: 'send-failed' });
        }
      });
    }

    function tabSend(tabId, message, timeoutMs) {
      return tabSendDetailed(tabId, message, timeoutMs).then((result) => result.response || null);
    }

    function notificationCreate(id, options) {
      return new Promise((resolve) => {
        if (!chromeApi.notifications || typeof chromeApi.notifications.create !== 'function') {
          resolve(null);
          return;
        }
        try {
          chromeApi.notifications.create(id, options, (createdId) => {
            // Reading lastError here prevents "Unchecked runtime.lastError" and lets the
            // caller record a failed notification instead of pretending it was shown.
            const lastError = chromeApi.runtime && chromeApi.runtime.lastError;
            if (lastError) {
              resolve(null);
              return;
            }
            resolve(createdId || id);
          });
        } catch (err) {
          resolve(null);
        }
      });
    }

    function notificationClear(id) {
      return new Promise((resolve) => {
        if (!chromeApi.notifications || typeof chromeApi.notifications.clear !== 'function') {
          resolve();
          return;
        }
        try {
          chromeApi.notifications.clear(id, () => {
            const lastError = chromeApi.runtime && chromeApi.runtime.lastError;
            void lastError;
            resolve();
          });
        } catch (err) {
          resolve();
        }
      });
    }

    function alarmCreate(name, info) {
      if (!chromeApi.alarms || typeof chromeApi.alarms.create !== 'function') return;
      try {
        chromeApi.alarms.create(name, info);
      } catch (err) { /* ignore */ }
    }

    function alarmClear(name) {
      if (!chromeApi.alarms || typeof chromeApi.alarms.clear !== 'function') return;
      try {
        chromeApi.alarms.clear(name);
      } catch (err) { /* ignore */ }
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    async function loadSettings() {
      const values = await localGet(STORAGE_KEY.SETTINGS);
      const raw = values && values[STORAGE_KEY.SETTINGS];
      memory.settings = Muse.settings.normalize(raw);
      if (raw && typeof raw === 'object' && raw.version !== memory.settings.version) {
        await localSet({ [STORAGE_KEY.SETTINGS]: memory.settings });
      }
      return memory.settings;
    }

    async function saveSettings(next) {
      const beforeEnabled = memory.settings.global.autoApprove
        ? memory.settings.global.autoApprove.enabled : false;
      memory.settings = Muse.settings.normalize(next);
      await localSet({ [STORAGE_KEY.SETTINGS]: memory.settings });
      scheduleMuteExpiry();
      const afterEnabled = memory.settings.global.autoApprove.enabled;
      if (beforeEnabled !== afterEnabled) {
        await applyAutoDiscardable();
        if (afterEnabled) await scan('auto-approve');
      }
      await refreshUi();
      return memory.settings;
    }

    /* ------------------------------------------------------------------ */
    /* Auto-approve (v1.1). Adapted from Tompes/muse-auto-approve,        */
    /* MIT, Copyright (c) 2026 Tompes, commit 3b43ba8.                     */
    /* See THIRD_PARTY_NOTICES.md for the full notice.                     */
    /* ------------------------------------------------------------------ */

    const AUTO_EVENT_STATUSES = ['approved', 'connected', 'retrying', 'waiting', 'stopped', 'disabled'];
    const AUTO_CODES = [
      'invalid_scope', 'wrong_origin', 'rpc_unavailable_or_ambiguous',
      'unsupported_decision', 'gateway_changed', 'authorization_expired', 'approval_not_confirmed',
      'rpc_failed', 'no_result', 'interrupted', 'no_muse_tab', 'disabled', 'busy', 'run_deadline'
    ];

    function normalizeAutoApproveState(raw) {
      const source = raw && typeof raw === 'object' ? raw : {};
      const lastEvent = source.lastEvent && typeof source.lastEvent === 'object'
        ? {
          status: AUTO_EVENT_STATUSES.indexOf(source.lastEvent.status) !== -1 ? source.lastEvent.status : 'stopped',
          code: source.lastEvent.code === null || source.lastEvent.code === undefined
            ? null
            : (AUTO_CODES.indexOf(source.lastEvent.code) !== -1 ? source.lastEvent.code : null),
          type: typeof source.lastEvent.type === 'string' ? source.lastEvent.type : null,
          decision: typeof source.lastEvent.decision === 'string' ? source.lastEvent.decision : null,
          at: typeof source.lastEvent.at === 'number' ? source.lastEvent.at : null
        }
        : null;
      const lastRun = source.lastRun && typeof source.lastRun === 'object'
        ? {
          at: typeof source.lastRun.at === 'number' ? source.lastRun.at : null,
          reason: typeof source.lastRun.reason === 'string' ? source.lastRun.reason : null
        }
        : null;
      return {
        lastEvent,
        lastRun,
        approvedTotal: Number.isFinite(source.approvedTotal) && source.approvedTotal >= 0
          ? Math.floor(source.approvedTotal) : 0
      };
    }

    async function loadAutoApproveState() {
      const values = await localGet(STORAGE_KEY.AUTO_APPROVE_STATE);
      memory.autoApproveState = normalizeAutoApproveState(values && values[STORAGE_KEY.AUTO_APPROVE_STATE]);
    }

    async function persistAutoApproveState() {
      await localSet({ [STORAGE_KEY.AUTO_APPROVE_STATE]: memory.autoApproveState });
    }

    function recordAutoApproveEvent(status, code, extra) {
      const details = extra || {};
      memory.autoApproveState.lastEvent = {
        status,
        code: code === undefined ? null : code,
        type: details.type || null,
        decision: details.decision || null,
        at: now()
      };
      if (status === 'approved') memory.autoApproveState.approvedTotal += 1;
      // Persisting is batched at the end of the run (see runAutoApprove).
    }

    async function readAutoApproveSettings() {
      const values = await localGet(STORAGE_KEY.SETTINGS);
      const settings = Muse.settings.normalize(values && values[STORAGE_KEY.SETTINGS]);
      return {
        enabled: settings.global.autoApprove.enabled === true,
        scope: settings.global.autoApprove.scope === 'all' ? 'all' : 'network'
      };
    }

    function autoReason(reason) {
      if (reason === 'push') return 'push';
      if (reason === 'scan' || reason === 'alarm' || reason === 'tab-updated' || reason === 'installed'
        || reason === 'startup') return 'alarm';
      return 'poll';
    }

    function autoFailureCode(code) {
      if (code === 'empty-result' || code === 'no-result') return 'no_result';
      if (code === 'injection-failed' || code === 'scripting-unavailable'
        || code === 'injected-missing' || code === 'timeout') {
        return 'interrupted';
      }
      if (code === 'rpc-failed') return 'rpc_failed';
      return AUTO_CODES.indexOf(code) !== -1 ? code : 'rpc_failed';
    }

    function autoCoolingDown(id) {
      const until = memory.autoRetry.get(id);
      if (until === undefined) return false;
      if (until > now()) return true;
      memory.autoRetry.delete(id);
      return false;
    }

    async function applyAutoDiscardable(knownTabs) {
      if (!chromeApi.tabs || typeof chromeApi.tabs.update !== 'function') return;
      const tabs = Array.isArray(knownTabs) ? knownTabs : await museTabs();
      const enabled = !!(memory.settings.global.autoApprove && memory.settings.global.autoApprove.enabled);
      if (enabled) {
        for (const tab of tabs) {
          if (tab.discarded) continue;
          if (tab.autoDiscardable === false) continue;
          try {
            await chromeApi.tabs.update(tab.id, { autoDiscardable: false });
            memory.autoDiscardableTabs.add(tab.id);
          } catch (err) { /* ignore */ }
        }
        await persistRotating();
        return;
      }
      // Restore only tabs this feature changed; never touch preventDiscard-owned tabs.
      for (const tab of tabs) {
        if (!memory.autoDiscardableTabs.has(tab.id)) continue;
        memory.autoDiscardableTabs.delete(tab.id);
        if (tab.autoDiscardable !== false) continue;
        if (memory.undiscardableTabs[tab.id]) continue;
        if (cfg.driving.preventDiscard) continue;
        try {
          await chromeApi.tabs.update(tab.id, { autoDiscardable: true });
        } catch (err) { /* ignore */ }
      }
      await persistRotating();
    }

    async function runAutoApprove(tabId, options) {
      const opts = options || {};
      if (memory.autoBusy) {
        if (!opts.probe) memory.autoFollowUp = { tabId };
        return { ok: false, code: 'busy' };
      }
      memory.autoBusy = true;
      let result;
      try {
        result = await runAutoApproveOnce(tabId, !!opts.probe, opts.reason || 'poll');
      } finally {
        try {
          await persistAutoApproveState();
        } catch (err) { /* best effort */ }
        memory.autoBusy = false;
        if (memory.autoFollowUp) {
          const followUp = memory.autoFollowUp;
          memory.autoFollowUp = null;
          setTimeout(() => {
            rpcTick(followUp.tabId, 'push').catch(safeDivergence);
          }, 0);
        }
      }
      return result;
    }

    async function runAutoApproveOnce(tabId, probe, reason) {
      try {
        const initial = await readAutoApproveSettings();
        if (!probe && !initial.enabled) return { ok: true, status: 'disabled' };
        const tab = await tabGet(tabId);
        if (!tab || !isMuseUrl(tab.url)) {
          recordAutoApproveEvent('waiting', 'wrong_origin');
          return { ok: false, code: 'wrong_origin', listFailed: true };
        }
        if (!probe) {
          memory.autoApproveState.lastRun = { at: now(), reason };
        }

        const list = await executeInMain(tabId, 'approvals', { scope: initial.scope });
        if (!list.ok) {
          const code = autoFailureCode(list.code);
          recordAutoApproveEvent('waiting', code);
          return { ok: false, code, listFailed: true };
        }
        const pending = Array.isArray(list.pending) ? list.pending : [];
        if (probe) {
          const eligible = pending.filter((approval) => approval.eligible).length;
          recordAutoApproveEvent('connected', null);
          return { ok: true, probe: { pending: pending.length, eligible }, pending };
        }

        const queue = pending
          .filter((approval) => approval.eligible && !autoCoolingDown(approval.id))
          .slice(0, cfg.autoApprove.maxPerRun);
        const approvedIds = [];
        const resolvedIds = [];
        let approved = 0;
        let timedOut = false;
        let deferred = 0;
        const deadline = now() + cfg.autoApprove.runDeadlineMs;
        for (let index = 0; index < queue.length; index += 1) {
          const approval = queue[index];
          const latest = await readAutoApproveSettings();
          if (!latest.enabled || latest.scope !== initial.scope) {
            return { ok: true, status: 'disabled', approved, approvedIds, resolvedIds, pending };
          }
          if (now() >= deadline) {
            deferred = queue.length - index;
            recordAutoApproveEvent('retrying', 'run_deadline');
            break;
          }
          let decision;
          try {
            decision = await executeInMain(tabId, 'decide-approval', {
              approvalId: approval.id,
              scope: latest.scope,
              authorizedUntil: now() + cfg.autoApprove.authorizationMs
            });
          } catch (err) {
            decision = { ok: false, code: 'interrupted' };
          }
          if (decision && decision.ok && decision.status === 'approved') {
            approved += 1;
            approvedIds.push(approval.id);
            resolvedIds.push(approval.id);
            recordAutoApproveEvent('approved', null, {
              type: approval.type,
              decision: decision.decision
            });
          } else if (decision && decision.ok && decision.status === 'no_longer_pending') {
            // Vanished before the decision: neither counted nor recorded, but resolve it
            // so the stale pending entry is not notified.
            resolvedIds.push(approval.id);
          } else if (decision && decision.code === 'timeout') {
            // The page may have applied the decision. Do not cool down or record a
            // failure; the next list will tell us whether it is still pending.
            timedOut = true;
          } else {
            const code = autoFailureCode(decision && decision.code);
            memory.autoRetry.set(approval.id, now() + cfg.autoApprove.retryMs);
            recordAutoApproveEvent('retrying', code, { type: approval.type });
          }
        }
        return {
          ok: true,
          status: queue.length ? 'processed' : 'idle',
          approved,
          approvedIds,
          resolvedIds,
          pending: timedOut ? undefined : pending,
          unconfirmed: timedOut,
          deferred
        };
      } catch (err) {
        recordAutoApproveEvent('retrying', 'interrupted');
        return { ok: false, code: 'interrupted' };
      }
    }

    async function probeAutoApprove() {
      const tabs = (await museTabs())
        .filter((tab) => isMuseUrl(tab.url))
        .sort((a, b) => Number(b.active) - Number(a.active));
      if (tabs.length === 0) return { ok: false, code: 'no_muse_tab' };
      let result = null;
      for (const tab of tabs) {
        result = await runAutoApprove(tab.id, { probe: true });
        if (result.ok) return result;
      }
      return result || { ok: false, code: 'no_muse_tab' };
    }

    async function loadJournal() {
      const values = await localGet([STORAGE_KEY.JOURNAL, STORAGE_KEY.THREAD_NAMES]);
      const journal = values[STORAGE_KEY.JOURNAL];
      if (journal && typeof journal === 'object') {
        memory.journal = {
          version: 1,
          sessions: journal.sessions && typeof journal.sessions === 'object' ? journal.sessions : {},
          seen: journal.seen && typeof journal.seen === 'object' ? journal.seen : {},
          attribution: journal.attribution && typeof journal.attribution === 'object' ? journal.attribution : {}
        };
      }
      if (memory.journal.attribution && typeof memory.journal.attribution === 'object') {
        memory.attribution = memory.journal.attribution;
      }
      memory.threadNames = (values[STORAGE_KEY.THREAD_NAMES] && typeof values[STORAGE_KEY.THREAD_NAMES] === 'object')
        ? values[STORAGE_KEY.THREAD_NAMES] : {};
      const staleFailureMs = 60 * 60 * 1000;
      for (const conversationId of Object.keys(memory.journal.sessions)) {
        const stored = memory.journal.sessions[conversationId];
        const base = Muse.stateMachine.createSession(conversationId);
        const session = Object.assign(base, stored, {
          baseline: Object.assign(base.baseline, stored.baseline || {}),
          run: stored.run || null,
          pendingApprovals: Array.isArray(stored.pendingApprovals) ? stored.pendingApprovals : []
        });
        if (session.run && (now() - (session.run.startedAt || 0)) > cfg.reply.busyUpperBoundMs) {
          session.run = null;
          session.armed = false;
        }
        if (session.failure && (now() - (session.failure.at || 0)) > staleFailureMs) {
          session.failure = null;
        }
        memory.journal.sessions[conversationId] = session;
      }
    }

    function scheduleJournalSave() {
      if (journalSaveTimer) return;
      journalSaveTimer = setTimeout(() => {
        journalSaveTimer = null;
        persistJournal();
      }, 400);
    }

    async function persistJournal() {
      const seenKeys = Object.keys(memory.journal.seen);
      if (seenKeys.length > SEEN_LIMIT) {
        seenKeys.sort((a, b) => memory.journal.seen[a] - memory.journal.seen[b]);
        const remove = seenKeys.length - SEEN_LIMIT;
        for (let i = 0; i < remove; i += 1) delete memory.journal.seen[seenKeys[i]];
      }
      await localSet({ [STORAGE_KEY.JOURNAL]: Object.assign({}, memory.journal, {
        attribution: memory.attribution
      }) });
    }

    async function loadSessionState() {
      const values = await sessionGet([
        SESSION_KEY.PENDING_BY_TAB,
        SESSION_KEY.HEALTH_BY_TAB,
        SESSION_KEY.NOTIFICATION_MAP,
        SESSION_KEY.AGGREGATION,
        SESSION_KEY.PLAYBACK_LOG,
        SESSION_KEY.SUPPRESS_LOG,
        SESSION_KEY.SUPPRESSED_APPROVALS,
        SESSION_KEY.AUTO_APPROVE_DISCARDABLE,
        SESSION_KEY.TAB_DIAGNOSTICS
      ]);
      memory.pendingByTab = values[SESSION_KEY.PENDING_BY_TAB] || {};
      memory.healthByTab = values[SESSION_KEY.HEALTH_BY_TAB] || {};
      memory.notificationMap = values[SESSION_KEY.NOTIFICATION_MAP] || {};
      memory.aggregation = values[SESSION_KEY.AGGREGATION] || {};
      memory.playbackLog = values[SESSION_KEY.PLAYBACK_LOG] || [];
      memory.suppressLog = values[SESSION_KEY.SUPPRESS_LOG] || [];
      memory.suppressedApprovals = values[SESSION_KEY.SUPPRESSED_APPROVALS] || {};
      const tracked = values[SESSION_KEY.AUTO_APPROVE_DISCARDABLE];
      memory.autoDiscardableTabs = new Set(Array.isArray(tracked) ? tracked : []);
      const diagnostics = values[SESSION_KEY.TAB_DIAGNOSTICS] || {};
      memory.reinjectAt = diagnostics.reinjectAt || {};
      memory.reinjectCount = diagnostics.reinjectCount || {};
      memory.reinjectError = typeof diagnostics.reinjectError === 'number' ? diagnostics.reinjectError : null;
      memory.lastScanAt = typeof diagnostics.lastScanAt === 'number' ? diagnostics.lastScanAt : null;
      memory.tabLastPing = diagnostics.tabLastPing || {};
      memory.tabContentGeneration = diagnostics.tabContentGeneration || {};
      memory.tabOrphan = diagnostics.tabOrphan || {};
      memory.tabDiscarded = diagnostics.tabDiscarded || {};
      memory.tabSnapshotMeta = diagnostics.tabSnapshotMeta || {};
    }

    async function persistRotating() {
      await sessionSet({
        [SESSION_KEY.PENDING_BY_TAB]: memory.pendingByTab,
        [SESSION_KEY.HEALTH_BY_TAB]: memory.healthByTab,
        [SESSION_KEY.NOTIFICATION_MAP]: memory.notificationMap,
        [SESSION_KEY.PLAYBACK_LOG]: memory.playbackLog,
        [SESSION_KEY.SUPPRESS_LOG]: memory.suppressLog,
        [SESSION_KEY.SUPPRESSED_APPROVALS]: memory.suppressedApprovals,
        [SESSION_KEY.AUTO_APPROVE_DISCARDABLE]: Array.from(memory.autoDiscardableTabs),
        [SESSION_KEY.TAB_DIAGNOSTICS]: {
          reinjectAt: memory.reinjectAt,
          reinjectCount: memory.reinjectCount,
          reinjectError: memory.reinjectError,
          lastScanAt: memory.lastScanAt,
          tabLastPing: memory.tabLastPing,
          tabContentGeneration: memory.tabContentGeneration,
          tabOrphan: memory.tabOrphan,
          tabDiscarded: memory.tabDiscarded,
          tabSnapshotMeta: memory.tabSnapshotMeta
        },
        [SESSION_KEY.AGGREGATION]: serializeAggregation()
      });
    }

    function serializeAggregation() {
      const out = {};
      for (const key of Object.keys(memory.aggregation)) {
        const entry = memory.aggregation[key];
        out[key] = {
          tabId: entry.tabId,
          kind: entry.kind,
          startedAt: entry.startedAt,
          events: entry.events.map((evt) => ({
            eventId: evt.eventId,
            conversationId: evt.conversationId,
            at: evt.at,
            sessionName: evt.sessionName || null,
            thresholdMet: evt.thresholdMet !== false
          }))
        };
      }
      return out;
    }

    async function init() {
      if (memory.initialized) return api;
      await loadSettings();
      await loadJournal();
      await loadSessionState();
      await loadAutoApproveState();
      memory.initialized = true;
      scheduleMuteExpiry();
      flushStaleAggregations();
      return api;
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    function getSession(conversationId) {
      if (!memory.journal.sessions[conversationId]) {
        memory.journal.sessions[conversationId] = Muse.stateMachine.createSession(conversationId);
      }
      return memory.journal.sessions[conversationId];
    }

    function sessionNameFor(conversationId) {
      const map = memory.threadNames || {};
      for (const name of Object.keys(map)) {
        if (map[name] === conversationId) return name;
      }
      return null;
    }

    async function applyEvent(conversationId, event) {
      const current = getSession(conversationId);
      const result = Muse.stateMachine.reduce(current, event, cfg);
      memory.journal.sessions[conversationId] = result.session;
      scheduleJournalSave();
      await applyEffects(conversationId, result.effects, event);
      return result;
    }

    async function applyEffects(conversationId, effects, sourceEvent) {
      let dirty = false;
      for (const effect of effects) {
        if (effect.type === 'notify') {
          const notifyEffect = !effect.dedupeKey && sourceEvent
            && sourceEvent.type === 'busy-tick' && sourceEvent.dedupeKey
            ? Object.assign({}, effect, { dedupeKey: sourceEvent.dedupeKey })
            : effect;
          await dispatchNotify(notifyEffect, sourceEvent);
        } else if (effect.type === 'approval-resolved') {
          await clearApprovalNotifications(effect.ids);
          for (const id of effect.ids) {
            for (const key of Object.keys(memory.suppressedApprovals)) {
              if (memory.suppressedApprovals[key] && memory.suppressedApprovals[key].id === id) {
                delete memory.suppressedApprovals[key];
              }
            }
          }
          dirty = true;
        } else if (effect.type === 'suppressed') {
          logSuppress({ at: effect.at, kind: effect.kind, reason: effect.reason, conversationId });
          dirty = true;
        } else if (effect.type === 'undetermined') {
          dirty = true;
        } else if (effect.type === 'unread-cleared') {
          const states = memory.journal.sessions[conversationId];
          if (states) states.unread = false;
          dirty = true;
        } else if (effect.type === 'display') {
          dirty = true;
        }
      }
      if (dirty) scheduleRefresh();
      await persistRotating();
    }

    function logSuppress(entry) {
      memory.suppressLog.unshift({
        at: entry.at || now(),
        kind: entry.kind || null,
        reason: entry.reason || 'unknown',
        conversationId: entry.conversationId || null
      });
      const limit = (cfg.diagnostics && cfg.diagnostics.suppressLogLimit) || 20;
      if (memory.suppressLog.length > limit) memory.suppressLog.length = limit;
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    async function isForeground(tabId) {
      if (typeof tabId !== 'number' || tabId < 0) return false;
      const tab = await tabGet(tabId);
      if (!tab) return false;
      if (!tab.active) return false;
      let windowFocused = null;
      if (chromeApi.windows && typeof chromeApi.windows.get === 'function') {
        try {
          const win = await chromeApi.windows.get(tab.windowId);
          windowFocused = !!(win && win.focused === true && win.state !== 'minimized');
        } catch (err) {
          windowFocused = null;
        }
      }
      if (windowFocused === false) return false;
      const response = await tabSend(tabId, { type: MSG.PROBE_VISIBILITY }, 1200);
      if (!response || !response.visibility) return true;
      return !!response.visibility.visible && response.visibility.hasFocus !== false;
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    function attributionTabFor(conversationId, fallbackTabId) {
      const entry = memory.attribution[conversationId];
      if (entry && typeof entry.tabId === 'number') return entry.tabId;
      if (typeof fallbackTabId === 'number') return fallbackTabId;
      return 0;
    }

    async function dispatchNotify(effect, sourceEvent) {
      const conversationId = effect.conversationId || (sourceEvent && sourceEvent.conversationId) || null;
      const dedupeKey = effect.dedupeKey;
      if (dedupeKey && !Muse.dedupe.remember(memory.journal.seen, dedupeKey, now(), DEDUPE_TTL_MS)) {
        logSuppress({ at: effect.at, kind: effect.kind, reason: SUPPRESS.DEDUPE, conversationId });
        scheduleJournalSave();
        return;
      }
      scheduleJournalSave();

      const fallbackTabId = sourceEvent && typeof sourceEvent.tabId === 'number' ? sourceEvent.tabId : 0;
      const tabId = attributionTabFor(conversationId, fallbackTabId);
      const foreground = await isForeground(tabId);
      const muted = Muse.settings.isMuted(memory.settings, now());
      const plan = Muse.notifier.plan({
        kind: effect.kind,
        settings: memory.settings,
        foreground,
        thresholdMet: effect.thresholdMet !== false,
        muted,
        forced: !!(sourceEvent && sourceEvent.forced)
      });

      for (const reason of plan.reasons) {
        logSuppress({ at: effect.at, kind: effect.kind, reason, conversationId });
      }
      if (muted && effect.kind === KIND.APPROVAL && effect.eventId) {
        memory.suppressedApprovals[effect.eventId] = {
          id: effect.eventId, type: effect.approvalType, conversationId, at: effect.at
        };
      }

      if (plan.visual) {
        await setVisualForTab(tabId, effect.kind);
      }

      const typeCfg = Muse.settings.typeSettings(memory.settings, effect.kind);
      const wantsAggregation = cfg.notification.aggregateKinds.indexOf(effect.kind) !== -1
        && cfg.notification.aggregateWindowMs > 0
        && !(sourceEvent && sourceEvent.forced);

      if (wantsAggregation && plan.balloon) {
        enqueueAggregation(effect, {
          tabId,
          conversationId,
          sessionName: sessionNameFor(conversationId),
          soundId: typeCfg.soundId,
          volume: typeCfg.volume,
          sound: plan.sound,
          balloon: plan.balloon
        });
        return;
      }
      if (wantsAggregation && !plan.balloon && plan.sound) {
        await audio.play({ soundId: typeCfg.soundId, volume: typeCfg.volume, kind: effect.kind });
      }

      await emitNotification({
        kind: effect.kind,
        tabId,
        eventId: effect.eventId || ('at' + effect.at),
        conversationId,
        sessionName: sessionNameFor(conversationId),
        count: 1,
        sound: plan.sound,
        balloon: plan.balloon,
        approvalType: effect.approvalType,
        failureCode: effect.failureCode,
        forced: !!(sourceEvent && sourceEvent.forced)
      });
    }

    function assetUrl(path) {
      if (chromeApi.runtime && typeof chromeApi.runtime.getURL === 'function') {
        try {
          return chromeApi.runtime.getURL(path);
        } catch (err) {
          return path;
        }
      }
      return path;
    }

    async function emitNotification(input) {
      const typeCfg = Muse.settings.typeSettings(memory.settings, input.kind);
      const id = Muse.notifier.notificationId(input.tabId, input.kind, input.eventId);
      const text = Muse.i18n.compose({
        kind: input.kind,
        sessionName: input.sessionName,
        count: input.count,
        approvalType: input.approvalType
          ? (Muse.approvalTypeLabels[input.approvalType] || Muse.i18n.t('notify.unknownType', null, lang))
          : null,
        failureCode: input.failureCode,
        lang
      });
      const priority = cfg.notification.priorityByKind ? typeCfg.priority : 1;
      const icons = Muse.notifier.iconFor(input.kind);
      const options = {
        type: 'basic',
        // A relative iconUrl fails in Chrome ("Unable to download all specified images");
        // notifications require an absolute extension URL.
        iconUrl: assetUrl(icons['128']),
        title: text.title,
        message: text.body,
        priority,
        silent: true,
        requireInteraction: input.kind === KIND.APPROVAL
          ? !!cfg.notification.requireInteractionForApproval
          : false,
        isClickable: true
      };

      const soundPromise = input.sound
        ? audio.play({ soundId: typeCfg.soundId, volume: typeCfg.volume, kind: input.kind })
        : Promise.resolve(null);
      const balloonPromise = input.balloon
        ? notificationCreate(id, options)
        : Promise.resolve(null);
      const results = await Promise.allSettled([soundPromise, balloonPromise]);
      const soundResult = results[0].status === 'fulfilled' ? results[0].value : null;
      const balloonResult = results[1].status === 'fulfilled' ? results[1].value : null;
      if (input.balloon && !balloonResult) {
        memory.notificationErrors.unshift({ at: now(), kind: input.kind, reason: 'create-failed' });
        if (memory.notificationErrors.length > 10) memory.notificationErrors.length = 10;
      }

      if (soundResult) {
        memory.playbackLog.unshift({
          at: soundResult.at,
          kind: input.kind,
          soundId: soundResult.soundId,
          ok: soundResult.ok,
          reason: soundResult.reason,
          conversationId: input.conversationId || null
        });
        const limit = cfg.diagnostics.playbackLogLimit;
        if (memory.playbackLog.length > limit) memory.playbackLog.length = limit;
      }

      if (balloonResult) {
        memory.notificationMap[id] = {
          tabId: input.tabId,
          kind: input.kind,
          eventId: input.eventId,
          conversationId: input.conversationId || null,
          count: input.count || 1,
          at: now()
        };
        if (input.kind === KIND.APPROVAL) {
        } else {
          const clearMs = input.kind === KIND.FAILURE
            ? cfg.notification.failureClearMs
            : cfg.notification.completionClearMs;
          scheduleNotificationClear(id, clearMs);
        }
      }
      await persistRotating();
      return { id, sound: soundResult, balloon: balloonResult };
    }

    function scheduleNotificationClear(id, clearMs) {
      setTimeout(() => {
        notificationClear(id).then(() => {
          delete memory.notificationMap[id];
          return persistRotating();
        }).catch(safeDivergence);
      }, clearMs);
      alarmCreate('clear:' + id, { when: now() + Math.max(clearMs, 30000) });
    }

    function enqueueAggregation(effect, context) {
      const key = Muse.notifier.aggregateKey(context.tabId, effect.kind);
      const existing = memory.aggregation[key];
      const entry = existing || {
        tabId: context.tabId,
        kind: effect.kind,
        startedAt: now(),
        events: [],
        timer: null
      };
      entry.events.push({
        eventId: effect.eventId || ('at' + effect.at),
        conversationId: context.conversationId,
        sessionName: context.sessionName,
        at: effect.at,
        thresholdMet: effect.thresholdMet !== false,
        approvalType: effect.approvalType,
        failureCode: effect.failureCode,
        sound: context.sound,
        balloon: context.balloon,
        volume: context.volume,
        soundId: context.soundId
      });
      if (entry.events.length > cfg.notification.maxAggregateCount) {
        entry.events = entry.events.slice(-cfg.notification.maxAggregateCount);
      }
      memory.aggregation[key] = entry;
      persistRotating();
      if (!entry.timer) {
        entry.timer = setTimeout(() => {
          flushAggregation(key).catch(safeDivergence);
        }, cfg.notification.aggregateWindowMs);
      }
    }

    async function flushAggregation(key) {
      const entry = memory.aggregation[key];
      if (!entry) return;
      delete memory.aggregation[key];
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.events.length === 0) return;
      const last = entry.events[entry.events.length - 1];
      const count = entry.events.length;
      const anySound = entry.events.some((evt) => evt.thresholdMet !== false && evt.sound !== false);
      const balloon = entry.events.some((evt) => evt.balloon !== false);
      await emitNotification({
        kind: entry.kind,
        tabId: entry.tabId,
        eventId: last.eventId,
        conversationId: last.conversationId,
        sessionName: last.sessionName,
        count,
        sound: anySound,
        balloon
      });
      await persistRotating();
    }

    function flushStaleAggregations() {
      const keys = Object.keys(memory.aggregation);
      for (const key of keys) {
        const entry = memory.aggregation[key];
        if (!entry || !Array.isArray(entry.events) || entry.events.length === 0) {
          delete memory.aggregation[key];
          continue;
        }
        if (entry.events.length > 0) flushAggregation(key).catch(safeDivergence);
      }
    }

    async function clearApprovalNotifications(ids) {
      const wanted = {};
      for (const id of ids) wanted[id] = true;
      for (const notificationId of Object.keys(memory.notificationMap)) {
        const entry = memory.notificationMap[notificationId];
        if (!entry) continue;
        if (entry.kind !== KIND.APPROVAL) continue;
        if (wanted[entry.eventId] || wanted[String(entry.tabId) + '|' + entry.eventId]) {
          await notificationClear(notificationId);
          delete memory.notificationMap[notificationId];
        }
      }
      await persistRotating();
    }

    async function setVisualForTab(tabId, kind) {
      if (!cfg.visual.faviconEnabled) return;
      if (typeof tabId !== 'number' || tabId <= 0) return;
      await tabSend(tabId, { type: MSG.APPLY_VISUAL, on: true, kind }, 800);
    }

    async function clearVisualForTab(tabId) {
      if (typeof tabId !== 'number' || tabId <= 0) return;
      await tabSend(tabId, { type: MSG.APPLY_VISUAL, on: false }, 800);
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    function setHealth(tabId, code, detail) {
      const current = memory.healthByTab[tabId];
      const at = now();
      if (current && current.code === code) {
        if (detail !== undefined) current.detail = detail;
        return;
      }
      if (code === HEALTH_CODE.OK) {
        if (current) delete memory.healthByTab[tabId];
      } else {
        memory.healthByTab[tabId] = { code, since: at, detail: detail || null };
      }
      scheduleRefresh();
    }

    function healthForTab(tabId) {
      const entry = memory.healthByTab[tabId];
      return entry ? entry.code : HEALTH_CODE.OK;
    }

    function recordSnapshotError(tabId, err) {
      memory.snapshotErrors.unshift({
        at: now(),
        tabId,
        length: err && err.message ? String(err.message).length : 0
      });
      if (memory.snapshotErrors.length > 10) memory.snapshotErrors.length = 10;
    }

    function sanitizeDisplayLineCheck(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
      const code = (v, allowed) => (typeof v === 'string' && allowed.indexOf(v) !== -1 ? v : null);
      return {
        at: num(raw.at),
        elementType: code(raw.elementType, ['textarea', 'contenteditable', 'input']),
        cursorTop: num(raw.cursorTop),
        firstTop: num(raw.firstTop),
        lineHeight: num(raw.lineHeight),
        diff: num(raw.diff),
        result: code(raw.result, ['first-line', 'not-first-line', 'unknown']) || 'unknown',
        reason: typeof raw.reason === 'string' && /^[a-z][a-z0-9-]*$/.test(raw.reason) ? raw.reason : null,
        rectSource: typeof raw.rectSource === 'string' && /^[a-z][a-z0-9-]*$/.test(raw.rectSource)
          ? raw.rectSource : null,
        rectIndex: typeof raw.rectIndex === 'number' && isFinite(raw.rectIndex) ? raw.rectIndex : null,
        cursorRectHeight: num(raw.cursorRectHeight),
        coordinateSpace: code(raw.coordinateSpace, ['viewport', 'element-relative', 'mirror-relative']),
        mirrorWidth: num(raw.mirrorWidth),
        scrollbarVisible: typeof raw.scrollbarVisible === 'boolean' ? raw.scrollbarVisible : null,
        hasTransform: typeof raw.hasTransform === 'boolean' ? raw.hasTransform : null
      };
    }

    function sanitizeListContinuationFailure(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
      const code = (v, allowed) => (typeof v === 'string' && allowed.indexOf(v) !== -1 ? v : null);
      return {
        at: num(raw.at),
        path: code(raw.path, ['list-continue', 'list-exit']),
        stage: code(raw.stage, ['sync-verify', 'async-verify']),
        method: typeof raw.method === 'string' && /^[a-z][a-z0-9-]*$/.test(raw.method) ? raw.method : null,
        reason: typeof raw.reason === 'string' && /^[a-z][a-z0-9-]*$/.test(raw.reason) ? raw.reason : null,
        readbackEmpty: raw.readbackEmpty === true,
        restored: raw.restored === true
      };
    }

    function sanitizeListContinuationCheckpoint(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
      const code = (v, allowed) => (typeof v === 'string' && allowed.indexOf(v) !== -1 ? v : null);
      return {
        at: num(raw.at),
        checkpoint: typeof raw.checkpoint === 'string' && /^cp-[a-z0-9-]+$/.test(raw.checkpoint)
          ? raw.checkpoint : null,
        result: code(raw.result, ['cp-match', 'cp-empty', 'cp-mismatch', 'cp-user-edit', 'cp-skipped']),
        readbackLength: num(raw.readbackLength),
        expectedLength: num(raw.expectedLength),
        restored: typeof raw.restored === 'boolean' ? raw.restored : null,
        editSignal: code(raw.editSignal, ['edit-prefix', 'edit-input', 'edit-none']),
        reason: typeof raw.reason === 'string' && /^[a-z][a-z0-9-]*$/.test(raw.reason) ? raw.reason : null
      };
    }

    function sanitizeListContinuationAttempt(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
      const code = (v, allowed) => (typeof v === 'string' && allowed.indexOf(v) !== -1 ? v : null);
      return {
        id: num(raw.id),
        at: num(raw.at),
        plan: code(raw.plan, ['plan-continue', 'plan-exit', 'plan-none']),
        route: code(raw.route, ['whole-replace', 'exec-delete', 'none']),
        sync: code(raw.sync, ['sync-match', 'sync-empty', 'sync-mismatch', 'sync-not-run']),
        async: code(raw.async, [
          'async-match', 'async-empty', 'async-mismatch', 'async-not-run', 'async-skipped'
        ]),
        editor: code(raw.editor, ['textarea', 'contenteditable', 'input']),
        execResult: typeof raw.execResult === 'boolean' ? raw.execResult : null,
        readbackLength: num(raw.readbackLength),
        expectedLength: num(raw.expectedLength),
        originalLength: num(raw.originalLength),
        caret: num(raw.caret),
        restored: typeof raw.restored === 'boolean' ? raw.restored : null,
        autoDisabled: raw.autoDisabled === true,
        reason: typeof raw.reason === 'string' && /^[a-z][a-z0-9-]*$/.test(raw.reason) ? raw.reason : null,
        stopReason: typeof raw.stopReason === 'string' && /^[a-z][a-z0-9-]*$/.test(raw.stopReason)
          ? raw.stopReason : null,
        checkpoints: Array.isArray(raw.checkpoints)
          ? raw.checkpoints.slice(0, 10).map(sanitizeListContinuationCheckpoint).filter(Boolean)
          : []
      };
    }

    function sanitizeListContinuationAttempts(raw) {
      if (!Array.isArray(raw)) return [];
      return raw.slice(-5).map(sanitizeListContinuationAttempt).filter(Boolean).slice(-5);
    }

    async function handleSnapshot(tabId, snap) {
      if (!snap || snap.type !== MSG.DOM_SNAPSHOT) return;
      const tab = await tabGet(tabId);
      if (!tab || !isMuseUrl(tab.url)) return;
      const pushGeneration = evaluateGeneration(tabId, { snapshot: snap }, false, undefined);
      if (pushGeneration.reason) {
        markOrphan(tabId, pushGeneration.reason, pushGeneration.generation);
        return;
      }
      if (memory.tabOrphan[tabId]) delete memory.tabOrphan[tabId];
      memory.tabSnapshots[tabId] = snap;
      memory.tabSnapshotAt[tabId] = now();
      memory.tabFailures[tabId] = 0;
      memory.tabSnapshotMeta[tabId] = {
        at: memory.tabSnapshotAt[tabId],
        composerDetected: typeof snap.composerDetected === 'boolean' ? snap.composerDetected : !!snap.hasComposer,
        listContinuationAutoDisabled: typeof snap.listContinuationAutoDisabled === 'boolean'
          ? snap.listContinuationAutoDisabled : null,
        listContinuationFailure: sanitizeListContinuationFailure(snap.listContinuationFailure),
        listContinuationAttempt: sanitizeListContinuationAttempt(snap.listContinuationAttempt),
        listContinuationAttempts: sanitizeListContinuationAttempts(snap.listContinuationAttempts),
        displayLineCheck: sanitizeDisplayLineCheck(snap.displayLineCheck)
      };
      noteGeneration(tabId, pushGeneration.generation);

      const conversationId = snap.conversationId || ('tab:' + tabId);
      const viewed = !!(snap.visibility && snap.visibility.visible && snap.visibility.hasFocus);
      if (snap.conversationId) {
        const previous = memory.attribution[snap.conversationId];
        if (!previous || previous.tabId === tabId || viewed) {
          memory.attribution[snap.conversationId] = { tabId, at: now(), active: viewed };
          scheduleJournalSave();
          if (previous && previous.tabId !== tabId) scheduleRefresh();
        }
      }
      if (!getSession(conversationId).baseline.at) {
        await applyEvent(conversationId, {
          type: 'baseline',
          at: snap.at,
          messageIds: (snap.messages && Array.isArray(snap.messages.ids)) ? snap.messages.ids.slice() : [],
          mediaSigs: []
        });
      }

      // health（REQ-3.19 / REQ-3.20）
      const hasUi = !!(snap.hasLog || snap.hasComposer
        || (snap.messages && (snap.messages.count || 0) > 0)
        || (snap.selectorCounts && snap.selectorCounts.messageItems > 0));
      if (snap.deadShell) {
        setHealth(tabId, HEALTH_CODE.DEAD_SHELL);
      } else if (!hasUi && snap.anchorCount === 0) {
        if (!memory.tabMissingSince[tabId]) memory.tabMissingSince[tabId] = now();
        const missingFor = now() - memory.tabMissingSince[tabId];
        if (missingFor >= cfg.health.missingMs) setHealth(tabId, HEALTH_CODE.SELECTOR_MISSING);
      } else {
        delete memory.tabMissingSince[tabId];
        setHealth(tabId, HEALTH_CODE.OK);
      }

      getSession(conversationId);
      const currentSession = () => memory.journal.sessions[conversationId];

      if (viewed) {
        await applyEvent(conversationId, { type: 'view', at: snap.at, conversationId });
        if (memory.tabVisual[tabId]) {
          memory.tabVisual[tabId] = false;
          await clearVisualForTab(tabId);
        }
      }

      const stopSeq = typeof snap.userStopSeq === 'number' ? snap.userStopSeq : 0;
      if (stopSeq > (memory.tabStopSeq[tabId] || 0)) {
        memory.tabStopSeq[tabId] = stopSeq;
        await applyEvent(conversationId, { type: 'user-stop', at: snap.at, conversationId });
      }

      const running = !!currentSession().run;
      if (typeof snap.stopActive === 'number' && snap.stopActive > 0 && !running) {
        await applyEvent(conversationId, {
          type: 'run-start',
          at: typeof snap.runStartedAt === 'number' ? snap.runStartedAt : snap.at,
          kind: KIND.REPLY,
          userStopSeq: stopSeq,
          conversationId
        });
      }

      const pillBusy = !!(snap.backgroundPill && snap.backgroundPill.busy);
      const wasPillBusy = !!memory.tabPillBusy[tabId];
      if (pillBusy && !wasPillBusy && (snap.stopActive || 0) === 0) {
        await applyEvent(conversationId, {
          type: 'run-start',
          at: snap.at,
          kind: KIND.BACKGROUND,
          userStopSeq: stopSeq,
          conversationId
        });
      } else if (!pillBusy && wasPillBusy) {
        const activeSession = memory.journal.sessions[conversationId];
        if (activeSession && activeSession.run && (activeSession.run.kinds || []).indexOf(KIND.BACKGROUND) !== -1) {
          await applyEvent(conversationId, {
            type: 'complete',
            kind: KIND.BACKGROUND,
            at: snap.at,
            taskId: 'pill:' + conversationId + ':' + (activeSession.run.startedAt || 0),
            eventId: 'pill:' + conversationId + ':' + (activeSession.run.startedAt || 0),
            dedupeKey: Muse.dedupe.background('pill:' + conversationId + ':' + (activeSession.run.startedAt || 0)),
            viewed,
            minDurationMs: thresholdFor(KIND.BACKGROUND),
            conversationId
          });
        }
      }
      memory.tabPillBusy[tabId] = pillBusy;

      const messages = snap.messages || {};
      const stableRequired = snap.runArmed
        ? cfg.reply.textStableStartedMs
        : cfg.reply.textStableNotStartedMs;
      const textStable = (messages.textStableMs || 0) >= stableRequired;
      const hasText = (messages.lastAssistantLength || 0) >= cfg.reply.minTextLength;
      const media = snap.media || {};
      const mediaReady = !!media.readyAll && (media.stableMs || 0) >= cfg.media.stableMs && !media.ambiguous;
      const occupied = (snap.stopActive || 0) > 0;
      const controlsMissing = snap.hasComposer === false;

      if (!occupied && !controlsMissing && running && (textStable && hasText || mediaReady)) {
        const activeRun = currentSession().run;
        const eventId = messages.lastAssistantId || ('run@' + ((activeRun && activeRun.startedAt) || snap.at));
        await applyEvent(conversationId, {
          type: 'complete',
          kind: KIND.REPLY,
          at: snap.at,
          messageId: messages.lastAssistantId || null,
          eventId,
          dedupeKey: Muse.dedupe.reply(conversationId, eventId),
          userStopSeq: stopSeq,
          viewed,
          minDurationMs: thresholdFor(KIND.REPLY),
          conversationId
        });
      }

      if (media.ambiguous && currentSession().run && !currentSession().undetermined && !mediaReady) {
        await applyEvent(conversationId, { type: 'undetermined', reason: media.ambiguous, at: snap.at, conversationId });
        memory.suppressLog.unshift({
          at: snap.at, kind: KIND.REPLY, reason: SUPPRESS.UNDETERMINED, conversationId
        });
      }

      await handleFailureCandidate(tabId, conversationId, snap, viewed);

      const busyRun = currentSession().run;
      if (busyRun && (snap.at - busyRun.startedAt) > cfg.reply.busyUpperBoundMs) {
        const stalledEventId = 'stalled:' + (busyRun.startedAt || 0);
        await applyEvent(conversationId, {
          type: 'busy-tick',
          at: snap.at,
          limitMs: cfg.reply.busyUpperBoundMs,
          dedupeKey: Muse.dedupe.failure(conversationId, 'stalled', stalledEventId)
        });
      }

      if (rpcRouteUnavailable(tabId)) {
        await handleDomApprovals(tabId, conversationId, snap);
      } else {
        memory.domApprovalsByTab[tabId] = {};
      }

      scheduleRefresh();
    }

    function thresholdFor(kind) {
      if (kind === KIND.APPROVAL) return 0;
      const typeCfg = Muse.settings.typeSettings(memory.settings, kind);
      return typeof typeCfg.minDurationMs === 'number' ? typeCfg.minDurationMs : 0;
    }

    function rpcRouteUnavailable(tabId) {
      const state = memory.rpcState[tabId];
      if (!state) return true;
      return !state.ok || state.route === ROUTE.DOM;
    }

    async function handleDomApprovals(tabId, conversationId, snap) {
      const items = Array.isArray(snap.approvalsDom) ? snap.approvalsDom : [];
      const previous = memory.domApprovalsByTab[tabId] || {};
      const current = {};
      for (const item of items) current[item.id] = item;
      const added = [];
      for (const id of Object.keys(current)) {
        if (!previous[id]) added.push(current[id]);
      }
      const removed = Object.keys(previous).filter((id) => !current[id]);
      memory.domApprovalsByTab[tabId] = current;
      if (added.length > 0) {
        await applyEvent(conversationId, {
          type: 'approval-added',
          at: snap.at,
          conversationId,
          items: added.map((item) => ({ id: item.id, type: item.type, surface: item.surface })),
          dedupeKeyFor: (item) => Muse.dedupe.approval(item.id)
        });
        memory.pendingByTab[tabId] = Object.keys(current);
        await persistRotating();
      }
      if (removed.length > 0) {
        await applyEvent(conversationId, {
          type: 'approval-removed',
          at: snap.at,
          conversationId,
          ids: removed
        });
        memory.pendingByTab[tabId] = Object.keys(current);
        await persistRotating();
      }
    }

    async function handleFailureCandidate(tabId, conversationId, snap, viewed) {
      const key = conversationId;
      const candidate = snap.failure;
      const session = getSession(conversationId);
      if (!candidate) {
        if (memory.failureCandidates[key]) {
          delete memory.failureCandidates[key];
          if (session.failure) await applyEvent(conversationId, { type: 'failure-cleared', at: snap.at, conversationId });
        }
        return;
      }
      const durations = {
        quota: cfg.failure.quotaMs,
        refusal: cfg.failure.refusalMs,
        'delivery-unconfirmed': cfg.failure.deliveryUnconfirmedMs,
        'type-mismatch': cfg.failure.typeMismatchMs,
        'cancelled-system': cfg.failure.cancelledSystemMs
      };
      const need = durations[candidate.code] || cfg.failure.refusalMs;
      const existing = memory.failureCandidates[key];
      if (!existing || existing.code !== candidate.code) {
        memory.failureCandidates[key] = { code: candidate.code, since: snap.at, surface: candidate.surface };
        return;
      }
      if (session.failure && session.failure.code === candidate.code) return;
      if (snap.at - existing.since < need) return;
      const failureEventId = messagesEventId(snap) || ('interval:' + existing.since);
      memory.failureCandidates[key] = { code: candidate.code, since: existing.since, surface: candidate.surface, fired: true };
      await applyEvent(conversationId, {
        type: 'failure',
        at: snap.at,
        code: candidate.code,
        eventId: failureEventId,
        dedupeKey: Muse.dedupe.failure(conversationId, candidate.code, failureEventId),
        viewed,
        conversationId
      });
    }

    function messagesEventId(snap) {
      const messages = snap.messages || {};
      if (messages.lastAssistantId) return messages.lastAssistantId;
      return 'len' + (messages.count || 0);
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    function buildRpcPayload(op, expectedHash, extra) {
      const payload = {
        op,
        selectors: {
          chatMessagesAnchor: Muse.selectors.chatMessagesAnchor,
          chatAnchorCandidates: Muse.selectors.chatAnchorCandidates,
          messageItem: Muse.selectors.messageItem
        },
        rpc: {
          approvalRequest: cfg.rpc.approvalRequest,
          taskRequestCandidates: cfg.rpc.taskRequestCandidates
        },
        pushEvents: cfg.rpc.pushEvents,
        sourceTag: cfg.rpc.sourceTag,
        timeoutMs: cfg.driving.injectionTimeoutMs,
        expectedTargetKeyHash: expectedHash || null
      };
      return Object.assign(payload, extra || {});
    }

    async function executeInMain(tabId, op, extra) {
      if (!chromeApi.scripting || typeof chromeApi.scripting.executeScript !== 'function') {
        return { ok: false, code: 'scripting-unavailable' };
      }
      const state = memory.rpcState[tabId] || {};
      const payload = buildRpcPayload(op, state.targetKeyHash, extra);
      const injected = (globalScope.MuseInjected && globalScope.MuseInjected.providerRpc) || null;
      if (!injected) return { ok: false, code: 'injected-missing' };
      let timer = null;
      try {
        const injection = chromeApi.scripting.executeScript({
          target: { tabId },
          world: 'MAIN',
          func: injected,
          args: [payload]
        });
        const timeout = new Promise((resolve) => {
          timer = setTimeout(() => resolve({ __timeout: true }), cfg.driving.injectionTimeoutMs);
        });
        const results = await Promise.race([injection, timeout]);
        if (results && results.__timeout) return { ok: false, code: 'timeout' };
        const first = Array.isArray(results) ? results[0] : null;
        const result = first && first.result ? first.result : null;
        if (!result) return { ok: false, code: 'empty-result' };
        return result;
      } catch (err) {
        return { ok: false, code: 'injection-failed', detail: err && err.message ? String(err.message).length : 0 };
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    }

    async function rpcTick(tabId, reason) {
      const tab = await tabGet(tabId);
      if (!tab || !isMuseUrl(tab.url)) return;
      // D-2: discarded tabs are skipped (never reloaded) and treated as unreadable.
      if (tab.discarded) {
        setHealth(tabId, HEALTH_CODE.TAB_GONE);
        return;
      }
      const existingHealth = memory.healthByTab[tabId];
      if (existingHealth && (existingHealth.code === HEALTH_CODE.DEAD_SHELL
        || existingHealth.code === HEALTH_CODE.TAB_GONE)) {
        return;
      }
      const previous = memory.rpcState[tabId];
      if (previous && previous.ok && previous.route === ROUTE.BRIDGE) {
        const bridge = await executeInMain(tabId, 'bridge-approvals');
        if (bridge.ok) {
          await reconcileRpcApprovals(bridge.pending || [], tabId);
          memory.rpcState[tabId] = Object.assign({}, previous, {
            at: now(),
            bridgeQueryCount: bridge.queryCount || 0
          });
          await persistRotating();
          scheduleRefresh();
          return;
        }
        memory.rpcState[tabId] = Object.assign({}, previous, { ok: false, route: ROUTE.DOM, code: 'bridge-failed' });
      }
      const needsInit = !previous || !previous.ok || reason === 'push'
        || !previous.initAt || (now() - previous.initAt) > cfg.rpc.initRefreshMs;
      const initResult = needsInit ? await executeInMain(tabId, 'init') : { ok: true, reused: true };
      const state = memory.rpcState[tabId] || { ok: false, route: ROUTE.DOM, at: 0 };
      if (!initResult.ok) {
        const bridge = await executeInMain(tabId, 'bridge-approvals');
        if (bridge.ok) {
          await reconcileRpcApprovals(bridge.pending || [], tabId);
          memory.rpcState[tabId] = {
            ok: true,
            route: ROUTE.BRIDGE,
            code: initResult.code || 'rpc-init-failed',
            at: now(),
            initAt: now(),
            bridgeQueryCount: bridge.queryCount || 0,
            reason: reason || 'scan'
          };
          scheduleRefresh();
          await persistRotating();
          return;
        }
        const wasOk = !!(memory.rpcState[tabId] && memory.rpcState[tabId].ok);
        if (wasOk) await clearRpcPendingApprovals();
        memory.rpcState[tabId] = {
          ok: false,
          route: ROUTE.DOM,
          code: initResult.code || 'rpc-init-failed',
          at: now(),
          reason: reason || 'scan'
        };
        const code = initResult.code === 'anchor-count'
          ? HEALTH_CODE.SELECTOR_MISSING
          : HEALTH_CODE.PROVIDER_UNAVAILABLE;
        const current = memory.healthByTab[tabId];
        if (!current || current.code === HEALTH_CODE.OK
          || current.code === HEALTH_CODE.PROVIDER_UNAVAILABLE) {
          setHealth(tabId, code);
        }
        scheduleRefresh();
        return;
      }
      memory.rpcState[tabId] = {
        ok: true,
        route: ROUTE.RPC,
        initAt: needsInit ? now() : (previous && previous.initAt) || now(),
        taskCode: previous && previous.taskCode,
        taskRetryAt: previous && previous.taskRetryAt,
        targetKeyHash: initResult.targetKeyHash || (previous && previous.targetKeyHash),
        subscribed: initResult.subscribed || (previous && previous.subscribed) || [],
        connectionState: initResult.connectionState || (previous && previous.connectionState) || 'connected',
        at: now(),
        reason: reason || 'scan'
      };
      setHealth(tabId, HEALTH_CODE.OK);
      await clearDomPendingApprovals();

      const autoSettings = await readAutoApproveSettings();
      let approvals = null;
      let approvedIds = [];
      if (autoSettings.enabled) {
        const auto = await runAutoApprove(tabId, { reason: autoReason(reason) });
        if (Array.isArray(auto.pending)) {
          approvals = { ok: true, pending: auto.pending };
          approvedIds = Array.isArray(auto.resolvedIds) ? auto.resolvedIds
            : (Array.isArray(auto.approvedIds) ? auto.approvedIds : []);
        } else if (auto.listFailed) {
          approvals = { ok: false, code: auto.code };
        }
      }
      if (!approvals) {
        approvals = await executeInMain(tabId, 'approvals', { scope: autoSettings.scope });
      }
      if (approvals.ok) {
        await reconcileRpcApprovals(approvals.pending || [], tabId, { approvedIds });
      } else {
        const wasOk = !!(memory.rpcState[tabId] && memory.rpcState[tabId].ok);
        if (wasOk) await clearRpcPendingApprovals();
        memory.rpcState[tabId].ok = false;
        memory.rpcState[tabId].route = ROUTE.DOM;
        memory.rpcState[tabId].code = approvals.code;
        setHealth(tabId, HEALTH_CODE.PROVIDER_UNAVAILABLE);
      }

      const current = memory.rpcState[tabId];
      const taskRetryBlocked = current && current.taskCode === 'task-request-missing'
        && current.taskRetryAt && now() < current.taskRetryAt;
      if (!taskRetryBlocked) {
        const tasks = await executeInMain(tabId, 'tasks');
        if (tasks.ok) {
          await reconcileRpcTasks(tasks.tasks || [], tabId, tasks.request);
          memory.rpcState[tabId].taskRequest = tasks.request;
          memory.rpcState[tabId].taskCode = null;
          memory.rpcState[tabId].taskRetryAt = null;
        } else {
          memory.rpcState[tabId].taskRequest = null;
          memory.rpcState[tabId].taskCode = tasks.code || 'task-request-missing';
          memory.rpcState[tabId].taskRetryAt = now() + cfg.rpc.taskRetryMs;
        }
      }
      scheduleRefresh();
    }

    async function clearRpcPendingApprovals() {
      const cleared = [];
      for (const conversationId of Object.keys(memory.journal.sessions)) {
        const session = memory.journal.sessions[conversationId];
        const ids = session.pendingApprovals
          .filter((item) => String(item.id).indexOf('dom:') !== 0)
          .map((item) => item.id);
        if (ids.length === 0) continue;
        cleared.push.apply(cleared, ids);
        await applyEvent(conversationId, {
          type: 'approval-removed',
          at: now(),
          conversationId,
          ids
        });
      }
      if (cleared.length === 0) return;
      memory.rpcApprovals = {};
      for (const id of cleared) delete memory.approvalConversation[id];
      await persistRotating();
    }

    async function clearDomPendingApprovals() {
      for (const conversationId of Object.keys(memory.journal.sessions)) {
        const session = memory.journal.sessions[conversationId];
        const domIds = session.pendingApprovals
          .filter((item) => String(item.id).indexOf('dom:') === 0)
          .map((item) => item.id);
        if (domIds.length > 0) {
          await applyEvent(conversationId, {
            type: 'approval-removed',
            at: now(),
            conversationId,
            ids: domIds
          });
        }
      }
      for (const tabId of Object.keys(memory.domApprovalsByTab)) delete memory.domApprovalsByTab[tabId];
      for (const tabId of Object.keys(memory.pendingByTab)) {
        memory.pendingByTab[tabId] = (memory.pendingByTab[tabId] || [])
          .filter((id) => String(id).indexOf('dom:') !== 0);
      }
      await persistRotating();
    }

    async function reconcileRpcApprovals(pending, tabId, options) {
      const opts = options || {};
      const approvedIds = new Set(arr(opts.approvedIds));
      const approvedItems = pending.filter((item) => approvedIds.has(item.id));
      const effective = pending.filter((item) => !approvedIds.has(item.id));
      const current = {};
      for (const item of effective) current[item.id] = item;
      const previous = memory.rpcApprovals;
      const added = effective.filter((item) => !previous[item.id]);
      const vanished = Object.keys(previous).filter((id) => !current[id]);

      const groupOf = (item) => {
        const sessionId = item && item.sessionId;
        if (sessionId && memory.journal.sessions[sessionId]) return sessionId;
        return APPROVAL_PSEUDO;
      };

      const silentByConversation = {};
      for (const item of approvedItems) {
        const conversationId = groupOf(item);
        memory.approvalConversation[item.id] = conversationId;
        if (!silentByConversation[conversationId]) silentByConversation[conversationId] = [];
        silentByConversation[conversationId].push(item);
      }
      const addedByConversation = {};
      for (const item of added) {
        const conversationId = groupOf(item);
        memory.approvalConversation[item.id] = conversationId;
        if (!addedByConversation[conversationId]) addedByConversation[conversationId] = [];
        addedByConversation[conversationId].push(item);
      }

      for (const conversationId of Object.keys(silentByConversation)) {
        await applyEvent(conversationId, {
          type: 'approval-added',
          at: now(),
          conversationId,
          items: silentByConversation[conversationId].map((item) => ({
            id: item.id,
            type: item.type,
            expiresAt: item.expiresAt,
            surface: 'rpc'
          })),
          dedupeKeyFor: (item) => Muse.dedupe.approval(item.id),
          tabId,
          silent: true
        });
      }
      for (const conversationId of Object.keys(addedByConversation)) {
        await applyEvent(conversationId, {
          type: 'approval-added',
          at: now(),
          conversationId,
          items: addedByConversation[conversationId].map((item) => ({
            id: item.id,
            type: item.type,
            expiresAt: item.expiresAt,
            surface: 'rpc'
          })),
          dedupeKeyFor: (item) => Muse.dedupe.approval(item.id),
          tabId
        });
      }

      const removalIds = new Set([...vanished, ...approvedIds]);
      const removedByConversation = {};
      for (const id of removalIds) {
        const conversationId = memory.approvalConversation[id] || APPROVAL_PSEUDO;
        if (!removedByConversation[conversationId]) removedByConversation[conversationId] = [];
        removedByConversation[conversationId].push(id);
        delete memory.approvalConversation[id];
      }
      for (const conversationId of Object.keys(removedByConversation)) {
        await applyEvent(conversationId, {
          type: 'approval-removed',
          at: now(),
          conversationId,
          ids: removedByConversation[conversationId],
          tabId
        });
      }

      memory.rpcApprovals = current;
      if (added.length > 0 || vanished.length > 0 || approvedIds.size > 0) {
        memory.pendingByTab[tabId] = Object.keys(current);
      }
      await persistRotating();
    }

    function arr(value) {
      return Array.isArray(value) ? value : [];
    }

    async function reconcileRpcTasks(tasks, tabId, requestName) {
      const previous = memory.rpcTasks;
      const current = {};
      for (const task of tasks) current[task.id] = task;
      for (const task of tasks) {
        const before = previous[task.id];
        if (before && before.status === task.status) continue;

        if (task.status === 'running') {
          if (!memory.rpcTaskRunningSince[task.id]) memory.rpcTaskRunningSince[task.id] = now();
          continue;
        }

        if (task.status === 'completed') {
          const since = memory.rpcTaskRunningSince[task.id];
          if (!since) continue;
          await applyEvent(TASK_PSEUDO, {
            type: 'run-start',
            at: since,
            kind: KIND.BACKGROUND,
            conversationId: TASK_PSEUDO,
            tabId
          });
          await applyEvent(TASK_PSEUDO, {
            type: 'complete',
            kind: KIND.BACKGROUND,
            at: now(),
            taskId: task.id,
            eventId: task.id,
            dedupeKey: Muse.dedupe.background(task.id),
            viewed: false,
            minDurationMs: thresholdFor(KIND.BACKGROUND),
            tabId,
            conversationId: TASK_PSEUDO
          });
          delete memory.rpcTaskRunningSince[task.id];
        } else if (task.status === 'failed') {
          await applyEvent(TASK_PSEUDO, {
            type: 'failure',
            at: now(),
            code: 'refusal',
            eventId: task.id,
            dedupeKey: Muse.dedupe.failure(TASK_PSEUDO, 'refusal', task.id),
            tabId,
            conversationId: TASK_PSEUDO
          });
        } else if (task.status === 'cancelled') {
          await applyEvent(TASK_PSEUDO, {
            type: 'failure',
            at: now(),
            code: 'cancelled-system',
            eventId: task.id,
            dedupeKey: Muse.dedupe.failure(TASK_PSEUDO, 'cancelled-system', task.id),
            tabId,
            conversationId: TASK_PSEUDO
          });
        }
      }
      memory.rpcTasks = current;
      void requestName;
    }

    function contentScriptFiles() {
      try {
        const manifest = chromeApi.runtime && typeof chromeApi.runtime.getManifest === 'function'
          ? chromeApi.runtime.getManifest()
          : null;
        const entry = manifest && Array.isArray(manifest.content_scripts) ? manifest.content_scripts[0] : null;
        return entry && Array.isArray(entry.js) ? entry.js.slice() : null;
      } catch (err) {
        return null;
      }
    }

    function noteGeneration(tabId, generation) {
      if (typeof generation !== 'number') return;
      const known = memory.tabContentGeneration[tabId];
      if (typeof known !== 'number' || generation > known) {
        memory.tabContentGeneration[tabId] = generation;
      }
    }

    function readResponseGeneration(response) {
      if (!response) return null;
      if (response.snapshot && typeof response.snapshot.contentGeneration === 'number') {
        return response.snapshot.contentGeneration;
      }
      return typeof response.generation === 'number' ? response.generation : null;
    }

    function pingResultCode(ping, response) {
      if (response && !response.snapshot) return 'no-snapshot';
      if (!response) {
        if (ping && ping.reason && ping.reason !== 'ok') return ping.reason;
        return 'empty-response';
      }
      return 'ok';
    }

    function markOrphan(tabId, reason, generation) {
      const existing = memory.tabOrphan[tabId] || null;
      let nextGeneration = typeof generation === 'number' ? generation : null;
      if (existing && typeof existing.generation === 'number') {
        nextGeneration = nextGeneration === null
          ? existing.generation : Math.max(existing.generation, nextGeneration);
      }
      memory.tabOrphan[tabId] = { at: now(), reason, generation: nextGeneration };
    }

    function evaluateGeneration(tabId, response, justReinjected, generationBefore) {
      const generation = readResponseGeneration(response);
      const known = memory.tabContentGeneration[tabId];
      const orphan = memory.tabOrphan[tabId] || null;
      let reason = null;
      if (orphan) {
        if (generation === null) reason = orphan.reason || 'missing-generation';
        else if (typeof orphan.generation === 'number' && generation <= orphan.generation) {
          reason = orphan.reason || 'stale-generation';
        } else if (typeof known === 'number' && generation < known) reason = 'stale-generation';
      } else if (justReinjected) {
        if (generation === null) reason = 'missing-generation';
        else if (typeof generationBefore === 'number' && generation <= generationBefore) reason = 'stale-generation';
      } else if (generation !== null && typeof known === 'number' && generation < known) {
        reason = 'stale-generation';
      }
      return { generation, reason };
    }

    const reinjectInFlight = {};

    async function reinjectContentScript(tabId) {
      if (!chromeApi.scripting || typeof chromeApi.scripting.executeScript !== 'function') return false;
      const files = contentScriptFiles();
      if (!files || files.length === 0) return false;
      if (reinjectInFlight[tabId] || !canReinject(tabId)) return false;
      reinjectInFlight[tabId] = true;
      const previousReinjectAt = memory.reinjectAt[tabId];
      const previousCount = memory.reinjectCount[tabId];
      memory.reinjectAt[tabId] = now();
      memory.reinjectCount[tabId] = (previousCount || 0) + 1;
      try {
        const tab = await tabGet(tabId);
        if (!tab || !isMuseUrl(tab.url)) {
          if (previousReinjectAt === undefined) delete memory.reinjectAt[tabId];
          else memory.reinjectAt[tabId] = previousReinjectAt;
          if (previousCount === undefined) delete memory.reinjectCount[tabId];
          else memory.reinjectCount[tabId] = previousCount;
          return false;
        }
        await chromeApi.scripting.executeScript({ target: { tabId }, files });
        return true;
      } catch (err) {
        memory.reinjectError = err && err.message ? String(err.message).length : 0;
        return false;
      } finally {
        delete reinjectInFlight[tabId];
      }
    }

    function canReinject(tabId) {
      const last = memory.reinjectAt[tabId];
      if (!last) return true;
      return now() - last >= cfg.driving.reinjectRetryMs;
    }

    async function chooseLeaderTab(respondedIds) {
      const tabs = await museTabs();
      if (tabs.length === 0) return null;
      const usable = respondedIds
        ? tabs.filter((tab) => respondedIds[tab.id])
        : tabs;
      if (usable.length === 0) return null;
      const active = usable.find((tab) => tab.active);
      if (active) return active.id;
      usable.sort((a, b) => (a.id || 0) - (b.id || 0));
      await sessionSet({ [SESSION_KEY.LEADER]: { tabId: usable[0].id, at: now() } });
      return usable[0].id;
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    async function scan(trigger) {
      if (scanPromise) return scanPromise;
      scanPromise = runScan(trigger).finally(() => {
        scanPromise = null;
      });
      return scanPromise;
    }

    async function runScan(trigger) {
      await init();
      await expireStaleRuns();
      const tabsResult = await museTabsResult();
      const tabs = tabsResult.tabs;
      const liveIds = {};
      const respondedIds = {};
      for (const tab of tabs) liveIds[tab.id] = true;

      if (tabsResult.ok) {
        for (const tabId of Object.keys(memory.healthByTab)) {
          if (!liveIds[tabId]) delete memory.healthByTab[tabId];
        }
        for (const tabId of Object.keys(memory.rpcState)) {
          if (!liveIds[tabId]) delete memory.rpcState[tabId];
        }
        for (const tabId of Object.keys(memory.tabSnapshots)) {
          if (!liveIds[tabId]) {
            delete memory.tabSnapshots[tabId];
            delete memory.tabSnapshotAt[tabId];
            delete memory.tabSnapshotMeta[tabId];
            delete memory.pendingByTab[tabId];
            delete memory.domApprovalsByTab[tabId];
            delete memory.rpcState[tabId];
          }
        }
        for (const mapName of ['tabLastPing', 'tabContentGeneration', 'tabOrphan', 'tabDiscarded',
          'tabSnapshotMeta', 'reinjectAt', 'reinjectCount']) {
          const map = memory[mapName] || {};
          for (const tabId of Object.keys(map)) {
            if (!liveIds[tabId]) delete map[tabId];
          }
        }
      }

      await applyAutoDiscardable(tabs);

      if (cfg.driving.preventDiscard && chromeApi.tabs && typeof chromeApi.tabs.update === 'function') {
        for (const tab of tabs) {
          if (memory.undiscardableTabs[tab.id]) continue;
          try {
            await chromeApi.tabs.update(tab.id, { autoDiscardable: false });
            memory.undiscardableTabs[tab.id] = true;
          } catch (err) { /* ignore */ }
        }
      }

      const collected = [];
      const pingTimeoutMs = (cfg.driving && cfg.driving.pingTimeoutMs) || 2000;
      const settleMs = cfg.driving.reinjectSettleMs || 400;
      memory.lastScanAt = now();
      for (const tab of tabs) {
        // D-2: discarded tabs are not reloaded; skip them and surface the state.
        if (tab.discarded) {
          setHealth(tab.id, HEALTH_CODE.TAB_GONE, 'discarded');
          memory.tabDiscarded[tab.id] = true;
          memory.tabLastPing[tab.id] = { at: now(), ok: false, code: 'tab-discarded' };
          continue;
        }
        delete memory.tabDiscarded[tab.id];
        let ping = await tabSendDetailed(tab.id, { type: MSG.PING }, pingTimeoutMs);
        let response = ping.response;
        let justReinjected = false;
        const generationBefore = memory.tabContentGeneration[tab.id];
        if (!response || !response.snapshot) {
          const failures = (memory.tabFailures[tab.id] || 0) + 1;
          memory.tabFailures[tab.id] = failures;
          if (failures >= (cfg.driving.reinjectAfterFailures || 1) && canReinject(tab.id)) {
            const injected = await reinjectContentScript(tab.id);
            if (injected) {
              justReinjected = true;
              await new Promise((resolve) => setTimeout(resolve, settleMs));
              ping = await tabSendDetailed(tab.id, { type: MSG.PING }, pingTimeoutMs);
              response = ping.response;
            }
          }
          if (!response || !response.snapshot) {
            memory.tabLastPing[tab.id] = { at: now(), ok: false, code: pingResultCode(ping, response) };
            if (failures >= cfg.health.tabGoneAfterFailures) {
              setHealth(tab.id, HEALTH_CODE.TAB_GONE);
            }
            continue;
          }
          memory.tabFailures[tab.id] = 0;
        }
        memory.tabFailures[tab.id] = 0;
        let snap = response.snapshot;
        let evaluation = evaluateGeneration(tab.id, response, justReinjected, generationBefore);
        let generation = evaluation.generation;
        let orphanReason = evaluation.reason;
        if (orphanReason) {
          markOrphan(tab.id, orphanReason, generation);
          if (canReinject(tab.id)) {
            const injected = await reinjectContentScript(tab.id);
            if (injected) {
              await new Promise((resolve) => setTimeout(resolve, settleMs));
              const retry = await tabSendDetailed(tab.id, { type: MSG.PING }, pingTimeoutMs);
              ping = retry;
              if (retry.response && retry.response.snapshot) {
                response = retry.response;
                snap = response.snapshot;
                evaluation = evaluateGeneration(tab.id, response, true, generationBefore);
                generation = evaluation.generation;
                orphanReason = evaluation.reason;
                if (orphanReason) {
                  markOrphan(tab.id, orphanReason, generation);
                } else {
                  delete memory.tabOrphan[tab.id];
                }
              } else {
                response = retry.response || null;
              }
            }
          }
        } else {
          delete memory.tabOrphan[tab.id];
        }
        if (!orphanReason) {
          noteGeneration(tab.id, generation);
          memory.tabLastPing[tab.id] = { at: now(), ok: true, code: 'ok', generation };
          if (snap.deadShell) {
            setHealth(tab.id, HEALTH_CODE.DEAD_SHELL);
          } else {
            respondedIds[tab.id] = true;
          }
          collected.push({ tabId: tab.id, snapshot: snap });
        } else {
          if (response && response.snapshot) {
            memory.tabLastPing[tab.id] = { at: now(), ok: true, code: 'ok', generation };
          } else {
            memory.tabLastPing[tab.id] = { at: now(), ok: false, code: pingResultCode(ping, response) };
          }
          setHealth(tab.id, HEALTH_CODE.ORPHAN_DETECTED, orphanReason || 'missing-generation');
        }
      }

      const leader = await chooseLeaderTab(respondedIds);
      if (leader !== null) {
        await rpcTick(leader, trigger || 'scan');
      }
      for (const entry of collected) {
        try {
          await handleSnapshot(entry.tabId, entry.snapshot);
        } catch (err) {
          // Keep a broken tab from stopping the rest of the scan.
          recordSnapshotError(entry.tabId, err);
        }
      }

      await expireMuteIfNeeded();
      flushStaleAggregations();
      await refreshUi();
      await persistRotating();
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    function scheduleRefresh() {
      if (refreshScheduled) return;
      refreshScheduled = true;
      Promise.resolve().then(() => {
        refreshScheduled = false;
        refreshUi().catch(safeDivergence);
      });
    }

    async function refreshUi() {
      const sessions = memory.journal.sessions;
      const entries = Muse.badge.sessionStateEntries(sessions);
      const states = {};
      for (const entry of entries) {
        if (entry.conversationId === APPROVAL_PSEUDO || entry.conversationId === TASK_PSEUDO) continue;
        if (!entry.conversationId || entry.conversationId.indexOf('tab:') === 0) continue;
        states[entry.conversationId] = entry.state;
      }
      const tabs = await museTabs();
      const statesJSON = JSON.stringify(states);
      if (statesJSON !== memory.lastSidebarStatesJSON) {
        memory.lastSidebarStatesJSON = statesJSON;
        for (const tab of tabs) {
          await tabSend(tab.id, { type: MSG.SIDEBAR_STATES, states }, 600);
        }
      }
      const badge = Muse.badge.compute({
        sessions: entries.filter((entry) => entry.conversationId !== APPROVAL_PSEUDO && entry.conversationId !== TASK_PSEUDO),
        healthByTab: memory.healthByTab,
        settings: memory.settings,
        config: cfg,
        lang
      });
      if (chromeApi.action && typeof chromeApi.action.setBadgeText === 'function') {
        try {
          await chromeApi.action.setBadgeText({ text: badge.text });
          if (badge.text) await chromeApi.action.setBadgeBackgroundColor({ color: badge.color });
          if (typeof chromeApi.action.setTitle === 'function') await chromeApi.action.setTitle({ title: badge.title });
        } catch (err) { /* ignore */ }
      }
      for (const conversationId of Object.keys(memory.attribution)) {
        const session = sessions[conversationId];
        const tabId = memory.attribution[conversationId].tabId;
        if (!session) continue;
        const state = Muse.stateMachine.displayState(session);
        const shouldShow = state !== STATE.IDLE && state !== STATE.RUNNING;
        if (!shouldShow && memory.tabVisual[tabId]) {
          memory.tabVisual[tabId] = false;
          await clearVisualForTab(tabId);
        } else if (shouldShow && !memory.tabVisual[tabId]) {
          memory.tabVisual[tabId] = true;
        }
      }
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    function scheduleMuteExpiry() {
      const mute = memory.settings.global.mute;
      if (mute && typeof mute.until === 'number' && mute.until > now()) {
        alarmCreate('mute-expiry', { when: mute.until });
      } else {
        alarmClear('mute-expiry');
      }
    }

    async function expireStaleRuns() {
      const limit = cfg.reply.busyUpperBoundMs;
      const at = now();
      for (const conversationId of Object.keys(memory.journal.sessions)) {
        const session = memory.journal.sessions[conversationId];
        if (!session.run) continue;
        const startedAt = typeof session.run.startedAt === 'number' ? session.run.startedAt : 0;
        if (at - startedAt <= limit) continue;
        await applyEvent(conversationId, { type: 'expire-run', at, limitMs: limit, conversationId });
      }
    }

    async function expireMuteIfNeeded() {
      if (!Muse.settings.needsMuteExpiry(memory.settings, now())) return;
      const next = Muse.settings.normalize(memory.settings);
      next.global.mute = { all: false, until: null };
      memory.settings = next;
      await localSet({ [STORAGE_KEY.SETTINGS]: next });
      scheduleMuteExpiry();
      await notifySuppressedApprovals();
    }

    async function notifySuppressedApprovals() {
      const entries = Object.keys(memory.suppressedApprovals).map((key) => memory.suppressedApprovals[key]);
      if (entries.length === 0) return;
      const pendingIds = {};
      for (const conversationId of Object.keys(memory.journal.sessions)) {
        for (const item of memory.journal.sessions[conversationId].pendingApprovals) pendingIds[item.id] = conversationId;
      }
      for (const entry of entries) {
        if (!pendingIds[entry.id]) {
          delete memory.suppressedApprovals[entry.id];
          continue;
        }
        const key = 'approval-unmuted:' + entry.id;
        if (!Muse.dedupe.remember(memory.journal.seen, key, now(), DEDUPE_TTL_MS)) continue;
        const session = memory.journal.sessions[pendingIds[entry.id]];
        const tabId = attributionTabFor(pendingIds[entry.id], 0);
        await emitNotification({
          kind: KIND.APPROVAL,
          tabId,
          eventId: key,
          conversationId: pendingIds[entry.id],
          sessionName: sessionNameFor(pendingIds[entry.id]),
          count: 1,
          sound: Muse.settings.typeSettings(memory.settings, KIND.APPROVAL).soundEnabled,
          balloon: true,
          approvalType: entry.type
        });
        delete memory.suppressedApprovals[entry.id];
        void session;
      }
      await persistRotating();
    }

    async function setMute(action, minutes) {
      const next = Muse.settings.normalize(memory.settings);
      if (action === 'all-on') {
        next.global.mute = { all: true, until: null };
      } else if (action === 'all-off') {
        next.global.mute = { all: false, until: null };
      } else if (action === 'temp') {
        const mins = typeof minutes === 'number' && minutes > 0 ? minutes : cfg.audio.shortcutMuteMinutes;
        next.global.mute = { all: false, until: now() + mins * 60000 };
      } else if (action === 'toggle-temp') {
        const muted = Muse.settings.isMuted(memory.settings, now());
        next.global.mute = muted
          ? { all: false, until: null }
          : { all: false, until: now() + cfg.audio.shortcutMuteMinutes * 60000 };
      }
      const wasMuted = Muse.settings.isMuted(memory.settings, now());
      memory.settings = next;
      await localSet({ [STORAGE_KEY.SETTINGS]: next });
      scheduleMuteExpiry();
      if (wasMuted && !Muse.settings.isMuted(next, now())) await notifySuppressedApprovals();
      await refreshUi();
      return memory.settings;
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    async function onNotificationClicked(notificationId) {
      await init();
      const entry = memory.notificationMap[notificationId];
      const parsed = Muse.notifier.parseNotificationId(notificationId);
      const tabId = entry ? entry.tabId : parsed ? parsed.tabId : null;
      await notificationClear(notificationId);
      delete memory.notificationMap[notificationId];
      await persistRotating();

      let target = null;
      if (typeof tabId === 'number' && tabId > 0) target = await tabGet(tabId);
      if (!target) {
        const tabs = await museTabs();
        if (tabs.length > 0) {
          tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
          target = tabs[0];
        }
      }
      if (!target || !isMuseUrl(target.url)) {
        return { ok: true, navigated: false };
      }
      try {
        if (chromeApi.windows && typeof chromeApi.windows.update === 'function') {
          await chromeApi.windows.update(target.windowId, { focused: true });
        }
        if (!chromeApi.tabs || typeof chromeApi.tabs.update !== 'function') {
          return { ok: false, navigated: false };
        }
        await chromeApi.tabs.update(target.id, { active: true });
      } catch (err) {
        return { ok: false, navigated: false };
      }
      return { ok: true, navigated: true, tabId: target.id };
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    function buildDiagnostics() {
      const manifest = (chromeApi.runtime && typeof chromeApi.runtime.getManifest === 'function')
        ? chromeApi.runtime.getManifest() : null;
      const masked = Muse.masking.maskValue({
        version: manifest ? manifest.version : '0',
        build: {
          settingsSchema: memory.settings.version,
          capabilities: [
            'reinject-content-script',
            'threshold-default-zero',
            'failure-code-reset',
            'prompt-history',
            'list-continuation'
          ]
        },
        generatedAt: new Date(now()).toISOString(),
        settings: {
          version: memory.settings.version,
          mute: memory.settings.global.mute,
          types: memory.settings.types
        },
        health: memory.healthByTab,
        routes: Object.keys(memory.rpcState).map((tabId) => ({
          tabId: Number(tabId),
          route: memory.rpcState[tabId].route,
          code: memory.rpcState[tabId].code || null,
          taskRequest: memory.rpcState[tabId].taskRequest || null,
          taskCode: memory.rpcState[tabId].taskCode || null
        })),
        sessions: Object.keys(memory.journal.sessions).map((conversationId) => {
          const session = memory.journal.sessions[conversationId];
          return {
            conversationIdLength: conversationId.length,
            state: Muse.stateMachine.displayState(session),
            pendingApprovals: session.pendingApprovals.length,
            armed: session.armed,
            unread: session.unread,
            failure: session.failure ? session.failure.code : null,
            undetermined: session.undetermined ? session.undetermined.reason : null
          };
        }),
        playback: memory.playbackLog,
        suppressed: memory.suppressLog,
        notificationErrors: memory.notificationErrors.slice(0, 5),
        snapshotErrors: memory.snapshotErrors.slice(0, 10),
        reinject: {
          at: Object.keys(memory.reinjectAt).map((tabId) => ({ tabId: Number(tabId), at: memory.reinjectAt[tabId] })),
          lastErrorLength: memory.reinjectError
        },
        lastScanAt: memory.lastScanAt,
        tabs: (() => {
          const ids = {};
          for (const key of Object.keys(memory.healthByTab)) ids[key] = true;
          for (const key of Object.keys(memory.tabSnapshots)) ids[key] = true;
          for (const key of Object.keys(memory.tabLastPing)) ids[key] = true;
          for (const key of Object.keys(memory.tabOrphan)) ids[key] = true;
          for (const key of Object.keys(memory.tabContentGeneration)) ids[key] = true;
          for (const key of Object.keys(memory.tabDiscarded)) ids[key] = true;
          for (const key of Object.keys(memory.tabSnapshotMeta)) ids[key] = true;
          for (const key of Object.keys(memory.reinjectAt)) ids[key] = true;
          for (const key of Object.keys(memory.reinjectCount)) ids[key] = true;
          return Object.keys(ids).map((tabId) => {
            const healthEntry = memory.healthByTab[tabId] || null;
            const ping = memory.tabLastPing[tabId] || null;
            const orphan = memory.tabOrphan[tabId] || null;
            const meta = memory.tabSnapshotMeta[tabId] || null;
            const healthDetail = healthEntry ? (healthEntry.detail || null) : null;
            return {
              tabId: Number(tabId),
              healthCode: healthForTab(tabId),
              healthDetail,
              discarded: !!memory.tabDiscarded[tabId] || healthDetail === 'discarded',
              lastPing: ping ? { at: ping.at, ok: !!ping.ok, code: ping.code || null } : null,
              reinjectCount: memory.reinjectCount[tabId] || 0,
              lastReinjectAt: memory.reinjectAt[tabId] || null,
              contentGeneration: typeof memory.tabContentGeneration[tabId] === 'number'
                ? memory.tabContentGeneration[tabId] : null,
              orphanDetected: !!orphan,
              orphanAt: orphan ? orphan.at : null,
              orphanReason: orphan ? orphan.reason : null,
              snapshotAt: meta ? meta.at : (memory.tabSnapshotAt[tabId] || null),
              composerDetected: meta ? meta.composerDetected : null,
              listContinuationAutoDisabled: meta ? meta.listContinuationAutoDisabled : null,
              listContinuationFailure: meta ? (meta.listContinuationFailure || null) : null,
              listContinuationAttempt: meta ? (meta.listContinuationAttempt || null) : null,
              listContinuationAttempts: meta ? (meta.listContinuationAttempts || []) : [],
              displayLineCheck: meta ? (meta.displayLineCheck || null) : null
            };
          });
        })(),
        counts: {
          seenEvents: Object.keys(memory.journal.seen).length,
          notifications: Object.keys(memory.notificationMap).length,
          tabs: Object.keys(memory.tabSnapshots).length
        },
        lastError: lastPopupError ? { length: lastPopupError.length } : null
      }, { keepCodes: true, maxArray: 30 });
      return masked;
    }

    function buildSuppressionReport() {
      return memory.suppressLog.slice(0, 10).map((entry) => ({
        at: entry.at,
        kind: entry.kind,
        reason: entry.reason,
        reasonLabel: Muse.i18n.t('suppress.' + entry.reason, null, lang),
        conversationLength: entry.conversationId ? entry.conversationId.length : 0
      }));
    }

    async function getPopupState() {
      await init();
      const tabs = await museTabs();
      const sessions = Object.keys(memory.journal.sessions)
        .filter((conversationId) => conversationId !== APPROVAL_PSEUDO && conversationId !== TASK_PSEUDO)
        .map((conversationId) => {
          const session = memory.journal.sessions[conversationId];
          return {
            conversationId,
            name: sessionNameFor(conversationId),
            state: Muse.stateMachine.displayState(session),
            unread: session.unread,
            pendingApprovals: session.pendingApprovals.length,
            failure: session.failure ? session.failure.code : null,
            undetermined: session.undetermined ? {
              reason: session.undetermined.reason,
              name: sessionNameFor(conversationId) || null
            } : null,
            attributionTabId: memory.attribution[conversationId] ? memory.attribution[conversationId].tabId : null
          };
        });
      return {
        ok: true,
        settings: memory.settings,
        mute: {
          all: memory.settings.global.mute.all,
          until: memory.settings.global.mute.until,
          remainingMs: Muse.settings.muteRemainingMs(memory.settings, now()),
          active: Muse.settings.isMuted(memory.settings, now())
        },
        tabs: tabs.map((tab) => {
          const healthEntry = memory.healthByTab[tab.id];
          const discarded = tab.discarded === true || !!memory.tabDiscarded[tab.id]
            || !!(healthEntry && healthEntry.detail === 'discarded');
          return {
            tabId: tab.id,
            active: !!tab.active,
            health: healthForTab(tab.id),
            healthDetail: healthEntry ? (healthEntry.detail || null) : null,
            discarded,
            route: memory.rpcState[tab.id] ? memory.rpcState[tab.id].route : ROUTE.NONE,
            rpcCode: memory.rpcState[tab.id] ? (memory.rpcState[tab.id].code || null) : null,
            conversationId: memory.tabSnapshots[tab.id] ? memory.tabSnapshots[tab.id].conversationId : null,
            lastSnapshotAt: memory.tabSnapshotAt[tab.id] || null
          };
        }),
        sessions,
        playback: memory.playbackLog.slice(0, 10),
        suppressed: buildSuppressionReport(),
        undetermined: sessions.filter((session) => session.undetermined).map((session) => session.undetermined),
        healthSummary: Object.keys(memory.healthByTab).map((tabId) => ({
          tabId: Number(tabId),
          code: memory.healthByTab[tabId].code,
          detail: memory.healthByTab[tabId].detail || null,
          since: memory.healthByTab[tabId].since
        })),
        diagnostics: buildDiagnostics(),
        unattributed: {
          approvals: memory.journal.sessions[APPROVAL_PSEUDO]
            ? memory.journal.sessions[APPROVAL_PSEUDO].pendingApprovals.length : 0,
          tasks: Object.keys(memory.rpcTasks || {}).length,
          note: '対象外: 他のチャット／背景タスクの承認・タスクはサイドバー行に紐付けません（REQ-2.14 / REQ-3.12）'
        },
        autoApprove: memory.settings.global.autoApprove,
        autoApproveState: memory.autoApproveState,
        onboarded: memory.settings.global.onboarded,
        presets: cfg.audio.presets,
        customSounds: await loadCustomSoundMeta(),
        muteDurations: cfg.audio.muteDurationsMin,
        configHints: {
          thresholds: memory.settings.types,
          parksApproval: cfg.thresholds.parkDuringApproval,
          aggregateMs: cfg.notification.aggregateWindowMs
        }
      };
    }

    async function loadCustomSoundMeta() {
      const values = await localGet(STORAGE_KEY.CUSTOM_SOUNDS);
      return (values && values[STORAGE_KEY.CUSTOM_SOUNDS]) || {};
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    async function runTest(kind) {
      await init();
      const targetKind = kind || KIND.REPLY;
      const typeCfg = Muse.settings.typeSettings(memory.settings, targetKind);
      const muted = Muse.settings.isMuted(memory.settings, now());
      const tabs = await museTabs();
      const tabId = tabs.length > 0 ? tabs[0].id : 0;
      const result = await emitNotification({
        kind: targetKind,
        tabId,
        eventId: 'test:' + now(),
        conversationId: null,
        sessionName: null,
        count: 1,
        sound: typeCfg.soundEnabled !== false,
        balloon: true,
        approvalType: targetKind === KIND.APPROVAL ? 'network' : null,
        failureCode: targetKind === KIND.FAILURE ? 'quota' : null,
        forced: true
      });
      return {
        ok: !!(result.balloon || result.sound),
        muted,
        soundOk: result.sound ? !!result.sound.ok : null,
        soundReason: result.sound ? result.sound.reason : null,
        balloonCreated: !!result.balloon,
        notificationId: result.id
      };
    }

    async function probePhase0() {
      await init();
      const tabs = await museTabs();
      if (tabs.length === 0) return { ok: false, error: 'no-muse-tab' };
      const tab = tabs.find((item) => item.active) || tabs[0];
      const report = {
        ok: true,
        tabId: tab.id,
        generatedAt: new Date(now()).toISOString(),
        targets: {}
      };
      const ops = ['probe-provider', 'probe-events', 'approvals', 'tasks', 'bridge-approvals', 'stamp-created-at'];
      for (const op of ops) {
        const key = op.replace('probe-', '').replace(/-/g, '_');
        report.targets[key] = await executeInMain(tab.id, op);
      }
      const contentProbe = await tabSend(tab.id, { type: MSG.PING }, 2500);
      report.dom = contentProbe && contentProbe.snapshot ? {
        conversationIdLength: contentProbe.snapshot.conversationId ? contentProbe.snapshot.conversationId.length : 0,
        healthCode: contentProbe.snapshot.healthCode,
        stopActive: contentProbe.snapshot.stopActive,
        ariaBusy: contentProbe.snapshot.ariaBusy,
        anchorCount: contentProbe.snapshot.anchorCount,
        hasLog: contentProbe.snapshot.hasLog,
        messageCount: contentProbe.snapshot.messages ? contentProbe.snapshot.messages.count : 0,
        messageStats: contentProbe.snapshot.messageStats || null,
        selectorCounts: contentProbe.snapshot.selectorCounts || null,
        textStableMs: contentProbe.snapshot.messages ? contentProbe.snapshot.messages.textStableMs : null,
        approvalsDom: contentProbe.snapshot.approvalsDom ? contentProbe.snapshot.approvalsDom.map((item) => ({
          surface: item.surface, type: item.type, hint: item.hint
        })) : [],
        failureCode: contentProbe.snapshot.failure ? contentProbe.snapshot.failure.code : null,
        mediaCandidates: contentProbe.snapshot.media ? contentProbe.snapshot.media.candidates : null,
        mediaReadyAll: contentProbe.snapshot.media ? contentProbe.snapshot.media.readyAll : null,
        pill: contentProbe.snapshot.backgroundPill ? {
          present: contentProbe.snapshot.backgroundPill.present,
          busy: contentProbe.snapshot.backgroundPill.busy
        } : null,
        rows: contentProbe.snapshot.rows ? contentProbe.snapshot.rows.length : 0,
        deadShell: contentProbe.snapshot.deadShell
      } : null;
      report.rpcState = memory.rpcState[tab.id] || null;
      return Muse.masking.maskValue(report, { keepCodes: true, maxArray: 20 });
    }

    async function onboardingComplete() {
      const next = Muse.settings.normalize(memory.settings);
      next.global.onboarded = true;
      next.global.onboardedAt = now();
      return saveSettings(next);
    }

    async function handlePopupMessage(message) {
      switch (message.type) {
        case MSG.POPUP_GET_STATE:
          return getPopupState();
        case MSG.POPUP_SET_SETTINGS:
          return { ok: true, settings: await saveSettings(message.settings) };
        case MSG.POPUP_TEST:
          return runTest(message.kind);
        case MSG.POPUP_MUTE:
          return { ok: true, settings: await setMute(message.action, message.minutes) };
        case MSG.POPUP_DIAGNOSTICS:
          return { ok: true, diagnostics: buildDiagnostics() };
        case MSG.POPUP_PROBE:
          return { ok: true, probe: await probePhase0() };
        case MSG.POPUP_AUTO_APPROVE_PROBE:
          return { ok: true, result: await probeAutoApprove() };
        case MSG.POPUP_RECONCILE:
          await scan('popup');
          return { ok: true, state: await getPopupState() };
        case MSG.POPUP_CLEAR_UNREAD: {
          for (const conversationId of Object.keys(memory.journal.sessions)) {
            memory.journal.sessions[conversationId].unread = false;
          }
          await refreshUi();
          await persistJournal();
          return { ok: true };
        }
        default:
          if (message.type === 'onboarding-complete') {
            return { ok: true, settings: await onboardingComplete() };
          }
          return { ok: false, error: 'unknown-popup-message' };
      }
    }

    async function handleContentMessage(message, sender) {
      await init();
      const tabId = sender && sender.tab ? sender.tab.id : (message.tabId || 0);
      switch (message.type) {
        case MSG.CONTENT_READY:
          scheduleRefresh();
          return { ok: true };
        case MSG.DOM_SNAPSHOT:
          try {
            await handleSnapshot(tabId, message);
            await persistRotating();
          } catch (err) {
            recordSnapshotError(tabId, err);
          }
          return { ok: true };
        case MSG.PUSH_WAKE:
          await rpcTick(tabId, 'push');
          return { ok: true };
        case MSG.USER_STOP: {
          const conversationId = message.conversationId || ('tab:' + tabId);
          memory.tabStopSeq[tabId] = Math.max(memory.tabStopSeq[tabId] || 0, message.seq || 0);
          await applyEvent(conversationId, { type: 'user-stop', at: message.at, conversationId });
          return { ok: true };
        }
        case MSG.VISIBILITY: {
          const conversationId = message.conversationId;
          if (conversationId && message.visibility && message.visibility.visible && message.visibility.hasFocus) {
            await applyEvent(conversationId, { type: 'view', at: message.at, conversationId });
          }
          if (memory.tabVisual[tabId]) {
            memory.tabVisual[tabId] = false;
            await clearVisualForTab(tabId);
          }
          scheduleRefresh();
          return { ok: true };
        }
        case MSG.SIDEBAR_STATES_REQUEST: {
          const states = {};
          for (const conversationId of Object.keys(memory.journal.sessions)) {
            if (conversationId === APPROVAL_PSEUDO || conversationId === TASK_PSEUDO) continue;
            states[conversationId] = Muse.stateMachine.displayState(memory.journal.sessions[conversationId]);
          }
          return { ok: true, states };
        }
        case MSG.CONTENT_HEALTH:
          if (message.code) setHealth(tabId, message.code);
          return { ok: true };
        default:
          return { ok: false, error: 'unknown-content-message' };
      }
    }

    async function handleMessage(message, sender) {
      if (!message || typeof message !== 'object') return { ok: false, error: 'empty' };
      const isPopup = message.type && message.type.indexOf('popup-') === 0
        || message.type === 'onboarding-complete';
      if (isPopup) return handlePopupMessage(message);
      return handleContentMessage(message, sender);
    }

    async function handleAlarm(alarm) {
      await init();
      const name = alarm && alarm.name ? alarm.name : '';
      if (name === 'scan') {
        await scan('alarm');
        return;
      }
      if (name.indexOf('clear:') === 0) {
        const id = name.slice('clear:'.length);
        await notificationClear(id);
        delete memory.notificationMap[id];
        await persistRotating();
        return;
      }
      if (name === 'mute-expiry') {
        await expireMuteIfNeeded();
        await refreshUi();
        return;
      }
    }

    async function handleTabUpdated(tabId, changeInfo) {
      if (!changeInfo || changeInfo.status !== 'loading') return;
      await init();
      delete memory.pendingByTab[tabId];
      delete memory.domApprovalsByTab[tabId];
      delete memory.rpcState[tabId];
      delete memory.tabSnapshots[tabId];
      delete memory.tabSnapshotAt[tabId];
      delete memory.tabStopSeq[tabId];
      delete memory.tabPillBusy[tabId];
      delete memory.tabFailures[tabId];
      delete memory.tabMissingSince[tabId];
      delete memory.reinjectAt[tabId];
      delete memory.reinjectCount[tabId];
      delete memory.tabLastPing[tabId];
      delete memory.tabContentGeneration[tabId];
      delete memory.tabOrphan[tabId];
      delete memory.tabDiscarded[tabId];
      delete memory.tabSnapshotMeta[tabId];
      await persistRotating();
    }

    async function handleTabRemoved(tabId) {
      await init();
      delete memory.tabSnapshots[tabId];
      delete memory.tabSnapshotAt[tabId];
      delete memory.healthByTab[tabId];
      delete memory.pendingByTab[tabId];
      delete memory.domApprovalsByTab[tabId];
      delete memory.rpcState[tabId];
      delete memory.tabStopSeq[tabId];
      delete memory.tabPillBusy[tabId];
      delete memory.tabFailures[tabId];
      delete memory.reinjectAt[tabId];
      delete memory.reinjectCount[tabId];
      delete memory.tabLastPing[tabId];
      delete memory.tabContentGeneration[tabId];
      delete memory.tabOrphan[tabId];
      delete memory.tabDiscarded[tabId];
      delete memory.tabSnapshotMeta[tabId];
      memory.autoDiscardableTabs.delete(tabId);
      for (const conversationId of Object.keys(memory.attribution)) {
        if (memory.attribution[conversationId].tabId === tabId) delete memory.attribution[conversationId];
      }
      await persistJournal();
      await refreshUi();
      await persistRotating();
    }

    async function handleCommand(command) {
      await init();
      if (command === 'toggle-mute') {
        await setMute('toggle-temp');
      }
    }

    function ensureScanAlarm() {
      if (!chromeApi.alarms || typeof chromeApi.alarms.get !== 'function') {
        alarmCreate('scan', { periodInMinutes: cfg.driving.alarmScanMinutes });
        return;
      }
      chromeApi.alarms.get('scan', (alarm) => {
        const lastError = chromeApi.runtime && chromeApi.runtime.lastError;
        void lastError;
        if (!alarm) alarmCreate('scan', { periodInMinutes: cfg.driving.alarmScanMinutes });
      });
    }

    const api = {
      init,
      handleMessage,
      handleAlarm,
      handleTabRemoved,
      handleTabUpdated,
      handleCommand,
      onNotificationClicked,
      scan,
      rpcTick,
      refreshUi,
      ensureScanAlarm,
      getPopupState,
      buildDiagnostics,
      probePhase0,
      runAutoApprove,
      probeAutoApprove,
      reinjectContentScript,
      contentScriptFiles,
      memory,
      config: cfg,
      applyEvent,
      dispatchNotify,
      isForeground,
      setMute,
      runTest,
      flushAggregations: () => flushStaleAggregations(),
      thresholds: { thresholdFor }
    };

    return api;
  }

  Muse.core = { createRuntime };
})(typeof globalThis !== 'undefined' ? globalThis : this);
