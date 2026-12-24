// Content script: scoped observation, wake relay, sidebar painting, visual flags. It holds no decisions.

(function defineContent(globalScope) {
  'use strict';
  const Muse = globalScope.Muse;
  const { MSG, HEALTH_CODE, STATE } = Muse.constants;

  const GLYPHS = {
    [STATE.RUNNING]: '●',
    [STATE.WAITING]: '◆',
    [STATE.DONE_UNREAD]: '✓'
  };

  function createRuntime(deps) {
    const doc = deps.document;
    const win = deps.window;
    const chromeApi = deps.chrome;
    const now = deps.now || (() => Date.now());
    const cfg = deps.config || Muse.config;
    const sel = Muse.selectors;
    const patterns = Muse.selectorPatterns;
    const dom = Muse.dom;

    const runtime = {
      conversationId: null,
      userStopSeq: 0,
      lastTextHash: null,
      lastTextChangeAt: 0,
      stopSeen: false,
      stopAbsentAt: null,
      runStartedAt: null,
      runBaseline: null,       // {messageIds, mediaSigs, anchorId, anchorHash, anchorIndex}
      mediaFirstReadyAt: null,
      lastSnapshot: null,
      lastSnapshotJSON: '',
      rows: [],
      learnedNames: {},
      rowCandidate: null,
      states: {},
      pollTimer: null,
      pollIdleTicks: 0,
      observers: [],
      observedScopes: {},
      visual: { active: false, kind: null, originalHref: null, createdLink: false, titlePrefixed: false, originalTitleNode: null },
      wakeTimer: null,
      ownTabId: null,
      healthCode: HEALTH_CODE.OK,
      lastSentAt: 0,
      pendingSend: false,
      promptHistoryEnabled: false,
      promptHistoryEntries: [],
      promptHistoryIds: {},
      promptHistoryConversationId: null,
      promptHistoryBaseline: false,
      promptHistoryUserKeys: null,
      listContinuationEnabled: false,
      listContinuationDisabled: false,
      listContinuationFailure: null,
      listContinuationAttempt: null,
      listContinuationAttempts: [],
      listContinuationAttemptSeq: 0,
      listLastContinueAttemptId: 0,
      listLastContinueByEditable: new WeakMap(),
      listPendingVerifyIds: [],
      listPendingVerifyEditables: {},
      listEditableUserSeq: new WeakMap(),
      listUserEdits: new Map(),
      listContinuationFailureAttemptId: null,
      listContinuationFailureEditable: null,
      listSendClickSeq: 0,
      listUserEdit: null,
      listUserSeq: 0,
      listSelfInserting: false,
      displayLineDiagnostic: null,
      promptNav: null,
      promptDraftStash: null,
      promptDraftInherited: false,
      promptInheritedNav: null,
      promptInserting: false,
      generation: null,
      retired: false,
      retireReason: null,
      lifecycleTimer: null
    };

    const GENERATION_ATTR = 'data-muse-ext-generation';
    const listenerCleanups = [];
    const pendingListTimers = new Set();

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    function addTrackedListener(target, type, handler, capture) {
      if (!target || typeof target.addEventListener !== 'function') return;
      try {
        target.addEventListener(type, handler, capture);
      } catch (err) {
        return;
      }
      listenerCleanups.push(() => {
        try {
          if (typeof target.removeEventListener === 'function') {
            target.removeEventListener(type, handler, capture);
          }
        } catch (err) { /* ignore */ }
      });
    }

    function addTrackedChromeListener(event, handler) {
      if (!event || typeof event.addListener !== 'function') return;
      try {
        event.addListener(handler);
      } catch (err) {
        return;
      }
      listenerCleanups.push(() => {
        try {
          if (typeof event.removeListener === 'function') event.removeListener(handler);
        } catch (err) { /* ignore */ }
      });
    }

    function runtimeAvailable() {
      try {
        return !!(chromeApi && chromeApi.runtime && chromeApi.runtime.id);
      } catch (err) {
        return false;
      }
    }

    function readGeneration() {
      try {
        const root = doc && doc.documentElement;
        if (!root || typeof root.getAttribute !== 'function') return null;
        const raw = root.getAttribute(GENERATION_ATTR);
        if (raw === null || raw === undefined) return null;
        const value = parseInt(raw, 10);
        return isFinite(value) && value > 0 ? value : null;
      } catch (err) {
        return null;
      }
    }

    function handoffHost() {
      try {
        if (doc && doc.documentElement) return doc.documentElement;
      } catch (err) { /* fall through */ }
      return typeof globalScope !== 'undefined' ? globalScope : null;
    }

    function readDraftHandoff() {
      try {
        const host = handoffHost();
        const store = host ? host.__museExtDraftHandoff : null;
        return store && typeof store === 'object' ? store : null;
      } catch (err) {
        return null;
      }
    }

    function writeDraftHandoff(store) {
      try {
        const host = handoffHost();
        if (!host) return;
        Object.defineProperty(host, '__museExtDraftHandoff', {
          value: store,
          configurable: true,
          enumerable: false,
          writable: true
        });
      } catch (err) { /* ignore */ }
    }

    function readVisualHandoff() {
      try {
        const host = handoffHost();
        const store = host ? host.__museExtVisualState : null;
        return store && typeof store === 'object' ? store : null;
      } catch (err) {
        return null;
      }
    }

    function writeVisualHandoff(store) {
      try {
        const host = handoffHost();
        if (!host) return;
        Object.defineProperty(host, '__museExtVisualState', {
          value: store,
          configurable: true,
          enumerable: false,
          writable: true
        });
      } catch (err) { /* ignore */ }
    }

    function draftHandoffSnapshot() {
      const nav = runtime.promptNav;
      const inherited = runtime.promptInheritedNav;
      let draft = null;
      if (nav) draft = nav.draft;
      else if (typeof runtime.promptDraftStash === 'string') draft = runtime.promptDraftStash;
      else if (inherited) draft = inherited.draft;
      let navState = null;
      if (nav) {
        navState = {
          id: nav.id || null,
          index: typeof nav.index === 'number' ? nav.index : 0,
          draft: typeof nav.draft === 'string' ? nav.draft : null
        };
      } else if (inherited) {
        navState = {
          id: inherited.id || null,
          index: typeof inherited.index === 'number' ? inherited.index : 0,
          draft: typeof inherited.draft === 'string' ? inherited.draft : null
        };
      }
      return {
        draft: typeof draft === 'string' ? draft : null,
        nav: navState,
        conversationId: runtime.conversationId || currentConversationId() || null
      };
    }

    function publishDraftHandoff() {
      if (typeof runtime.generation !== 'number') return;
      if (readGeneration() !== runtime.generation) return;
      const snap = draftHandoffSnapshot();
      writeDraftHandoff({
        generation: runtime.generation,
        conversationId: snap.conversationId,
        draft: snap.draft,
        nav: snap.nav
      });
    }

    function claimGeneration() {
      const previous = readGeneration();
      const currentConv = currentConversationId() || null;
      let inherited = null;
      let inheritedVisual = null;
      try {
        const store = readDraftHandoff();
        if (store && typeof store.generation === 'number' && store.generation === previous
          && (store.conversationId || null) === currentConv) {
          const draft = typeof store.draft === 'string' ? store.draft : null;
          const nav = store.nav && typeof store.nav === 'object' && typeof store.nav.draft === 'string'
            ? {
              id: store.nav.id || null,
              index: typeof store.nav.index === 'number' ? store.nav.index : 0,
              draft: store.nav.draft
            }
            : null;
          inherited = { draft, nav };
        }
      } catch (err) {
        inherited = null;
      }
      try {
        const visual = readVisualHandoff();
        if (visual && visual.owner === previous && visual.active === true) inheritedVisual = visual;
      } catch (err) {
        inheritedVisual = null;
      }
      const next = (typeof previous === 'number' ? previous : 0) + 1;
      runtime.generation = next;
      try {
        const root = doc && doc.documentElement;
        if (root && typeof root.setAttribute === 'function') {
          root.setAttribute(GENERATION_ATTR, String(next));
        }
      } catch (err) { /* ignore */ }
      if (inherited) {
        const draft = typeof inherited.draft === 'string'
          ? inherited.draft
          : (inherited.nav && typeof inherited.nav.draft === 'string' ? inherited.nav.draft : null);
        if (typeof draft === 'string') {
          runtime.promptDraftStash = draft;
          runtime.promptDraftInherited = true;
        }
        if (inherited.nav) {
          runtime.promptInheritedNav = {
            id: inherited.nav.id,
            index: inherited.nav.index,
            draft: inherited.nav.draft
          };
        }
      }
      if (inheritedVisual) {
        runtime.visual.active = true;
        runtime.visual.kind = inheritedVisual.kind || null;
        runtime.visual.originalHref = typeof inheritedVisual.originalHref === 'string'
          ? inheritedVisual.originalHref : null;
        runtime.visual.createdLink = !!inheritedVisual.createdLink;
        runtime.visual.titlePrefixed = !!inheritedVisual.titlePrefixed;
        writeVisualHandoff({
          owner: next,
          active: true,
          kind: runtime.visual.kind,
          originalHref: runtime.visual.originalHref,
          createdLink: runtime.visual.createdLink,
          titlePrefixed: runtime.visual.titlePrefixed
        });
      }
      publishDraftHandoff();
      return next;
    }

    function retire(reason) {
      if (runtime.retired) return;
      runtime.retired = true;
      runtime.retireReason = reason || null;
      if (runtime.visual && runtime.visual.active) {
        const visualState = readVisualHandoff();
        const ownsVisual = !visualState || typeof visualState.owner !== 'number'
          || visualState.owner === runtime.generation;
        if (ownsVisual) {
          try { applyVisualFlag({ on: false, kind: runtime.visual.kind }); } catch (err) { /* ignore */ }
          const vis = visibilityState();
          if (vis.visible && vis.hasFocus) {
            send({
              type: MSG.VISIBILITY,
              at: now(),
              visibility: vis,
              conversationId: currentConversationId(),
              focused: true
            });
          }
        }
      }
      try { stopPolling(); } catch (err) { /* ignore */ }
      for (const key of Object.keys(runtime.observers || {})) {
        const observer = runtime.observers[key];
        if (observer && typeof observer.disconnect === 'function') {
          try { observer.disconnect(); } catch (err) { /* ignore */ }
        }
      }
      runtime.observers = {};
      runtime.observedScopes = {};
      if (runtime.observerTimer) {
        clearTimeout(runtime.observerTimer);
        runtime.observerTimer = null;
      }
      if (runtime.wakeTimer) {
        clearTimeout(runtime.wakeTimer);
        runtime.wakeTimer = null;
      }
      if (runtime.lifecycleTimer) {
        clearInterval(runtime.lifecycleTimer);
        runtime.lifecycleTimer = null;
      }
      for (const timer of pendingListTimers) {
        try { clearTimeout(timer); } catch (err) { /* ignore */ }
      }
      pendingListTimers.clear();
      runtime.listPendingVerifyIds = [];
      runtime.listPendingVerifyEditables = {};
      runtime.listEditableUserSeq = new WeakMap();
      runtime.listLastContinueByEditable = new WeakMap();
      runtime.listUserEdits = new Map();
      runtime.listUserEdit = null;
      runtime.listContinuationFailureAttemptId = null;
      runtime.listContinuationFailureEditable = null;
      while (listenerCleanups.length > 0) {
        const cleanup = listenerCleanups.pop();
        try { cleanup(); } catch (err) { /* ignore */ }
      }
    }

    function ensureActive() {
      if (runtime.retired) return false;
      if (!runtimeAvailable()) {
        retire('invalidated');
        return false;
      }
      if (typeof runtime.generation === 'number') {
        const current = readGeneration();
        if (typeof current === 'number' && current !== runtime.generation) {
          retire('stale-generation');
          return false;
        }
        if (current === null) {
          retire('stale-generation');
          return false;
        }
      }
      return true;
    }

    function send(message) {
      if (!chromeApi || !chromeApi.runtime || typeof chromeApi.runtime.sendMessage !== 'function') return;
      try {
        const result = chromeApi.runtime.sendMessage(message);
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch (err) {
      }
    }

    function storageGet(keys) {
      if (!chromeApi || !chromeApi.storage || !chromeApi.storage.local) return Promise.resolve({});
      try {
        return Promise.resolve(chromeApi.storage.local.get(keys)).catch(() => ({}));
      } catch (err) {
        return Promise.resolve({});
      }
    }

    function storageSet(values) {
      if (!chromeApi || !chromeApi.storage || !chromeApi.storage.local) return;
      try {
        const result = chromeApi.storage.local.set(values);
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch (err) { /* ignore */ }
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    function visibilityState() {
      const hidden = typeof doc.hidden === 'boolean' ? doc.hidden : false;
      const hasFocus = typeof doc.hasFocus === 'function' ? !!doc.hasFocus() : true;
      return { hidden, hasFocus, visible: !hidden };
    }

    function currentConversationId() {
      const pathname = (doc.location && doc.location.pathname)
        || (win && win.location && win.location.pathname) || '';
      return dom.conversationIdFromPath(pathname);
    }

    function activeStops() {
      return dom.countActiveStops(doc, sel);
    }

    function messagesSnapshot() {
      const collected = dom.collectMessages(doc, sel);
      const items = collected.items;
      const last = dom.lastAssistant(items);
      const lastText = last ? last.text : '';
      const lastHash = last ? last.textHash : null;
      if (lastHash !== runtime.lastTextHash) {
        runtime.lastTextHash = lastHash;
        runtime.lastTextChangeAt = now();
      }
      return {
        log: collected.log,
        items,
        hasLog: !!collected.log,
        count: items.length,
        lastAssistantId: last ? last.id : null,
        lastAssistantLength: lastText.length,
        lastRole: items.length ? items[items.length - 1].role : null,
        messageIds: items.map((item) => item.id),
        textStableMs: runtime.lastTextChangeAt ? Math.max(0, now() - runtime.lastTextChangeAt) : 0
      };
    }

    function mediaSnapshot(messages) {
      const items = messages.items;
      if (items.length === 0) return { anchored: false, candidates: 0, readyAll: false, stableMs: 0, ambiguous: null };
      const anchored = dom.anchoredMedia(items, sel);
      if (!anchored.anchored) {
        return { anchored: false, candidates: 0, readyAll: false, stableMs: 0, ambiguous: null };
      }
      if (!runtime.runBaseline) {
        return { anchored: true, candidates: 0, readyAll: false, stableMs: 0, ambiguous: null };
      }
      const baseline = runtime.runBaseline.mediaSigs || [];
      const seen = {};
      const fresh = [];
      for (let i = anchored.anchorIndex + 1; i < items.length; i += 1) {
        if (items[i].role === 'user') break;
        for (const sig of items[i].mediaSigs) {
          if (seen[sig]) continue;
          seen[sig] = true;
          if (baseline.indexOf(sig) === -1) fresh.push(sig);
        }
      }
      let readyCount = 0;
      for (const sig of fresh) {
        if (mediaSigReady(sig)) readyCount += 1;
      }
      const lastUser = dom.lastUserIndex(items);
      const armedAnchorIndex = typeof runtime.runBaseline.anchorIndex === 'number'
        ? runtime.runBaseline.anchorIndex : null;
      const nextUserArrived = armedAnchorIndex !== null && lastUser > armedAnchorIndex;
      const anchorIdChanged = !!(runtime.runBaseline.anchorId && anchored.anchorId
        && runtime.runBaseline.anchorId !== anchored.anchorId);
      const anchorTextChanged = !!(runtime.runBaseline.anchorHash && anchored.anchorTextHash
        && runtime.runBaseline.anchorHash !== anchored.anchorTextHash);
      let ambiguous = null;
      if (anchored.multipleAnchors) ambiguous = 'multiple-anchors';
      else if (fresh.length > 1) ambiguous = 'multiple-media';
      else if (fresh.length === 0 && nextUserArrived) ambiguous = 'next-user-message';
      else if (fresh.length === 0 && (anchorIdChanged || anchorTextChanged)) ambiguous = 'anchor-changed';
      else if (fresh.length > 0 && anchorIdChanged) ambiguous = 'anchor-changed';
      const readyAll = fresh.length > 0 && readyCount === fresh.length;
      if (readyAll && runtime.mediaFirstReadyAt === null) runtime.mediaFirstReadyAt = now();
      if (!readyAll) runtime.mediaFirstReadyAt = null;
      return {
        anchored: true,
        candidates: fresh.length,
        readyCount,
        readyAll,
        stableMs: runtime.mediaFirstReadyAt ? Math.max(0, now() - runtime.mediaFirstReadyAt) : 0,
        ambiguous,
        nextUserArrived
      };
    }

    function mediaSigReady(sig) {
      const kind = sig.indexOf('v:') === 0 ? 'video' : 'image';
      const nodes = dom.queryAll(doc, kind === 'video' ? sel.mediaVideo : sel.mediaImage);
      for (const node of nodes) {
        const attrSrc = kind === 'video'
          ? (dom.attr(node, sel.mediaVideoSrcAttr) || dom.attr(node, 'src') || '')
          : (dom.attr(node, 'src') || dom.attr(node, 'currentSrc') || '');
        const key = (kind === 'video' ? 'v:' : 'i:') + attrSrc;
        if (key === sig) return dom.mediaReady(node, cfg, kind);
      }
      return false;
    }

    function backgroundPill() {
      const pills = dom.queryAll(doc, sel.statusPill);
      if (pills.length === 0) return { present: false, busy: false, hash: null };
      for (const pill of pills) {
        const text = dom.textOf(pill) || dom.attr(pill, 'aria-label') || '';
        if (!text) continue;
        const busy = dom.containsAny(text, patterns.busyStatusWords);
        return { present: true, busy, hash: dom.hashString(text) };
      }
      return { present: false, busy: false, hash: null };
    }

    function classifyFailureLocal() {
      return dom.classifyFailure(doc, sel, Muse.failurePatterns, { maxLeafLength: 240 });
    }

    function approvalCards() {
      return dom.detectApprovalCards(doc, sel, patterns, { limit: 20 });
    }

    function rowsSnapshot() {
      const rows = dom.threadRows(doc, sel);
      runtime.rows = rows;
      return rows.map((row) => ({
        nameHash: row.nameHash,
        active: row.active,
        duplicate: row.duplicateName
      }));
    }

    function paneThreadId() {
      const node = dom.queryOne(doc, sel.paneThreadIdSelector || '');
      if (!node) return null;
      return dom.attr(node, 'data-hatch-thread-id') || dom.attr(node, 'data-thread-id')
        || dom.attr(node, 'data-route-key') || null;
    }

    function snapshot() {
      const at = now();
      const conversationId = currentConversationId();
      if (conversationId !== runtime.conversationId) {
        runtime.conversationId = conversationId;
        runtime.runBaseline = null;
        runtime.mediaFirstReadyAt = null;
        runtime.lastTextChangeAt = at;
        resetPromptHistory(conversationId);
      }
      const messages = messagesSnapshot();
      syncPromptHistory(messages.items);
      if (runtime.promptNav) {
        const composerRoot = dom.queryOne(doc, sel.composerRoot) || dom.queryOne(doc, sel.composerChrome);
        if (hasComposerAttachments(composerRoot)) exitPromptNavPreservingDraft(runtime.promptNav.editable);
      }
      const stopActive = activeStops();
      const busy = dom.composerBusy(doc, sel);
      const approvalItems = approvalCards();
      const failure = classifyFailureLocal();
      const media = mediaSnapshot(messages);
      const pill = backgroundPill();
      const visibility = visibilityState();
      const deadShell = dom.isDeadShell(doc, sel, cfg);

      const stopGraceMs = typeof cfg.reply.stopAbsentGraceMs === 'number'
        ? cfg.reply.stopAbsentGraceMs : 2000;
      if (stopActive > 0) {
        if (runtime.stopSeen && runtime.stopAbsentAt !== null
          && at - runtime.stopAbsentAt >= stopGraceMs) {
          runtime.stopSeen = false;
          runtime.runStartedAt = null;
        }
        if (!runtime.stopSeen) {
          runtime.stopSeen = true;
          runtime.stopAbsentAt = null;
          runtime.runStartedAt = at;
          runtime.runBaseline = {
            messageIds: messages.messageIds.slice(),
            mediaSigs: collectAllMediaSigs(),
            anchorId: null,
            anchorHash: null,
            anchorIndex: dom.lastUserIndex(messages.items)
          };
          const anchor = dom.anchoredMedia(messages.items, sel);
          if (anchor.anchored) {
            runtime.runBaseline.anchorId = anchor.anchorId || null;
            runtime.runBaseline.anchorHash = anchor.anchorTextHash || null;
          }
        } else {
          runtime.stopAbsentAt = null;
        }
      } else if (runtime.stopSeen) {
        if (runtime.stopAbsentAt === null) runtime.stopAbsentAt = at;
        if (at - runtime.stopAbsentAt >= stopGraceMs) {
          runtime.stopSeen = false;
          runtime.stopAbsentAt = null;
          runtime.runStartedAt = null;
        }
      }
      if (runtime.runBaseline && runtime.runBaseline.anchorIndex === undefined) {
        runtime.runBaseline.anchorIndex = dom.lastUserIndex(messages.items);
      }

      const selectorCounts = {
        primaryAnchor: dom.queryAll(doc, sel.chatMessagesAnchor).length,
        logRole: dom.queryAll(doc, '[role="log"]').length,
        messageItems: dom.queryAll(doc, sel.messageItem).length,
        stopButtons: dom.queryAll(doc, sel.stopButton).length,
        approvalCards: dom.queryAll(doc, sel.approvalCard).length,
        threadRows: dom.queryAll(doc, sel.threadRow).length,
        statusPills: dom.queryAll(doc, sel.statusPill).length
      };
      const snapshotData = {
        type: MSG.DOM_SNAPSHOT,
        at,
        conversationId,
        hasLog: messages.hasLog,
        hasComposer: !!dom.queryOne(doc, sel.composerRoot),
        anchorCount: selectorCounts.primaryAnchor,
        selectorCounts,
        stopActive,
        ariaBusy: busy,
        messageStats: {
          total: messages.items.length,
          withRole: messages.items.filter((item) => !!item.role).length,
          user: messages.items.filter((item) => item.role === 'user').length,
          assistant: messages.items.filter((item) => item.role === 'assistant').length,
          withId: messages.items.filter((item) => String(item.id).indexOf('idx-') !== 0).length
        },
        messages: {
          count: messages.count,
          ids: messages.messageIds.slice(-40),
          lastAssistantId: messages.lastAssistantId,
          lastAssistantLength: messages.lastAssistantLength,
          lastAssistantHash: runtime.lastTextHash,
          lastRole: messages.lastRole,
          textStableMs: messages.textStableMs
        },
        userStopSeq: runtime.userStopSeq,
        runArmed: !!runtime.runBaseline,
        runStartedAt: runtime.runStartedAt,
        approvalsDom: approvalItems.map((item) => ({
          id: item.id,
          surface: item.surface,
          type: item.type,
          hint: item.hint
        })),
        failure: failure ? { code: failure.code, surface: failure.surface } : null,
        media,
        backgroundPill: pill,
        deadShell,
        visibility,
        rows: rowsSnapshot(),
        learnedNames: Object.keys(runtime.learnedNames).length,
        contentGeneration: typeof runtime.generation === 'number' ? runtime.generation : null,
        listContinuationAutoDisabled: runtime.listContinuationDisabled === true,
        listContinuationFailure: runtime.listContinuationFailure ? Object.assign({}, runtime.listContinuationFailure) : null,
        listContinuationAttempt: cloneListContinuationAttempt(runtime.listContinuationAttempt),
        listContinuationAttempts: runtime.listContinuationAttempts.map(cloneListContinuationAttempt),
        displayLineCheck: runtime.displayLineDiagnostic ? Object.assign({}, runtime.displayLineDiagnostic) : null,
        composerDetected: !!(dom.queryOne(doc, sel.composerRoot) || dom.queryOne(doc, sel.composerChrome)),
        healthCode: deadShell ? HEALTH_CODE.DEAD_SHELL : (messages.hasLog ? HEALTH_CODE.OK : HEALTH_CODE.SELECTOR_MISSING)
      };
      runtime.lastSnapshot = snapshotData;
      return snapshotData;
    }

    function collectAllMediaSigs() {
      const collected = dom.collectMessages(doc, sel);
      const sigs = [];
      for (const item of collected.items) {
        for (const sig of item.mediaSigs) if (sigs.indexOf(sig) === -1) sigs.push(sig);
      }
      return sigs;
    }

    function sendSnapshot(reason, force) {
      const data = snapshot();
      data.reason = reason || 'observe';
      const json = JSON.stringify(data);
      if (!force && json === runtime.lastSnapshotJSON) {
        runtime.pendingSend = false;
        return;
      }
      runtime.lastSnapshotJSON = json;
      runtime.lastSentAt = now();
      send(data);
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    function ensureStyle() {
      if (dom.queryOne(doc, '#' + sel.styleElementId)) return;
      const style = doc.createElement('style');
      style.id = sel.styleElementId;
      style.textContent = [
        `[${sel.rowStateAttr}]::after{display:inline-block;margin-inline-start:6px;font-size:11px;line-height:1;vertical-align:middle;content:"";}`,
        `[${sel.rowStateAttr}="${STATE.RUNNING}"]::after{content:"${GLYPHS[STATE.RUNNING]}";color:#2563eb;}`,
        `[${sel.rowStateAttr}="${STATE.WAITING}"]::after{content:"${GLYPHS[STATE.WAITING]}";color:#d97706;}`,
        `[${sel.rowStateAttr}="${STATE.DONE_UNREAD}"]::after{content:"${GLYPHS[STATE.DONE_UNREAD]}";color:#16a34a;font-weight:700;}`,
        `[${sel.rowStateAttr}="${STATE.IDLE}"]::after{content:none;}`,
        `[${sel.rowAmbiguousAttr}="1"]::after{content:none;}`
      ].join('\n');
      const head = doc.head || doc.documentElement;
      if (head && typeof head.appendChild === 'function') head.appendChild(style);
    }

    function resolveRowConversationId(row) {
      if (row.active) return currentConversationId();
      return runtime.learnedNames[row.name] || null;
    }

    function applySidebarStates(states) {
      runtime.states = states || {};
      paintRows();
    }

    function paintRows() {
      ensureStyle();
      const rows = dom.threadRows(doc, sel);
      for (const row of rows) {
        const el = row.el;
        let conversationId = resolveRowConversationId(row);
        if (!conversationId && row.active) conversationId = currentConversationId();
        const state = conversationId ? runtime.states[conversationId] : null;
        const ambiguous = row.duplicateName && !row.active && cfg.sidebar.suppressDuplicateNames;
        if (ambiguous) el.setAttribute(sel.rowAmbiguousAttr, '1');
        else el.removeAttribute(sel.rowAmbiguousAttr);
        if (conversationId) el.setAttribute(sel.rowIdAttr, String(conversationId));
        else el.removeAttribute(sel.rowIdAttr);
        if (state && state !== STATE.IDLE && !ambiguous) el.setAttribute(sel.rowStateAttr, state);
        else el.removeAttribute(sel.rowStateAttr);
      }
    }

    function learnThreadNames() {
      const rows = dom.threadRows(doc, sel);
      const conversationId = currentConversationId();
      const paneId = paneThreadId();
      const active = rows.find((row) => row.active && row.name);
      if (!active || !conversationId) {
        runtime.rowCandidate = null;
        return;
      }
      if (paneId && paneId !== conversationId) {
        runtime.rowCandidate = null;
        return;
      }
      const at = now();
      if (!runtime.rowCandidate || runtime.rowCandidate.name !== active.name
        || runtime.rowCandidate.conversationId !== conversationId) {
        runtime.rowCandidate = { name: active.name, conversationId, since: at };
        return;
      }
      if (at - runtime.rowCandidate.since < cfg.sidebar.nameLearningHoldMs) return;
      if (runtime.learnedNames[active.name] === conversationId) {
        runtime.rowCandidate = null;
        return;
      }
      runtime.learnedNames[active.name] = conversationId;
      runtime.rowCandidate = null;
      const patch = {};
      patch[Muse.constants.STORAGE_KEY.THREAD_NAMES] = Object.assign({}, runtime.learnedNames);
      storageSet(patch);
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    function svgDotFavicon(color) {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
        + '<circle cx="32" cy="32" r="28" fill="' + color + '"/>'
        + '<circle cx="46" cy="18" r="12" fill="#ffffff"/></svg>';
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    }

    function originalFaviconHref() {
      const link = dom.queryOne(doc, sel.faviconLink);
      return link ? dom.attr(link, 'href') : null;
    }

    function setFavicon(on, color) {
      const head = doc.head || doc.documentElement;
      if (!head) return false;
      let link = dom.queryOne(doc, sel.faviconLink);
      if (on) {
        if (!link) {
          if (typeof doc.createElement !== 'function') return false;
          link = doc.createElement('link');
          link.setAttribute('rel', 'icon');
          head.appendChild(link);
          runtime.visual.createdLink = true;
        }
        if (runtime.visual.originalHref === null) {
          runtime.visual.originalHref = dom.attr(link, 'href');
        }
        link.setAttribute('href', svgDotFavicon(color || '#16a34a'));
        return true;
      }
      if (link) {
        if (runtime.visual.originalHref) link.setAttribute('href', runtime.visual.originalHref);
        else if (runtime.visual.createdLink) {
          if (link.parentElement) link.parentElement.removeChild(link);
        } else link.setAttribute('href', runtime.visual.originalHref || '');
      }
      runtime.visual.originalHref = null;
      runtime.visual.createdLink = false;
      return true;
    }

    function setTitlePrefix(on, glyph) {
      const titleEl = dom.queryOne(doc, sel.titleElement);
      if (!titleEl || !titleEl.firstChild) return false;
      const node = titleEl.firstChild;
      if (node.nodeType !== 3) return false;
      const value = node.nodeValue || '';
      if (on) {
        if (value.indexOf(glyph) === 0) return true;
        runtime.visual.originalTitleNode = value;
        node.nodeValue = glyph + ' ' + value;
        runtime.visual.titlePrefixed = true;
        return true;
      }
      if (runtime.visual.titlePrefixed) {
        node.nodeValue = value.replace(new RegExp('^' + glyph + '\\s?'), '');
        runtime.visual.titlePrefixed = false;
      }
      return true;
    }

    function applyVisualFlag(message) {
      const on = !!message.on;
      const color = message.kind === 'approval' ? '#d97706'
        : message.kind === 'done-unread' ? '#16a34a' : '#2563eb';
      if (!on) {
        setFavicon(false);
        setTitlePrefix(false, '●');
        runtime.visual.active = false;
        runtime.visual.kind = null;
        const visualState = readVisualHandoff();
        if (!visualState || typeof visualState.owner !== 'number'
          || visualState.owner === runtime.generation) {
          writeVisualHandoff({ owner: null, active: false });
        }
        return;
      }
      const hadFavicon = originalFaviconHref() !== null;
      setFavicon(true, color);
      if (!hadFavicon && cfg.visual.titleFallback) setTitlePrefix(true, '●');
      runtime.visual.active = true;
      runtime.visual.kind = message.kind || STATE.DONE_UNREAD;
      writeVisualHandoff({
        owner: runtime.generation,
        active: true,
        kind: runtime.visual.kind,
        originalHref: runtime.visual.originalHref,
        createdLink: runtime.visual.createdLink,
        titlePrefixed: runtime.visual.titlePrefixed
      });
    }

    function clearVisualOnVisible() {
      if (!ensureActive()) return;
      if (!runtime.visual.active) return;
      const vis = visibilityState();
      if (vis.visible && vis.hasFocus) {
        applyVisualFlag({ on: false });
        send({ type: MSG.VISIBILITY, at: now(), visibility: vis, conversationId: currentConversationId(), focused: true });
      }
    }

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

    function observe(element, options, key) {
      if (!element || typeof win.MutationObserver !== 'function') return;
      if (runtime.observedScopes[key] === element && runtime.observers[key]) return;
      if (runtime.observers[key]) {
        runtime.observers[key].disconnect();
      }
      const observer = new win.MutationObserver(() => {
        if (runtime.observerTimer) return;
        runtime.observerTimer = setTimeout(() => {
          runtime.observerTimer = null;
          onMutation();
        }, cfg.driving.observerDebounceMs);
      });
      observer.observe(element, options);
      runtime.observers[key] = observer;
      runtime.observedScopes[key] = element;
    }

    function setupObservers() {
      const log = dom.queryOne(doc, sel.messageLog) || dom.queryOne(doc, sel.chatMessagesAnchor);
      observe(log, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: [sel.messageRoleAttr, sel.messageIdAttr, 'data-muse-ext-created-at']
      }, 'messages');

      const composer = dom.queryOne(doc, sel.composerRoot) || dom.queryOne(doc, sel.composerChrome);
      observe(composer, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [sel.ariaBusyAttr, 'data-hatch-composer-stop-button', 'hidden', 'inert', 'aria-hidden']
      }, 'composer');

      const rows = dom.queryAll(doc, sel.threadRow);
      const container = rows.length > 0 ? (rows[0].parentElement || null) : null;
      observe(container, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['title', 'aria-current', 'data-active']
      }, 'rows');

      const head = doc.head;
      observe(head, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'rel'] }, 'head');
    }

    function isActiveState(data) {
      if (!data) return false;
      return data.stopActive > 0
        || (data.approvalsDom && data.approvalsDom.length > 0)
        || (data.backgroundPill && data.backgroundPill.busy)
        || (data.media && data.media.readyAll);
    }

    function ensurePolling(active) {
      if (active) {
        runtime.pollIdleTicks = 0;
        if (runtime.pollTimer === null) {
          runtime.pollTimer = setInterval(() => {
            if (!ensureActive()) return;
            const data = snapshot();
            const busy = isActiveState(data);
            if (!busy) {
              runtime.pollIdleTicks += 1;
              if (runtime.pollIdleTicks >= 3) {
                stopPolling();
              }
            } else {
              runtime.pollIdleTicks = 0;
            }
            sendSnapshot('poll', false);
            learnThreadNames();
            paintRows();
          }, cfg.driving.contentPollMs);
        }
        return;
      }
      runtime.pollIdleTicks += 1;
      if (runtime.pollIdleTicks >= 3) stopPolling();
    }

    function stopPolling() {
      if (runtime.pollTimer !== null) {
        clearInterval(runtime.pollTimer);
        runtime.pollTimer = null;
      }
    }

    function onMutation() {
      if (!ensureActive()) return;
      const data = snapshot();
      ensurePolling(isActiveState(data));
      sendSnapshot('mutation', false);
      learnThreadNames();
      paintRows();
      reconcileObservers();
    }

    function reconcileObservers() {
      const log = dom.queryOne(doc, sel.messageLog) || dom.queryOne(doc, sel.chatMessagesAnchor);
      if (runtime.observedScopes.messages !== log) setupObservers();
      if ((!runtime.states || Object.keys(runtime.states).length === 0)
        && (!runtime.sidebarRequestedAt || now() - runtime.sidebarRequestedAt > 5000)) {
        runtime.sidebarRequestedAt = now();
        send({ type: MSG.SIDEBAR_STATES_REQUEST, at: now() });
      }
    }

    function onPushWake() {
      if (!ensureActive()) return;
      if (runtime.wakeTimer) clearTimeout(runtime.wakeTimer);
      runtime.wakeTimer = setTimeout(() => {
        runtime.wakeTimer = null;
        send({ type: MSG.PUSH_WAKE, at: now(), conversationId: currentConversationId() });
        sendSnapshot('push', true);
      }, cfg.driving.pushWakeDebounceMs);
    }

    function onUserStopClick(event) {
      if (!ensureActive()) return;
      const target = event && event.target;
      if (!target || typeof target.closest !== 'function') return;
      let node = null;
      try {
        node = target.closest(sel.stopButton);
      } catch (err) {
        node = null;
      }
      if (!node) {
        const button = target.closest && target.closest('button, [role="button"]');
        const label = button ? (dom.attr(button, 'aria-label') || dom.textOf(button)) : '';
        if (!label || !/^(stop|停止|中止|キャンセル)$/i.test(String(label).trim())) return;
      }
      runtime.userStopSeq += 1;
      send({ type: MSG.USER_STOP, at: now(), seq: runtime.userStopSeq, conversationId: currentConversationId() });
      sendSnapshot('user-stop', true);
    }


    /* Prompt history (v1.2): per-conversation, in-memory only. Entry text
       never leaves this content script (no SW/storage/diagnostics). */

    function promptHistoryLimits() {
      const ph = (cfg && cfg.promptHistory) || {};
      return {
        maxEntries: typeof ph.maxEntries === 'number' && ph.maxEntries > 0 ? ph.maxEntries : 50,
        maxChars: typeof ph.maxChars === 'number' && ph.maxChars > 0 ? ph.maxChars : 1000000
      };
    }

    function resetPromptHistory(conversationId) {
      runtime.promptHistoryEntries = [];
      runtime.promptHistoryIds = {};
      runtime.promptHistoryConversationId = conversationId || null;
      runtime.promptNav = null;
      runtime.promptDraftStash = null;
      runtime.promptDraftInherited = false;
      runtime.promptInheritedNav = null;
      runtime.promptHistoryUserKeys = null;
      runtime.promptInserting = false;
      publishDraftHandoff();
    }

    function exitPromptNav() {
      runtime.promptNav = null;
      publishDraftHandoff();
    }

    function clearPromptDraftStash() {
      runtime.promptDraftStash = null;
      runtime.promptDraftInherited = false;
      publishDraftHandoff();
    }

    function cancelInheritedNav() {
      if (!runtime.promptInheritedNav) return;
      runtime.promptInheritedNav = null;
      if (runtime.promptDraftInherited) {
        runtime.promptDraftStash = null;
        runtime.promptDraftInherited = false;
      }
      publishDraftHandoff();
    }

    function exitPromptNavPreservingDraft(editable) {
      if (!runtime.promptNav) return;
      const draft = runtime.promptNav.draft;
      let current = null;
      const target = runtime.promptNav.editable || editable;
      if (target) {
        try { current = readEditableText(target); } catch (err) { current = null; }
      }
      if (typeof draft === 'string' && draft.length > 0 && draft !== current) {
        runtime.promptDraftStash = draft;
        runtime.promptDraftInherited = false;
      } else if (runtime.promptDraftInherited) {
        runtime.promptDraftStash = null;
        runtime.promptDraftInherited = false;
      }
      runtime.promptNav = null;
      runtime.promptInheritedNav = null;
      publishDraftHandoff();
    }

    function maybeReconstructNav(editable) {
      if (runtime.promptNav || !runtime.promptInheritedNav) return false;
      const entries = runtime.promptHistoryEntries;
      if (!entries || entries.length === 0) return false;
      const inherited = runtime.promptInheritedNav;
      let index = inherited.id ? entries.findIndex((entry) => entry.id === inherited.id) : -1;
      if (index < 0) {
        const fallback = typeof inherited.index === 'number' ? inherited.index : entries.length - 1;
        index = Math.max(0, Math.min(fallback, entries.length - 1));
      }
      runtime.promptNav = {
        index,
        id: entries[index].id,
        draft: inherited.draft,
        editable
      };
      runtime.promptInheritedNav = null;
      publishDraftHandoff();
      return true;
    }

    function setPromptHistoryEnabled(enabled) {
      const next = enabled === true;
      const was = runtime.promptHistoryEnabled === true;
      runtime.promptHistoryEnabled = next;
      if (!next) {
        if (runtime.promptNav) exitPromptNavPreservingDraft(runtime.promptNav.editable);
        if (runtime.promptInheritedNav) runtime.promptInheritedNav = null;
        if (runtime.promptDraftInherited) {
          runtime.promptDraftStash = null;
          runtime.promptDraftInherited = false;
        }
        publishDraftHandoff();
        runtime.promptHistoryEntries = [];
        runtime.promptHistoryIds = {};
        runtime.promptHistoryBaseline = true;
        runtime.promptHistoryUserKeys = null;
        try {
          const items = dom.collectMessages(doc, sel).items || [];
          items.forEach((item, index) => {
            if (item && item.role === 'user') {
              runtime.promptHistoryIds[String(item.id || ('idx-' + index))] = true;
            }
          });
          prunePromptHistoryIds();
        } catch (err) { /* ignore */ }
        return;
      }
      if (!was) {
        runtime.conversationId = currentConversationId() || runtime.conversationId;
        if (runtime.promptHistoryConversationId !== runtime.conversationId) {
          resetPromptHistory(runtime.conversationId);
        }
        try {
          const currentItems = dom.collectMessages(doc, sel).items || [];
          if (runtime.promptHistoryBaseline) {
            // Re-enable after a disable: everything already on screen counts
            // as the baseline, including prompts sent while it was off.
            currentItems.forEach((item, index) => {
              if (item && item.role === 'user') {
                runtime.promptHistoryIds[String(item.id || ('idx-' + index))] = true;
              }
            });
          }
          runtime.promptHistoryBaseline = false;
          syncPromptHistory(currentItems);
        } catch (err) { /* ignore */ }
      }
    }

    function prunePromptHistoryIds() {
      const ph = (cfg && cfg.promptHistory) || {};
      const maxIds = typeof ph.maxIds === 'number' && ph.maxIds > 0 ? ph.maxIds : 500;
      const keys = Object.keys(runtime.promptHistoryIds);
      if (keys.length <= maxIds) return;
      const entryIds = {};
      for (const entry of runtime.promptHistoryEntries) entryIds[entry.id] = true;
      let excess = keys.length - maxIds;
      for (const key of keys) {
        if (excess <= 0) break;
        if (entryIds[key]) continue;
        delete runtime.promptHistoryIds[key];
        excess -= 1;
      }
    }

    function cleanPromptHistoryText(text) {
      // User bubbles carry a speaker label such as "ユーザーメッセージ:" / "自分:" /
      // "You:" before the body. Drop exactly one leading label so recalls start
      // with the prompt.
      const label = '(?:ユーザーメッセージ|User message|自分|You|Me)';
      return String(text || '')
        .replace(new RegExp('^' + label + '\\s*[:：]\\s*', 'i'), '')
        .replace(new RegExp('^' + label + '\\s*\\n\\s*', 'i'), '')
        .trim();
    }

    function prunePromptHistory() {
      const limits = promptHistoryLimits();
      const entries = runtime.promptHistoryEntries;
      for (let i = entries.length - 1; i > 0; i -= 1) {
        if (entries[i].text === entries[i - 1].text) entries.splice(i, 1);
      }
      while (entries.length > limits.maxEntries) entries.shift();
      let total = 0;
      for (const entry of entries) total += entry.text.length;
      while (total > limits.maxChars && entries.length > 0) {
        total -= entries.shift().text.length;
      }
      prunePromptHistoryIds();
    }

    function syncPromptHistory(items) {
      if (!runtime.promptHistoryEnabled || !Array.isArray(items)) return;
      if (runtime.promptHistoryConversationId !== runtime.conversationId) {
        resetPromptHistory(runtime.conversationId);
      }
      const entries = runtime.promptHistoryEntries;
      const findEntry = (id) => entries.find((entry) => entry.id === id) || null;
      const currentUserKeys = [];
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (!item || item.role !== 'user') continue;
        currentUserKeys.push(String(item.id || ('idx-' + i)) + '|' + String(item.text || ''));
      }
      let sendDetected = false;
      const previousUserKeys = runtime.promptHistoryUserKeys;
      if (Array.isArray(previousUserKeys) && currentUserKeys.length > previousUserKeys.length) {
        sendDetected = true;
        for (let i = 0; i < previousUserKeys.length; i += 1) {
          if (currentUserKeys[i] !== previousUserKeys[i]) { sendDetected = false; break; }
        }
      }
      runtime.promptHistoryUserKeys = currentUserKeys;
      let added = false;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (!item || item.role !== 'user') continue;
        const id = String(item.id || ('idx-' + i));
        if (runtime.promptHistoryIds[id]) continue;
        runtime.promptHistoryIds[id] = true;
        const text = cleanPromptHistoryText(item.text);
        if (!text) continue;
        let insertAt = entries.length;
        let previous = null;
        for (let j = i - 1; j >= 0; j -= 1) {
          previous = findEntry(String(items[j].id || ('idx-' + j)));
          if (previous) break;
        }
        if (previous) {
          insertAt = entries.indexOf(previous) + 1;
        } else {
          for (let j = i + 1; j < items.length; j += 1) {
            const next = findEntry(String(items[j].id || ('idx-' + j)));
            if (next) { insertAt = entries.indexOf(next); break; }
          }
        }
        const before = entries[insertAt - 1] || null;
        const after = entries[insertAt] || null;
        if ((before && before.text === text) || (after && after.text === text)) continue;
        entries.splice(insertAt, 0, { id, text });
        added = true;
      }
      if (sendDetected) {
        clearPromptDraftStash();
        if (runtime.promptNav) {
          const navEditable = runtime.promptNav.editable;
          let navText = null;
          if (navEditable) {
            try { navText = readEditableText(navEditable); } catch (err) { navText = null; }
          }
          if (navText !== null && navText.length === 0) exitPromptNav();
        }
      }
      if (added) {
        prunePromptHistory();
        if (runtime.promptNav && runtime.promptNav.id) {
          const idx = entries.findIndex((entry) => entry.id === runtime.promptNav.id);
          if (idx >= 0) runtime.promptNav.index = idx;
        }
      }
    }

    function isDescendantOf(node, ancestor) {
      let current = node;
      while (current) {
        if (current === ancestor) return true;
        current = current.parentElement || null;
      }
      return false;
    }

    function isNodeConnected(el) {
      if (!el) return false;
      try {
        if (doc && typeof doc.contains === 'function') return doc.contains(el);
      } catch (err) { /* fall through */ }
      let current = el;
      let depth = 0;
      while (current && depth < 200) {
        if (current === doc || (doc && current === doc.documentElement)) return true;
        current = current.parentElement || null;
        depth += 1;
      }
      return false;
    }

    function noteUserOperation(editable) {
      runtime.listUserSeq += 1;
      if (editable && typeof editable === 'object') {
        runtime.listEditableUserSeq.set(editable, runtime.listUserSeq);
      }
    }

    function editableUserSeq(editable) {
      if (!editable || typeof editable !== 'object') return 0;
      const value = runtime.listEditableUserSeq.get(editable);
      return typeof value === 'number' ? value : 0;
    }

    function noteListSendAction() {
      runtime.listSendClickSeq += 1;
    }

    function isSendEnterKeyDown(event) {
      return !!(event && event.key === 'Enter' && !event.shiftKey
        && !event.ctrlKey && !event.metaKey && !event.altKey
        && !event.isComposing && event.keyCode !== 229);
    }

    function latestPendingListVerifyId(editable) {
      let latest = null;
      for (const id of runtime.listPendingVerifyIds) {
        if (typeof id !== 'number') continue;
        const target = runtime.listPendingVerifyEditables[id];
        if (editable && target !== editable) continue;
        if (latest === null || id > latest) latest = id;
      }
      return latest;
    }

    function syncListUserEditMirror() {
      const values = Array.from(runtime.listUserEdits.values());
      runtime.listUserEdit = values.length > 0 ? values[values.length - 1] : null;
    }

    function getListUserEdit(attemptId) {
      if (typeof attemptId !== 'number') return null;
      return runtime.listUserEdits.get(attemptId) || null;
    }

    function setListUserEdit(attemptId, edit) {
      if (typeof attemptId !== 'number') return;
      if (edit) runtime.listUserEdits.set(attemptId, edit);
      else runtime.listUserEdits.delete(attemptId);
      syncListUserEditMirror();
    }

    function pruneListUserEdits() {
      for (const id of Array.from(runtime.listUserEdits.keys())) {
        if (runtime.listPendingVerifyIds.indexOf(id) === -1) runtime.listUserEdits.delete(id);
      }
      syncListUserEditMirror();
    }

    function clearListUserEditsForEditable(editable) {
      for (const [id, edit] of Array.from(runtime.listUserEdits.entries())) {
        if (edit && edit.editable === editable) runtime.listUserEdits.delete(id);
      }
      syncListUserEditMirror();
    }

    function captureListUserEdit(editable) {
      const attemptId = latestPendingListVerifyId(editable);
      if (attemptId === null) return;
      try {
        const text = readEditableText(editable);
        let caret = text.length;
        const tag = editable.tagName || '';
        if (tag === 'TEXTAREA' || tag === 'INPUT') {
          if (typeof editable.selectionStart === 'number') caret = editable.selectionStart;
        } else {
          const info = getEditableCaret(editable);
          if (info && typeof info.caret === 'number') caret = info.caret;
        }
        setListUserEdit(attemptId, {
          attemptId,
          editable,
          seq: runtime.listUserSeq,
          text,
          caret
        });
      } catch (err) {
        setListUserEdit(attemptId, null);
      }
    }

    function isSendButton(button) {
      if (!button) return false;
      try {
        const type = String(dom.attr(button, 'type') || '').toLowerCase();
        if (type === 'submit') return true;
        const label = [
          dom.attr(button, 'aria-label'),
          dom.attr(button, 'title'),
          dom.attr(button, 'data-testid'),
          dom.attr(button, 'name'),
          dom.textOf(button)
        ].filter(Boolean).join(' ');
        if (!label) return false;
        if (/(stop|停止|attach|添付|file|ファイル|model|モデル|mic|マイク|voice|音声|record|録音|image|画像|upload|アップロード)/i.test(label)) {
          return false;
        }
        return /(^|[^a-z])(send|submit|送信)([^a-z]|$)/i.test(label);
      } catch (err) {
        return false;
      }
    }

    function runWithPromptInserting(fn) {
      const previous = runtime.promptInserting;
      const previousList = runtime.listSelfInserting;
      runtime.promptInserting = true;
      runtime.listSelfInserting = true;
      try { return fn(); } finally {
        runtime.promptInserting = previous;
        runtime.listSelfInserting = previousList;
      }
    }

    function userMessageSnapshot(items) {
      const messages = [];
      if (!Array.isArray(items)) return messages;
      for (const item of items) {
        if (!item || item.role !== 'user') continue;
        const text = String(item.text || '');
        const id = String(item.id || '');
        messages.push({
          id,
          text,
          key: id + '|' + text.length + '|' + dom.hashString(text)
        });
      }
      return messages;
    }

    function currentUserMessages() {
      try {
        return userMessageSnapshot(dom.collectMessages(doc, sel).items || []);
      } catch (err) {
        return [];
      }
    }

    function baselineFromUserMessages(messages) {
      return {
        ids: messages.map((item) => item.id),
        keys: messages.map((item) => item.key)
      };
    }

    function messageMatchesDraftText(text, state) {
      const cleaned = cleanPromptHistoryText(text);
      const msgNorm = normalizeForComparison(cleaned);
      if (!msgNorm) return false;
      const drafts = [state.draftText, state.expectedWithNewline, state.expectedFinal]
        .map((value) => normalizeForComparison(value))
        .filter((value) => value.length > 0);
      for (const draft of drafts) {
        if (msgNorm === draft || msgNorm.indexOf(draft) === 0) return true;
        if (draft.indexOf(msgNorm) === 0 && msgNorm.length >= 1) return true;
      }
      return false;
    }

    function detectUserSend(state) {
      const current = currentUserMessages();
      const baseline = state.baselineUserMessages || { ids: [], keys: [] };
      if (current.length === 0) return false;
      if (baseline.ids.length === 0 && baseline.keys.length === 0) {
        return current.some((message) => messageMatchesDraftText(message.text, state));
      }
      const idSet = {};
      for (const id of baseline.ids) idSet[id] = true;
      const keySet = {};
      for (const key of baseline.keys) keySet[key] = true;
      for (const message of current) {
        if (!idSet[message.id]) return true;
        if (!keySet[message.key]) return true;
      }
      return false;
    }

    function isEditingKeydown(event) {
      if (!event || typeof event.key !== 'string') return false;
      if (event.isComposing || event.keyCode === 229) return false;
      const key = event.key;
      const mod = !!(event.ctrlKey || event.metaKey);
      if (key === 'Backspace' || key === 'Delete') return true;
      if (mod && /^[zZxXvVyYkKuUwW]$/.test(key)) return true;
      if (key === 'Enter' && !event.shiftKey) return true;
      if (key.length === 1 && event.ctrlKey && event.altKey && !event.metaKey) return true;
      if (key.length === 1 && !mod && !event.altKey) return true;
      return false;
    }

    function composerRootOf(el) {
      let current = el;
      while (current && current.nodeType === 1) {
        try {
          if (current.matches && (current.matches(sel.composerRoot) || current.matches(sel.composerChrome))) return current;
        } catch (err) { /* fall through */ }
        current = current.parentElement || null;
      }
      return null;
    }

    function isEditableElement(el) {
      if (!el || el.nodeType !== 1) return false;
      const tag = el.tagName || '';
      if (tag === 'TEXTAREA') return true;
      if (tag === 'INPUT') {
        const type = String(dom.attr(el, 'type') || 'text').toLowerCase();
        return type === 'text' || type === 'search';
      }
      if (el.isContentEditable === true) return true;
      const editable = dom.attr(el, 'contenteditable');
      if (editable === 'true' || editable === '') return true;
      return dom.attr(el, 'role') === 'textbox';
    }

    function findComposerEditable(target) {
      let el = target;
      if (el && el.nodeType === 3) el = el.parentElement;
      if (!el || el.nodeType !== 1) return null;
      let candidate = null;
      if (isEditableElement(el)) {
        candidate = el;
      } else if (typeof el.closest === 'function') {
        try { candidate = el.closest(sel.composerEditable); } catch (err) { candidate = null; }
      }
      if (!candidate) {
        let current = el;
        while (current && current.nodeType === 1) {
          if (isEditableElement(current)) { candidate = current; break; }
          current = current.parentElement || null;
        }
      }
      if (!candidate) return null;
      const root = composerRootOf(candidate);
      if (!root || !isDescendantOf(candidate, root)) return null;
      return { editable: candidate, root };
    }

    function readEditableText(el) {
      if (!el) return '';
      const tag = el.tagName || '';
      if (tag === 'TEXTAREA' || tag === 'INPUT') {
        return String(el.value == null ? '' : el.value).replace(/\r\n?/g, '\n');
      }
      const raw = typeof el.innerText === 'string' ? el.innerText
        : (typeof el.textContent === 'string' ? el.textContent : '');
      return String(raw).replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
    }

    const ZERO_WIDTH_RE = /[\u200b\u200c\u200d\u2060\ufeff]/g;

    function isEmptyReadback(text) {
      return String(text || '').replace(ZERO_WIDTH_RE, '').trim().length === 0;
    }

    function normalizeEditableText(text) {
      return String(text || '')
        .replace(/\r\n?/g, '\n')
        .replace(/\u00a0/g, ' ')
        .replace(ZERO_WIDTH_RE, '')
        .replace(/\n+$/g, '');
    }

    function normalizeForComparison(text) {
      return String(text || '')
        .replace(/\r\n?/g, '\n')
        .replace(/\u00a0/g, ' ')
        .replace(ZERO_WIDTH_RE, '')
        .split('\n')
        .map((line) => line.replace(/[ \t\u3000]+$/g, ''))
        .join('\n')
        .replace(/\n{2,}/g, '\n')
        .replace(/\n+$/g, '');
    }

    function normalizeLineState(text) {
      return String(text || '')
        .replace(/\r\n?/g, '\n')
        .replace(/\u00a0/g, ' ')
        .replace(ZERO_WIDTH_RE, '')
        .split('\n')
        .map((line) => line.replace(/[ \t\u3000]+$/g, ''))
        .join('\n');
    }

    function hasComposerAttachments(root) {
      if (!root) return false;
      if (dom.queryAll(root, sel.composerAttachment).length > 0) return true;
      return dom.queryAll(root, 'input[type="file"]')
        .some((el) => el.files && el.files.length > 0);
    }

    function selectAllEditable(el) {
      try { if (typeof el.focus === 'function') el.focus(); } catch (err) { /* ignore */ }
      const tag = el.tagName || '';
      if (tag === 'TEXTAREA' || tag === 'INPUT') {
        const len = String(el.value == null ? '' : el.value).length;
        try {
          if (typeof el.setSelectionRange === 'function') el.setSelectionRange(0, len);
          else { el.selectionStart = 0; el.selectionEnd = len; }
        } catch (err) { /* ignore */ }
        return;
      }
      try {
        const selection = win && typeof win.getSelection === 'function' ? win.getSelection() : null;
        const range = doc && typeof doc.createRange === 'function' ? doc.createRange() : null;
        if (selection && range) {
          range.selectNodeContents(el);
          if (typeof selection.removeAllRanges === 'function') selection.removeAllRanges();
          if (typeof selection.addRange === 'function') selection.addRange(range);
        }
      } catch (err) { /* ignore */ }
    }

    function dispatchPromptInput(el, text) {
      try {
        let evt = null;
        if (win && typeof win.InputEvent === 'function') {
          evt = new win.InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: text });
        } else if (doc && typeof doc.createEvent === 'function') {
          evt = doc.createEvent('Event');
          if (evt && typeof evt.initEvent === 'function') evt.initEvent('input', true, false);
        }
        if (evt && typeof el.dispatchEvent === 'function') el.dispatchEvent(evt);
      } catch (err) { /* ignore */ }
    }

    function placeCaretAtEnd(el, text) {
      const tag = el.tagName || '';
      try {
        if (tag === 'TEXTAREA' || tag === 'INPUT') {
          const len = String(el.value == null ? text.length : el.value).length;
          el.selectionStart = len;
          el.selectionEnd = len;
          return;
        }
        const selection = win && typeof win.getSelection === 'function' ? win.getSelection() : null;
        const range = doc && typeof doc.createRange === 'function' ? doc.createRange() : null;
        if (selection && range) {
          range.selectNodeContents(el);
          range.collapse(false);
          if (typeof selection.removeAllRanges === 'function') selection.removeAllRanges();
          if (typeof selection.addRange === 'function') selection.addRange(range);
        } else if (typeof el.selectionStart === 'number') {
          el.selectionStart = text.length;
          el.selectionEnd = text.length;
        }
      } catch (err) { /* ignore */ }
    }

    function editableWriteMatches(el, text) {
      const tag = (el && el.tagName) || '';
      if (tag === 'TEXTAREA' || tag === 'INPUT') {
        return normalizeEditableText(readEditableText(el)) === normalizeEditableText(text);
      }
      return normalizeForComparison(readEditableText(el)) === normalizeForComparison(text);
    }

    function rawSetEditableText(el, text) {
      selectAllEditable(el);
      const tag = el.tagName || '';
      if (doc && typeof doc.execCommand === 'function') {
        let execResult = false;
        try { execResult = !!doc.execCommand('insertText', false, text); } catch (err) { execResult = false; }
        const ok = execResult && editableWriteMatches(el, text);
        return { ok, execResult };
      }
      // Only reached where execCommand does not exist (test doubles).
      if (tag === 'TEXTAREA' || tag === 'INPUT') el.value = text;
      else el.textContent = text;
      dispatchPromptInput(el, text);
      return {
        ok: editableWriteMatches(el, text),
        execResult: null
      };
    }

    function captureEditableScroll(el) {
      try {
        const states = [];
        const seen = [];
        const add = (node) => {
          try {
            if (!node || node.nodeType !== 1 || seen.indexOf(node) !== -1) return;
            seen.push(node);
            const hasTop = typeof node.scrollTop === 'number';
            const hasLeft = typeof node.scrollLeft === 'number';
            if (!hasTop && !hasLeft) return;
            const top = hasTop ? node.scrollTop : 0;
            const left = hasLeft ? node.scrollLeft : 0;
            const clientHeight = typeof node.clientHeight === 'number' ? node.clientHeight : null;
            const scrollHeight = typeof node.scrollHeight === 'number' ? node.scrollHeight : null;
            const atBottom = !!(clientHeight !== null && scrollHeight !== null
              && scrollHeight > clientHeight && top + clientHeight >= scrollHeight - 2);
            states.push({ node, scrollTop: top, scrollLeft: left, clientHeight, scrollHeight, atBottom });
          } catch (err) { /* ignore */ }
        };
        add(el);
        let parent = el && el.parentElement;
        while (parent) {
          add(parent);
          if (parent === doc.body || parent === doc.documentElement) break;
          parent = parent.parentElement;
        }
        if (doc && doc.scrollingElement) add(doc.scrollingElement);
        return states;
      } catch (err) {
        return [];
      }
    }

    function measureTextareaCaretLine(el) {
      try {
        const style = computedStyleOf(el);
        if (!style) return null;
        const lineHeight = lineHeightOf(el, style);
        if (lineHeight === null) return null;
        const body = doc && (doc.body || doc.documentElement);
        if (!body || !doc || typeof doc.createElement !== 'function') return null;
        let mirror = null;
        let marker = null;
        try {
          mirror = doc.createElement('div');
          if (!mirror || !copyMirrorStyle(mirror, style, el)) return null;
          if (typeof mirror.setAttribute === 'function') mirror.setAttribute('aria-hidden', 'true');
          const text = readEditableText(el);
          const len = text.length;
          let caret = typeof el.selectionStart === 'number' ? el.selectionStart : len;
          caret = Math.max(0, Math.min(caret, len));
          mirror.textContent = text.slice(0, caret);
          marker = doc.createElement('span');
          if (!marker) return null;
          marker.textContent = '\u200b';
          if (typeof mirror.appendChild === 'function') mirror.appendChild(marker);
          if (typeof body.appendChild === 'function') body.appendChild(mirror);
          let cursorTop = null;
          if (typeof mirror.getBoundingClientRect === 'function'
            && typeof marker.getBoundingClientRect === 'function') {
            const mirrorRect = mirror.getBoundingClientRect();
            const markerRect = marker.getBoundingClientRect();
            if (mirrorRect && markerRect
              && typeof mirrorRect.top === 'number' && isFinite(mirrorRect.top)
              && typeof markerRect.top === 'number' && isFinite(markerRect.top)
              && (typeof markerRect.height !== 'number' || markerRect.height > 0)
              && markerRect.top >= mirrorRect.top - 1
              && markerRect.top <= mirrorRect.top + (mirrorRect.height || 0) + 1) {
              cursorTop = markerRect.top - mirrorRect.top;
            }
          }
          if (cursorTop === null && typeof mirror.getBoundingClientRect === 'function') {
            const mirrorRect = mirror.getBoundingClientRect();
            if (mirrorRect && typeof mirrorRect.top === 'number' && isFinite(mirrorRect.top)
              && typeof mirrorRect.height === 'number' && isFinite(mirrorRect.height)
              && mirrorRect.height > 0) {
              const padTop = parseFloat(style.paddingTop) || 0;
              const padBottom = parseFloat(style.paddingBottom) || 0;
              const borderTop = parseFloat(style.borderTopWidth) || 0;
              const borderBottom = parseFloat(style.borderBottomWidth) || 0;
              const contentHeight = Math.max(0, mirrorRect.height - padTop - padBottom
                - borderTop - borderBottom);
              const lines = Math.max(1, Math.round(contentHeight / lineHeight));
              cursorTop = borderTop + padTop + (lines - 1) * lineHeight;
            }
          }
          if (cursorTop === null) return null;
          const borderTop = parseFloat(style.borderTopWidth) || 0;
          return { lineTop: Math.max(0, cursorTop - borderTop), lineHeight };
        } catch (err) {
          return null;
        } finally {
          try {
            if (mirror) {
              if (mirror.parentElement && typeof mirror.parentElement.removeChild === 'function') {
                mirror.parentElement.removeChild(mirror);
              } else if (body && typeof body.removeChild === 'function') {
                body.removeChild(mirror);
              }
            }
          } catch (err) { /* ignore */ }
        }
      } catch (err) {
        return null;
      }
    }

    function isPageScrollNode(node) {
      return !!(node && (node === doc.scrollingElement || node === doc.documentElement || node === doc.body));
    }

    function visibleRangeForScrollNode(node) {
      try {
        const clientHeight = typeof node.clientHeight === 'number' && isFinite(node.clientHeight)
          ? node.clientHeight : 0;
        const scrollHeight = typeof node.scrollHeight === 'number' && isFinite(node.scrollHeight)
          ? node.scrollHeight : 0;
        if (clientHeight <= 0 || scrollHeight <= clientHeight) return null;
        if (isPageScrollNode(node)) {
          return { visibleTop: 0, visibleBottom: clientHeight, clientHeight, scrollHeight };
        }
        if (typeof node.getBoundingClientRect !== 'function') return null;
        const box = node.getBoundingClientRect();
        if (!box || typeof box.top !== 'number' || !isFinite(box.top)) return null;
        return {
          visibleTop: box.top,
          visibleBottom: box.top + clientHeight,
          clientHeight,
          scrollHeight
        };
      } catch (err) {
        return null;
      }
    }

    function adjustScrollForCaretRect(node, caretRect) {
      try {
        if (!node || !caretRect) return false;
        const range = visibleRangeForScrollNode(node);
        if (!range) return false;
        const current = typeof node.scrollTop === 'number' && isFinite(node.scrollTop) ? node.scrollTop : 0;
        let next = current;
        if (caretRect.bottom > range.visibleBottom + 1) {
          next = current + (caretRect.bottom - range.visibleBottom) + 4;
        } else if (caretRect.top < range.visibleTop - 1) {
          next = current - (range.visibleTop - caretRect.top) - 4;
        } else {
          return false;
        }
        const max = Math.max(0, range.scrollHeight - range.clientHeight);
        const clamped = Math.max(0, Math.min(max, next));
        if (clamped === current) return false;
        node.scrollTop = clamped;
        return true;
      } catch (err) {
        return false;
      }
    }

    function readContentEditableCaretRect(el) {
      try {
        const selection = win && typeof win.getSelection === 'function' ? win.getSelection() : null;
        if (!selection || !selection.rangeCount) return null;
        const range = selection.getRangeAt(0);
        if (!range) return null;
        const startContainer = range.startContainer;
        if (startContainer && startContainer !== el && !isDescendantOf(startContainer, el)) return null;
        let rect = null;
        if (typeof range.getClientRects === 'function') {
          const rects = range.getClientRects();
          if (rects && rects.length > 0) {
            for (let i = 0; i < rects.length; i += 1) {
              const candidate = rects[i];
              if (!candidate) continue;
              const top = typeof candidate.top === 'number' ? candidate.top : NaN;
              const bottom = typeof candidate.bottom === 'number'
                ? candidate.bottom : top + (typeof candidate.height === 'number' ? candidate.height : 0);
              if (isFinite(top) && isFinite(bottom) && bottom - top > 0.5) {
                rect = { top, bottom, height: bottom - top };
                break;
              }
            }
          }
        }
        if (!rect && typeof range.getBoundingClientRect === 'function') {
          const raw = range.getBoundingClientRect();
          if (raw) {
            const top = typeof raw.top === 'number' ? raw.top : NaN;
            const bottom = typeof raw.bottom === 'number'
              ? raw.bottom : top + (typeof raw.height === 'number' ? raw.height : 0);
            if (isFinite(top) && isFinite(bottom) && bottom - top > 0.5) {
              rect = { top, bottom, height: bottom - top };
            }
          }
        }
        return rect;
      } catch (err) {
        return null;
      }
    }

    function textareaCaretViewportRect(el, measured) {
      try {
        if (!el || !measured || typeof el.getBoundingClientRect !== 'function') return null;
        const box = el.getBoundingClientRect();
        if (!box || typeof box.top !== 'number' || !isFinite(box.top)) return null;
        const scrollTop = typeof el.scrollTop === 'number' && isFinite(el.scrollTop) ? el.scrollTop : 0;
        const top = box.top + measured.lineTop - scrollTop;
        return { top, bottom: top + measured.lineHeight, height: measured.lineHeight };
      } catch (err) {
        return null;
      }
    }

    function restoreEditableScroll(el, states, followCaret) {
      try {
        if (!Array.isArray(states) || states.length === 0) return;
        for (const state of states) {
          try {
            if (typeof state.node.scrollTop === 'number') state.node.scrollTop = state.scrollTop;
            if (typeof state.node.scrollLeft === 'number') state.node.scrollLeft = state.scrollLeft;
          } catch (err) { /* ignore */ }
        }
        if (!followCaret) return;
        const tag = (el && el.tagName) || '';
        if (tag === 'TEXTAREA' || tag === 'INPUT') {
          const own = states.find((state) => state.node === el);
          const measured = measureTextareaCaretLine(el);
          if (measured) {
            const clientHeight = typeof el.clientHeight === 'number'
              ? el.clientHeight : (own ? own.clientHeight : null);
            const scrollHeight = typeof el.scrollHeight === 'number'
              ? el.scrollHeight : (own ? own.scrollHeight : null);
            if (clientHeight !== null && scrollHeight !== null && clientHeight > 0
              && scrollHeight > clientHeight) {
              const current = typeof el.scrollTop === 'number' ? el.scrollTop : 0;
              const caretTop = measured.lineTop;
              const caretBottom = caretTop + measured.lineHeight;
              let next = current;
              if (caretBottom > current + clientHeight - 1) next = caretBottom - clientHeight;
              else if (caretTop < current - 1) next = caretTop;
              if (next !== current) {
                const max = Math.max(0, scrollHeight - clientHeight);
                try { el.scrollTop = Math.max(0, Math.min(max, next)); } catch (err) { /* ignore */ }
              }
            }
            for (const state of states) {
              if (!state || state.node === el) continue;
              const rect = textareaCaretViewportRect(el, measured);
              if (!rect) break;
              adjustScrollForCaretRect(state.node, rect);
            }
            return;
          }
          const clientHeight = typeof el.clientHeight === 'number'
            ? el.clientHeight : (own ? own.clientHeight : null);
          const scrollHeight = typeof el.scrollHeight === 'number'
            ? el.scrollHeight : (own ? own.scrollHeight : null);
          if (clientHeight !== null && scrollHeight !== null && clientHeight > 0
            && scrollHeight > clientHeight && own && own.atBottom) {
            const len = String(el.value == null ? '' : el.value).length;
            const caret = typeof el.selectionStart === 'number' ? el.selectionStart : len;
            if (caret >= len - 1) {
              try { el.scrollTop = Math.max(0, scrollHeight - clientHeight); } catch (err) { /* ignore */ }
            }
          }
          return;
        }
        for (const state of states) {
          if (!state) continue;
          const rect = readContentEditableCaretRect(el);
          if (!rect) return;
          adjustScrollForCaretRect(state.node, rect);
        }
      } catch (err) { /* ignore */ }
    }

    function setEditableTextDetailed(el, text) {
      const previous = readEditableText(el);
      const previousInserting = runtime.promptInserting;
      const scrollStates = captureEditableScroll(el);
      let ok = false;
      let readbackEmpty = false;
      let readbackLength = null;
      let readbackCaret = null;
      let execResult = null;
      runtime.promptInserting = true;
      try {
        const written = rawSetEditableText(el, text);
        ok = written.ok;
        execResult = written.execResult;
        const readback = readEditableText(el);
        readbackEmpty = isEmptyReadback(readback);
        readbackLength = readback.length;
        readbackCaret = currentCaretOffset(el);
        if (ok) placeCaretAtEnd(el, text);
      } catch (err) {
        ok = false;
      } finally {
        runtime.promptInserting = previousInserting;
      }
      if (!ok) {
        const restoreInserting = runtime.promptInserting;
        runtime.promptInserting = true;
        try { rawSetEditableText(el, previous); } catch (err) { /* ignore */ }
        finally { runtime.promptInserting = restoreInserting; }
      }
      restoreEditableScroll(el, scrollStates, ok);
      return { ok, readbackEmpty, readbackLength, readbackCaret, execResult };
    }

    function setEditableText(el, text) {
      return setEditableTextDetailed(el, text).ok;
    }

    function textBeforeCaret(el, range) {
      let out = '';
      let done = false;
      const blockTags = ['DIV', 'P', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE'];
      const visit = (node) => {
        if (done || !node) return;
        if (node.nodeType === 3) {
          if (node === range.startContainer) {
            out += String(node.nodeValue || '').replace(/\u00a0/g, ' ').slice(0, range.startOffset || 0);
            done = true;
          } else {
            out += String(node.nodeValue || '').replace(/\u00a0/g, ' ');
          }
          return;
        }
        if (node.nodeType !== 1) return;
        if ((node.tagName || '') === 'BR') {
          out += '\n';
          if (node === range.startContainer) done = true;
          return;
        }
        const isBlock = blockTags.indexOf(node.tagName || '') !== -1;
        if (node !== el && isBlock && out && out.charAt(out.length - 1) !== '\n') out += '\n';
        const children = node.childNodes || node.children || [];
        if (node === range.startContainer) {
          const upto = typeof range.startOffset === 'number' ? range.startOffset : children.length;
          for (let i = 0; i < upto && i < children.length; i += 1) visit(children[i]);
          done = true;
          return;
        }
        for (let i = 0; i < children.length; i += 1) visit(children[i]);
        if (node !== el && isBlock && !done) out += '\n';
      };
      visit(el);
      return out;
    }

    function rangeRectInfo(range, options) {
      if (!range) return null;
      const opts = options || {};
      try {
        if (typeof range.getClientRects === 'function') {
          const rects = range.getClientRects();
          if (rects && rects.length > 0) {
            const candidates = [];
            for (let i = 0; i < rects.length; i += 1) {
              const rect = rects[i];
              if (!rect) continue;
              const top = typeof rect.top === 'number' ? rect.top : NaN;
              const height = typeof rect.height === 'number' ? rect.height : null;
              if (!isFinite(top)) continue;
              if (height !== null && height <= 0) continue;
              candidates.push({ top, height, index: i });
            }
            if (candidates.length === 0) return null;
            let chosen = candidates[0];
            let wrapBoundary = false;
            if (opts.wrapBoundarySafe && candidates.length > 1) {
              const threshold = typeof opts.wrapBoundaryThreshold === 'number'
                && isFinite(opts.wrapBoundaryThreshold) && opts.wrapBoundaryThreshold > 0
                ? opts.wrapBoundaryThreshold : null;
              if (threshold !== null) {
                let minTop = candidates[0].top;
                let maxTop = candidates[0].top;
                let maxCandidate = candidates[0];
                for (const candidate of candidates) {
                  if (candidate.top < minTop) minTop = candidate.top;
                  if (candidate.top > maxTop) {
                    maxTop = candidate.top;
                    maxCandidate = candidate;
                  }
                }
                if (maxTop - minTop >= threshold) {
                  wrapBoundary = true;
                  chosen = maxCandidate;
                }
              }
            }
            return {
              top: chosen.top,
              height: chosen.height,
              source: 'client-rects',
              index: chosen.index,
              wrapBoundary
            };
          }
        }
        if (typeof range.getBoundingClientRect === 'function') {
          const rect = range.getBoundingClientRect();
          if (!rect) return null;
          const top = typeof rect.top === 'number' ? rect.top : NaN;
          const height = typeof rect.height === 'number' ? rect.height : null;
          if (!isFinite(top)) return null;
          if (typeof rect.height === 'number' && rect.height <= 0) return null;
          return { top, height, source: 'bounding-rect', index: null, wrapBoundary: false };
        }
      } catch (err) {
        return null;
      }
      return null;
    }

    function rectTopOfRange(range) {
      const info = rangeRectInfo(range);
      return info ? info.top : null;
    }

    function computedStyleOf(el) {
      try {
        if (win && typeof win.getComputedStyle === 'function') return win.getComputedStyle(el);
        if (doc && doc.defaultView && typeof doc.defaultView.getComputedStyle === 'function') {
          return doc.defaultView.getComputedStyle(el);
        }
      } catch (err) { /* ignore */ }
      return null;
    }

    function lineHeightOf(el, style) {
      if (!style) return null;
      const raw = style.lineHeight;
      let value = NaN;
      if (typeof raw === 'string' && raw.trim() !== '' && raw.trim() !== 'normal') {
        value = parseFloat(raw);
      } else if (raw === 'normal' || raw === undefined || raw === null || raw === '') {
        const fontSize = parseFloat(style.fontSize);
        if (isFinite(fontSize) && fontSize > 0) value = fontSize * 1.2;
      }
      if (!isFinite(value) || value <= 0) return null;
      return value;
    }

    function caretRectInfo(el) {
      try {
        const selection = win && typeof win.getSelection === 'function' ? win.getSelection() : null;
        if (!selection || selection.rangeCount <= 0) return { info: null, reason: 'no-caret-range' };
        const range = selection.getRangeAt(0);
        if (!range) return { info: null, reason: 'no-caret-range' };
        if (range.startContainer && range.startContainer !== el && !isDescendantOf(range.startContainer, el)) {
          return { info: null, reason: 'range-outside' };
        }
        const lineHeight = lineHeightOf(el, computedStyleOf(el));
        const info = rangeRectInfo(range, {
          wrapBoundarySafe: true,
          wrapBoundaryThreshold: lineHeight !== null ? lineHeight * 0.5 : null
        });
        if (!info) return { info: null, reason: 'no-caret-rect' };
        return { info, reason: null };
      } catch (err) {
        return { info: null, reason: 'caret-error' };
      }
    }

    function firstLineTopInfo(el, style) {
      try {
        if (doc && typeof doc.createRange === 'function') {
          const startRange = doc.createRange();
          if (startRange) {
            if (typeof startRange.selectNodeContents === 'function') startRange.selectNodeContents(el);
            else if (typeof startRange.setStart === 'function') startRange.setStart(el, 0);
            if (typeof startRange.collapse === 'function') startRange.collapse(true);
            const info = rangeRectInfo(startRange);
            if (info) return { top: info.top, source: 'start-range', height: info.height, index: info.index };
          }
        }
      } catch (err) { /* try fallback */ }
      try {
        if (typeof el.scrollTop === 'number' && el.scrollTop > 0) {
          return { top: null, source: 'box-fallback', reason: 'scrolled-fallback' };
        }
        if (typeof el.getBoundingClientRect !== 'function') {
          return { top: null, source: 'box-fallback', reason: 'no-box' };
        }
        const box = el.getBoundingClientRect();
        if (!box || typeof box.top !== 'number' || !isFinite(box.top)) {
          return { top: null, source: 'box-fallback', reason: 'no-box' };
        }
        if (!style) return { top: null, source: 'box-fallback', reason: 'no-style' };
        const paddingTop = parseFloat(style.paddingTop);
        if (!isFinite(paddingTop)) return { top: null, source: 'box-fallback', reason: 'bad-padding' };
        const borderTop = parseFloat(style.borderTopWidth);
        const border = isFinite(borderTop) ? borderTop : 0;
        return { top: box.top + paddingTop + border, source: 'box-padding', height: null, index: null };
      } catch (err) {
        return { top: null, source: 'box-fallback', reason: 'box-error' };
      }
    }

    function finiteOrNull(value) {
      return typeof value === 'number' && isFinite(value) ? value : null;
    }

    function recordDisplayLineCheck(entry) {
      const clean = {
        at: now(),
        elementType: entry && entry.elementType ? entry.elementType : null,
        cursorTop: finiteOrNull(entry && entry.cursorTop),
        firstTop: finiteOrNull(entry && entry.firstTop),
        lineHeight: finiteOrNull(entry && entry.lineHeight),
        diff: finiteOrNull(entry && entry.diff),
        result: entry && entry.result ? entry.result : 'unknown',
        reason: entry && entry.reason ? entry.reason : null,
        rectSource: entry && entry.rectSource ? entry.rectSource : null,
        rectIndex: typeof (entry && entry.rectIndex) === 'number' ? entry.rectIndex : null,
        cursorRectHeight: finiteOrNull(entry && entry.cursorRectHeight),
        coordinateSpace: entry && entry.coordinateSpace ? entry.coordinateSpace : null,
        mirrorWidth: finiteOrNull(entry && entry.mirrorWidth),
        scrollbarVisible: typeof (entry && entry.scrollbarVisible) === 'boolean' ? entry.scrollbarVisible : null,
        hasTransform: typeof (entry && entry.hasTransform) === 'boolean' ? entry.hasTransform : null
      };
      runtime.displayLineDiagnostic = clean;
      return clean;
    }

    function evaluateContenteditableDisplayLine(el) {
      const style = computedStyleOf(el);
      const caret = caretRectInfo(el);
      const lineHeight = lineHeightOf(el, style);
      const first = firstLineTopInfo(el, style);
      let boxTop = null;
      try {
        if (typeof el.getBoundingClientRect === 'function') {
          const box = el.getBoundingClientRect();
          if (box && typeof box.top === 'number' && isFinite(box.top)) boxTop = box.top;
        }
      } catch (err) { boxTop = null; }
      const cursorAbs = caret.info ? caret.info.top : null;
      const firstAbs = first.top;
      const cursorTop = cursorAbs !== null && boxTop !== null ? cursorAbs - boxTop : cursorAbs;
      const firstTop = firstAbs !== null && boxTop !== null ? firstAbs - boxTop : firstAbs;
      const hasTransform = !!(style && style.transform && style.transform !== 'none');
      const diagBase = {
        elementType: 'contenteditable',
        cursorTop,
        rectSource: caret.info ? caret.info.source : null,
        rectIndex: caret.info ? caret.info.index : null,
        cursorRectHeight: caret.info ? caret.info.height : null,
        firstTop,
        lineHeight,
        coordinateSpace: boxTop !== null ? 'element-relative' : null,
        mirrorWidth: null,
        scrollbarVisible: null,
        hasTransform
      };
      if (!style) {
        return {
          first: false,
          diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
            result: 'unknown', reason: 'no-style'
          }))
        };
      }
      if (!caret.info) {
        return {
          first: false,
          diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
            result: 'unknown', reason: caret.reason || 'no-caret-rect'
          }))
        };
      }
      if (first.top === null) {
        return {
          first: false,
          diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
            result: 'unknown', reason: first.reason || 'no-first-top'
          }))
        };
      }
      if (lineHeight === null) {
        return {
          first: false,
          diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
            result: 'unknown', reason: 'bad-line-height'
          }))
        };
      }
      const diff = cursorTop !== null && firstTop !== null ? cursorTop - firstTop : (caret.info.top - first.top);
      if (!isFinite(diff)) {
        return {
          first: false,
          diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
            diff: null, result: 'unknown', reason: 'bad-diff'
          }))
        };
      }
      if (caret.info.wrapBoundary) {
        return {
          first: false,
          diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
            diff, result: 'not-first-line', reason: 'wrap-boundary'
          }))
        };
      }
      if (diff < -lineHeight * 0.5) {
        return {
          first: false,
          diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
            diff, result: 'unknown', reason: 'negative-diff'
          }))
        };
      }
      const isFirst = diff < lineHeight * 0.5;
      return {
        first: isFirst,
        diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
          diff,
          result: isFirst ? 'first-line' : 'not-first-line',
          reason: null
        }))
      };
    }

    function copyMirrorStyle(mirror, style, el) {
      if (!mirror || !mirror.style || !style) return false;
      const target = mirror.style;
      const props = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'fontStretch',
        'fontVariationSettings', 'fontFeatureSettings', 'lineHeight', 'letterSpacing', 'wordSpacing',
        'textTransform', 'textIndent', 'textAlign', 'direction', 'unicodeBidi', 'hyphens', 'lineBreak',
        'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
        'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle',
        'boxSizing', 'tabSize', 'whiteSpace', 'wordWrap', 'overflowWrap', 'wordBreak', 'width'];
      for (const prop of props) {
        try {
          if (style[prop] !== undefined && style[prop] !== null && style[prop] !== '') target[prop] = style[prop];
        } catch (err) { /* ignore */ }
      }
      const padLeft = parseFloat(style.paddingLeft) || 0;
      const padRight = parseFloat(style.paddingRight) || 0;
      const borderLeft = parseFloat(style.borderLeftWidth) || 0;
      const borderRight = parseFloat(style.borderRightWidth) || 0;
      const clientWidth = el && typeof el.clientWidth === 'number'
        && isFinite(el.clientWidth) && el.clientWidth > 0 ? el.clientWidth : null;
      const offsetWidth = el && typeof el.offsetWidth === 'number'
        && isFinite(el.offsetWidth) && el.offsetWidth > 0 ? el.offsetWidth : null;
      let rectWidth = null;
      try {
        if (el && typeof el.getBoundingClientRect === 'function') {
          const rect = el.getBoundingClientRect();
          if (rect && typeof rect.width === 'number' && isFinite(rect.width) && rect.width > 0) rectWidth = rect.width;
        }
      } catch (err) { rectWidth = null; }
      if (clientWidth !== null) {
        let contentWidth = Math.max(0, clientWidth - padLeft - padRight);
        if (rectWidth !== null && offsetWidth !== null) {
          const fractional = rectWidth - offsetWidth;
          if (isFinite(fractional) && Math.abs(fractional) < 2) {
            contentWidth = Math.max(0, contentWidth + fractional);
          }
        }
        target.boxSizing = 'content-box';
        target.width = contentWidth + 'px';
      } else if (rectWidth !== null) {
        target.boxSizing = 'content-box';
        target.width = Math.max(0, rectWidth - borderLeft - borderRight - padLeft - padRight) + 'px';
      }
      target.position = 'absolute';
      target.visibility = 'hidden';
      target.top = '-9999px';
      target.left = '-9999px';
      target.height = 'auto';
      target.minHeight = '0';
      target.maxHeight = 'none';
      target.minWidth = '0';
      target.maxWidth = 'none';
      target.overflow = 'hidden';
      if (!target.whiteSpace) target.whiteSpace = 'pre-wrap';
      if (!target.wordWrap) target.wordWrap = 'break-word';
      if (!target.overflowWrap) target.overflowWrap = 'break-word';
      return true;
    }

    function textUnitAt(text, index) {
      if (!text || index < 0 || index >= text.length) return '';
      try {
        if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
          const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
          const iterator = segmenter.segment(text.slice(index))[Symbol.iterator]();
          const first = iterator.next();
          if (!first.done && first.value && typeof first.value.segment === 'string'
            && first.value.segment.length > 0) {
            return first.value.segment;
          }
        }
      } catch (err) { /* fallback to code point */ }
      try {
        const codePoint = text.codePointAt(index);
        if (typeof codePoint === 'number' && isFinite(codePoint)) return String.fromCodePoint(codePoint);
      } catch (err) { /* ignore */ }
      return text.charAt(index);
    }

    function evaluateTextareaDisplayLine(el, text, caret) {
      const style = computedStyleOf(el);
      if (!style) {
        return {
          first: false,
          diag: recordDisplayLineCheck({ elementType: 'textarea', result: 'unknown', reason: 'no-style' })
        };
      }
      const lineHeight = lineHeightOf(el, style);
      const body = doc && (doc.body || doc.documentElement);
      if (!body || !doc || typeof doc.createElement !== 'function') {
        return {
          first: false,
          diag: recordDisplayLineCheck({ elementType: 'textarea', lineHeight, result: 'unknown', reason: 'no-mirror-host' })
        };
      }
      let mirror = null;
      let marker = null;
      try {
        mirror = doc.createElement('div');
        if (!mirror || !copyMirrorStyle(mirror, style, el)) {
          return {
            first: false,
            diag: recordDisplayLineCheck({ elementType: 'textarea', lineHeight, result: 'unknown', reason: 'no-mirror-style' })
          };
        }
        if (typeof mirror.setAttribute === 'function') mirror.setAttribute('aria-hidden', 'true');
        mirror.textContent = text.slice(0, caret);
        marker = doc.createElement('span');
        if (marker) {
          marker.textContent = '\u200b';
          if (typeof mirror.appendChild === 'function') mirror.appendChild(marker);
        }
        if (typeof body.appendChild === 'function') body.appendChild(mirror);

        let mirrorRect = null;
        if (typeof mirror.getBoundingClientRect === 'function') mirrorRect = mirror.getBoundingClientRect();
        let cursorTop = null;
        let cursorHeight = null;
        let rectSource = null;
        if (marker && typeof marker.getBoundingClientRect === 'function') {
          const markerRect = marker.getBoundingClientRect();
          const markerTopValid = markerRect && typeof markerRect.top === 'number' && isFinite(markerRect.top);
          const markerHeightValid = markerRect && typeof markerRect.height === 'number'
            && isFinite(markerRect.height) && markerRect.height > 0;
          let insideMirror = true;
          if (markerTopValid && markerHeightValid && mirrorRect
            && typeof mirrorRect.top === 'number' && isFinite(mirrorRect.top)
            && typeof mirrorRect.height === 'number' && isFinite(mirrorRect.height) && mirrorRect.height > 0) {
            if (markerRect.top < mirrorRect.top - 1 || markerRect.top > mirrorRect.top + mirrorRect.height + 1) {
              insideMirror = false;
            }
          }
          if (markerTopValid && markerHeightValid && insideMirror) {
            cursorTop = markerRect.top;
            cursorHeight = markerRect.height;
            rectSource = 'mirror-span';
          }
        }
        let firstTop = null;
        const mirrorOrigin = mirrorRect && typeof mirrorRect.top === 'number' && isFinite(mirrorRect.top)
          ? mirrorRect.top : null;
        const padTop = parseFloat(style.paddingTop) || 0;
        const padBottom = parseFloat(style.paddingBottom) || 0;
        const borderTop = parseFloat(style.borderTopWidth);
        const borderBottom = parseFloat(style.borderBottomWidth);
        const borderTopValue = isFinite(borderTop) ? borderTop : 0;
        const borderBottomValue = isFinite(borderBottom) ? borderBottom : 0;
        if (mirrorOrigin !== null) {
          firstTop = mirrorOrigin + padTop + borderTopValue;
        }
        if (cursorTop === null && mirrorRect && typeof mirrorRect.height === 'number'
          && isFinite(mirrorRect.height) && mirrorRect.height > 0 && lineHeight !== null) {
          const contentHeight = Math.max(0, mirrorRect.height - padTop - padBottom - borderTopValue - borderBottomValue);
          const lines = Math.max(1, Math.round(contentHeight / lineHeight));
          if (firstTop === null) firstTop = mirrorRect.top + padTop + borderTopValue;
          cursorTop = firstTop + (lines - 1) * lineHeight;
          cursorHeight = lineHeight;
          rectSource = 'mirror-height';
        }
        if (mirrorOrigin !== null) {
          if (cursorTop !== null) cursorTop -= mirrorOrigin;
          if (firstTop !== null) firstTop -= mirrorOrigin;
        }
        let wrapBoundary = false;
        if (rectSource === 'mirror-span' && mirrorOrigin !== null && cursorTop !== null
          && firstTop !== null && lineHeight !== null && caret < text.length) {
          const nextUnit = textUnitAt(text, caret);
          const nextChar = nextUnit.charAt(0);
          const markerDiff = cursorTop - firstTop;
          if (nextUnit.length > 0 && nextChar !== '\n' && nextChar !== '\r'
            && markerDiff < lineHeight * 0.5) {
            try {
              const beforeProbe = text.slice(0, caret);
              const afterProbe = text.slice(caret + nextUnit.length);
              mirror.textContent = '';
              if (beforeProbe && typeof doc.createTextNode === 'function'
                && typeof mirror.appendChild === 'function') {
                mirror.appendChild(doc.createTextNode(beforeProbe));
              }
              const probe = doc.createElement('span');
              if (probe && typeof mirror.appendChild === 'function') {
                probe.textContent = nextUnit;
                mirror.appendChild(probe);
                if (afterProbe && typeof doc.createTextNode === 'function') {
                  mirror.appendChild(doc.createTextNode(afterProbe));
                }
                if (typeof probe.getBoundingClientRect === 'function') {
                  const probeRect = probe.getBoundingClientRect();
                  const probeTopValid = probeRect && typeof probeRect.top === 'number'
                    && isFinite(probeRect.top);
                  const probeHeightValid = probeRect && typeof probeRect.height === 'number'
                    && isFinite(probeRect.height) && probeRect.height > 0;
                  let fullMirrorRect = null;
                  if (typeof mirror.getBoundingClientRect === 'function') {
                    fullMirrorRect = mirror.getBoundingClientRect();
                  }
                  let probeInsideMirror = true;
                  if (probeTopValid && probeHeightValid && fullMirrorRect
                    && typeof fullMirrorRect.top === 'number' && isFinite(fullMirrorRect.top)
                    && typeof fullMirrorRect.height === 'number' && isFinite(fullMirrorRect.height)
                    && fullMirrorRect.height > 0) {
                    if (probeRect.top < fullMirrorRect.top - 1
                      || probeRect.top > fullMirrorRect.top + fullMirrorRect.height + 1) {
                      probeInsideMirror = false;
                    }
                  }
                  if (probeTopValid && probeHeightValid && probeInsideMirror) {
                    const probeTopRelative = probeRect.top - mirrorOrigin;
                    const probeDiff = probeTopRelative - firstTop;
                    if (probeDiff >= lineHeight * 0.5 && probeDiff > markerDiff + 0.5) {
                      wrapBoundary = true;
                      cursorTop = probeTopRelative;
                      cursorHeight = probeRect.height;
                    }
                  }
                }
              }
            } catch (err) { /* keep marker measurement */ }
          }
        }
        let mirrorWidth = null;
        try {
          const rawWidth = mirror.style && mirror.style.width ? parseFloat(mirror.style.width) : NaN;
          if (isFinite(rawWidth) && rawWidth > 0) mirrorWidth = rawWidth;
        } catch (err) { mirrorWidth = null; }
        const clientWidth = typeof el.clientWidth === 'number' && isFinite(el.clientWidth) && el.clientWidth > 0
          ? el.clientWidth : null;
        const offsetWidth = typeof el.offsetWidth === 'number' && isFinite(el.offsetWidth) && el.offsetWidth > 0
          ? el.offsetWidth : null;
        const borderLeft = parseFloat(style.borderLeftWidth) || 0;
        const borderRight = parseFloat(style.borderRightWidth) || 0;
        let scrollbarVisible = null;
        if (clientWidth !== null && offsetWidth !== null) {
          const scrollbarWidth = Math.max(0, offsetWidth - clientWidth - borderLeft - borderRight);
          scrollbarVisible = scrollbarWidth > 0.5;
        }
        const hasTransform = !!(style.transform && style.transform !== 'none');
        const diagBase = {
          elementType: 'textarea',
          cursorTop,
          firstTop,
          lineHeight,
          rectSource,
          cursorRectHeight: cursorHeight,
          coordinateSpace: mirrorOrigin !== null ? 'mirror-relative' : null,
          mirrorWidth,
          scrollbarVisible,
          hasTransform
        };
        if (cursorTop === null) {
          return {
            first: false,
            diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
              result: 'unknown', reason: 'no-mirror-rect'
            }))
          };
        }
        if (lineHeight === null) {
          return {
            first: false,
            diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
              result: 'unknown', reason: 'bad-line-height'
            }))
          };
        }
        if (firstTop === null) {
          return {
            first: false,
            diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
              result: 'unknown', reason: 'no-first-top'
            }))
          };
        }
        const diff = cursorTop - firstTop;
        if (!isFinite(diff)) {
          return {
            first: false,
            diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
              diff: null, result: 'unknown', reason: 'bad-diff'
            }))
          };
        }
        if (wrapBoundary) {
          return {
            first: false,
            diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
              diff, result: 'not-first-line', reason: 'wrap-boundary'
            }))
          };
        }
        if (diff < -lineHeight * 0.5) {
          return {
            first: false,
            diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
              diff, result: 'unknown', reason: 'negative-diff'
            }))
          };
        }
        const isFirst = diff < lineHeight * 0.5;
        return {
          first: isFirst,
          diag: recordDisplayLineCheck(Object.assign({}, diagBase, {
            diff,
            result: isFirst ? 'first-line' : 'not-first-line',
            reason: null
          }))
        };
      } catch (err) {
        return {
          first: false,
          diag: recordDisplayLineCheck({ elementType: 'textarea', lineHeight, result: 'unknown', reason: 'mirror-error' })
        };
      } finally {
        try {
          if (mirror) {
            if (mirror.parentElement && typeof mirror.parentElement.removeChild === 'function') {
              mirror.parentElement.removeChild(mirror);
            } else if (body && typeof body.removeChild === 'function') {
              body.removeChild(mirror);
            }
          }
        } catch (err) { /* ignore */ }
      }
    }

    function isFirstLine(el) {
      const text = readEditableText(el);
      const tag = el.tagName || '';
      const elementType = tag === 'TEXTAREA' ? 'textarea' : (tag === 'INPUT' ? 'input' : 'contenteditable');
      if (!text) {
        recordDisplayLineCheck({ elementType, result: 'first-line', reason: 'empty-text' });
        return true;
      }
      if (tag === 'TEXTAREA') {
        const start = typeof el.selectionStart === 'number' ? el.selectionStart : text.length;
        if (text.slice(0, start).indexOf('\n') !== -1) {
          const style = computedStyleOf(el);
          recordDisplayLineCheck({
            elementType: 'textarea',
            lineHeight: lineHeightOf(el, style),
            result: 'not-first-line',
            reason: 'prefix-newline'
          });
          return false;
        }
        return evaluateTextareaDisplayLine(el, text, start).first;
      }
      if (tag === 'INPUT') {
        const start = typeof el.selectionStart === 'number' ? el.selectionStart : text.length;
        const first = text.slice(0, start).indexOf('\n') === -1;
        recordDisplayLineCheck({
          elementType: 'input',
          result: first ? 'first-line' : 'not-first-line',
          reason: 'input-logical'
        });
        return first;
      }
      return evaluateContenteditableDisplayLine(el).first;
    }

    function preventPromptEvent(event) {
      try {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      } catch (err) { /* ignore */ }
    }

    function isPromptSelectionCollapsed(el) {
      try {
        const tag = (el && el.tagName) || '';
        if (tag === 'TEXTAREA' || tag === 'INPUT') {
          if (typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number'
            && el.selectionStart !== el.selectionEnd) {
            return false;
          }
          return true;
        }
        const selection = win && typeof win.getSelection === 'function' ? win.getSelection() : null;
        if (!selection || !selection.rangeCount) return true;
        if (typeof selection.isCollapsed === 'boolean' && !selection.isCollapsed) return false;
        const range = selection.getRangeAt(0);
        if (range && range.collapsed === false) return false;
        return true;
      } catch (err) {
        return true;
      }
    }

    function onPromptHistoryKeyDown(event) {
      if (!ensureActive()) return false;
      const navKeys = ['Home', 'End', 'PageUp', 'PageDown'];
      if (!event || typeof event.key !== 'string') return false;
      const key = event.key;
      if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'Escape' && navKeys.indexOf(key) === -1) return false;
      if (!runtime.promptHistoryEnabled) return false;
      if (event.isComposing || event.keyCode === 229) return false;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
      const found = findComposerEditable(event.target);
      if (!found) return false;
      const editable = found.editable;
      const currentConv = currentConversationId();
      if (runtime.promptHistoryConversationId !== currentConv) {
        if (currentConv) resetPromptHistory(currentConv);
        else exitPromptNav();
        return false;
      }
      if (navKeys.indexOf(key) !== -1) {
        if (runtime.promptNav) exitPromptNavPreservingDraft(editable);
        return false;
      }
      if (key === 'Escape') {
        if (!runtime.promptNav) {
          if (runtime.promptDraftStash === null || runtime.promptDraftStash === undefined) {
            if (runtime.promptInheritedNav) cancelInheritedNav();
            return false;
          }
          const ok = setEditableText(editable, runtime.promptDraftStash);
          if (!ok) return false;
          noteUserOperation(editable);
          captureListUserEdit(editable);
          runtime.promptInheritedNav = null;
          clearPromptDraftStash();
          preventPromptEvent(event);
          return true;
        }
        const draft = runtime.promptNav.draft;
        const ok = setEditableText(editable, draft);
        if (!ok) return false;
        noteUserOperation(editable);
        captureListUserEdit(editable);
        exitPromptNav();
        clearPromptDraftStash();
        preventPromptEvent(event);
        return true;
      }
      if (!runtime.promptNav && (key === 'ArrowDown' || key === 'ArrowUp')) {
        maybeReconstructNav(editable);
      }
      if (key === 'ArrowDown' && !runtime.promptNav) return false;
      if (runtime.promptNav) {
        const entries = runtime.promptHistoryEntries;
        if (entries.length === 0) { exitPromptNavPreservingDraft(editable); return false; }
        let index = entries.findIndex((entry) => entry.id === runtime.promptNav.id);
        if (index < 0) index = Math.max(0, Math.min(runtime.promptNav.index || 0, entries.length - 1));
        if (key === 'ArrowUp') {
          if (index <= 0) return false;
          index -= 1;
          const ok = setEditableText(editable, entries[index].text);
          if (!ok) return false;
          noteUserOperation(editable);
          captureListUserEdit(editable);
          runtime.promptNav.index = index;
          runtime.promptNav.id = entries[index].id;
          publishDraftHandoff();
          preventPromptEvent(event);
          return true;
        }
        if (index < entries.length - 1) {
          index += 1;
          const ok = setEditableText(editable, entries[index].text);
          if (!ok) return false;
          noteUserOperation(editable);
          captureListUserEdit(editable);
          runtime.promptNav.index = index;
          runtime.promptNav.id = entries[index].id;
          publishDraftHandoff();
          preventPromptEvent(event);
          return true;
        }
        const draft = runtime.promptNav.draft;
        const ok = setEditableText(editable, draft);
        if (!ok) return false;
        noteUserOperation(editable);
        captureListUserEdit(editable);
        exitPromptNav();
        clearPromptDraftStash();
        preventPromptEvent(event);
        return true;
      }
      // Entering history is via ArrowUp only, from the first line.
      if (key !== 'ArrowUp') return false;
      const entries = runtime.promptHistoryEntries;
      if (entries.length === 0) return false;
      if (hasComposerAttachments(found.root)) return false;
      if (!isPromptSelectionCollapsed(editable)) return false;
      if (!isFirstLine(editable)) return false;
      const current = readEditableText(editable);
      let draft = current;
      if (typeof runtime.promptDraftStash === 'string' && runtime.promptDraftStash.length > 0) {
        draft = runtime.promptDraftStash;
        if (runtime.promptDraftStash === current) clearPromptDraftStash();
      }
      const target = entries[entries.length - 1];
      const ok = setEditableText(editable, target.text);
      if (!ok) return false;
      noteUserOperation(editable);
      captureListUserEdit(editable);
      runtime.promptNav = { index: entries.length - 1, id: target.id, draft, editable };
      runtime.promptInheritedNav = null;
      publishDraftHandoff();
      preventPromptEvent(event);
      return true;
    }

    function onPromptHistoryInput(event) {
      if (!ensureActive()) return;
      const listSelf = runtime.listSelfInserting === true;
      if (runtime.promptInserting && !listSelf) return;
      const found = findComposerEditable(event && event.target);
      if (!found) {
        if (runtime.promptNav) exitPromptNavPreservingDraft(runtime.promptNav.editable);
        else if (runtime.promptInheritedNav) cancelInheritedNav();
        return;
      }
      if (!listSelf && event && typeof event.inputType === 'string'
        && /^(delete|historyUndo|historyRedo|insertFrom|insertCompositionText|insertReplacementText|insertTranspose|insertText|insertLineBreak|insertParagraph|insertNewline)/i.test(event.inputType)) {
        noteUserOperation(found.editable);
        captureListUserEdit(found.editable);
      }
      if (runtime.promptNav) {
        exitPromptNavPreservingDraft(found.editable);
      } else if (runtime.promptInheritedNav) {
        cancelInheritedNav();
      }
    }

    function onPromptHistoryFocusOut(event) {
      if (!ensureActive()) return;
      if (!runtime.promptNav) {
        if (runtime.promptInheritedNav) cancelInheritedNav();
        return;
      }
      const related = event && event.relatedTarget;
      if (related && findComposerEditable(related)) return;
      exitPromptNavPreservingDraft(runtime.promptNav.editable);
    }

    function onPromptHistoryClick(event) {
      if (!ensureActive()) return;
      if (!runtime.promptNav) {
        if (runtime.promptInheritedNav) cancelInheritedNav();
        return;
      }
      const found = findComposerEditable(event && event.target);
      if (found) exitPromptNavPreservingDraft(found.editable);
    }

    function onCompositionStart() {
      if (!ensureActive()) return;
      if (runtime.promptNav) exitPromptNavPreservingDraft(runtime.promptNav.editable);
      else if (runtime.promptInheritedNav) cancelInheritedNav();
    }


    /* List continuation (v1.3): Shift+Enter inserts the next list marker. */

    function setListContinuationEnabled(enabled) {
      const next = enabled === true;
      const was = runtime.listContinuationEnabled === true;
      runtime.listContinuationEnabled = next;
      if (!next) pruneListUserEdits();
      if (next && !was) {
        runtime.listContinuationDisabled = false;
        runtime.listContinuationFailure = null;
        runtime.listContinuationFailureAttemptId = null;
        runtime.listContinuationFailureEditable = null;
      }
    }

    function textAfterCaret(el, range) {
      let out = '';
      let started = false;
      const blockTags = ['DIV', 'P', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE'];
      const visit = (node) => {
        if (!node) return;
        if (node.nodeType === 3) {
          const value = String(node.nodeValue || '').replace(/\u00a0/g, ' ');
          if (node === range.startContainer) {
            out += value.slice(range.startOffset || 0);
            started = true;
          } else if (started) {
            out += value;
          }
          return;
        }
        if (node.nodeType !== 1) return;
        if ((node.tagName || '') === 'BR') {
          if (started) out += '\n';
          if (node === range.startContainer) started = true;
          return;
        }
        const children = node.childNodes || node.children || [];
        if (node === range.startContainer) {
          const from = typeof range.startOffset === 'number' ? range.startOffset : 0;
          started = true;
          for (let i = from; i < children.length; i += 1) visit(children[i]);
          return;
        }
        for (let i = 0; i < children.length; i += 1) visit(children[i]);
        if (node !== el && blockTags.indexOf(node.tagName || '') !== -1 && started) out += '\n';
      };
      visit(el);
      return out;
    }

    function getEditableCaret(el) {
      const tag = el.tagName || '';
      if (tag === 'TEXTAREA' || tag === 'INPUT') {
        if (typeof el.selectionStart !== 'number' || typeof el.selectionEnd !== 'number') return null;
        if (el.selectionStart !== el.selectionEnd) return null;
        const text = readEditableText(el).replace(/\u00a0/g, ' ');
        if (el.selectionStart < 0 || el.selectionStart > text.length) return null;
        return { text, caret: el.selectionStart };
      }
      try {
        const selection = win && typeof win.getSelection === 'function' ? win.getSelection() : null;
        if (!selection || !selection.rangeCount) return null;
        if (typeof selection.isCollapsed === 'boolean' && !selection.isCollapsed) return null;
        const range = selection.getRangeAt(0);
        if (!range || range.collapsed === false) return null;
        if (!isDescendantOf(range.startContainer, el)) return null;
        const before = textBeforeCaret(el, range);
        const projected = before + textAfterCaret(el, range);
        const normalize = (value) => String(value || '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').replace(/\n+$/g, '');
        if (normalize(projected) !== normalize(readEditableText(el))) return null;
        return { text: projected, caret: before.length };
      } catch (err) {
        return null;
      }
    }

    function snapshotSelection(el) {
      try {
        const tag = el.tagName || '';
        if (tag === 'TEXTAREA' || tag === 'INPUT') {
          return { kind: 'field', start: el.selectionStart, end: el.selectionEnd };
        }
        const selection = win && typeof win.getSelection === 'function' ? win.getSelection() : null;
        if (!selection || !selection.rangeCount) return null;
        const range = selection.getRangeAt(0);
        if (!range) return null;
        return {
          kind: 'range',
          range: typeof range.cloneRange === 'function' ? range.cloneRange() : range
        };
      } catch (err) {
        return null;
      }
    }

    function restoreSelection(el, saved) {
      if (!saved) return;
      try {
        if (saved.kind === 'field') {
          if (typeof el.setSelectionRange === 'function') el.setSelectionRange(saved.start, saved.end);
          else { el.selectionStart = saved.start; el.selectionEnd = saved.end; }
          return;
        }
        const selection = win && typeof win.getSelection === 'function' ? win.getSelection() : null;
        if (selection && typeof selection.removeAllRanges === 'function'
          && typeof selection.addRange === 'function') {
          selection.removeAllRanges();
          selection.addRange(saved.range);
        }
      } catch (err) { /* ignore */ }
    }

    function execDeleteBefore(el, caret, count) {
      if (!doc || typeof doc.execCommand !== 'function') return false;
      const saved = snapshotSelection(el);
      try {
        const tag = el.tagName || '';
        if (tag === 'TEXTAREA' || tag === 'INPUT') {
          try {
            if (typeof el.setSelectionRange === 'function') el.setSelectionRange(caret - count, caret);
            else { el.selectionStart = caret - count; el.selectionEnd = caret; }
          } catch (err) { /* ignore */ }
          if (el.selectionStart !== caret - count || el.selectionEnd !== caret) {
            restoreSelection(el, saved);
            return false;
          }
        } else {
          const selection = win && typeof win.getSelection === 'function' ? win.getSelection() : null;
          if (!selection || typeof selection.modify !== 'function') return false;
          for (let i = 0; i < count; i += 1) selection.modify('extend', 'backward', 'character');
          const extended = selection.rangeCount ? selection.getRangeAt(0) : null;
          const selectedLength = extended && typeof extended.toString === 'function'
            ? extended.toString().length : -1;
          if (selectedLength !== count) {
            restoreSelection(el, saved);
            return false;
          }
        }
        const ok = !!doc.execCommand('delete');
        if (!ok) restoreSelection(el, saved);
        return ok;
      } catch (err) {
        restoreSelection(el, saved);
        return false;
      }
    }

    function findTextPoint(el, targetOffset) {
      const blockTags = ['DIV', 'P', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE'];
      let remaining = Math.max(0, typeof targetOffset === 'number' ? targetOffset : 0);
      let last = null;
      let started = false;
      let lastChar = '';
      const pointBeforeNode = (node) => {
        const parent = node.parentElement || el;
        const siblings = parent.childNodes || parent.children || [];
        const idx = siblings.indexOf(node);
        return { node: parent, offset: idx >= 0 ? idx : 0 };
      };
      const pointAfterNode = (node) => {
        const parent = node.parentElement || el;
        const siblings = parent.childNodes || parent.children || [];
        const idx = siblings.indexOf(node);
        return { node: parent, offset: idx >= 0 ? idx + 1 : siblings.length };
      };
      const walk = (node) => {
        if (!node) return null;
        if (node.nodeType === 3) {
          const value = String(node.nodeValue || '');
          last = { node, offset: value.length };
          if (remaining <= value.length) return { node, offset: remaining };
          remaining -= value.length;
          if (value.length > 0) {
            started = true;
            lastChar = value.charAt(value.length - 1);
          }
          return null;
        }
        if (node.nodeType !== 1) return null;
        if ((node.tagName || '') === 'BR') {
          if (remaining === 0) return pointBeforeNode(node);
          remaining -= 1;
          started = true;
          lastChar = '\n';
          return null;
        }
        const isBlock = node !== el && blockTags.indexOf(node.tagName || '') !== -1;
        if (isBlock && started && lastChar !== '\n') {
          if (remaining === 0) return pointBeforeNode(node);
          remaining -= 1;
          lastChar = '\n';
        }
        const children = node.childNodes || node.children || [];
        for (let i = 0; i < children.length; i += 1) {
          const found = walk(children[i]);
          if (found) return found;
        }
        if (isBlock && started && lastChar !== '\n') {
          if (remaining === 0) return pointAfterNode(node);
          remaining -= 1;
          lastChar = '\n';
        }
        return null;
      };
      const point = walk(el);
      if (point) return point;
      return last || { node: el, offset: 0 };
    }

    function placeCaretAtOffset(el, offset) {
      const tag = el.tagName || '';
      if (tag === 'TEXTAREA' || tag === 'INPUT') {
        const len = String(el.value == null ? '' : el.value).length;
        const at = Math.max(0, Math.min(typeof offset === 'number' ? offset : 0, len));
        try {
          if (typeof el.setSelectionRange === 'function') el.setSelectionRange(at, at);
          else { el.selectionStart = at; el.selectionEnd = at; }
          return true;
        } catch (err) {
          return false;
        }
      }
      try {
        const selection = win && typeof win.getSelection === 'function' ? win.getSelection() : null;
        const range = doc && typeof doc.createRange === 'function' ? doc.createRange() : null;
        if (!selection || !range) return false;
        const point = findTextPoint(el, offset);
        if (typeof range.setStart === 'function') {
          range.setStart(point.node, point.offset);
          if (typeof range.collapse === 'function') range.collapse(true);
        } else {
          return false;
        }
        if (typeof selection.removeAllRanges === 'function' && typeof selection.addRange === 'function') {
          selection.removeAllRanges();
          selection.addRange(range);
          return true;
        }
      } catch (err) { /* ignore */ }
      return false;
    }

    function restoreListDraft(el, draftText, caret, strictNewline, savedScrollStates) {
      const scrollStates = Array.isArray(savedScrollStates)
        ? savedScrollStates : captureEditableScroll(el);
      let restored = false;
      try { restored = setEditableText(el, draftText); } catch (err) { restored = false; }
      if (restored && strictNewline) {
        restored = normalizeLineState(readEditableText(el)) === normalizeLineState(draftText);
      }
      if (!restored) {
        try {
          const tag = el.tagName || '';
          if (tag === 'TEXTAREA' || tag === 'INPUT') el.value = draftText;
          else el.textContent = draftText;
          const previousInserting = runtime.promptInserting;
          runtime.promptInserting = true;
          try { dispatchPromptInput(el, draftText); } finally { runtime.promptInserting = previousInserting; }
          restored = strictNewline
            ? normalizeLineState(readEditableText(el)) === normalizeLineState(draftText)
            : normalizeForComparison(readEditableText(el)) === normalizeForComparison(draftText);
        } catch (err) { restored = false; }
      }
      if (restored) placeCaretAtOffset(el, caret);
      restoreEditableScroll(el, scrollStates, restored);
      return restored;
    }

    function listContinuationExpectedText(info, plan) {
      if (!plan) return info.text;
      if (plan.type === 'continue') {
        return info.text.slice(0, info.caret) + plan.insert + info.text.slice(info.caret);
      }
      if (plan.type === 'exit') {
        const from = info.caret - plan.deleteBefore;
        return info.text.slice(0, from) + info.text.slice(info.caret);
      }
      return info.text;
    }

    function scheduleListTimer(fn, delay) {
      const id = setTimeout(() => {
        pendingListTimers.delete(id);
        fn();
      }, typeof delay === 'number' ? delay : 0);
      pendingListTimers.add(id);
      return id;
    }

    function listEditorType(el) {
      const tag = el && el.tagName ? String(el.tagName) : '';
      if (tag === 'TEXTAREA') return 'textarea';
      if (tag === 'INPUT') return 'input';
      return 'contenteditable';
    }

    function currentCaretOffset(el) {
      if (!el) return null;
      try {
        const tag = el.tagName || '';
        if ((tag === 'TEXTAREA' || tag === 'INPUT') && typeof el.selectionStart === 'number') {
          return el.selectionStart;
        }
        const info = getEditableCaret(el);
        return info && typeof info.caret === 'number' ? info.caret : null;
      } catch (err) {
        return null;
      }
    }

    function cloneListContinuationAttempt(attempt) {
      if (!attempt) return null;
      const copy = Object.assign({}, attempt);
      copy.checkpoints = Array.isArray(attempt.checkpoints)
        ? attempt.checkpoints.map((entry) => Object.assign({}, entry)) : [];
      return copy;
    }

    function findListContinuationAttempt(id) {
      for (const item of runtime.listContinuationAttempts) {
        if (item && item.id === id) return item;
      }
      return null;
    }

    function addListContinuationCheckpoint(attemptId, entry) {
      const record = findListContinuationAttempt(attemptId);
      if (record) {
        if (!Array.isArray(record.checkpoints)) record.checkpoints = [];
        record.checkpoints.push(entry);
      }
      return entry;
    }

    function isProtectedListContinuationAttempt(attempt) {
      if (!attempt) return false;
      if (attempt.plan === 'plan-none') return false;
      if (runtime.listPendingVerifyIds.indexOf(attempt.id) !== -1) return true;
      if (attempt.autoDisabled === true || attempt.restored === true) return true;
      const reasonText = typeof attempt.reason === 'string' ? attempt.reason : '';
      const stopText = typeof attempt.stopReason === 'string' ? attempt.stopReason : '';
      if (/(corrupt|restore|failed|restored)/.test(reasonText)) return true;
      if (/(corrupt|restore|failed|restored)/.test(stopText)) return true;
      if (Array.isArray(attempt.checkpoints)) {
        for (const cp of attempt.checkpoints) {
          if (cp && (cp.restored === true
            || /(corrupt|restore|failed|restored)/.test(typeof cp.reason === 'string' ? cp.reason : ''))) {
            return true;
          }
        }
      }
      return false;
    }

    function recordListContinuationAttempt(details) {
      const data = details || {};
      pruneListUserEdits();
      runtime.listContinuationAttemptSeq += 1;
      runtime.listContinuationAttempt = {
        id: runtime.listContinuationAttemptSeq,
        at: now(),
        plan: data.plan || 'plan-none',
        route: data.route || 'none',
        sync: data.sync || 'sync-not-run',
        async: data.async || 'async-not-run',
        editor: data.editor || null,
        execResult: typeof data.execResult === 'boolean' ? data.execResult : null,
        readbackLength: typeof data.readbackLength === 'number' && isFinite(data.readbackLength)
          ? data.readbackLength : null,
        expectedLength: typeof data.expectedLength === 'number' && isFinite(data.expectedLength)
          ? data.expectedLength : null,
        originalLength: typeof data.originalLength === 'number' && isFinite(data.originalLength)
          ? data.originalLength : null,
        caret: typeof data.caret === 'number' && isFinite(data.caret) ? data.caret : null,
        restored: typeof data.restored === 'boolean' ? data.restored : null,
        autoDisabled: runtime.listContinuationDisabled === true,
        reason: data.reason || null,
        stopReason: null,
        checkpoints: []
      };
      const addedAttempt = runtime.listContinuationAttempt;
      runtime.listContinuationAttempts.push(addedAttempt);
      while (runtime.listContinuationAttempts.length > 5) {
        const pendingIndex = (item) => runtime.listPendingVerifyIds.indexOf(item.id) !== -1;
        let removeIndex = runtime.listContinuationAttempts.findIndex(
          (item) => item !== addedAttempt && !pendingIndex(item)
            && !isProtectedListContinuationAttempt(item));
        if (removeIndex === -1 && addedAttempt.plan !== 'plan-none') {
          removeIndex = runtime.listContinuationAttempts.findIndex(
            (item) => item !== addedAttempt && !pendingIndex(item));
        }
        if (removeIndex === -1) {
          if (addedAttempt.plan === 'plan-none') {
            const selfIndex = runtime.listContinuationAttempts.indexOf(addedAttempt);
            if (selfIndex !== -1) runtime.listContinuationAttempts.splice(selfIndex, 1);
          }
          break;
        }
        runtime.listContinuationAttempts.splice(removeIndex, 1);
      }
      return runtime.listContinuationAttempt;
    }

    function updateListContinuationAttempt(attempt, details) {
      if (!attempt) return;
      const record = findListContinuationAttempt(attempt.id);
      if (!record) return;
      const data = details || {};
      record.at = now();
      for (const key of ['sync', 'async', 'reason', 'editor', 'stopReason']) {
        if (typeof data[key] === 'string') record[key] = data[key];
      }
      for (const key of ['restored', 'execResult']) {
        if (typeof data[key] === 'boolean') record[key] = data[key];
      }
      for (const key of ['readbackLength', 'expectedLength', 'originalLength', 'caret']) {
        if (typeof data[key] === 'number' && isFinite(data[key])) {
          record[key] = data[key];
        }
      }
      if (typeof data.autoDisabled === 'boolean') {
        record.autoDisabled = data.autoDisabled;
      }
    }

    function currentListContinuationAttempt(id) {
      if (!runtime.listContinuationAttempt) return null;
      if (typeof id === 'number' && runtime.listContinuationAttempt.id !== id) return null;
      return runtime.listContinuationAttempt;
    }

    function clearListContinuationUserEdit(state) {
      if (!state) {
        runtime.listUserEdits.clear();
        syncListUserEditMirror();
        return;
      }
      setListUserEdit(state.attemptId, null);
    }

    function sendListContinuationAttemptSnapshot() {
      try { sendSnapshot('list-continuation-attempt', true); } catch (err) { /* ignore */ }
    }

    function markListContinuationAsyncSkipped(state, reason) {
      clearListContinuationUserEdit(state);
      const attempt = currentListContinuationAttempt(state && state.attemptId);
      if (!attempt) return;
      updateListContinuationAttempt(attempt, {
        async: 'async-skipped',
        editor: listEditorType(state.editable),
        caret: currentCaretOffset(state.editable),
        reason
      });
      sendListContinuationAttemptSnapshot();
    }

    function syncReadbackCode(actual, matched, readbackEmpty) {
      if (readbackEmpty === true || isEmptyReadback(actual)) return 'sync-empty';
      return matched ? 'sync-match' : 'sync-mismatch';
    }

    function recordListContinuationFailure(details) {
      const raw = details && typeof details.readback === 'string' ? details.readback : '';
      const readbackEmpty = details && typeof details.readbackEmpty === 'boolean'
        ? details.readbackEmpty
        : isEmptyReadback(raw);
      const reason = details && typeof details.reason === 'string' && /^[a-z][a-z0-9-]*$/.test(details.reason)
        ? details.reason
        : (details && details.restored ? 'corrupt-restored' : 'corrupt-unrestored');
      runtime.listContinuationFailure = {
        at: now(),
        path: details && details.path === 'exit' ? 'list-exit' : 'list-continue',
        stage: details && details.stage === 'async' ? 'async-verify' : 'sync-verify',
        method: details && details.method ? details.method : null,
        reason,
        readbackEmpty,
        restored: !!(details && details.restored)
      };
      runtime.listContinuationFailureAttemptId = details && typeof details.attemptId === 'number'
        ? details.attemptId : null;
      runtime.listContinuationFailureEditable = details && details.editable
        ? details.editable : null;
    }

    function clearListContinuationFailure(attemptId, editable) {
      if (runtime.listContinuationFailureAttemptId !== null
        && typeof attemptId === 'number'
        && runtime.listContinuationFailureAttemptId !== attemptId) {
        if (!editable || runtime.listContinuationFailureEditable !== editable) return;
      }
      runtime.listContinuationFailure = null;
      runtime.listContinuationFailureAttemptId = null;
      runtime.listContinuationFailureEditable = null;
    }

    function failListContinuation(details) {
      recordListContinuationFailure(details);
      const failure = runtime.listContinuationFailure;
      const attemptId = details && typeof details.attemptId === 'number' ? details.attemptId : null;
      let target = attemptId !== null ? findListContinuationAttempt(attemptId) : null;
      if (!target && attemptId !== null && runtime.listContinuationAttempt
        && runtime.listContinuationAttempt.id === attemptId) {
        target = runtime.listContinuationAttempt;
      }
      if (!target && attemptId === null) target = runtime.listContinuationAttempt;
      if (target && failure) {
        target.at = now();
        target.reason = failure.reason;
        target.restored = failure.restored;
        target.autoDisabled = true;
      }
      if (!runtime.listContinuationDisabled) {
        runtime.listContinuationDisabled = true;
        if (target && failure) target.autoDisabled = true;
        try { sendSnapshot('list-continuation-disabled', true); } catch (err) { /* ignore */ }
      } else {
        try { sendSnapshot('list-continuation-failure', true); } catch (err) { /* ignore */ }
      }
    }

    function listContinuationCheckpointDelays() {
      const listCfg = (cfg && cfg.listContinuation) || {};
      if (Array.isArray(listCfg.checkpointDelaysMs)) {
        const valid = listCfg.checkpointDelaysMs.filter((value) =>
          typeof value === 'number' && isFinite(value) && value >= 0);
        if (valid.length > 0) return valid;
        return [300, 1000, 2000, 5000];
      }
      if (typeof listCfg.verifyDelayMs === 'number') return [listCfg.verifyDelayMs];
      return [300, 1000, 2000, 5000];
    }

    function checkpointLabel(delay) {
      return 'cp-' + Math.max(0, Math.round(delay)) + 'ms';
    }

    function finishListContinuationVerify(state) {
      runtime.listPendingVerifyIds = runtime.listPendingVerifyIds.filter((id) => id !== state.attemptId);
      delete runtime.listPendingVerifyEditables[state.attemptId];
      clearListContinuationUserEdit(state);
    }

    function scheduleListCheckpoint(state) {
      const delays = listContinuationCheckpointDelays();
      const index = typeof state.checkpointIndex === 'number' ? state.checkpointIndex : 0;
      if (index >= delays.length) {
        finishListContinuationVerify(state);
        return;
      }
      const previous = index === 0 ? 0 : delays[index - 1];
      const wait = Math.max(0, delays[index] - previous);
      scheduleListTimer(() => verifyContinueAsync(state, index), wait);
    }

    function scheduleAsyncListVerify(state) {
      if (typeof state.attemptId === 'number') {
        runtime.listPendingVerifyEditables[state.attemptId] = state.editable;
        if (state.path === 'continue') {
          runtime.listLastContinueAttemptId = state.attemptId;
          runtime.listLastContinueByEditable.set(state.editable, state.attemptId);
          clearListUserEditsForEditable(state.editable);
        }
        if (runtime.listPendingVerifyIds.indexOf(state.attemptId) === -1) {
          runtime.listPendingVerifyIds.push(state.attemptId);
        }
      }
      state.checkpointIndex = 0;
      state.expectedRestoreAttempted = false;
      state.restoredExpected = state.restoredExpected === true;
      scheduleListCheckpoint(state);
    }

    function verifyContinueAsync(state, checkpointIndex) {
      if (!ensureActive()) return;
      const delays = listContinuationCheckpointDelays();
      const index = typeof checkpointIndex === 'number'
        ? checkpointIndex : (state.checkpointIndex || 0);
      const delay = typeof delays[index] === 'number' ? delays[index] : 0;
      const checkpoint = checkpointLabel(delay);
      const hasOtherPending = runtime.listPendingVerifyIds.some((id) =>
        typeof id === 'number' && id > state.attemptId
        && runtime.listPendingVerifyEditables[id] === state.editable);
      const lastContinueForEditable = runtime.listLastContinueByEditable.get(state.editable) || 0;
      if (hasOtherPending || lastContinueForEditable > state.attemptId) {
        const record = findListContinuationAttempt(state.attemptId);
        let readbackLength = null;
        let editSignal = 'edit-none';
        const edit = getListUserEdit(state.attemptId);
        const hasCapture = !!(edit && edit.editable === state.editable);
        if (state.editable && isNodeConnected(state.editable)) {
          try {
            const actual = readEditableText(state.editable);
            readbackLength = actual.length;
            const actualNorm = normalizeForComparison(actual);
            const expectedNorm = normalizeForComparison(state.expectedFinal);
            const prefix = !!(expectedNorm && actualNorm.length > expectedNorm.length
              && actualNorm.indexOf(expectedNorm) === 0);
            if (prefix) editSignal = 'edit-prefix';
            else if (hasCapture || editableUserSeq(state.editable) !== state.editableUserSeq) {
              editSignal = 'edit-input';
            }
          } catch (err) { /* ignore */ }
        }
        if (record) {
          addListContinuationCheckpoint(state.attemptId, {
            at: now(),
            checkpoint,
            result: 'cp-skipped',
            readbackLength,
            expectedLength: state.expectedFinal.length,
            restored: false,
            editSignal,
            reason: 'async-skipped-delegated'
          });
          record.at = now();
          record.stopReason = 'async-skipped-delegated';
        }
        finishListContinuationVerify(state);
        sendListContinuationAttemptSnapshot();
        return;
      }
      const attempt = currentListContinuationAttempt(state.attemptId);
      const stopCheckpoint = (reason) => {
        addListContinuationCheckpoint(state.attemptId, {
          at: now(),
          checkpoint,
          result: 'cp-skipped',
          readbackLength: null,
          expectedLength: state.expectedFinal.length,
          restored: false,
          editSignal: 'edit-none',
          reason
        });
        const record = findListContinuationAttempt(state.attemptId);
        if (record) record.stopReason = reason;
        if (attempt) {
          if (reason === 'async-skipped-send') clearListContinuationFailure(state.attemptId, state.editable);
          updateListContinuationAttempt(attempt, {
            async: 'async-skipped',
            editor: listEditorType(state.editable),
            caret: currentCaretOffset(state.editable),
            reason,
            stopReason: reason
          });
        } else if (record) {
          updateListContinuationAttempt(record, {
            async: 'async-skipped',
            editor: listEditorType(state.editable),
            caret: currentCaretOffset(state.editable),
            reason,
            stopReason: reason
          });
        }
        sendListContinuationAttemptSnapshot();
        finishListContinuationVerify(state);
      };
      if (!runtime.listContinuationEnabled) {
        stopCheckpoint('async-skipped-feature-off');
        return;
      }
      const currentConv = currentConversationId();
      if (state.conversationId !== currentConv) {
        stopCheckpoint('async-skipped-conversation');
        return;
      }
      if (!state.editable || !isNodeConnected(state.editable)
        || !findComposerEditable(state.editable)) {
        stopCheckpoint('async-skipped-editor');
        return;
      }
      if (detectUserSend(state) || state.sendClickSeq !== runtime.listSendClickSeq) {
        stopCheckpoint('async-skipped-send');
        return;
      }
      const actual = readEditableText(state.editable);
      const actualNorm = normalizeForComparison(actual);
      const expectedNorm = normalizeForComparison(state.expectedFinal);
      const newlineOnly = state.newlineOnly === true;
      const actualCompare = newlineOnly ? normalizeLineState(actual) : actualNorm;
      const expectedCompare = newlineOnly ? normalizeLineState(state.expectedFinal) : expectedNorm;
      const actualEmpty = isEmptyReadback(actual);
      const metrics = {
        editor: listEditorType(state.editable),
        readbackLength: actual.length,
        expectedLength: state.expectedFinal.length,
        originalLength: state.draftText.length,
        caret: currentCaretOffset(state.editable)
      };
      const matchesExact = newlineOnly ? actualCompare === expectedCompare : actualNorm === expectedNorm;
      const prefixMatch = !!(expectedCompare && actualCompare.length > expectedCompare.length
        && actualCompare.indexOf(expectedCompare) === 0);
      const userEdited = editableUserSeq(state.editable) !== state.editableUserSeq;
      const edit = getListUserEdit(state.attemptId);
      const hasEdit = !!(userEdited && edit && edit.editable === state.editable);
      const editNorm = hasEdit
        ? (newlineOnly ? normalizeLineState(edit.text) : normalizeForComparison(edit.text))
        : null;
      const editExplained = !!(hasEdit && editNorm === actualCompare);
      const editSignal = prefixMatch ? 'edit-prefix' : (userEdited ? 'edit-input' : 'edit-none');
      let result;
      if (hasEdit && editExplained) result = 'cp-user-edit';
      else if (hasEdit && !editExplained) result = actualEmpty ? 'cp-empty' : 'cp-mismatch';
      else if (prefixMatch) result = 'cp-user-edit';
      else if (userEdited && !actualEmpty) result = 'cp-user-edit';
      else if (actualEmpty) result = 'cp-empty';
      else if (matchesExact) result = 'cp-match';
      else result = 'cp-mismatch';
      const entry = addListContinuationCheckpoint(state.attemptId, {
        at: now(),
        checkpoint,
        result,
        readbackLength: actual.length,
        expectedLength: state.expectedFinal.length,
        restored: false,
        editSignal,
        reason: null
      });
      const editCorruption = hasEdit && !editExplained;
      const plainCorruption = !matchesExact && !prefixMatch && !hasEdit
        && (!userEdited || actualEmpty);
      const corruption = editCorruption || plainCorruption;
      const asyncCode = actualEmpty ? 'async-empty' : 'async-mismatch';
      const failurePath = state.path === 'exit' ? 'exit' : 'continue';
      const recordOutcome = (fields) => {
        const record = attempt || findListContinuationAttempt(state.attemptId);
        if (record) updateListContinuationAttempt(record, Object.assign({}, metrics, fields));
      };
      if (editCorruption) {
        const restored = restoreListDraft(state.editable, edit.text, edit.caret, newlineOnly, state.scrollStates);
        const reason = restored ? 'async-user-edit-corrupt-restored' : 'async-user-edit-corrupt-restore-failed';
        entry.restored = restored;
        entry.reason = reason;
        recordOutcome({
          async: asyncCode,
          restored,
          autoDisabled: true,
          reason,
          stopReason: reason
        });
        failListContinuation({
          path: failurePath,
          stage: 'async',
          method: 'whole-replace',
          attemptId: state.attemptId,
          editable: state.editable,
          readback: actual,
          readbackEmpty: actualEmpty,
          restored,
          reason
        });
        finishListContinuationVerify(state);
        return;
      }
      const nextIndex = index + 1;
      const isLastCheckpoint = nextIndex >= delays.length;
      if (corruption && state.expectedRestoreAttempted) {
        const restored = restoreListDraft(state.editable, state.draftText, state.originalCaret, newlineOnly, state.scrollStates);
        const reason = restored ? 'async-corrupt-restored' : 'async-corrupt-restore-failed';
        entry.restored = restored;
        entry.reason = reason;
        recordOutcome({
          async: asyncCode,
          restored,
          autoDisabled: true,
          reason,
          stopReason: reason
        });
        failListContinuation({
          path: failurePath,
          stage: 'async',
          method: 'whole-replace',
          attemptId: state.attemptId,
          editable: state.editable,
          readback: actual,
          readbackEmpty: actualEmpty,
          restored,
          reason
        });
        finishListContinuationVerify(state);
        return;
      }
      if (corruption) {
        const restoredExpected = restoreListDraft(state.editable, state.expectedFinal, state.finalCaret, newlineOnly, state.scrollStates);
        state.expectedRestoreAttempted = true;
        state.restoredExpected = restoredExpected;
        if (!restoredExpected && isLastCheckpoint) {
          const restoredDraft = restoreListDraft(state.editable, state.draftText, state.originalCaret, newlineOnly, state.scrollStates);
          const reason = restoredDraft ? 'async-corrupt-restored' : 'async-corrupt-restore-failed';
          entry.restored = restoredDraft;
          entry.reason = reason;
          recordOutcome({
            async: asyncCode,
            restored: restoredDraft,
            autoDisabled: true,
            reason,
            stopReason: reason
          });
          failListContinuation({
            path: failurePath,
            stage: 'async',
            method: 'whole-replace',
            attemptId: state.attemptId,
            editable: state.editable,
            readback: actual,
            readbackEmpty: actualEmpty,
            restored: restoredDraft,
            reason
          });
          finishListContinuationVerify(state);
          return;
        }
        const reason = restoredExpected
          ? 'checkpoint-restored-expected' : 'checkpoint-restore-expected-failed';
        entry.restored = restoredExpected;
        entry.reason = reason;
        recordListContinuationFailure({
          path: failurePath,
          stage: 'async',
          method: 'whole-replace',
          attemptId: state.attemptId,
          editable: state.editable,
          readback: actual,
          readbackEmpty: actualEmpty,
          restored: restoredExpected,
          reason
        });
        recordOutcome({
          async: asyncCode,
          restored: restoredExpected,
          autoDisabled: false,
          reason
        });
      } else if (result === 'cp-match') {
        clearListContinuationFailure(state.attemptId, state.editable);
        recordOutcome({
          async: 'async-match',
          autoDisabled: false,
          reason: 'async-match'
        });
      } else if (result === 'cp-user-edit') {
        recordOutcome({
          async: 'async-skipped',
          autoDisabled: false,
          reason: 'async-skipped-user-edit'
        });
      }
      if (!isLastCheckpoint) {
        state.checkpointIndex = nextIndex;
        sendListContinuationAttemptSnapshot();
        scheduleListCheckpoint(state);
      } else {
        finishListContinuationVerify(state);
        sendListContinuationAttemptSnapshot();
      }
    }

    function onListContinuationKeyDown(event) {
      if (!ensureActive()) return false;
      if (!event || event.key !== 'Enter' || !event.shiftKey || event.repeat) return false;
      if (event.ctrlKey || event.metaKey || event.altKey) return false;
      if (event.isComposing || event.keyCode === 229) return false;
      const found = findComposerEditable(event.target);
      if (!found) return false;
      const editable = found.editable;
      if ((editable.tagName || '') === 'INPUT') return false;
      const recordNoneAttempt = (reason) => {
        recordListContinuationAttempt({
          plan: 'plan-none',
          route: 'none',
          editor: listEditorType(editable),
          caret: currentCaretOffset(editable),
          reason
        });
        sendListContinuationAttemptSnapshot();
      };
      if (!runtime.listContinuationEnabled) {
        recordNoneAttempt('feature-off');
        return false;
      }
      if (runtime.listContinuationDisabled) {
        recordNoneAttempt('auto-disabled');
        return false;
      }
      const info = getEditableCaret(editable);
      if (!info) {
        recordNoneAttempt('no-caret');
        return false;
      }
      const plan = Muse.listContinuation && Muse.listContinuation.planListContinuation
        ? Muse.listContinuation.planListContinuation(info.text, info.caret)
        : null;
      if (!plan || (plan.type !== 'continue' && plan.type !== 'exit')) {
        recordNoneAttempt('no-plan');
        return false;
      }
      noteUserOperation();
      const draftText = readEditableText(editable);
      if (plan.type === 'continue') {
        const attempt = recordListContinuationAttempt({
          plan: 'plan-continue',
          route: 'whole-replace',
          editor: listEditorType(editable),
          originalLength: draftText.length,
          restored: null,
          reason: 'whole-replace-pending'
        });
        const scrollStates = captureEditableScroll(editable);
        const expectedFinal = draftText.slice(0, info.caret) + plan.insert + draftText.slice(info.caret);
        const finalCaret = info.caret + plan.insert.length;
        let writeResult = {
          ok: false, readbackEmpty: false, readbackLength: null, readbackCaret: null, execResult: null
        };
        try {
          writeResult = runWithPromptInserting(() => setEditableTextDetailed(editable, expectedFinal));
        } catch (err) {
          writeResult = {
            ok: false, readbackEmpty: false, readbackLength: null, readbackCaret: null, execResult: null
          };
        }
        const actual = readEditableText(editable);
        const newlineOnly = plan.insert === '\n';
        const syncMatch = writeResult.ok
          && (newlineOnly
            ? normalizeLineState(actual) === normalizeLineState(expectedFinal)
            : normalizeForComparison(actual) === normalizeForComparison(expectedFinal));
        const syncCode = syncReadbackCode(actual, syncMatch, writeResult.readbackEmpty);
        const attemptMetrics = {
          editor: listEditorType(editable),
          execResult: writeResult.execResult,
          readbackLength: typeof writeResult.readbackLength === 'number'
            ? writeResult.readbackLength : actual.length,
          expectedLength: expectedFinal.length,
          originalLength: draftText.length,
          caret: typeof writeResult.readbackCaret === 'number'
            ? writeResult.readbackCaret : currentCaretOffset(editable)
        };
        const syncResult = syncMatch ? 'cp-match'
          : (isEmptyReadback(actual) ? 'cp-empty' : 'cp-mismatch');
        if (!syncMatch) {
          if (newlineOnly) {
            const unchanged = normalizeLineState(actual) === normalizeLineState(draftText);
            let restored = false;
            let reason;
            if (unchanged) {
              placeCaretAtOffset(editable, info.caret);
              restoreEditableScroll(editable, scrollStates, true);
              reason = 'newline-unchanged';
            } else {
              restored = restoreListDraft(editable, draftText, info.caret, true);
              restoreEditableScroll(editable, scrollStates, restored);
              reason = restored ? 'newline-sync-restored' : 'newline-sync-restore-failed';
            }
            addListContinuationCheckpoint(attempt.id, {
              at: now(),
              checkpoint: 'cp-sync',
              result: syncResult,
              readbackLength: attemptMetrics.readbackLength,
              expectedLength: expectedFinal.length,
              restored,
              editSignal: 'edit-none',
              reason
            });
            updateListContinuationAttempt(attempt, Object.assign({}, attemptMetrics, {
              sync: syncCode,
              restored,
              autoDisabled: true,
              reason
            }));
            failListContinuation({
              path: 'continue',
              stage: 'sync',
              method: 'whole-replace',
              attemptId: attempt.id,
              editable,
              readback: actual,
              readbackEmpty: writeResult.readbackEmpty || isEmptyReadback(actual),
              restored,
              reason
            });
            if (!unchanged && !restored) {
              preventPromptEvent(event);
              return true;
            }
            return false;
          }
          const restored = restoreListDraft(editable, draftText, info.caret);
          restoreEditableScroll(editable, scrollStates, restored);
          const reason = restored ? 'whole-replace-sync-restored' : 'whole-replace-sync-restore-failed';
          addListContinuationCheckpoint(attempt.id, {
            at: now(),
            checkpoint: 'cp-sync',
            result: syncResult,
            readbackLength: attemptMetrics.readbackLength,
            expectedLength: expectedFinal.length,
            restored,
            editSignal: 'edit-none',
            reason
          });
          updateListContinuationAttempt(attempt, Object.assign({}, attemptMetrics, {
            sync: syncCode,
            restored,
            autoDisabled: true,
            reason
          }));
          failListContinuation({
            path: 'continue',
            stage: 'sync',
            method: 'whole-replace',
            attemptId: attempt.id,
            editable,
            readback: actual,
            readbackEmpty: writeResult.readbackEmpty || isEmptyReadback(actual),
            restored,
            reason
          });
          preventPromptEvent(event);
          return true;
        }
        placeCaretAtOffset(editable, finalCaret);
        restoreEditableScroll(editable, scrollStates, true);
        clearListContinuationFailure(attempt.id, editable);
        updateListContinuationAttempt(attempt, Object.assign({}, attemptMetrics, {
          sync: 'sync-match',
          async: 'async-not-run',
          restored: null,
          autoDisabled: false,
          reason: 'whole-replace-sync-match'
        }));
        addListContinuationCheckpoint(attempt.id, {
          at: now(),
          checkpoint: 'cp-sync',
          result: 'cp-match',
          readbackLength: attemptMetrics.readbackLength,
          expectedLength: expectedFinal.length,
          restored: false,
          editSignal: 'edit-none',
          reason: null
        });
        const state = {
          editable,
          draftText,
          expectedFinal,
          originalCaret: info.caret,
          finalCaret,
          method: 'whole-replace',
          path: 'continue',
          attemptId: attempt.id,
          sendClickSeq: runtime.listSendClickSeq,
          conversationId: currentConversationId(),
          baselineUserMessages: baselineFromUserMessages(currentUserMessages()),
          userSeq: runtime.listUserSeq,
          editableUserSeq: editableUserSeq(editable),
          checkpointIndex: 0,
          restoredExpected: false,
          expectedRestoreAttempted: false,
          newlineOnly,
          scrollStates
        };
        scheduleAsyncListVerify(state);
        sendListContinuationAttemptSnapshot();
        preventPromptEvent(event);
        return true;
      }
      const attempt = recordListContinuationAttempt({
        plan: 'plan-exit',
        route: 'exec-delete',
        editor: listEditorType(editable),
        originalLength: draftText.length,
        restored: null,
        reason: 'exec-delete-pending'
      });
      const expected = listContinuationExpectedText(info, plan);
      const exitScrollStates = captureEditableScroll(editable);
      const ok = execDeleteBefore(editable, info.caret, plan.deleteBefore);
      const actual = readEditableText(editable);
      const matched = ok && normalizeForComparison(actual) === normalizeForComparison(expected);
      const syncCode = syncReadbackCode(actual, matched, false);
      const attemptMetrics = {
        editor: listEditorType(editable),
        execResult: ok,
        readbackLength: actual.length,
        expectedLength: expected.length,
        originalLength: draftText.length,
        caret: currentCaretOffset(editable)
      };
      const syncResult = matched ? 'cp-match'
        : (isEmptyReadback(actual) ? 'cp-empty' : 'cp-mismatch');
      if (!matched) {
        const unchanged = normalizeForComparison(actual) === normalizeForComparison(draftText);
        if (!unchanged) {
          const restored = restoreListDraft(editable, draftText, info.caret);
          const reason = restored ? 'corrupt-restored' : 'corrupt-unrestored';
          addListContinuationCheckpoint(attempt.id, {
            at: now(),
            checkpoint: 'cp-sync',
            result: syncResult,
            readbackLength: attemptMetrics.readbackLength,
            expectedLength: expected.length,
            restored,
            editSignal: 'edit-none',
            reason
          });
          updateListContinuationAttempt(attempt, Object.assign({}, attemptMetrics, {
            sync: syncCode,
            restored,
            autoDisabled: true,
            reason
          }));
          failListContinuation({
            path: 'exit',
            stage: 'sync',
            method: 'exec-delete',
            attemptId: attempt.id,
            editable,
            readback: actual,
            restored,
            reason
          });
          restoreEditableScroll(editable, exitScrollStates, restored);
          captureListUserEdit(editable);
          if (!restored) {
            preventPromptEvent(event);
            return true;
          }
          return false;
        }
        placeCaretAtOffset(editable, info.caret);
        restoreEditableScroll(editable, exitScrollStates, true);
        addListContinuationCheckpoint(attempt.id, {
          at: now(),
          checkpoint: 'cp-sync',
          result: syncResult,
          readbackLength: attemptMetrics.readbackLength,
          expectedLength: expected.length,
          restored: false,
          editSignal: 'edit-none',
          reason: 'exit-unchanged'
        });
        updateListContinuationAttempt(attempt, Object.assign({}, attemptMetrics, {
          sync: syncCode,
          restored: false,
          autoDisabled: true,
          reason: 'exit-unchanged'
        }));
        failListContinuation({
          path: 'exit',
          stage: 'sync',
          method: 'exec-delete',
          attemptId: attempt.id,
          editable,
          readback: actual,
          restored: false,
          reason: 'exit-unchanged'
        });
        captureListUserEdit(editable);
        return false;
      }
      restoreEditableScroll(editable, exitScrollStates, true);
      clearListContinuationFailure(attempt.id, editable);
      updateListContinuationAttempt(attempt, Object.assign({}, attemptMetrics, {
        sync: 'sync-match',
        restored: null,
        autoDisabled: false,
        reason: 'exec-delete-sync-match'
      }));
      addListContinuationCheckpoint(attempt.id, {
        at: now(),
        checkpoint: 'cp-sync',
        result: 'cp-match',
        readbackLength: attemptMetrics.readbackLength,
        expectedLength: expected.length,
        restored: false,
        editSignal: 'edit-none',
        reason: null
      });
      const state = {
        editable,
        draftText,
        expectedFinal: expected,
        originalCaret: info.caret,
        finalCaret: Math.max(0, info.caret - plan.deleteBefore),
        method: 'exec-delete',
        path: 'exit',
        attemptId: attempt.id,
        sendClickSeq: runtime.listSendClickSeq,
        conversationId: currentConversationId(),
        baselineUserMessages: baselineFromUserMessages(currentUserMessages()),
        userSeq: runtime.listUserSeq,
        editableUserSeq: editableUserSeq(editable),
        checkpointIndex: 0,
        restoredExpected: false,
        expectedRestoreAttempted: false,
        newlineOnly: false,
        scrollStates: exitScrollStates
      };
      scheduleAsyncListVerify(state);
      captureListUserEdit(editable);
      sendListContinuationAttemptSnapshot();
      preventPromptEvent(event);
      return true;
    }

    function bindWindowListeners() {
      if (win && typeof win.addEventListener === 'function') {
        addTrackedListener(win, 'message', (event) => {
          if (!ensureActive()) return;
          if (!event || event.source !== win) return;
          const data = event.data;
          if (!data || typeof data !== 'object') return;
          if (data.type !== 'wake') return;
          onPushWake();
        });
        addTrackedListener(win, 'click', onUserStopClick, true);
        addTrackedListener(win, 'focus', () => clearVisualOnVisible());
      }
      if (doc && typeof doc.addEventListener === 'function') {
        addTrackedListener(doc, 'visibilitychange', () => {
          if (!ensureActive()) return;
          const vis = visibilityState();
          send({ type: MSG.VISIBILITY, at: now(), visibility: vis, conversationId: currentConversationId(), focused: false });
          if (vis.visible) {
            sendSnapshot('visible', true);
            send({ type: MSG.SIDEBAR_STATES_REQUEST, at: now() });
          }
        });
        addTrackedListener(doc, 'focus', () => clearVisualOnVisible(), true);
        addTrackedListener(doc, 'keydown', (event) => {
          if (!ensureActive()) return;
          if (!isEditingKeydown(event)) return;
          const found = findComposerEditable(event.target);
          if (found) {
            if (isSendEnterKeyDown(event)) noteListSendAction();
            noteUserOperation(found.editable);
          }
        }, true);
        addTrackedListener(doc, 'click', (event) => {
          if (!ensureActive()) return;
          if (event && event.isTrusted === false) return;
          const target = event && event.target;
          if (!target || typeof target.closest !== 'function') return;
          let button = null;
          try { button = target.closest('button, [role="button"], input[type="submit"]'); } catch (err) { button = null; }
          if (!button) return;
          if (!isSendButton(button)) return;
          if (composerRootOf(button)) {
            noteListSendAction();
            noteUserOperation();
          }
        }, true);
        addTrackedListener(doc, 'keydown', onPromptHistoryKeyDown, true);
        addTrackedListener(doc, 'keydown', onListContinuationKeyDown, true);
        addTrackedListener(doc, 'input', onPromptHistoryInput, true);
        addTrackedListener(doc, 'click', onPromptHistoryClick, true);
        addTrackedListener(doc, 'focusout', onPromptHistoryFocusOut, true);
        addTrackedListener(doc, 'compositionstart', onCompositionStart, true);
      }
    }

    function onRuntimeMessage(message, sender, sendResponse) {
      if (!ensureActive()) return false;
      if (!message || typeof message !== 'object') return false;
      if (message.type === MSG.PING) {
        const data = snapshot();
        if (sendResponse) sendResponse({ ok: true, at: now(), snapshot: data, generation: runtime.generation });
        return false;
      }
      if (message.type === MSG.PROBE_VISIBILITY) {
        const vis = visibilityState();
        if (sendResponse) sendResponse({ ok: true, visibility: vis, conversationId: currentConversationId(), stopActive: activeStops() });
        return false;
      }
      if (message.type === MSG.SIDEBAR_STATES) {
        applySidebarStates(message.states || {});
        if (sendResponse) sendResponse({ ok: true });
        return false;
      }
      if (message.type === MSG.APPLY_VISUAL) {
        applyVisualFlag(message);
        if (sendResponse) sendResponse({ ok: true });
        return false;
      }
      if (message.type === MSG.PROBE_VISIBILITY) {
        if (sendResponse) sendResponse({ ok: true, visibility: visibilityState() });
        return false;
      }
      return false;
    }

    function isSharePath(pathname) {
      return /^\/s(?:\/|$)/.test(typeof pathname === 'string' ? pathname : '');
    }

    function start() {
      if (isSharePath(doc.location && doc.location.pathname)) return;
      claimGeneration();
      runtime.conversationId = currentConversationId();
      runtime.promptHistoryConversationId = runtime.conversationId;
      runtime.lastTextChangeAt = now();
      bindWindowListeners();
      setupObservers();
      if (typeof setInterval === 'function') {
        const checkMs = (cfg.driving && cfg.driving.lifecycleCheckMs) || 15000;
        runtime.lifecycleTimer = setInterval(() => { ensureActive(); }, checkMs);
      }
      if (chromeApi && chromeApi.storage && chromeApi.storage.onChanged) {
        addTrackedChromeListener(chromeApi.storage.onChanged, (changes, areaName) => {
          if (!ensureActive()) return;
          const key = Muse.constants.STORAGE_KEY.SETTINGS;
          if (areaName === 'local' && changes && changes[key]) {
            try {
              const normalized = Muse.settings.normalize(changes[key].newValue);
              setPromptHistoryEnabled(!!(normalized.global.promptHistory
                && normalized.global.promptHistory.enabled));
              setListContinuationEnabled(!!(normalized.global.listContinuation
                && normalized.global.listContinuation.enabled));
            } catch (err) { /* ignore */ }
          }
        });
      }
      storageGet([Muse.constants.STORAGE_KEY.THREAD_NAMES, Muse.constants.STORAGE_KEY.SETTINGS]).then((values) => {
        if (!ensureActive()) return;
        const map = values && values[Muse.constants.STORAGE_KEY.THREAD_NAMES];
        if (map && typeof map === 'object') runtime.learnedNames = Object.assign({}, map);
        try {
          const normalized = Muse.settings.normalize(values && values[Muse.constants.STORAGE_KEY.SETTINGS]);
          setPromptHistoryEnabled(!!(normalized.global.promptHistory
            && normalized.global.promptHistory.enabled));
          setListContinuationEnabled(!!(normalized.global.listContinuation
            && normalized.global.listContinuation.enabled));
        } catch (err) { /* ignore */ }
        const data = snapshot();
        sendSnapshot('start', true);
        learnThreadNames();
        paintRows();
        ensurePolling(isActiveState(data));
      });
      if (chromeApi && chromeApi.runtime && chromeApi.runtime.onMessage) {
        addTrackedChromeListener(chromeApi.runtime.onMessage, onRuntimeMessage);
      }
      send({ type: MSG.CONTENT_READY, at: now(), conversationId: runtime.conversationId });
    }

    return {
      start,
      snapshot,
      sendSnapshot,
      applySidebarStates,
      applyVisualFlag,
      paintRows,
      learnThreadNames,
      classifyFailure: classifyFailureLocal,
      approvalCards,
      onRuntimeMessage,
      onUserStopClick,
      onPromptHistoryKeyDown,
      onPromptHistoryInput,
      setPromptHistoryEnabled,
      onListContinuationKeyDown,
      setListContinuationEnabled,
      onPushWake,
      ensurePolling,
      stopPolling,
      setupObservers,
      isActiveState,
      runtime,
      ensureActive,
      retire,
      stop: () => {
        retire('stopped');
      }
    };
  }

  Muse.content = { createRuntime, GLYPHS };

  if (typeof document !== 'undefined' && typeof chrome !== 'undefined'
    && chrome && chrome.runtime && chrome.runtime.id) {
    if (Muse.content.__installed) return;
    Muse.content.__installed = true;
    try {
      const runtime = createRuntime({ document, window, chrome });
      Muse.content.runtime = runtime;
      runtime.start();
    } catch (err) {
      Muse.content.__installed = false;
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
