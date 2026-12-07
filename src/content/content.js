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
      pendingSend: false
    };

    /* ------------------------------------------------------------------ */
    /* ------------------------------------------------------------------ */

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
      }
      const messages = messagesSnapshot();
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
        return;
      }
      const hadFavicon = originalFaviconHref() !== null;
      setFavicon(true, color);
      if (!hadFavicon && cfg.visual.titleFallback) setTitlePrefix(true, '●');
      runtime.visual.active = true;
      runtime.visual.kind = message.kind || STATE.DONE_UNREAD;
    }

    function clearVisualOnVisible() {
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
      if (runtime.wakeTimer) clearTimeout(runtime.wakeTimer);
      runtime.wakeTimer = setTimeout(() => {
        runtime.wakeTimer = null;
        send({ type: MSG.PUSH_WAKE, at: now(), conversationId: currentConversationId() });
        sendSnapshot('push', true);
      }, cfg.driving.pushWakeDebounceMs);
    }

    function onUserStopClick(event) {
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

    function bindWindowListeners() {
      if (!win || typeof win.addEventListener !== 'function') return;
      win.addEventListener('message', (event) => {
        if (!event || event.source !== win) return;
        const data = event.data;
        if (!data || typeof data !== 'object') return;
        if (data.type !== 'wake') return;
        onPushWake();
      });
      win.addEventListener('click', onUserStopClick, true);
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', () => {
          const vis = visibilityState();
          send({ type: MSG.VISIBILITY, at: now(), visibility: vis, conversationId: currentConversationId(), focused: false });
          if (vis.visible) {
            sendSnapshot('visible', true);
            send({ type: MSG.SIDEBAR_STATES_REQUEST, at: now() });
          }
        });
        doc.addEventListener('focus', () => clearVisualOnVisible(), true);
        doc.addEventListener('keydown', () => {  }, true);
      }
      win.addEventListener('focus', () => clearVisualOnVisible());
    }

    function onRuntimeMessage(message, sender, sendResponse) {
      if (!message || typeof message !== 'object') return false;
      if (message.type === MSG.PING) {
        const data = snapshot();
        if (sendResponse) sendResponse({ ok: true, at: now(), snapshot: data });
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
      runtime.conversationId = currentConversationId();
      runtime.lastTextChangeAt = now();
      bindWindowListeners();
      setupObservers();
      storageGet(Muse.constants.STORAGE_KEY.THREAD_NAMES).then((values) => {
        const map = values && values[Muse.constants.STORAGE_KEY.THREAD_NAMES];
        if (map && typeof map === 'object') runtime.learnedNames = Object.assign({}, map);
        const data = snapshot();
        sendSnapshot('start', true);
        learnThreadNames();
        paintRows();
        ensurePolling(isActiveState(data));
      });
      if (chromeApi && chromeApi.runtime && chromeApi.runtime.onMessage) {
        chromeApi.runtime.onMessage.addListener(onRuntimeMessage);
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
      onPushWake,
      ensurePolling,
      stopPolling,
      setupObservers,
      isActiveState,
      runtime,
      stop: () => {
        stopPolling();
        for (const key of Object.keys(runtime.observers)) {
          if (runtime.observers[key]) runtime.observers[key].disconnect();
        }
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
