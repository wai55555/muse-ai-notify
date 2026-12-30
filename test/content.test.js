'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSandbox, createFakeChrome, h, SHARED_FILES } = require('./harness');
const { buildMuseDom } = require('./fixtures/muse-dom');

const CONTENT_FILES = SHARED_FILES.concat(['src/content/content.js']);

function loadContent(doc, options) {
  const opts = options || {};
  const chromeMessages = [];
  const fake = createFakeChrome({
    local: opts.local,
    onRuntimeMessage: (message) => {
      chromeMessages.push(message);
      return opts.onRuntimeMessage ? opts.onRuntimeMessage(message) : { ok: true };
    }
  });
  const sent = [];
  const windowListeners = {};
  const fakeWindow = {
    location: { origin: 'https://muse.ai', pathname: doc.location.pathname },
    addEventListener(type, handler) {
      if (!windowListeners[type]) windowListeners[type] = [];
      windowListeners[type].push(handler);
    },
    removeEventListener(type, handler) {
      if (!windowListeners[type]) return;
      windowListeners[type] = windowListeners[type].filter((item) => item !== handler);
    },
    postMessage(message) { sent.push(message); },
    MutationObserver: class MutationObserver {
      constructor() {}
      observe() {}
      disconnect() {}
    }
  };
  const sandbox = createSandbox({ document: doc, window: fakeWindow, files: CONTENT_FILES });
  sandbox.chrome = fake.chrome;
  doc.defaultView = fakeWindow;
  if (typeof fakeWindow.getComputedStyle !== 'function') {
    fakeWindow.getComputedStyle = () => ({
      lineHeight: '20px', fontSize: '16px', paddingTop: '0px', paddingBottom: '0px',
      paddingLeft: '0px', paddingRight: '0px', width: '300px', whiteSpace: 'pre-wrap'
    });
  }
  const config = sandbox.Muse.config;
  if (opts.contentPollMs) config.driving.contentPollMs = opts.contentPollMs;
  config.listContinuation = config.listContinuation || { markerDelayMs: 0, verifyDelayMs: 300 };
  if (opts.markerDelayMs !== undefined) config.listContinuation.markerDelayMs = opts.markerDelayMs;
  config.listContinuation.verifyDelayMs = opts.verifyDelayMs !== undefined ? opts.verifyDelayMs : 2;
  config.listContinuation.checkpointDelaysMs = Array.isArray(opts.checkpointDelaysMs)
    ? opts.checkpointDelaysMs.slice()
    : [config.listContinuation.verifyDelayMs];
  const runtime = sandbox.Muse.content.createRuntime({
    document: doc,
    window: fakeWindow,
    chrome: fake.chrome,
    now: () => clock.value,
    config
  });
  const clock = { value: 1_000_000 };
  return {
    Muse: sandbox.Muse,
    runtime,
    fakeWindow,
    chrome: fake.chrome,
    fake,
    sent,
    chromeMessages,
    windowListeners,
    clock,
    dispatchWindow(type, event) {
      for (const handler of windowListeners[type] || []) handler(event);
    }
  };
}

function installTextareaGeometry(doc, options) {
  const opts = options || {};
  const win = doc.defaultView;
  const style = opts.style !== undefined ? opts.style : {
    lineHeight: '20px', fontSize: '16px', paddingTop: '0px', paddingBottom: '0px',
    paddingLeft: '0px', paddingRight: '0px', width: '300px', whiteSpace: 'pre-wrap'
  };
  if (win) win.getComputedStyle = () => style;
  const lineHeightValue = opts.lineHeight !== undefined
    ? opts.lineHeight
    : (style && parseFloat(style.lineHeight) ? parseFloat(style.lineHeight) : 20);
  const config = {
    firstTop: opts.firstTop !== undefined ? opts.firstTop : 10,
    cursorTop: opts.cursorTop !== undefined ? opts.cursorTop : 10,
    lineHeight: lineHeightValue,
    mirrorHeight: opts.mirrorHeight,
    markerInvalid: !!opts.markerInvalid,
    markerZero: !!opts.markerZero,
    markerOutside: !!opts.markerOutside,
    mirrorInvalid: !!opts.mirrorInvalid,
    probeTop: opts.probeTop,
    probeHeight: opts.probeHeight,
    probeInvalid: !!opts.probeInvalid
  };
  doc.__mirrorConfig = config;
  if (!doc.__mirrorStubbed) {
    doc.__mirrorStubbed = true;
    const originalCreate = doc.createElement.bind(doc);
    doc.createElement = (tag) => {
      const lower = String(tag).toLowerCase();
      if (lower === 'div' && doc.__mirrorConfig) {
        doc.__mirrorCreateCount = (doc.__mirrorCreateCount || 0) + 1;
        const node = h('div', {});
        node.style = {};
        doc.__lastMirror = node;
        doc.__lastProbeAudit = null;
        doc.__mirrorSpanIndex = 0;
        node.getBoundingClientRect = () => {
          const cfg = doc.__mirrorConfig;
          if (cfg.mirrorInvalid) return { top: NaN, height: 0, width: 0 };
          return {
            top: cfg.firstTop,
            height: cfg.mirrorHeight !== undefined ? cfg.mirrorHeight : cfg.lineHeight,
            width: 100
          };
        };
        return node;
      }
      if (lower === 'span' && doc.__mirrorConfig) {
        const node = h('span', {}, ['\u200b']);
        const spanIndex = typeof doc.__mirrorSpanIndex === 'number' ? doc.__mirrorSpanIndex : 0;
        doc.__mirrorSpanIndex = spanIndex + 1;
        node.getBoundingClientRect = () => {
          const cfg = doc.__mirrorConfig;
          if (spanIndex > 0 && cfg.probeTop !== undefined) {
            const probeMirror = node.parentElement;
            doc.__lastProbeAudit = {
              text: node.textContent,
              mirrorText: probeMirror ? probeMirror.textContent : null
            };
            if (cfg.probeInvalid) return { top: NaN, height: 0, width: 0 };
            return {
              top: cfg.probeTop,
              height: cfg.probeHeight !== undefined ? cfg.probeHeight : cfg.lineHeight,
              width: 8
            };
          }
          if (cfg.markerInvalid) return { top: NaN, height: 0, width: 0 };
          if (cfg.markerZero) return { top: cfg.cursorTop, height: 0, width: 0 };
          if (cfg.markerOutside) return { top: cfg.cursorTop + 100, height: cfg.lineHeight, width: 1 };
          return { top: cfg.cursorTop, height: cfg.lineHeight, width: 1 };
        };
        return node;
      }
      return originalCreate(tag);
    };
  }
  return config;
}

function applyTextareaNewline(area) {
  const at = area.selectionStart;
  const end = area.selectionEnd;
  area.value = area.value.slice(0, at) + '\n' + area.value.slice(end);
  area.selectionStart = area.selectionEnd = at + 1;
}

async function settleListTimers() {
  await new Promise((resolve) => setTimeout(resolve, 15));
}

test('returns only allow-listed snapshot fields (REQ-0.7)', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  const snap = ctx.runtime.snapshot();
  assert.equal(snap.type, 'dom-snapshot');
  assert.equal(snap.conversationId, 'conv-alpha-123');
  assert.equal(snap.hasLog, true);
  assert.equal(snap.stopActive, 0);
  assert.equal(snap.rows.length, 3);
  assert.equal(snap.healthCode, 'ok');
  const json = JSON.stringify(snap);
  assert.equal(json.includes('make an image'), false);
  assert.equal(json.includes('here you go'), false);
  assert.equal(json.includes('Alpha chat'), false);
  assert.ok(snap.messages.lastAssistantHash);
});

test('paints the sidebar with CSS attributes without changing row textContent (REQ-4.3)', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  const before = doc.rows.children[0].textContent;

  ctx.runtime.learnThreadNames();
  ctx.clock.value += 1500;
  ctx.runtime.learnThreadNames();

  ctx.runtime.applySidebarStates({ 'conv-alpha-123': 'waiting' });
  const activeRow = doc.rows.children[0];
  assert.equal(activeRow.getAttribute('data-muse-ext-state'), 'waiting');
  assert.equal(activeRow.getAttribute('data-muse-ext-conversation-id'), 'conv-alpha-123');
  assert.equal(activeRow.textContent, before, 'textContent は変更しない');

  const duplicateRow = doc.rows.children[2];
  assert.equal(duplicateRow.getAttribute('data-muse-ext-ambiguous'), '1');
  assert.equal(duplicateRow.getAttribute('data-muse-ext-state'), null);

  ctx.runtime.applySidebarStates({ 'conv-alpha-123': 'idle' });
  assert.equal(activeRow.getAttribute('data-muse-ext-state'), null);

  const styles = doc.querySelectorAll('#muse-ext-style');
  assert.equal(styles.length, 1);
  assert.ok(styles[0].textContent.includes('::after'));
  assert.ok(styles[0].textContent.includes('running'));
  assert.ok(styles[0].textContent.includes('waiting'));
  assert.ok(styles[0].textContent.includes('done-unread'));
});

test('resolves inactive row states from learned row names (REQ-4.2)', () => {
  const doc = buildMuseDom({ rowNames: ['Alpha chat', 'Beta chat'] });
  const ctx = loadContent(doc);
  ctx.runtime.learnThreadNames();
  ctx.clock.value += 1500;
  ctx.runtime.learnThreadNames();
  const stored = ctx.fake.storage.local._data();
  assert.equal(stored.threadNameMap['Alpha chat'], 'conv-alpha-123');

  ctx.runtime.runtime.learnedNames = { 'Alpha chat': 'conv-alpha-123', 'Beta chat': 'conv-beta-456' };
  ctx.runtime.applySidebarStates({ 'conv-alpha-123': 'running', 'conv-beta-456': 'done-unread' });
  assert.equal(doc.rows.children[0].getAttribute('data-muse-ext-state'), 'running');
  assert.equal(doc.rows.children[1].getAttribute('data-muse-ext-state'), 'done-unread');
});

test('captures the baseline on run start and exposes the armed flag (REQ-2.1)', () => {
  const doc = buildMuseDom({ stopButtons: ['active'], messages: [{ id: 'm0', role: 'user', text: 'hi' }] });
  const ctx = loadContent(doc);
  const first = ctx.runtime.snapshot();
  assert.equal(first.stopActive, 1);
  assert.equal(first.runArmed, true);
  assert.equal(ctx.runtime.runtime.runBaseline.messageIds.length, 1);

  const composer = doc.querySelector('[data-hatch-composer-root]');
  const stop = doc.querySelector('[data-testid="hatch-composer-stop-button"]');
  stop.parentElement.removeChild(stop);
  const message = h('div', { 'data-message-item': 'true', 'data-message-id': 'm1', 'data-message-role': 'assistant' }, ['done']);
  doc.log.appendChild(message);
  ctx.runtime.snapshot();
  ctx.clock.value += 3000;
  const second = ctx.runtime.snapshot();
  assert.equal(second.stopActive, 0);
  assert.equal(second.runArmed, true);
  assert.equal(second.messages.lastAssistantId, 'm1');
  assert.ok(second.messages.textStableMs >= 3000);
  void composer;
});

test('captures and records a user Stop (REQ-2.3)', () => {
  const doc = buildMuseDom({ stopButtons: ['active'] });
  const ctx = loadContent(doc);
  const stop = doc.querySelector('[data-testid="hatch-composer-stop-button"]');
  ctx.runtime.onUserStopClick({ type: 'click', target: stop });
  assert.equal(ctx.runtime.runtime.userStopSeq, 1);
  const userStopMessage = ctx.chromeMessages.find((message) => message.type === 'user-stop');
  assert.ok(userStopMessage, 'user-stop を SW へ送る');
  assert.equal(userStopMessage.seq, 1);
});

test('classifies failure only from scoped surfaces and sends codes only (REQ-2.11 / REQ-0.7)', () => {
  const doc = buildMuseDom({ errorNoticeText: 'You are out of credits' });
  const ctx = loadContent(doc);
  const snap = ctx.runtime.snapshot();
  assert.equal(snap.failure.code, 'quota');
  assert.equal(JSON.stringify(snap).includes('out of credits'), false);
});

test('detects new media and readiness, and marks multiple candidates undetermined (REQ-3.14 / REQ-3.17)', () => {
  const doc = buildMuseDom({
    stopButtons: ['active'],
    messages: [
      { id: 'm0', role: 'user', text: 'draw' },
      { id: 'm1', role: 'assistant', text: '', media: [{ type: 'image', src: 'https://cdn/old.png' }] }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.snapshot();
  const stopped = doc.querySelector('[data-testid="hatch-composer-stop-button"]');
  stopped.parentElement.removeChild(stopped);

  ctx.clock.value += 5000;
  let snap = ctx.runtime.snapshot();
  assert.equal(snap.media.candidates, 0);
  assert.equal(snap.media.readyAll, false);

  const wrapper = h('div', { 'data-testid': 'hatch-chat-attachment-presentation-image' });
  const img = h('img', { src: 'https://cdn/new.png' });
  img.complete = true;
  img.naturalWidth = 512;
  img.naturalHeight = 512;
  wrapper.appendChild(img);
  const item = h('div', { 'data-message-item': 'true', 'data-message-id': 'm2', 'data-message-role': 'assistant' });
  item.appendChild(wrapper);
  doc.log.appendChild(item);
  ctx.clock.value += 2000;
  snap = ctx.runtime.snapshot();
  assert.equal(snap.media.candidates, 1);
  assert.equal(snap.media.readyAll, true);

  const wrapper2 = h('div', { 'data-testid': 'hatch-chat-attachment-presentation-image' });
  const img2 = h('img', { src: 'https://cdn/new2.png' });
  img2.complete = true;
  img2.naturalWidth = 512;
  img2.naturalHeight = 512;
  wrapper2.appendChild(img2);
  const item2 = h('div', { 'data-message-item': 'true', 'data-message-id': 'm3', 'data-message-role': 'assistant' });
  item2.appendChild(wrapper2);
  doc.log.appendChild(item2);
  snap = ctx.runtime.snapshot();
  assert.equal(snap.media.ambiguous, 'multiple-media');
});

test('applies favicon/title visual flags and restores them on visibility (REQ-7.6 / REQ-7.7 / REQ-7.8)', () => {
  const withFavicon = buildMuseDom({});
  const link = withFavicon.createElement('link');
  link.setAttribute('rel', 'icon');
  link.setAttribute('href', 'https://muse.ai/favicon.ico');
  withFavicon.head.appendChild(link);
  const ctx = loadContent(withFavicon);
  const originalTitle = withFavicon.querySelector('title').textContent;

  ctx.runtime.applyVisualFlag({ on: true, kind: 'done-unread' });
  const href = link.getAttribute('href');
  assert.ok(href.indexOf('data:image/svg+xml') === 0);
  assert.equal(withFavicon.querySelector('title').textContent, originalTitle, 'favicon がある場合は title を触らない');

  ctx.runtime.applyVisualFlag({ on: false });
  assert.equal(link.getAttribute('href'), 'https://muse.ai/favicon.ico');

  const noFavicon = buildMuseDom({});
  const ctx2 = loadContent(noFavicon);
  const titleTextNode = noFavicon.querySelector('title').firstChild;
  ctx2.runtime.applyVisualFlag({ on: true, kind: 'done-unread' });
  assert.equal(titleTextNode.nodeValue.indexOf('●'), 0);
  ctx2.runtime.applyVisualFlag({ on: false });
  assert.equal(titleTextNode.nodeValue, 'muse.ai');
});

test('uses MAIN-world wakes only as a debounced re-query trigger (REQ-1.5 / REQ-3.1)', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.onPushWake();
  ctx.runtime.onPushWake();
  assert.equal(ctx.sent.filter((message) => message.type === 'push-wake').length, 0);
});

test('handles runtime messages for visibility, sidebar state, and visual flags (REQ-5.15 / REQ-4.6 / REQ-7.6)', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  const replies = [];
  ctx.runtime.onRuntimeMessage({ type: 'probe-visibility' }, null, (response) => replies.push(response));
  assert.equal(replies[0].ok, true);
  assert.equal(replies[0].visibility.visible, true);
  assert.equal(replies[0].conversationId, 'conv-alpha-123');
  assert.equal(replies[0].stopActive, 0);

  ctx.runtime.onRuntimeMessage({ type: 'sidebar-states', states: { 'conv-alpha-123': 'running' } }, null, (response) => replies.push(response));
  assert.equal(doc.rows.children[0].getAttribute('data-muse-ext-state'), 'running');

  ctx.runtime.onRuntimeMessage({ type: 'apply-visual', on: true, kind: 'done-unread' }, null, (response) => replies.push(response));
  assert.equal(ctx.runtime.runtime.visual.active, true);
  ctx.runtime.onRuntimeMessage({ type: 'apply-visual', on: false }, null, (response) => replies.push(response));
  assert.equal(ctx.runtime.runtime.visual.active, false);

  assert.equal(ctx.runtime.onRuntimeMessage({ type: 'unknown' }, null, () => {}), false);
});

test('sends push-wake after the debounce window (REQ-1.5 / REQ-3.1)', async () => {
  const doc = buildMuseDom({});
  const fake = createFakeChrome({ onRuntimeMessage: () => ({ ok: true }) });
  const messages = [];
  fake.chrome.runtime.sendMessage = (message, callback) => {
    messages.push(message);
    if (callback) callback({ ok: true });
  };
  const sandbox = createSandbox({ document: doc, window: { location: { pathname: doc.location.pathname } }, files: CONTENT_FILES });
  sandbox.chrome = fake.chrome;
  const config = sandbox.Muse.config;
  config.driving.pushWakeDebounceMs = 10;
  const runtime = sandbox.Muse.content.createRuntime({
    document: doc,
    window: { location: { origin: 'https://muse.ai' }, addEventListener() {}, MutationObserver: class { observe() {} disconnect() {} } },
    chrome: fake.chrome,
    now: () => 1000,
    config
  });
  runtime.onPushWake();
  runtime.onPushWake();
  assert.equal(messages.filter((message) => message.type === 'push-wake').length, 0);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(messages.filter((message) => message.type === 'push-wake').length, 1, 'デバウンスで 1 回にまとめる');
});

test('polls only while active and stops after the run ends (REQ-1.5 / REQ-1.10)', async () => {
  const doc = buildMuseDom({ stopButtons: ['active'] });
  const ctx = loadContent(doc, { contentPollMs: 10 });
  const snap = ctx.runtime.snapshot();
  assert.equal(ctx.runtime.isActiveState(snap), true);
  ctx.runtime.ensurePolling(true);
  assert.notEqual(ctx.runtime.runtime.pollTimer, null);
  const firstCount = ctx.chromeMessages.length;
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.ok(ctx.chromeMessages.length > firstCount, '活動中はポーリングでスナップショットを送る');

  const stop = doc.querySelector('[data-testid="hatch-composer-stop-button"]');
  stop.parentElement.removeChild(stop);
  ctx.clock.value += 5000;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(ctx.runtime.runtime.pollTimer, null);
  ctx.runtime.stop();
});

test('includes approval cards and dead-shell detection in the snapshot', () => {
  const doc = buildMuseDom({ approvalCard: { buttons: ['拒否', '許可'] } });
  const ctx = loadContent(doc);
  const snap = ctx.runtime.snapshot();
  assert.equal(snap.approvalsDom.length, 1);
  assert.equal(snap.approvalsDom[0].surface, 'card');
  assert.equal(snap.approvalsDom[0].hint, 'deny-pair');

  const empty = buildMuseDom({ messages: [], composer: false });
  empty.body.textContent = '';
  const ctx2 = loadContent(empty);
  const snap2 = ctx2.runtime.snapshot();
  assert.equal(snap2.deadShell, true);
  assert.equal(snap2.healthCode, 'dead-shell');
});

test('does not auto-install outside muse.ai (REQ-1.1)', () => {
  const doc = buildMuseDom({});
  const sandbox = createSandbox({ document: doc, files: CONTENT_FILES });
  assert.equal(sandbox.Muse.content.runtime, undefined);
});

test('marks completion undetermined when the next user message arrives before a result (REQ-3.17)', () => {
  const doc = buildMuseDom({
    stopButtons: ['active'],
    messages: [{ id: 'm0', role: 'user', text: 'first' }, { id: 'm1', role: 'assistant', text: 'partial' }]
  });
  const ctx = loadContent(doc);
  ctx.runtime.snapshot(); // arming（anchor=m0）
  const stopped = doc.querySelector('[data-testid="hatch-composer-stop-button"]');
  stopped.parentElement.removeChild(stopped);
  const nextUser = h('div', { 'data-message-item': 'true', 'data-message-id': 'm2', 'data-message-role': 'user' }, ['second']);
  doc.log.appendChild(nextUser);
  ctx.clock.value += 3000;
  const snap = ctx.runtime.snapshot();
  assert.equal(snap.media.nextUserArrived, true);
  assert.equal(snap.media.ambiguous, 'next-user-message');
});

test('keeps health ok and counts messages without role/aria-label anchors (P-9)', () => {
  const doc = buildMuseDom({ omitLogAttributes: true });
  const ctx = loadContent(doc);
  const snap = ctx.runtime.snapshot();
  assert.equal(snap.messages.count, 2);
  assert.equal(snap.selectorCounts.messageItems, 2);
  assert.equal(snap.selectorCounts.logRole, 0);
  assert.equal(snap.healthCode, 'ok', 'メッセージが取れていれば検出不能にしない');
});

test('counts message roles and ids for diagnostics (P-9)', () => {
  const doc = buildMuseDom({ omitLogAttributes: true });
  const ctx = loadContent(doc);
  const snap = ctx.runtime.snapshot();
  assert.equal(snap.messageStats.total, 2);
  assert.equal(snap.messageStats.withRole, 2);
  assert.equal(snap.messageStats.user, 1);
  assert.equal(snap.messageStats.assistant, 1);
  assert.equal(snap.messageStats.withId, 2);
});

test('does not start on share pages', () => {
  for (const pathname of ['/s', '/s/shared-video/abc']) {
    const doc = buildMuseDom({ pathname });
    const ctx = loadContent(doc);
    ctx.runtime.start();
    assert.equal(ctx.chromeMessages.length, 0, pathname);
    assert.equal(ctx.runtime.runtime.pollTimer, null, pathname);
  }
});

test('keeps runStartedAt across a brief stop-button gap', () => {
  const doc = buildMuseDom({ stopButtons: ['active'], messages: [{ id: 'm0', role: 'user', text: 'hi' }] });
  const ctx = loadContent(doc);
  const first = ctx.runtime.snapshot();
  const startedAt = first.runStartedAt;
  assert.equal(typeof startedAt, 'number');

  const composer = doc.querySelector('[data-hatch-composer-root]');
  const stop = doc.querySelector('[data-testid="hatch-composer-stop-button"]');
  stop.parentElement.removeChild(stop);
  ctx.clock.value += 500;
  const absent = ctx.runtime.snapshot();
  assert.equal(absent.stopActive, 0);

  composer.appendChild(h('button', { 'data-testid': 'hatch-composer-stop-button' }));
  ctx.clock.value += 500;
  const returned = ctx.runtime.snapshot();
  assert.equal(returned.stopActive, 1);
  assert.equal(returned.runStartedAt, startedAt);

  const stopAgain = doc.querySelector('[data-testid="hatch-composer-stop-button"]');
  stopAgain.parentElement.removeChild(stopAgain);
  ctx.clock.value += 2500;
  assert.equal(ctx.runtime.snapshot().stopActive, 0);
  ctx.clock.value += 2500;
  assert.equal(ctx.runtime.snapshot().stopActive, 0);
  composer.appendChild(h('button', { 'data-testid': 'hatch-composer-stop-button' }));
  ctx.clock.value += 1;
  const restarted = ctx.runtime.snapshot();
  assert.equal(restarted.stopActive, 1);
  assert.notEqual(restarted.runStartedAt, startedAt, 'a gap beyond the grace period starts a new run');
});

/* Prompt history (v1.2): in-memory per-conversation recall via ArrowUp/Down. */

function addEditable(doc, text) {
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = h('div', { contenteditable: 'true' }, [text || '']);
  editable.selectionStart = 0;
  editable.selectionEnd = 0;
  composer.appendChild(editable);
  const win = doc.defaultView;
  if (win) {
    if (typeof win.getComputedStyle !== 'function') {
      win.getComputedStyle = () => ({ lineHeight: '20px', fontSize: '16px', paddingTop: '0px' });
    }
    win.getSelection = () => {
      const textValue = String(editable.textContent || '');
      const start = typeof editable.selectionStart === 'number' ? editable.selectionStart : 0;
      const before = textValue.slice(0, start);
      const lineIndex = (before.match(/\n/g) || []).length;
      const textNode = editable.childNodes[0] || editable;
      const range = {
        startContainer: textNode,
        startOffset: typeof textNode.nodeValue === 'string' ? Math.min(start, textNode.nodeValue.length) : 0,
        collapsed: true,
        getClientRects() { return [{ top: lineIndex * 20, height: 20, width: 1 }]; },
        getBoundingClientRect() { return { top: lineIndex * 20, height: 20, width: 0 }; }
      };
      return {
        rangeCount: 1,
        isCollapsed: true,
        getRangeAt: () => range,
        removeAllRanges() {},
        addRange() {}
      };
    };
    if (typeof editable.getBoundingClientRect !== 'function') {
      editable.getBoundingClientRect = () => ({ top: 0, height: 100, width: 300 });
    }
    if (typeof doc.createRange !== 'function') {
      doc.createRange = () => ({
        selectNodeContents() {},
        collapse() {},
        getClientRects() { return [{ top: 0, height: 20, width: 1 }]; },
        getBoundingClientRect() { return { top: 0, height: 20, width: 0 }; }
      });
    }
  }
  return editable;
}

function keyEvent(key, target, extra) {
  return Object.assign({
    key,
    target,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {}
  }, extra || {});
}

function historyTexts(ctx) {
  return Array.from(ctx.runtime.runtime.promptHistoryEntries).map((entry) => entry.text);
}

test('prompt history keeps at most 50 entries and collapses consecutive duplicates', () => {
  const messages = [];
  for (let i = 0; i < 55; i += 1) {
    messages.push({ id: 'u' + i, role: 'user', text: i === 10 ? 'prompt-9' : 'prompt-' + i });
  }
  const doc = buildMuseDom({ messages });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const texts = historyTexts(ctx);
  assert.equal(texts.length, 50);
  assert.equal(texts[0], 'prompt-4');
  assert.equal(texts[texts.length - 1], 'prompt-54');
  for (let i = 1; i < texts.length; i += 1) assert.notEqual(texts[i], texts[i - 1]);
});

test('prompt history browses older and newer entries and restores the draft', () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'first prompt' },
      { id: 'u2', role: 'user', text: 'second prompt' }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, 'my draft');
  editable.selectionStart = 0;

  let event = keyEvent('ArrowUp', editable);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  assert.equal(editable.textContent, 'second prompt');

  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  assert.equal(editable.textContent, 'first prompt');
  const oldest = keyEvent('ArrowUp', editable);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(oldest), false, 'at the oldest entry Up is not consumed');
  assert.equal(oldest.defaultPrevented, false);
  assert.equal(editable.textContent, 'first prompt', 'at the oldest entry Up changes nothing');

  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowDown', editable)), true);
  assert.equal(editable.textContent, 'second prompt');

  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowDown', editable)), true);
  assert.equal(editable.textContent, 'my draft', 'past the newest entry the draft is restored');
  assert.equal(ctx.runtime.runtime.promptNav, null);
});

test('browsing is position-independent but entry requires the first line', () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: 'beta' }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, 'line one\nline two');
  editable.selectionStart = 9; // second line: must not enter history
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), false);
  assert.equal(editable.textContent, 'line one\nline two');

  editable.selectionStart = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  assert.equal(editable.textContent, 'beta');
  editable.selectionStart = 2; // move caret into the middle while browsing
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  assert.equal(editable.textContent, 'alpha');
});

test('a manual edit while browsing exits browsing and keeps the edit as the draft', () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: 'beta' }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, '');
  ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable));
  assert.equal(editable.textContent, 'beta');

  editable.textContent = 'beta edited';
  ctx.runtime.onPromptHistoryInput({ target: editable });
  assert.equal(ctx.runtime.runtime.promptNav, null);

  editable.selectionStart = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('Escape', editable)), true);
  assert.equal(editable.textContent, 'beta edited', 'Escape restores the edited draft');
});

test('prompt history does nothing while disabled, composing, or with modifiers', () => {
  const doc = buildMuseDom({
    messages: [{ id: 'u1', role: 'user', text: 'alpha' }]
  });
  const ctx = loadContent(doc);
  ctx.runtime.snapshot();
  assert.deepEqual(historyTexts(ctx), [], 'no harvesting while disabled');
  const editable = addEditable(doc, 'draft');
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), false);

  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  assert.deepEqual(historyTexts(ctx), ['alpha']);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable, { isComposing: true })), false);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable, { ctrlKey: true })), false);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable, { shiftKey: true })), false);
  assert.equal(editable.textContent, 'draft');
});

test('prompt history refuses to enter with attachments and fails closed on insert failure', () => {
  const doc = buildMuseDom({
    messages: [{ id: 'u1', role: 'user', text: 'alpha' }]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = addEditable(doc, 'draft');

  const attachment = h('div', { 'data-testid': 'composer-attachment-chip' });
  composer.appendChild(attachment);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), false);
  assert.equal(editable.textContent, 'draft');
  composer.removeChild(attachment);

  doc.execCommand = () => false;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), false);
  assert.equal(editable.textContent, 'draft', 'a failed insert leaves the text untouched');
  assert.equal(ctx.runtime.runtime.promptNav, null);

  const area = h('textarea', {});
  area.value = 'draft';
  area.selectionStart = 0;
  area.selectionEnd = 0;
  composer.appendChild(area);
  installTextareaGeometry(doc);
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    area.value = value;
    return true;
  };
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
  assert.equal(area.value, 'alpha', 'a textarea insert is recognized through execCommand');
});

test('prompt history strips speaker labels and resets on conversation change', () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'secret prompt body' },
      { id: 'u2', role: 'user', text: '自分:続けて' },
      { id: 'u3', role: 'user', text: '自分：続けて' },
      { id: 'u4', role: 'user', text: 'You: keep going' }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  const snap = ctx.runtime.snapshot();
  assert.deepEqual(historyTexts(ctx), ['secret prompt body', '続けて', 'keep going']);
  assert.equal(JSON.stringify(snap).includes('secret prompt body'), false);

  doc.location.pathname = '/c/conv-beta-456';
  doc.log.textContent = '';
  ctx.runtime.snapshot();
  assert.deepEqual(historyTexts(ctx), []);
});

test('prompt history strips one leading user message speaker label', () => {
  const cases = [
    { text: 'ユーザーメッセージ: body-one', expect: 'body-one', body: 'body-one' },
    { text: 'ユーザーメッセージ：body-two', expect: 'body-two', body: 'body-two' },
    { text: 'ユーザーメッセージ\nbody-three', expect: 'body-three', body: 'body-three' },
    { text: 'User message: body-four', expect: 'body-four', body: 'body-four' },
    { text: '自分: body-five', expect: 'body-five', body: 'body-five' },
    { text: 'body-six', expect: 'body-six', body: 'body-six' },
    { text: 'ユーザーメッセージ: ユーザーメッセージ: body-seven', expect: 'ユーザーメッセージ: body-seven', body: 'body-seven' },
    { text: 'ユーザーメッセージ: ユーザーメッセージ\nbody-eight', expect: 'ユーザーメッセージ\nbody-eight', body: 'body-eight' },
    { text: 'ユーザーメッセージ\nユーザーメッセージ: body-nine', expect: 'ユーザーメッセージ: body-nine', body: 'body-nine' },
    { text: 'you: body-ten', expect: 'you: body-ten', body: 'body-ten' },
    { text: 'me: body-eleven', expect: 'me: body-eleven', body: 'body-eleven' },
    { text: 'USER MESSAGE: body-twelve', expect: 'USER MESSAGE: body-twelve', body: 'body-twelve' },
    { text: 'ユーザーメッセージ\n:body-thirteen', expect: ':body-thirteen', body: 'body-thirteen' },
    { text: 'User message\n:body-fourteen', expect: ':body-fourteen', body: 'body-fourteen' },
    { text: 'ユーザーメッセージ\n：body-fifteen', expect: '：body-fifteen', body: 'body-fifteen' },
    { text: 'You\n:30 meeting', expect: ':30 meeting', body: '30 meeting' },
    { text: '自分: You\nbody-sixteen', expect: 'You\nbody-sixteen', body: 'body-sixteen' },
    { text: 'Me: body-seventeen', expect: 'body-seventeen', body: 'body-seventeen' },
    { text: 'Me\nbody-eighteen', expect: 'body-eighteen', body: 'body-eighteen' }
  ];
  for (const row of cases) {
    const doc = buildMuseDom({
      messages: [{ id: 'u1', role: 'user', text: row.text }]
    });
    const ctx = loadContent(doc);
    ctx.runtime.setPromptHistoryEnabled(true);
    const snap = ctx.runtime.snapshot();
    assert.deepEqual(historyTexts(ctx), [row.expect], row.text);
    assert.equal(JSON.stringify(snap).includes(row.body), false, row.text + ': body text is not in the snapshot');
  }
});

test('prompt history keeps 50 entries without an initial-load cap', () => {
  const messages = [];
  for (let i = 0; i < 60; i += 1) {
    messages.push({ id: 'u' + i, role: 'user', text: 'ユーザーメッセージ: prompt-' + i });
  }
  const doc = buildMuseDom({ messages });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const texts = historyTexts(ctx);
  assert.equal(texts.length, 50);
  assert.equal(texts[0], 'prompt-10');
  assert.equal(texts[49], 'prompt-59');
});

function userItem(id, text) {
  return h('div', {
    'data-message-item': 'true',
    'data-message-id': id,
    'data-message-role': 'user'
  }, [h('div', {}, [text])]);
}

test('prompt history syncs incrementally and keeps order when older messages load', () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u2', role: 'user', text: 'beta' },
      { id: 'u3', role: 'user', text: 'gamma' }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  assert.deepEqual(historyTexts(ctx), ['beta', 'gamma']);

  const first = userItem('u1', 'alpha');
  doc.log.insertBefore(first, doc.log.childNodes[0] || null);
  ctx.runtime.snapshot();
  assert.deepEqual(historyTexts(ctx), ['alpha', 'beta', 'gamma']);

  doc.log.appendChild(userItem('u4', 'delta'));
  ctx.runtime.snapshot();
  ctx.runtime.snapshot();
  assert.deepEqual(historyTexts(ctx), ['alpha', 'beta', 'gamma', 'delta']);
});

test('disabling prompt history discards it and re-enabling resyncs only new prompts', () => {
  const doc = buildMuseDom({
    messages: [{ id: 'u1', role: 'user', text: 'alpha' }]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  assert.deepEqual(historyTexts(ctx), ['alpha']);

  ctx.runtime.setPromptHistoryEnabled(false);
  assert.deepEqual(historyTexts(ctx), [], 'history is discarded on disable');

  doc.log.appendChild(userItem('u2', 'beta while off'));
  ctx.runtime.snapshot();
  ctx.runtime.setPromptHistoryEnabled(true);
  assert.deepEqual(historyTexts(ctx), [], 'prompts sent while off are not harvested on re-enable');

  doc.log.appendChild(userItem('u3', 'gamma after on'));
  ctx.runtime.snapshot();
  assert.deepEqual(historyTexts(ctx), ['gamma after on']);
});

test('enabling prompt history resyncs immediately without a snapshot', () => {
  const doc = buildMuseDom({
    messages: [{ id: 'u1', role: 'user', text: 'alpha' }]
  });
  const ctx = loadContent(doc);
  assert.equal(ctx.runtime.runtime.promptHistoryEnabled, false);
  ctx.runtime.setPromptHistoryEnabled(true);
  assert.deepEqual(historyTexts(ctx), ['alpha']);
});

test('browsing survives a history sync and keeps the draft', () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: 'beta' }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, 'keep me');
  editable.selectionStart = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  assert.equal(editable.textContent, 'beta');

  doc.log.appendChild(userItem('u3', 'gamma'));
  ctx.runtime.snapshot();
  assert.notEqual(ctx.runtime.runtime.promptNav, null, 'sync does not cancel browsing');

  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowDown', editable)), true);
  assert.equal(editable.textContent, 'gamma');
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowDown', editable)), true);
  assert.equal(editable.textContent, 'keep me', 'the stashed draft survives the sync');
});

test('prompt history refuses to enter after a conversation change before snapshot', () => {
  const doc = buildMuseDom({
    messages: [{ id: 'u1', role: 'user', text: 'alpha' }]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, '');
  doc.location.pathname = '/c/conv-beta-456';
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), false);
  assert.equal(editable.textContent, '');
  assert.deepEqual(historyTexts(ctx), []);
});

test('contenteditable path: block-aware first line, execCommand insert, caret end, listener releases', async () => {
  const doc = buildMuseDom({
    messages: [{ id: 'u1', role: 'user', text: 'alpha' }]
  });
  const ctx = loadContent(doc);
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = h('div', { contenteditable: 'true' }, [
    h('div', {}, ['first line']),
    h('div', {}, ['second line'])
  ]);
  composer.appendChild(editable);
  const firstText = editable.children[0].children[0];
  const secondText = editable.children[1].children[0];
  // Real DOM `children` contains elements only; `childNodes` has the text nodes.
  for (const node of [editable, editable.children[0], editable.children[1]]) {
    Object.defineProperty(node, 'childNodes', { value: node.children.slice(), configurable: true });
    Object.defineProperty(node, 'children', {
      value: node.children.filter((child) => child.nodeType === 1),
      configurable: true
    });
  }
  const makeCaret = (startContainer, startOffset, top) => ({
    startContainer,
    startOffset,
    collapsed: true,
    getClientRects() { return [{ top, height: 20, width: 0 }]; },
    getBoundingClientRect() { return { top, height: 20, width: 0 }; }
  });
  let caret = makeCaret(secondText, 2, 20);
  let collapsedToEnd = false;
  ctx.fakeWindow.getComputedStyle = () => ({ lineHeight: '20px', fontSize: '16px', paddingTop: '0px' });
  editable.getBoundingClientRect = () => ({ top: 0, height: 100, width: 300 });
  ctx.fakeWindow.getSelection = () => ({
    rangeCount: 1,
    getRangeAt: () => caret,
    removeAllRanges() {},
    addRange() {}
  });
  doc.createRange = () => ({
    selectNodeContents() {},
    collapse(toEnd) { if (toEnd === false) collapsedToEnd = true; },
    setEnd() {},
    cloneRange() { return this; },
    toString() { return ''; },
    getClientRects() { return [{ top: 0, height: 20, width: 1 }]; },
    getBoundingClientRect() { return { top: 0, height: 20, width: 0 }; }
  });
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    editable.textContent = value;
    editable.dispatchEvent({ type: 'input', target: editable });
    return true;
  };

  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(historyTexts(ctx), ['alpha']);
  const fire = (type, extra) => editable.dispatchEvent(Object.assign({
    type, target: editable, preventDefault() {}, stopPropagation() {}
  }, extra || {}));

  fire('keydown', { key: 'ArrowUp' });
  assert.equal(editable.textContent, 'first linesecond line', 'second block line does not enter history');

  const emptyFirst = h('div', { contenteditable: 'true' }, [
    h('div', {}, ['']),
    h('div', {}, ['second block'])
  ]);
  composer.appendChild(emptyFirst);
  caret = makeCaret(emptyFirst.children[0].childNodes[0] || emptyFirst.children[1].children[0], 1, 20);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', emptyFirst)), false,
    'a caret in the second block is not the first line even when block one is empty');
  composer.removeChild(emptyFirst);

  caret = makeCaret(firstText, 0, 0);
  fire('keydown', { key: 'ArrowUp' });
  assert.equal(editable.textContent, 'alpha');
  assert.equal(collapsedToEnd, true, 'caret is placed at the end after insertion');
  assert.notEqual(ctx.runtime.runtime.promptNav, null, 'our own input event does not cancel browsing');

  fire('keydown', { key: 'Home' });
  assert.equal(ctx.runtime.runtime.promptNav, null, 'Home exits browsing');

  caret = makeCaret(editable, 0, 0);
  fire('keydown', { key: 'ArrowUp' });
  assert.notEqual(ctx.runtime.runtime.promptNav, null);
  fire('compositionstart');
  assert.equal(ctx.runtime.runtime.promptNav, null, 'composition start exits browsing');

  fire('keydown', { key: 'ArrowUp' });
  assert.notEqual(ctx.runtime.runtime.promptNav, null);
  fire('click');
  assert.equal(ctx.runtime.runtime.promptNav, null, 'mouse click exits browsing');

  fire('keydown', { key: 'ArrowUp' });
  assert.notEqual(ctx.runtime.runtime.promptNav, null);
  fire('focusout', { relatedTarget: null });
  assert.equal(ctx.runtime.runtime.promptNav, null, 'focus leaving the composer exits browsing');
});

test('the disable baseline survives a conversation switch while off', () => {
  const doc = buildMuseDom({
    messages: [{ id: 'u1', role: 'user', text: 'alpha' }]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  assert.deepEqual(historyTexts(ctx), ['alpha']);

  ctx.runtime.setPromptHistoryEnabled(false);
  doc.location.pathname = '/c/conv-beta-456';
  doc.log.textContent = '';
  doc.log.appendChild(userItem('u9', 'sent while off in the new chat'));
  ctx.runtime.snapshot();

  ctx.runtime.setPromptHistoryEnabled(true);
  assert.deepEqual(historyTexts(ctx), [], 'messages shown at re-enable are the baseline');

  doc.log.appendChild(userItem('u10', 'after on'));
  ctx.runtime.snapshot();
  assert.deepEqual(historyTexts(ctx), ['after on']);
});

/* List continuation (v1.3): Shift+Enter inserts the next list marker. */

function addTextarea(doc, value) {
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const area = h('textarea', {});
  area.value = value;
  area.selectionStart = value.length;
  area.selectionEnd = value.length;
  composer.appendChild(area);
  return area;
}

function stubTextareaExec(doc, area) {
  doc.execCommand = (command, ui, value) => {
    if (command === 'insertText') {
      const start = area.selectionStart;
      const end = area.selectionEnd;
      area.value = area.value.slice(0, start) + value + area.value.slice(end);
      area.selectionStart = area.selectionEnd = start + value.length;
      return true;
    }
    if (command === 'delete') {
      const start = area.selectionStart;
      const end = area.selectionEnd;
      area.value = area.value.slice(0, start) + area.value.slice(end);
      area.selectionStart = area.selectionEnd = start;
      return true;
    }
    return false;
  };
}

function shiftEnter(target, extra) {
  return keyEvent('Enter', target, Object.assign({ shiftKey: true }, extra || {}));
}

test('list continuation replaces the whole text and places the caret after the marker', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);

  assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(area)), false,
    'disabled by default in the runtime until settings are known');

  ctx.runtime.setListContinuationEnabled(true);
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  assert.equal(area.value, '- item\n- ');
  assert.equal(area.selectionStart, 9);
  assert.equal(area.selectionEnd, 9);
  await settleListTimers();
  assert.equal(area.value, '- item\n- ');
});

test('list continuation guards pass the key through untouched', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);

  assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(area, { isComposing: true })), false);
  assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(area, { ctrlKey: true })), false);
  assert.equal(ctx.runtime.onListContinuationKeyDown(keyEvent('Enter', area)), false, 'plain Enter is untouched');

  area.selectionStart = 0;
  area.selectionEnd = 2;
  assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(area)), false, 'a range selection passes through');
  area.selectionStart = area.value.length;
  area.selectionEnd = area.value.length;

  const input = h('input', { type: 'text' });
  input.value = '- item';
  input.selectionStart = input.selectionEnd = 6;
  doc.querySelector('[data-hatch-composer-root]').appendChild(input);
  assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(input)), false, 'single-line input is excluded');

  const outside = h('div', { contenteditable: 'true' }, ['- item']);
  doc.body.appendChild(outside);
  assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(outside)), false, 'outside the composer passes through');
  assert.equal(area.value, '- item');
});

test('list continuation exit deletes an empty item and failed continue restores the draft', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);

  area.value = '- item\n- ';
  area.selectionStart = area.selectionEnd = 9;
  const exitEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(exitEvent), true);
  assert.equal(area.value, '- item\n');
  assert.equal(exitEvent.defaultPrevented, true);

  area.value = '- item';
  area.selectionStart = area.selectionEnd = 6;
  doc.execCommand = () => false;
  const failed = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(failed), true);
  assert.equal(failed.defaultPrevented, true, 'a failed whole replacement is still consumed');
  assert.equal(area.value, '- item');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
});

test('list continuation uses the contenteditable selection path', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = h('div', { contenteditable: 'true' }, ['- item']);
  composer.appendChild(editable);
  const textNode = editable.childNodes[0];
  let caretRange = {
    startContainer: textNode,
    startOffset: 6,
    collapsed: true,
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; this.collapsed = true; },
    cloneRange() { return this; },
    toString() { return ''; }
  };
  let extendStart = 6;
  ctx.fakeWindow.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: true,
    getRangeAt: () => caretRange,
    removeAllRanges() {},
    addRange(range) { if (range) caretRange = range; },
    modify(direction, alter, granularity) {
      if (direction === 'extend' && alter === 'backward' && granularity === 'character') extendStart -= 1;
    }
  });
  doc.createRange = () => ({
    startContainer: null,
    startOffset: 0,
    selectNodeContents() {},
    collapse() {},
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
    cloneRange() { return this; },
    toString() { return ''; }
  });
  doc.execCommand = (command, ui, value) => {
    if (command === 'insertText') {
      textNode.nodeValue = value;
      caretRange = { startContainer: textNode, startOffset: value.length, collapsed: true, setStart(n, o) { this.startContainer = n; this.startOffset = o; }, cloneRange() { return this; }, toString() { return ''; } };
      extendStart = value.length;
      return true;
    }
    if (command === 'delete') {
      textNode.nodeValue = textNode.nodeValue.slice(0, extendStart) + textNode.nodeValue.slice(caretRange.startOffset);
      caretRange.startOffset = extendStart;
      return true;
    }
    return false;
  };

  const event = shiftEnter(editable);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  assert.equal(editable.textContent, '- item\n- ');
  assert.equal(caretRange.startOffset, 9);

  textNode.nodeValue = '- item\n- ';
  caretRange = { startContainer: textNode, startOffset: 9, collapsed: true, setStart(n, o) { this.startContainer = n; this.startOffset = o; }, cloneRange() { return this; }, toString() { return textNode.nodeValue.slice(extendStart, this.startOffset); } };
  extendStart = 9;
  assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(editable)), true);
  assert.equal(editable.textContent, '- item\n');
});

test('list continuation restores a single caret when the write fails', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);

  doc.execCommand = () => false;
  const cont = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(cont), true);
  assert.equal(cont.defaultPrevented, true);
  assert.equal(area.selectionStart, 6);
  assert.equal(area.selectionEnd, 6, 'caret stays a single point after a failed insert');
  assert.equal(area.value, '- item');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);

  const doc2 = buildMuseDom({});
  const ctx2 = loadContent(doc2);
  ctx2.runtime.setListContinuationEnabled(true);
  const area2 = addTextarea(doc2, '- a\n- ');
  area2.selectionStart = area2.selectionEnd = 6;
  doc2.execCommand = () => false;
  const exit = shiftEnter(area2);
  assert.equal(ctx2.runtime.onListContinuationKeyDown(exit), false);
  assert.equal(exit.defaultPrevented, false);
  assert.equal(area2.selectionStart, 6);
  assert.equal(area2.selectionEnd, 6, 'a failed delete does not leave the marker selected');
  assert.equal(area2.value, '- a\n- ');

  const doc3 = buildMuseDom({});
  const ctx3 = loadContent(doc3);
  ctx3.runtime.setListContinuationEnabled(true);
  const area3 = addTextarea(doc3, '- a\n- ');
  area3.selectionStart = area3.selectionEnd = 6;
  delete doc3.execCommand;
  const missing = shiftEnter(area3);
  assert.equal(ctx3.runtime.onListContinuationKeyDown(missing), false);
  assert.equal(area3.selectionStart, 6);
  assert.equal(area3.selectionEnd, 6);
});

test('list continuation guards include keyCode 229, meta and alt', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(area, { keyCode: 229 })), false);
  assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(area, { metaKey: true })), false);
  assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(area, { altKey: true })), false);
  assert.equal(area.value, '- item');
});

test('list continuation reads settings at startup and follows storage changes', async () => {
  const doc = buildMuseDom({});
  const settings = { version: 5, global: { listContinuation: { enabled: false } } };
  const ctx = loadContent(doc, { local: { settings } });
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ctx.runtime.runtime.listContinuationEnabled, false, 'startup respects an explicit OFF');

  await ctx.chrome.storage.local.set({
    settings: { version: 5, global: { listContinuation: { enabled: true } } }
  });
  assert.equal(ctx.runtime.runtime.listContinuationEnabled, true, 'onChanged enables it live');

  await ctx.chrome.storage.local.set({
    settings: { version: 5, global: { listContinuation: { enabled: false } } }
  });
  assert.equal(ctx.runtime.runtime.listContinuationEnabled, false, 'onChanged disables it live');
});

test('list continuation keeps projection intact for element containers and block midpoints', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = h('div', { contenteditable: 'true' }, ['- ', 'first']);
  composer.appendChild(editable);
  let caret = { startContainer: editable, startOffset: 1, cloneRange() { return this; }, toString() { return ''; } };
  ctx.fakeWindow.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: true,
    getRangeAt: () => caret,
    removeAllRanges() {},
    addRange() {}
  });
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    editable.textContent = value;
    return true;
  };

  const continueEvent = shiftEnter(editable);
  assert.equal(ctx.runtime.onListContinuationKeyDown(continueEvent), true,
    'an element-container caret with content after it resolves to a whole replacement');
  assert.equal(continueEvent.defaultPrevented, true);
  assert.equal(editable.textContent, '- \n- first');

  editable.textContent = '';
  editable.appendChild(h('div', {}, ['- first']));
  editable.appendChild(h('div', {}, ['second']));
  const second = editable.children[1].children[0];
  caret = { startContainer: second, startOffset: 3, cloneRange() { return this; }, toString() { return ''; } };
  assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(editable)), false,
    'a caret on the second block is not a list item line');
});

test('list continuation refuses to delete when the range cannot be extended', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = h('div', { contenteditable: 'true' }, ['- a\n- ']);
  composer.appendChild(editable);
  const textNode = editable.childNodes[0];
  const range = { startContainer: textNode, startOffset: 6, cloneRange() { return this; }, toString() { return ''; } };
  let deletes = 0;
  ctx.fakeWindow.getSelection = () => ({
    rangeCount: 1,
    getRangeAt: () => range,
    removeAllRanges() {},
    addRange() {},
    modify() { /* leaves the range collapsed */ }
  });
  doc.execCommand = (command) => { if (command === 'delete') deletes += 1; return true; };
  const event = shiftEnter(editable);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), false);
  assert.equal(event.defaultPrevented, false);
  assert.equal(deletes, 0, 'delete is not issued when the marker range was not selected');
  assert.equal(editable.textContent, '- a\n- ');
});

/* Fix tests: list continuation read-back restore */

test('list continuation restores the draft on a read-back mismatch and does not fire again', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  let disappear = true;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    if (disappear) {
      disappear = false;
      area.value = '';
      area.selectionStart = 0;
      area.selectionEnd = 0;
      return true;
    }
    const start = area.selectionStart;
    const end = area.selectionEnd;
    area.value = area.value.slice(0, start) + value + area.value.slice(end);
    area.selectionStart = area.selectionEnd = start + value.length;
    return true;
  };

  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  await settleListTimers();
  assert.equal(area.value, '- item', 'the full draft is restored after an empty read-back');
  assert.equal(area.selectionStart, 6);
  assert.equal(area.selectionEnd, 6);
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true, 'the tab disables continuation until reload');
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.path, 'list-continue');
  assert.equal(failure.stage, 'sync-verify');
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.readbackEmpty, true);
  assert.equal(failure.restored, true);

  const again = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(again), false);
  assert.equal(again.defaultPrevented, false);
  assert.equal(area.value, '- item', 'the same key does not loop or truncate the restored draft');
});

test('list continuation exit restores the draft on a read-back mismatch', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item\n- ');
  let cleared = false;
  doc.execCommand = (command, ui, value) => {
    if (command === 'delete') {
      if (!cleared) {
        cleared = true;
        area.value = '';
        area.selectionStart = 0;
        area.selectionEnd = 0;
        return true;
      }
    }
    if (command === 'insertText') {
      const start = area.selectionStart;
      const end = area.selectionEnd;
      area.value = area.value.slice(0, start) + value + area.value.slice(end);
      area.selectionStart = area.selectionEnd = start + value.length;
      return true;
    }
    return false;
  };

  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), false);
  assert.equal(event.defaultPrevented, false);
  assert.equal(area.value, '- item\n- ', 'the exit path also restores the whole draft');
  assert.equal(area.selectionStart, 9);
  assert.equal(area.selectionEnd, 9);
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
});

/* Fix tests: displayed first-line detection for prompt history entry */

function rectStub(top, height) {
  return { top, height, width: 1 };
}

function setupDisplayLineCase(options) {
  const doc = buildMuseDom({
    messages: [{ id: 'u1', role: 'user', text: 'alpha' }]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = h('div', { contenteditable: 'true' }, [options.text || '']);
  composer.appendChild(editable);
  const style = options.style === undefined
    ? { lineHeight: '20px', fontSize: '16px', paddingTop: '0px' }
    : options.style;
  ctx.fakeWindow.getComputedStyle = () => style;
  editable.getBoundingClientRect = () => options.box || { top: 10, height: 100, width: 300 };
  editable.scrollTop = options.scrollTop || 0;
  let cursorCalls = 0;
  let firstCalls = 0;
  const collapseCalls = [];
  const isCollapsed = options.collapsed !== false;
  const cursorRange = {
    startContainer: editable.childNodes[0] || editable,
    startOffset: 0,
    collapsed: isCollapsed,
    getClientRects() {
      cursorCalls += 1;
      if (options.cursorRects !== undefined) return options.cursorRects;
      return options.cursorTop === undefined ? [] : [rectStub(options.cursorTop, 20)];
    },
    getBoundingClientRect() {
      return options.cursorBox || { top: NaN, height: 0, width: 0 };
    }
  };
  ctx.fakeWindow.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: isCollapsed,
    getRangeAt: () => cursorRange,
    removeAllRanges() {},
    addRange() {}
  });
  doc.createRange = () => ({
    selectNodeContents() {},
    collapse(toEnd) { collapseCalls.push(toEnd); },
    setStart() {},
    getClientRects() {
      firstCalls += 1;
      if (options.firstRects !== undefined) return options.firstRects;
      return options.firstTop === undefined ? [] : [rectStub(options.firstTop, 20)];
    },
    getBoundingClientRect() {
      return options.firstBox || { top: NaN, height: 0, width: 0 };
    }
  });
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    editable.textContent = value;
    return true;
  };
  return {
    ctx,
    editable,
    calls: () => ({ cursorCalls, firstCalls, collapseCalls })
  };
}

test('display first line detection follows the rect table', () => {
  const table = [
    { name: 'first line', text: 'wrapped line', cursorTop: 10, firstTop: 10, expect: true },
    { name: 'second line', text: 'wrapped line', cursorTop: 30, firstTop: 10, expect: false },
    { name: 'boundary previous line', text: 'wrapped line', cursorTop: 10, firstTop: 10, expect: true },
    { name: 'boundary next line', text: 'wrapped line', cursorTop: 30, firstTop: 10, expect: false },
    { name: 'boundary midpoint', text: 'wrapped line', cursorTop: 20, firstTop: 10, expect: false },
    { name: 'no rect', text: 'wrapped line', cursorRects: [], expect: false },
    { name: 'abnormal NaN top', text: 'wrapped line', cursorRects: [rectStub(NaN, 20)], firstTop: 10, expect: false },
    { name: 'abnormal zero line height', text: 'wrapped line', cursorTop: 10, firstTop: 10, style: { lineHeight: '0px', fontSize: '16px', paddingTop: '0px' }, expect: false },
    { name: 'abnormal diff beyond box height', text: 'wrapped line', cursorTop: 200, firstTop: 10, box: { top: 10, height: 40, width: 300 }, expect: false },
    { name: 'computed style unavailable', text: 'wrapped line', cursorTop: 10, firstTop: 10, style: null, expect: false },
    { name: 'normal line-height fallback', text: 'wrapped line', cursorTop: 10, firstTop: 10, style: { lineHeight: 'normal', fontSize: '20px', paddingTop: '0px' }, expect: true },
    { name: 'first-line top fallback to box and padding', text: 'wrapped line', cursorTop: 12, firstRects: [], box: { top: 10, height: 100, width: 300 }, style: { lineHeight: '20px', fontSize: '16px', paddingTop: '2px' }, expect: true },
    { name: 'scroll keeps first-line range path', text: 'wrapped line', scrollTop: 50, cursorTop: 10, firstTop: 10, expect: true },
    { name: 'scroll disables box fallback', text: 'wrapped line', scrollTop: 50, cursorTop: 12, firstRects: [], box: { top: 10, height: 100, width: 300 }, style: { lineHeight: '20px', fontSize: '16px', paddingTop: '2px' }, expect: false },
    { name: 'negative diff beyond half line', text: 'wrapped line', cursorTop: -20, firstTop: 10, expect: false },
    { name: 'small negative diff within half line', text: 'wrapped line', cursorTop: 8, firstTop: 10, expect: true }
  ];
  for (const row of table) {
    const fixture = setupDisplayLineCase(row);
    const event = keyEvent('ArrowUp', fixture.editable);
    const entered = fixture.ctx.runtime.onPromptHistoryKeyDown(event);
    assert.equal(entered, row.expect, row.name);
    if (row.expect) {
      assert.equal(fixture.editable.textContent, 'alpha', row.name + ': latest prompt is shown');
    } else {
      assert.equal(fixture.editable.textContent, row.text, row.name + ': text is left alone');
      assert.equal(event.defaultPrevented, false, row.name + ': event passes through');
    }
    const calls = fixture.calls();
    assert.ok(calls.cursorCalls > 0, row.name + ': the caret rect path is exercised');
    if (row.cursorTop !== undefined && (row.firstTop !== undefined || row.firstRects !== undefined)) {
      assert.ok(calls.firstCalls > 0, row.name + ': the first-line rect path is exercised');
      assert.equal(calls.collapseCalls[0], true, row.name + ': the start range collapses to the start');
    }
  }
});

test('empty body may enter history even when the rect cannot be determined', () => {
  const fixture = setupDisplayLineCase({ text: '', cursorRects: [] });
  const event = keyEvent('ArrowUp', fixture.editable);
  assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), true);
  assert.equal(fixture.editable.textContent, 'alpha');
});

test('body present with no rect does not enter history', () => {
  const fixture = setupDisplayLineCase({ text: 'draft', cursorRects: [] });
  assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', fixture.editable)), false);
  assert.equal(fixture.editable.textContent, 'draft');
});

/* Fix tests: prompt history draft stash transitions */

function addHistoryArea(doc, text) {
  installTextareaGeometry(doc);
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const area = h('textarea', {});
  area.value = text || '';
  area.selectionStart = 0;
  area.selectionEnd = 0;
  composer.appendChild(area);
  return area;
}

function twoEntryDoc() {
  return buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: 'beta' }
    ]
  });
}

test('normal state with no stash: ArrowUp enters and Esc with no stash passes through', () => {
  const doc = twoEntryDoc();
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const area = addHistoryArea(doc, 'my draft');

  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
  assert.equal(area.value, 'beta');
  assert.equal(ctx.runtime.runtime.promptNav.draft, 'my draft');
  assert.equal(ctx.runtime.runtime.promptDraftStash, null);

  // Esc while browsing restores the draft and clears all holds.
  const esc = keyEvent('Escape', area);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(esc), true);
  assert.equal(area.value, 'my draft');
  assert.equal(ctx.runtime.runtime.promptNav, null);
  assert.equal(ctx.runtime.runtime.promptDraftStash, null);
  assert.equal(esc.defaultPrevented, true);

  // No browsing and no stash: Esc passes through unchanged.
  const idleEsc = keyEvent('Escape', area);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(idleEsc), false);
  assert.equal(idleEsc.defaultPrevented, false);
  assert.equal(area.value, 'my draft');
});

test('editing while browsing preserves the original draft and Esc restores it', () => {
  const doc = twoEntryDoc();
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const area = addHistoryArea(doc, 'original draft');

  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
  assert.equal(area.value, 'beta');
  area.value = 'beta edited';
  ctx.runtime.onPromptHistoryInput({ target: area });
  assert.equal(ctx.runtime.runtime.promptNav, null);
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');
  assert.equal(area.value, 'beta edited', 'the current edit stays in the input');

  const esc = keyEvent('Escape', area);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(esc), true);
  assert.equal(area.value, 'original draft');
  assert.equal(ctx.runtime.runtime.promptDraftStash, null);
  assert.equal(esc.defaultPrevented, true);
});

test('browsing aborts by click, focusout, navigation keys and IME keep the draft in stash', async () => {
  for (const route of ['click', 'focusout', 'Home', 'End', 'PageUp', 'PageDown', 'compositionstart']) {
    const doc = twoEntryDoc();
    const ctx = loadContent(doc);
    ctx.runtime.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    ctx.runtime.runtime.promptHistoryEnabled = true;
    ctx.runtime.snapshot();
    const area = addHistoryArea(doc, 'original draft');

    assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true, route + ': entry');
    assert.equal(area.value, 'beta', route + ': showing history');
    if (['Home', 'End', 'PageUp', 'PageDown'].indexOf(route) !== -1) {
      const event = keyEvent(route, area);
      assert.equal(ctx.runtime.onPromptHistoryKeyDown(event), false, route + ': nav key passes through');
    } else {
      area.dispatchEvent({ type: route, target: area, relatedTarget: null, preventDefault() {}, stopPropagation() {} });
    }
    assert.equal(ctx.runtime.runtime.promptNav, null, route + ': browsing ends');
    assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft', route + ': draft stashed');
    assert.equal(area.value, 'beta', route + ': input keeps current content');
  }
});

test('with a stash, re-entry inherits the stash and Down past the newest restores it', () => {
  const doc = twoEntryDoc();
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const area = addHistoryArea(doc, 'original draft');

  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
  area.value = 'edited';
  ctx.runtime.onPromptHistoryInput({ target: area });
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');

  area.selectionStart = 0;
  area.selectionEnd = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
  assert.equal(area.value, 'beta');
  assert.equal(ctx.runtime.runtime.promptNav.draft, 'original draft', 'inherits the stash, not the current input');

  area.selectionStart = area.value.length;
  area.selectionEnd = area.value.length;
  const down = keyEvent('ArrowDown', area);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(down), true);
  assert.equal(area.value, 'original draft');
  assert.equal(ctx.runtime.runtime.promptNav, null);
  assert.equal(ctx.runtime.runtime.promptDraftStash, null);
  assert.equal(down.defaultPrevented, true);
});

test('browsing navigation keys move entries; Down past newest restores the original draft', () => {
  const doc = twoEntryDoc();
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const area = addHistoryArea(doc, 'my draft');
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
  assert.equal(area.value, 'beta');
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
  assert.equal(area.value, 'alpha');
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowDown', area)), true);
  assert.equal(area.value, 'beta');
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowDown', area)), true);
  assert.equal(area.value, 'my draft');
  assert.equal(ctx.runtime.runtime.promptNav, null);
  assert.equal(ctx.runtime.runtime.promptDraftStash, null);
});

test('Esc and Down restore failures keep browsing and the draft, and can retry', () => {
  const doc = twoEntryDoc();
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const area = addHistoryArea(doc, 'my draft');
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
  assert.equal(area.value, 'beta');

  doc.execCommand = () => false;
  const failedEsc = keyEvent('Escape', area);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(failedEsc), false);
  assert.equal(failedEsc.defaultPrevented, false, 'the key passes through on failure');
  assert.equal(area.value, 'beta', 'the current content remains');
  assert.notEqual(ctx.runtime.runtime.promptNav, null, 'browsing stays active');
  assert.equal(ctx.runtime.runtime.promptNav.draft, 'my draft');
  assert.equal(ctx.runtime.runtime.promptDraftStash, null);

  const failedDown = keyEvent('ArrowDown', area);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(failedDown), false);
  assert.equal(failedDown.defaultPrevented, false);
  assert.notEqual(ctx.runtime.runtime.promptNav, null);
  assert.equal(area.value, 'beta');

  delete doc.execCommand;
  const retry = keyEvent('Escape', area);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(retry), true);
  assert.equal(area.value, 'my draft');
  assert.equal(ctx.runtime.runtime.promptNav, null);
  assert.equal(retry.defaultPrevented, true);
});

test('conversation switch and prompt send clear the preserved stash', () => {
  const doc = twoEntryDoc();
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const area = addHistoryArea(doc, 'original draft');
  ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area));
  area.value = 'edited';
  ctx.runtime.onPromptHistoryInput({ target: area });
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');

  const snapshotJSON = JSON.stringify(ctx.runtime.snapshot());
  assert.equal(snapshotJSON.includes('original draft'), false, 'stash body is not sent outside the content script');
  assert.equal(snapshotJSON.includes('edited'), false, 'editor body is not sent in diagnostics');

  // Prompt send: a new user message appears and clears the stash.
  doc.log.appendChild(userItem('u3', 'new prompt'));
  ctx.runtime.snapshot();
  assert.equal(ctx.runtime.runtime.promptDraftStash, null, 'send clears the stash');

  // Recreate a stash, then switch the conversation.
  area.value = 'original draft';
  area.selectionStart = 0;
  area.selectionEnd = 0;
  ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area));
  area.value = 'edited again';
  ctx.runtime.onPromptHistoryInput({ target: area });
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');
  doc.location.pathname = '/c/conv-beta-456';
  doc.log.textContent = '';
  ctx.runtime.snapshot();
  assert.equal(ctx.runtime.runtime.promptDraftStash, null, 'conversation switch clears the stash');
  assert.equal(ctx.runtime.runtime.promptNav, null);
});

test('manually emptying the input keeps the stash and Esc restores it', () => {
  const doc = twoEntryDoc();
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const area = addHistoryArea(doc, 'original draft');
  ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area));
  area.value = 'edited';
  ctx.runtime.onPromptHistoryInput({ target: area });
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');

  area.value = 'typed more';
  ctx.runtime.onPromptHistoryInput({ target: area });
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft', 'typing does not clear the stash');

  area.value = '';
  ctx.runtime.onPromptHistoryInput({ target: area });
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft', 'manual emptying does not clear the stash');

  const esc = keyEvent('Escape', area);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(esc), true);
  assert.equal(area.value, 'original draft');
  assert.equal(ctx.runtime.runtime.promptDraftStash, null);
  assert.equal(esc.defaultPrevented, true);
});

test('prepending past user messages does not clear the stash', () => {
  const doc = twoEntryDoc();
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const area = addHistoryArea(doc, 'original draft');
  ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area));
  area.value = 'edited';
  ctx.runtime.onPromptHistoryInput({ target: area });
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');

  const older = userItem('u0', 'older prompt');
  doc.log.insertBefore(older, doc.log.childNodes[0] || null);
  ctx.runtime.snapshot();
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft', 'prepended past item keeps the stash');
  assert.equal(area.value, 'edited');
});

test('idx-shifted user items from delayed prepends do not clear the stash', () => {
  const doc = buildMuseDom({ messages: [] });
  const item = (text) => h('div', { 'data-message-item': 'true', 'data-message-role': 'user' }, [text]);
  doc.log.appendChild(item('alpha'));
  doc.log.appendChild(item('beta'));
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const area = addHistoryArea(doc, 'original draft');
  ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area));
  area.value = 'edited';
  ctx.runtime.onPromptHistoryInput({ target: area });
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');

  doc.log.insertBefore(item('older'), doc.log.childNodes[0] || null);
  ctx.runtime.snapshot();
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft', 'shifted idx ids do not look like a send');
});

test('the stash is kept when the input equals the preserved draft and the contenteditable path also restores', () => {
  const doc = twoEntryDoc();
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, 'original draft');

  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  editable.textContent = 'changed';
  ctx.runtime.onPromptHistoryInput({ target: editable });
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');

  editable.textContent = 'original draft';
  ctx.runtime.onPromptHistoryInput({ target: editable });
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft', 'same content keeps the stash');
  editable.selectionStart = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('Escape', editable)), true);
  assert.equal(editable.textContent, 'original draft');
  assert.equal(ctx.runtime.runtime.promptDraftStash, null);
});

/* Fix tests: list continuation read-back edge cases */

test('unchanged exit read-back disables continuation without a full restore', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- a\n- ');
  area.selectionStart = area.selectionEnd = 6;
  let inserts = 0;
  let deletes = 0;
  doc.execCommand = (command) => {
    if (command === 'delete') { deletes += 1; return true; }
    if (command === 'insertText') { inserts += 1; return true; }
    return false;
  };

  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), false);
  assert.equal(event.defaultPrevented, false);
  assert.equal(area.value, '- a\n- ');
  assert.equal(area.selectionStart, 6);
  assert.equal(area.selectionEnd, 6);
  assert.equal(deletes, 1);
  assert.equal(inserts, 0, 'no whole-text restore is attempted on an unchanged draft');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  assert.equal(ctx.runtime.runtime.listContinuationFailure.path, 'list-exit');
  assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'exit-unchanged');
  assert.equal(ctx.runtime.runtime.listContinuationFailure.readbackEmpty, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure.restored, false);
});

test('failed exit restoration prevents the default newline', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item\n- ');
  area.selectionStart = area.selectionEnd = 9;
  let backing = '- item\n- ';
  let allowWrite = false;
  Object.defineProperty(area, 'value', {
    configurable: true,
    get() { return backing; },
    set(next) { if (allowWrite) backing = String(next); }
  });
  doc.execCommand = (command) => {
    if (command === 'delete') {
      allowWrite = true;
      area.value = '';
      allowWrite = false;
      return true;
    }
    return false; // restore path fails
  };

  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true, 'the default newline is blocked when exit restoration fails');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  assert.equal(ctx.runtime.runtime.listContinuationFailure.path, 'list-exit');
  assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'corrupt-unrestored');
  assert.equal(ctx.runtime.runtime.listContinuationFailure.restored, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure.readbackEmpty, true);
});

test('read-back comparison rejects lost blank lines and trailing whitespace', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  doc.execCommand = (command) => {
    if (command !== 'insertText') return false;
    area.value = '- item\n\n-';
    return true;
  };

  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  await settleListTimers();
  assert.equal(area.value, '- item', 'a lost blank line is a mismatch and the draft is restored');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.path, 'list-continue');
  assert.equal(failure.stage, 'sync-verify');
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.reason, 'whole-replace-sync-restored');
  assert.equal(failure.readbackEmpty, false);
  assert.equal(failure.restored, true);
});

test('read-back comparison still rejects a real content difference', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  let inserts = 0;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    inserts += 1;
    if (inserts === 1) {
      area.value = '- item\n- other';
      return true;
    }
    const start = area.selectionStart;
    const end = area.selectionEnd;
    area.value = area.value.slice(0, start) + value + area.value.slice(end);
    area.selectionStart = area.selectionEnd = start + value.length;
    return true;
  };

  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  await settleListTimers();
  assert.equal(area.value, '- item', 'the real difference is treated as a mismatch and restored');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.path, 'list-continue');
  assert.equal(failure.stage, 'sync-verify');
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.readbackEmpty, false);
  assert.equal(failure.restored, true);
});

test('restoration returns the caret to the right point across contenteditable blocks', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = h('div', { contenteditable: 'true' }, [
    h('div', {}, ['- first']),
    h('div', {}, ['- xy'])
  ]);
  composer.appendChild(editable);
  const secondText = editable.children[1].childNodes[0];
  let currentRange = { startContainer: secondText, startOffset: 2, collapsed: true, cloneRange() { return this; }, toString() { return ''; } };
  const selection = {
    get rangeCount() { return 1; },
    getRangeAt: () => currentRange,
    isCollapsed: true,
    removeAllRanges() {},
    addRange(range) { currentRange = range; }
  };
  ctx.fakeWindow.getSelection = () => selection;
  doc.createRange = () => ({
    startContainer: null,
    startOffset: 0,
    collapsed: true,
    selectNodeContents(el) { this.startContainer = el; this.startOffset = 0; },
    collapse() {},
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
    setEnd() {},
    cloneRange() { return Object.assign({}, this); },
    toString() { return ''; }
  });
  const rebuild = (value) => {
    editable.textContent = '';
    for (const line of String(value).split('\n')) {
      const block = doc.createElement('div');
      block.appendChild(doc.createTextNode(line));
      editable.appendChild(block);
    }
  };
  let inserts = 0;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    inserts += 1;
    if (inserts === 1) {
      editable.textContent = '';
      return true;
    }
    rebuild(value);
    return true;
  };

  const event = shiftEnter(editable);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  await settleListTimers();
  assert.equal(editable.children.length, 2);
  const restoredSecondText = editable.children[1].childNodes[0];
  assert.equal(restoredSecondText.nodeValue, '- xy');
  assert.equal(currentRange.startContainer, restoredSecondText, 'caret lands in the second block');
  assert.equal(currentRange.startOffset, 2, 'caret offset counts the block newline');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  assert.equal(ctx.runtime.runtime.listContinuationFailure.readbackEmpty, true);
  assert.equal(ctx.runtime.runtime.listContinuationFailure.restored, true);
});

test('contenteditable mismatch and empty read-back restore the draft', async () => {
  for (const corrupted of ['', 'corrupted']) {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc);
    ctx.runtime.setListContinuationEnabled(true);
    const composer = doc.querySelector('[data-hatch-composer-root]');
    const editable = h('div', { contenteditable: 'true' }, ['- item']);
    composer.appendChild(editable);
    const textNode = editable.childNodes[0];
    let currentRange = { startContainer: textNode, startOffset: 6, collapsed: true, cloneRange() { return this; }, toString() { return ''; } };
    const selection = {
      get rangeCount() { return 1; },
      getRangeAt: () => currentRange,
      isCollapsed: true,
      removeAllRanges() {},
      addRange(range) { currentRange = range; }
    };
    ctx.fakeWindow.getSelection = () => selection;
    doc.createRange = () => ({
      startContainer: null,
      startOffset: 0,
      collapsed: true,
      selectNodeContents(el) { this.startContainer = el; this.startOffset = 0; },
      collapse() {},
      setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
      cloneRange() { return this; },
      toString() { return ''; }
    });
    let inserts = 0;
    doc.execCommand = (command, ui, value) => {
      if (command !== 'insertText') return false;
      inserts += 1;
      if (inserts === 1) {
        textNode.nodeValue = corrupted;
        return true;
      }
      textNode.nodeValue = value;
      return true;
    };

    const event = shiftEnter(editable);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true, corrupted + ': consumed after restore');
    assert.equal(event.defaultPrevented, true, corrupted + ': default newline is stopped');
    await settleListTimers();
    assert.equal(editable.textContent, '- item', corrupted + ': draft restored');
    assert.equal(currentRange.startContainer, textNode, corrupted + ': caret returns to the text node');
    assert.equal(currentRange.startOffset, 6, corrupted + ': caret offset restored');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true, corrupted + ': tab disabled');
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.path, 'list-continue');
    assert.equal(failure.stage, 'sync-verify');
    assert.equal(failure.method, 'whole-replace');
    assert.equal(failure.readbackEmpty, corrupted === '');
    assert.equal(failure.restored, true);
  }
});

test('contenteditable restoration failure records failure diagnostics without restoring', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = h('div', { contenteditable: 'true' }, ['- item']);
  composer.appendChild(editable);
  const textNode = editable.childNodes[0];
  let display = '- item';
  Object.defineProperty(editable, 'innerText', {
    configurable: true,
    get() { return display; },
    set() {}
  });
  let currentRange = { startContainer: textNode, startOffset: 6, collapsed: true, cloneRange() { return this; }, toString() { return ''; } };
  ctx.fakeWindow.getSelection = () => ({
    get rangeCount() { return 1; },
    getRangeAt: () => currentRange,
    isCollapsed: true,
    removeAllRanges() {},
    addRange(range) { currentRange = range; }
  });
  doc.createRange = () => ({
    selectNodeContents() {},
    collapse() {},
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
    cloneRange() { return this; },
    toString() { return ''; }
  });
  let inserts = 0;
  doc.execCommand = (command) => {
    if (command !== 'insertText') return false;
    inserts += 1;
    if (inserts === 1) {
      display = '';
      return true;
    }
    return false;
  };

  const event = shiftEnter(editable);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  await settleListTimers();
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.path, 'list-continue');
  assert.equal(failure.stage, 'sync-verify');
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.readbackEmpty, true);
  assert.equal(failure.restored, false);
});

/* Fix tests: prompt history stash disable and re-entry coverage */

test('disabling prompt history preserves the browsing draft for a later Esc restore', () => {
  const doc = twoEntryDoc();
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const area = addHistoryArea(doc, 'original draft');
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
  assert.equal(area.value, 'beta');

  ctx.runtime.setPromptHistoryEnabled(false);
  assert.equal(ctx.runtime.runtime.promptNav, null);
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');
  assert.equal(area.value, 'beta');

  ctx.runtime.setPromptHistoryEnabled(true);
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');
  const esc = keyEvent('Escape', area);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(esc), true);
  assert.equal(area.value, 'original draft');
  assert.equal(ctx.runtime.runtime.promptDraftStash, null);
  assert.equal(esc.defaultPrevented, true);
});

test('browsing abort compares against the browsing editable rather than another editable', () => {
  const doc = twoEntryDoc();
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const area = addHistoryArea(doc, 'original draft');
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
  const other = addHistoryArea(doc, 'original draft');
  ctx.runtime.onPromptHistoryInput({ target: other });
  assert.equal(ctx.runtime.runtime.promptNav, null);
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');
});

test('re-entry with a stash restores on Esc, including when the current input equals the stash', () => {
  for (const current of ['edited', 'original draft']) {
    const doc = twoEntryDoc();
    const ctx = loadContent(doc);
    ctx.runtime.setPromptHistoryEnabled(true);
    ctx.runtime.snapshot();
    const area = addHistoryArea(doc, 'original draft');
    assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
    area.value = 'edited';
    ctx.runtime.onPromptHistoryInput({ target: area });
    assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');

    area.value = current;
    area.selectionStart = 0;
    area.selectionEnd = 0;
    ctx.runtime.onPromptHistoryInput({ target: area });
    assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');

    assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true, current + ': re-entry');
    assert.equal(area.value, 'beta');
    assert.equal(ctx.runtime.runtime.promptNav.draft, 'original draft');
    if (current === 'original draft') {
      assert.equal(ctx.runtime.runtime.promptDraftStash, null, 'duplicate stash is dropped on entry');
    }

    const esc = keyEvent('Escape', area);
    assert.equal(ctx.runtime.onPromptHistoryKeyDown(esc), true, current + ': Esc restore');
    assert.equal(area.value, 'original draft');
    assert.equal(ctx.runtime.runtime.promptNav, null);
    assert.equal(ctx.runtime.runtime.promptDraftStash, null);
    assert.equal(esc.defaultPrevented, true);
  }
});

/* Fix tests: generation ownership and invalidation */

test('a newer content script generation retires the old handlers and prevents double insertion', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);

  ctx.runtime.start();
  const firstGeneration = ctx.runtime.runtime.generation;
  assert.equal(firstGeneration, 1);
  assert.equal(doc.documentElement.getAttribute('data-muse-ext-generation'), '1');

  const second = ctx.Muse.content.createRuntime({
    document: doc,
    window: ctx.fakeWindow,
    chrome: ctx.chrome,
    now: () => ctx.clock.value,
    config: ctx.Muse.config
  });
  second.setListContinuationEnabled(true);
  second.start();
  assert.equal(second.runtime.generation, 2);
  assert.equal(doc.documentElement.getAttribute('data-muse-ext-generation'), '2');

  const firstEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(firstEvent), false, 'the old generation no longer handles keys');
  assert.equal(firstEvent.defaultPrevented, false);
  assert.equal(area.value, '- item');
  assert.equal(ctx.runtime.runtime.retired, true);
  assert.equal(ctx.runtime.runtime.retireReason, 'stale-generation');

  const secondEvent = shiftEnter(area);
  assert.equal(second.onListContinuationKeyDown(secondEvent), true);
  assert.equal(secondEvent.defaultPrevented, true);
  await settleListTimers();
  assert.equal(area.value, '- item\n- ', 'only the newest generation inserts once');
  second.stop();
});

test('a content script with an invalidated extension context retires without touching drafts', () => {
  const doc = buildMuseDom({
    messages: [{ id: 'u1', role: 'user', text: 'alpha' }]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.setListContinuationEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, 'original draft');
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  editable.textContent = 'edited';
  ctx.runtime.onPromptHistoryInput({ target: editable });
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft');

  ctx.chrome.runtime.id = '';
  const before = editable.textContent;
  assert.equal(ctx.runtime.ensureActive(), false);
  assert.equal(ctx.runtime.runtime.retired, true);
  assert.equal(ctx.runtime.runtime.retireReason, 'invalidated');
  assert.equal(editable.textContent, before, 'retiring does not modify the editor');
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'original draft', 'retiring keeps the preserved draft');
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('Escape', editable)), false, 'retired handlers do nothing');
  assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(editable)), false);
});

/* Fix tests: auto-disable reset and diagnostics fields */

test('toggling list continuation off and on clears the automatic disable', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  let swallow = true;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    if (swallow) { swallow = false; return true; }
    const start = area.selectionStart;
    const end = area.selectionEnd;
    area.value = area.value.slice(0, start) + value + area.value.slice(end);
    area.selectionStart = area.selectionEnd = start + value.length;
    return true;
  };
  const firstEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(firstEvent), true);
  assert.equal(firstEvent.defaultPrevented, true);
  await settleListTimers();
  assert.equal(area.value, '- item');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  assert.notEqual(ctx.runtime.runtime.listContinuationFailure, null);

  ctx.runtime.setListContinuationEnabled(false);
  ctx.runtime.setListContinuationEnabled(true);
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null, 're-enabling clears the old failure diagnostic');
  const secondEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(secondEvent), true);
  assert.equal(secondEvent.defaultPrevented, true);
  await settleListTimers();
  assert.equal(area.value, '- item\n- ');
});

test('snapshot reports generation, auto-disable, composer detection, and no body text', () => {
  const doc = buildMuseDom({
    messages: [{ id: 'u1', role: 'user', text: 'secret prompt body' }]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.start();
  ctx.runtime.runtime.listContinuationDisabled = true;
  const snap = ctx.runtime.snapshot();
  assert.equal(typeof snap.contentGeneration, 'number');
  assert.equal(snap.listContinuationAutoDisabled, true);
  assert.equal(snap.composerDetected, true);
  assert.equal(JSON.stringify(snap).includes('secret prompt body'), false);

  const noComposer = buildMuseDom({ composer: false });
  const ctx2 = loadContent(noComposer);
  assert.equal(ctx2.runtime.snapshot().composerDetected, false);
});

/* Fix tests: generation draft handoff, visual retirement, real dispatch, storage toggle */

test('draft is restored across a content script generation change via Esc and Down without leaking it', async () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: 'beta' }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, 'original draft');
  editable.selectionStart = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  assert.equal(editable.textContent, 'beta');

  const second = ctx.Muse.content.createRuntime({
    document: doc,
    window: ctx.fakeWindow,
    chrome: ctx.chrome,
    now: () => ctx.clock.value,
    config: ctx.Muse.config
  });
  second.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  second.setPromptHistoryEnabled(true);
  assert.equal(second.runtime.promptDraftStash, 'original draft');

  const esc = keyEvent('Escape', editable);
  assert.equal(second.onPromptHistoryKeyDown(esc), true);
  assert.equal(editable.textContent, 'original draft');
  assert.equal(second.runtime.promptNav, null);
  assert.equal(second.runtime.promptDraftStash, null);
  assert.equal(esc.defaultPrevented, true);

  // No draft body appears in DOM attributes, storage, SW messages, or diagnostics.
  const attributeValues = [];
  const attrs = doc.documentElement.attributes;
  if (attrs && typeof attrs.forEach === 'function') attrs.forEach((value) => attributeValues.push(String(value)));
  assert.equal(attributeValues.join('|').includes('original draft'), false);
  assert.equal(JSON.stringify(ctx.fake.storage.local._data()).includes('original draft'), false);
  assert.equal(JSON.stringify(ctx.fake.storage.session._data()).includes('original draft'), false);
  assert.equal(JSON.stringify(ctx.chromeMessages).includes('original draft'), false);
  assert.equal(JSON.stringify(second.snapshot()).includes('original draft'), false);
  second.stop();
});

test('Down after a generation change restores the inherited browsing draft', async () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: 'beta' }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, 'original draft');
  editable.selectionStart = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  assert.equal(editable.textContent, 'beta');

  const second = ctx.Muse.content.createRuntime({
    document: doc,
    window: ctx.fakeWindow,
    chrome: ctx.chrome,
    now: () => ctx.clock.value,
    config: ctx.Muse.config
  });
  second.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  second.setPromptHistoryEnabled(true);

  const down = keyEvent('ArrowDown', editable);
  assert.equal(second.onPromptHistoryKeyDown(down), true);
  assert.equal(editable.textContent, 'original draft');
  assert.equal(second.runtime.promptNav, null);
  assert.equal(second.runtime.promptDraftStash, null);
  assert.equal(down.defaultPrevented, true);
  second.stop();
});

test('visual flag is restored when an old generation retires and focus checks the generation', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  ctx.runtime.applyVisualFlag({ on: true, kind: 'done-unread' });
  const titleNode = doc.querySelector('title').firstChild;
  assert.equal(titleNode.nodeValue.indexOf('●'), 0);

  const second = ctx.Muse.content.createRuntime({
    document: doc,
    window: ctx.fakeWindow,
    chrome: ctx.chrome,
    now: () => ctx.clock.value,
    config: ctx.Muse.config
  });
  second.start();
  await new Promise((resolve) => setTimeout(resolve, 10));

  const before = ctx.chromeMessages.length;
  doc.dispatchEvent({ type: 'focus', target: doc, preventDefault() {}, stopPropagation() {} });
  assert.equal(ctx.runtime.runtime.retired, true);
  assert.equal(ctx.runtime.runtime.retireReason, 'stale-generation');
  assert.equal(titleNode.nodeValue, 'muse.ai', 'title glyph is restored on retirement');
  assert.equal(doc.querySelector('link[rel="icon"]'), null, 'created favicon link is removed on retirement');
  const sent = ctx.chromeMessages.slice(before).filter((message) => message.type === 'visibility');
  assert.equal(sent.length, 1, 'focus clears the inherited display and sends one visibility update');
  assert.equal(sent[0].focused, true);
  assert.equal(second.runtime.visual.active, false);
  second.stop();
});

test('dispatch through document listeners does not double insert after a generation change', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));

  const second = ctx.Muse.content.createRuntime({
    document: doc,
    window: ctx.fakeWindow,
    chrome: ctx.chrome,
    now: () => ctx.clock.value,
    config: ctx.Muse.config
  });
  second.setListContinuationEnabled(true);
  second.start();
  await new Promise((resolve) => setTimeout(resolve, 10));

  const event = shiftEnter(area);
  event.type = 'keydown';
  area.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  await settleListTimers();
  assert.equal(area.value, '- item\n- ', 'only one generation inserts');
  assert.equal(area.value.split('\n').length, 2, 'no double marker');
  assert.equal(ctx.runtime.runtime.retired, true);
  second.stop();
});

test('popup-style storage toggle off and on clears list continuation auto-disable', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const area = addTextarea(doc, '- item');
  let swallow = true;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    if (swallow) { swallow = false; return true; }
    const start = area.selectionStart;
    const end = area.selectionEnd;
    area.value = area.value.slice(0, start) + value + area.value.slice(end);
    area.selectionStart = area.selectionEnd = start + value.length;
    return true;
  };
  const firstEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(firstEvent), true);
  assert.equal(firstEvent.defaultPrevented, true);
  await settleListTimers();
  assert.equal(area.value, '- item');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);

  const settings = ctx.Muse.settings.defaults();
  settings.global.listContinuation = { enabled: false };
  await ctx.chrome.storage.local.set({ settings });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ctx.runtime.runtime.listContinuationEnabled, false);

  settings.global.listContinuation = { enabled: true };
  await ctx.chrome.storage.local.set({ settings });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ctx.runtime.runtime.listContinuationEnabled, true);
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  swallow = false;
  const secondEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(secondEvent), true);
  assert.equal(secondEvent.defaultPrevented, true);
  await settleListTimers();
  assert.equal(area.value, '- item\n- ');
  ctx.runtime.stop();
});

/* Fix tests: handoff conversation isolation, navigation detail, visual ownership, harness dispatch */

test('generation handoff does not carry a draft into a different conversation', async () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: 'beta' }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, 'draft from conversation A');
  editable.selectionStart = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  assert.equal(editable.textContent, 'beta');

  doc.location.pathname = '/c/conv-beta-456';
  const second = ctx.Muse.content.createRuntime({
    document: doc,
    window: ctx.fakeWindow,
    chrome: ctx.chrome,
    now: () => ctx.clock.value,
    config: ctx.Muse.config
  });
  second.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  second.setPromptHistoryEnabled(true);
  assert.equal(second.runtime.promptDraftStash, null, 'draft from another conversation is not inherited');
  assert.equal(second.runtime.promptInheritedNav, null);
  const before = editable.textContent;
  assert.equal(second.onPromptHistoryKeyDown(keyEvent('Escape', editable)), false);
  assert.equal(editable.textContent, before, 'the other conversation input is not overwritten');
  assert.equal(editable.textContent.includes('conversation A'), false);
  second.stop();
});

test('browsing position is published across a generation change', async () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: 'beta' },
      { id: 'u3', role: 'user', text: 'gamma' }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, 'original draft');
  editable.selectionStart = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  assert.equal(editable.textContent, 'gamma');
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  assert.equal(editable.textContent, 'beta');

  const second = ctx.Muse.content.createRuntime({
    document: doc,
    window: ctx.fakeWindow,
    chrome: ctx.chrome,
    now: () => ctx.clock.value,
    config: ctx.Muse.config
  });
  second.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  second.setPromptHistoryEnabled(true);
  assert.equal(second.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  assert.equal(editable.textContent, 'alpha', 'position resumes from the moved entry, not the first entry');
  second.stop();
});

test('an empty draft is restored across a generation change with Esc', async () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: 'beta' }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, '');
  editable.selectionStart = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  assert.equal(editable.textContent, 'beta');
  assert.equal(ctx.runtime.runtime.promptNav.draft, '');

  const second = ctx.Muse.content.createRuntime({
    document: doc,
    window: ctx.fakeWindow,
    chrome: ctx.chrome,
    now: () => ctx.clock.value,
    config: ctx.Muse.config
  });
  second.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  second.setPromptHistoryEnabled(true);
  assert.equal(second.runtime.promptDraftStash, '');
  const esc = keyEvent('Escape', editable);
  assert.equal(second.onPromptHistoryKeyDown(esc), true);
  assert.equal(editable.textContent, '');
  assert.equal(esc.defaultPrevented, true);
  second.stop();
});

test('cancelling an inherited browsing state drops its draft and does not republish it', async () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: 'beta' }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, 'original draft');
  editable.selectionStart = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);

  const second = ctx.Muse.content.createRuntime({
    document: doc,
    window: ctx.fakeWindow,
    chrome: ctx.chrome,
    now: () => ctx.clock.value,
    config: ctx.Muse.config
  });
  second.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  second.setPromptHistoryEnabled(true);
  assert.equal(second.runtime.promptDraftStash, 'original draft');
  second.onPromptHistoryInput({ target: editable });
  assert.equal(second.runtime.promptInheritedNav, null);
  assert.equal(second.runtime.promptDraftStash, null);
  assert.equal(second.onPromptHistoryKeyDown(keyEvent('Escape', editable)), false);

  const third = ctx.Muse.content.createRuntime({
    document: doc,
    window: ctx.fakeWindow,
    chrome: ctx.chrome,
    now: () => ctx.clock.value,
    config: ctx.Muse.config
  });
  third.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(third.runtime.promptDraftStash, null, 'cancelled draft does not persist to later generations');
  third.stop();
  second.stop();
});

test('disabling prompt history discards the inherited draft', async () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: 'beta' }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, 'original draft');
  editable.selectionStart = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);

  const second = ctx.Muse.content.createRuntime({
    document: doc,
    window: ctx.fakeWindow,
    chrome: ctx.chrome,
    now: () => ctx.clock.value,
    config: ctx.Muse.config
  });
  second.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(second.runtime.promptDraftStash, 'original draft');
  second.setPromptHistoryEnabled(false);
  assert.equal(second.runtime.promptDraftStash, null);
  assert.equal(second.runtime.promptInheritedNav, null);
  second.setPromptHistoryEnabled(true);
  assert.equal(second.onPromptHistoryKeyDown(keyEvent('Escape', editable)), false);
  assert.equal(editable.textContent, 'beta');
  second.stop();
});

test('old generation retirement does not clear a newer generation visual display', async () => {
  const doc = buildMuseDom({});
  const link = doc.createElement('link');
  link.setAttribute('rel', 'icon');
  link.setAttribute('href', 'https://muse.ai/favicon.ico');
  doc.head.appendChild(link);
  const ctx = loadContent(doc);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  ctx.runtime.applyVisualFlag({ on: true, kind: 'done-unread' });
  assert.ok(link.getAttribute('href').indexOf('data:image/svg+xml') === 0);

  const second = ctx.Muse.content.createRuntime({
    document: doc,
    window: ctx.fakeWindow,
    chrome: ctx.chrome,
    now: () => ctx.clock.value,
    config: ctx.Muse.config
  });
  second.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  second.applyVisualFlag({ on: true, kind: 'approval' });
  assert.ok(link.getAttribute('href').indexOf('data:image/svg+xml') === 0);

  ctx.runtime.ensureActive();
  assert.equal(ctx.runtime.runtime.retired, true);
  assert.ok(link.getAttribute('href').indexOf('data:image/svg+xml') === 0, 'old retirement leaves the new dot');
  assert.equal(second.runtime.visual.active, true);

  doc.dispatchEvent({ type: 'focus', target: doc, preventDefault() {}, stopPropagation() {} });
  assert.equal(second.runtime.visual.active, false);
  assert.equal(link.getAttribute('href'), 'https://muse.ai/favicon.ico', 'new generation restores the original icon');
  second.stop();
});

test('fake DOM dispatch honors capture order and stopPropagation', () => {
  const doc = buildMuseDom({});
  const child = h('div', {});
  doc.body.appendChild(child);
  const calls = [];
  doc.addEventListener('probe', () => calls.push('capture'), true);
  doc.addEventListener('probe', () => calls.push('bubble'), false);
  child.addEventListener('probe', () => calls.push('target'), false);
  child.dispatchEvent({ type: 'probe' });
  assert.deepEqual(calls, ['capture', 'target', 'bubble']);

  const doc2 = buildMuseDom({});
  const child2 = h('div', {});
  doc2.body.appendChild(child2);
  const stopped = [];
  doc2.addEventListener('probe', (event) => {
    stopped.push('capture');
    event.stopPropagation();
  }, true);
  child2.addEventListener('probe', () => stopped.push('target'), false);
  doc2.addEventListener('probe', () => stopped.push('capture-2'), true);
  child2.dispatchEvent({ type: 'probe' });
  assert.deepEqual(stopped, ['capture', 'capture-2'], 'stopPropagation blocks target and bubble but keeps same-node listeners');
});

/* Fix tests: C2 async verification, beforeinput fallback, and display line diagnostics */

test('async verification restores the expected form when the editor empties after marker insertion', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 20 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- secret item');
  let inserted = 0;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    inserted += 1;
    const start = area.selectionStart;
    const end = area.selectionEnd;
    area.value = area.value.slice(0, start) + value + area.value.slice(end);
    area.selectionStart = area.selectionEnd = start + value.length;
    if (inserted === 1) {
      setTimeout(() => {
        area.value = '';
        area.selectionStart = 0;
        area.selectionEnd = 0;
      }, 5);
    }
    return true;
  };
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- secret item\n- ', 'the expected form is restored after async empty read-back');
  assert.equal(area.selectionStart, 16);
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.path, 'list-continue');
  assert.equal(failure.stage, 'async-verify');
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.reason, 'checkpoint-restored-expected');
  assert.equal(failure.readbackEmpty, true);
  assert.equal(failure.restored, true);
  const attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.deepEqual(Array.from(attempt.checkpoints, (cp) => cp.result), ['cp-match', 'cp-empty']);
  assert.equal(attempt.checkpoints[1].restored, true);
  const snap = ctx.runtime.snapshot();
  assert.equal(snap.listContinuationFailure.stage, 'async-verify');
  assert.equal(JSON.stringify(snap).includes('secret item'), false);
});

test('async verification does not restore when the user kept editing after the marker', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 20 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  assert.equal(area.value, '- item\n- ');
  await new Promise((resolve) => setTimeout(resolve, 8));
  area.value += 'continued';
  area.selectionStart = area.selectionEnd = area.value.length;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(area.value, '- item\n- continued');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('whole replacement writes the expected text without a beforeinput fallback', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  const insertedValues = [];
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    insertedValues.push(value);
    area.value = value;
    return true;
  };
  let beforeInputSeen = 0;
  area.addEventListener('beforeinput', () => { beforeInputSeen += 1; });
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(insertedValues, ['- item\n- ']);
  assert.equal(beforeInputSeen, 0);
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

function setupTextareaDisplayLineCase(options) {
  const doc = buildMuseDom({
    messages: [{ id: 'u1', role: 'user', text: 'alpha' }]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const area = h('textarea', {});
  area.value = options.text || '';
  area.selectionStart = options.caret || 0;
  area.selectionEnd = options.selectionEnd !== undefined ? options.selectionEnd : (options.caret || 0);
  composer.appendChild(area);
  area.getBoundingClientRect = () => options.box || { top: 0, height: 100, width: 300 };
  installTextareaGeometry(doc, {
    style: options.style,
    firstTop: options.firstTop,
    cursorTop: options.cursorTop,
    lineHeight: options.lineHeight,
    mirrorHeight: options.mirrorHeight,
    markerInvalid: options.markerInvalid,
    markerZero: options.markerZero,
    markerOutside: options.markerOutside,
    mirrorInvalid: options.mirrorInvalid,
    probeTop: options.probeTop,
    probeHeight: options.probeHeight,
    probeInvalid: options.probeInvalid
  });
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    area.value = value;
    return true;
  };
  return { ctx, area, doc };
}

test('textarea display line detection uses the mirror table and records diagnostics', () => {
  const table = [
    {
      name: 'first line', text: 'wrapped line', caret: 6, cursorTop: 10, firstTop: 10,
      expect: true, result: 'first-line', reason: null, diagCursor: 0, diagFirst: 0
    },
    {
      name: 'second wrapped line', text: 'wrapped line', caret: 10, cursorTop: 30, firstTop: 10,
      expect: false, result: 'not-first-line', reason: null, diagCursor: 20, diagFirst: 0
    },
    {
      name: 'mirror height line count', text: 'wrapped line', caret: 10, markerInvalid: true,
      mirrorHeight: 40, firstTop: 10, expect: false, result: 'not-first-line', reason: null,
      diagCursor: 20, diagFirst: 0
    },
    {
      name: 'no mirror rect', text: 'wrapped line', caret: 10, markerInvalid: true, mirrorInvalid: true,
      expect: false, result: 'unknown', reason: 'no-mirror-rect', diagCursor: null, diagFirst: null,
      coordinateSpace: null
    },
    {
      name: 'bad line height', text: 'wrapped line', caret: 6, cursorTop: 10, firstTop: 10,
      style: { lineHeight: '0px', fontSize: '16px', paddingTop: '0px' },
      expect: false, result: 'unknown', reason: 'bad-line-height', diagCursor: 0, diagFirst: 0
    },
    {
      name: 'no computed style', text: 'wrapped line', caret: 6, style: null,
      expect: false, result: 'unknown', reason: 'no-style', diagCursor: null, diagFirst: null,
      coordinateSpace: null
    },
    {
      name: 'negative diff', text: 'wrapped line', caret: 6, cursorTop: 10, firstTop: 10,
      style: { lineHeight: '20px', fontSize: '16px', paddingTop: '20px', paddingBottom: '0px', width: '300px' },
      expect: false, result: 'unknown', reason: 'negative-diff', diagCursor: 0, diagFirst: 20
    },
    {
      name: 'diff beyond box height is long wrapped text', text: 'wrapped line', caret: 6,
      cursorTop: 200, firstTop: 10, mirrorHeight: 220, box: { top: 0, height: 40, width: 300 },
      expect: false, result: 'not-first-line', reason: null, diagCursor: 190, diagFirst: 0
    },
    {
      name: 'padding and border top in first top', text: 'wrapped line', caret: 6,
      cursorTop: 15, firstTop: 10,
      style: { lineHeight: '20px', fontSize: '16px', paddingTop: '2px', borderTopWidth: '3px' },
      expect: true, result: 'first-line', reason: null, diagCursor: 5, diagFirst: 5
    }
  ];
  for (const row of table) {
    const fixture = setupTextareaDisplayLineCase(row);
    const entered = fixture.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', fixture.area));
    assert.equal(entered, row.expect, row.name);
    const diag = fixture.ctx.runtime.snapshot().displayLineCheck;
    assert.equal(diag.elementType, 'textarea', row.name);
    assert.equal(diag.result, row.result, row.name);
    assert.equal(diag.reason, row.reason, row.name);
    assert.equal(diag.coordinateSpace, row.coordinateSpace !== undefined ? row.coordinateSpace : 'mirror-relative', row.name);
    if (row.expect) {
      assert.equal(fixture.area.value, 'alpha', row.name + ': latest prompt is shown');
    } else {
      assert.equal(fixture.area.value, row.text, row.name + ': text is left alone');
    }
    assert.equal(diag.cursorTop, row.diagCursor, row.name + ': relative cursor top');
    assert.equal(diag.firstTop, row.diagFirst, row.name + ': relative first top');
    assert.equal(JSON.stringify(fixture.ctx.runtime.snapshot()).includes('wrapped line'), false, row.name);
  }
  const empty = setupTextareaDisplayLineCase({ text: '', caret: 0 });
  assert.equal(empty.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', empty.area)), true);
  assert.equal(empty.ctx.runtime.snapshot().displayLineCheck.reason, 'empty-text');
});

test('contenteditable display line diagnostic records rect source, index, height, and no body text', () => {
  const fixture = setupDisplayLineCase({ text: 'hidden wrapped draft', cursorTop: 10, firstTop: 10 });
  assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', fixture.editable)), true);
  const diag = fixture.ctx.runtime.snapshot().displayLineCheck;
  assert.equal(diag.elementType, 'contenteditable');
  assert.equal(diag.cursorTop, 0);
  assert.equal(diag.firstTop, 0);
  assert.equal(diag.lineHeight, 20);
  assert.equal(diag.diff, 0);
  assert.equal(diag.result, 'first-line');
  assert.equal(diag.reason, null);
  assert.equal(diag.rectSource, 'client-rects');
  assert.equal(diag.rectIndex, 0);
  assert.equal(diag.cursorRectHeight, 20);
  assert.equal(diag.coordinateSpace, 'element-relative');
  assert.equal(JSON.stringify(fixture.ctx.runtime.snapshot()).includes('hidden wrapped draft'), false);

  const noRect = setupDisplayLineCase({ text: 'hidden wrapped draft', cursorRects: [] });
  assert.equal(noRect.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', noRect.editable)), false);
  const noRectDiag = noRect.ctx.runtime.snapshot().displayLineCheck;
  assert.equal(noRectDiag.result, 'unknown');
  assert.equal(noRectDiag.reason, 'no-caret-rect');
  assert.equal(noRectDiag.rectSource, null);
  assert.equal(noRectDiag.coordinateSpace, 'element-relative');
});

/* Fix tests: async verification invalidation, corruption diagnostics, mirror width, beforeinput defer, display diagnostics */

test('async verification skips restore after the user submits and a new message appears', async () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  assert.equal(area.value, '- item\n- ');

  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  doc.log.appendChild(userItem('u9', 'submitted prompt'));
  ctx.runtime.snapshot();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '', 'a submitted draft is not resurrected');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('async verification skips restore after a conversation switch', async () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  assert.equal(area.value, '- item\n- ');
  doc.location.pathname = '/c/conv-beta-456';
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '', 'conversation switch does not restore the previous draft');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('async verification skips restore after list exit, select-all delete, or undo', async () => {
  const cases = [
    {
      name: 'list exit',
      act(ctx, area) {
        const event = shiftEnter(area);
        const consumed = ctx.runtime.onListContinuationKeyDown(event);
        return { consumed, expected: '- item\n' };
      }
    },
    {
      name: 'select-all delete',
      act(ctx, area) {
        area.value = '';
        area.selectionStart = area.selectionEnd = 0;
        ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'deleteContentBackward' });
        return { consumed: false, expected: '' };
      }
    },
    {
      name: 'undo',
      act(ctx, area) {
        area.value = '- item';
        area.selectionStart = area.selectionEnd = 6;
        ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'historyUndo' });
        return { consumed: false, expected: '- item' };
      }
    }
  ];
  for (const row of cases) {
    const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
    const ctx = loadContent(doc, { verifyDelayMs: 40 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const entryEvent = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true, row.name);
    assert.equal(entryEvent.defaultPrevented, true, row.name);
    await new Promise((resolve) => setTimeout(resolve, 8));
    assert.equal(area.value, '- item\n- ', row.name);
    const result = row.act(ctx, area);
    if (row.name === 'list exit') {
      assert.equal(result.consumed, true, row.name);
      assert.equal(area.value, result.expected, row.name);
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(area.value, result.expected, row.name + ': user edit is not rolled back');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false, row.name);
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null, row.name);
  }
});

test('async verification skips restore when the editable is disconnected', async () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  const composer = doc.querySelector('[data-hatch-composer-root]');
  composer.removeChild(area);
  area.value = '';
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '', 'disconnected editor is not restored');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('whole replacement corruption is recorded and disables continuation', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  let calls = 0;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    calls += 1;
    if (calls === 1) {
      area.value = '';
      area.selectionStart = area.selectionEnd = 0;
      return true;
    }
    const start = area.selectionStart;
    const end = area.selectionEnd;
    area.value = area.value.slice(0, start) + value + area.value.slice(end);
    area.selectionStart = area.selectionEnd = start + value.length;
    return true;
  };
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  assert.equal(area.value, '- item');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.path, 'list-continue');
  assert.equal(failure.stage, 'sync-verify');
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.readbackEmpty, true);
  assert.equal(failure.restored, true);
});

test('textarea mirror width excludes scrollbar client width and keeps box sizing', () => {
  for (const row of [
    { paddingLeft: '0px', paddingRight: '0px', clientWidth: 285, width: '300px', expected: '285px' },
    { paddingLeft: '10px', paddingRight: '10px', clientWidth: 300, width: '320px', expected: '280px' }
  ]) {
    const fixture = setupTextareaDisplayLineCase({
      text: 'wrapped line', caret: 6, cursorTop: 10, firstTop: 10,
      style: {
        lineHeight: '20px', fontSize: '16px', paddingTop: '0px', paddingBottom: '0px',
        paddingLeft: row.paddingLeft, paddingRight: row.paddingRight, width: row.width,
        whiteSpace: 'pre-wrap'
      }
    });
    fixture.area.clientWidth = row.clientWidth;
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', fixture.area)), true);
    assert.equal(fixture.doc.__lastMirror.style.width, row.expected);
    assert.equal(fixture.doc.__lastMirror.style.boxSizing, 'content-box');
  }
});

test('async verification restores the expected form on a mismatch without user edits', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  assert.equal(area.value, '- item\n- ');
  area.value = 'unrelated text';
  area.selectionStart = area.selectionEnd = area.value.length;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.stage, 'async-verify');
  assert.equal(failure.reason, 'checkpoint-restored-expected');
  assert.equal(failure.restored, true);
  const attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(attempt.checkpoints[1].result, 'cp-mismatch');
  assert.equal(attempt.checkpoints[1].restored, true);
});

test('disabling list continuation skips async verification without restoring', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 25 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  ctx.runtime.setListContinuationEnabled(false);
  area.value = '';
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '', 'disabled verification does not restore');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('long scrolled text is diagnosed as not-first-line and contenteditable fallback includes border top', () => {
  const long = setupDisplayLineCase({
    text: 'long wrapped text', cursorTop: 200, firstTop: 10,
    box: { top: 10, height: 40, width: 300 }
  });
  assert.equal(long.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', long.editable)), false);
  const longDiag = long.ctx.runtime.snapshot().displayLineCheck;
  assert.equal(longDiag.result, 'not-first-line');
  assert.equal(longDiag.reason, null);
  assert.equal(longDiag.diff, 190);

  const border = setupDisplayLineCase({
    text: 'line', cursorTop: 15, firstRects: [],
    box: { top: 10, height: 100, width: 300 },
    style: { lineHeight: '20px', fontSize: '16px', paddingTop: '2px', borderTopWidth: '3px' }
  });
  assert.equal(border.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', border.editable)), true);
  assert.equal(border.ctx.runtime.snapshot().displayLineCheck.firstTop, 5);
});

test('textarea skips the mirror when the caret is on a later logical line', () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const area = h('textarea', {});
  area.value = 'line one\nline two';
  area.selectionStart = area.selectionEnd = 9;
  composer.appendChild(area);
  installTextareaGeometry(doc);
  doc.__mirrorCreateCount = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), false);
  assert.equal(doc.__mirrorCreateCount, 0, 'no mirror is created for text after a newline');
  const diag = ctx.runtime.snapshot().displayLineCheck;
  assert.equal(diag.elementType, 'textarea');
  assert.equal(diag.result, 'not-first-line');
  assert.equal(diag.reason, 'prefix-newline');
});

/* Fix tests: mouse send race, paste/drop edits, pending variants, filtering, mirror edge cases */

test('mouse send through the observer path does not restore the submitted draft before snapshot', async () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc, { verifyDelayMs: 120 });
  const observers = [];
  ctx.fakeWindow.MutationObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    disconnect() {}
  };
  ctx.runtime.setListContinuationEnabled(true);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const area = addTextarea(doc, '- secret item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(area.value, '- secret item\n- ');

  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  doc.log.appendChild(userItem('u9', 'sent by mouse'));
  setTimeout(() => {
    for (const observer of observers) observer.callback([]);
  }, 10);
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(area.value, '', 'mouse submit draft is not resurrected before observer snapshot');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
  await new Promise((resolve) => setTimeout(resolve, 140));
  assert.equal(area.value, '');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  ctx.runtime.stop();
});

test('paste and drop input events count as intervening user edits', async () => {
  for (const inputType of ['insertFromPaste', 'insertFromDrop']) {
    const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
    const ctx = loadContent(doc, { verifyDelayMs: 40 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const entryEvent = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
    assert.equal(entryEvent.defaultPrevented, true);
    await new Promise((resolve) => setTimeout(resolve, 8));
    assert.equal(area.value, '- item\n- ');
    area.value = 'pasted replacement';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(area.value, 'pasted replacement', inputType);
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false, inputType);
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null, inputType);
  }

  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  area.value = 'pasted during pending';
  area.selectionStart = area.selectionEnd = area.value.length;
  ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertFromPaste' });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, 'pasted during pending', 'pending path also keeps mouse edit');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('an equivalent trailing representation does not roll back the draft', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 30 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  area.value = '- item\n-';
  area.selectionStart = area.selectionEnd = area.value.length;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- item\n-');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('null conversation ids still verify and only real conversation switches stop checkpoints', async () => {
  const doc = buildMuseDom({ pathname: '/', messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  assert.equal(area.value, '- item\n- ');
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- item\n- ', 'both-null conversation ids keep verifying and restoring');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'checkpoint-restored-expected');

  const doc2 = buildMuseDom({ pathname: '/', messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx2 = loadContent(doc2, { verifyDelayMs: 40 });
  ctx2.runtime.setListContinuationEnabled(true);
  const area2 = addTextarea(doc2, '- item');
  stubTextareaExec(doc2, area2);
  const second = shiftEnter(area2);
  assert.equal(ctx2.runtime.onListContinuationKeyDown(second), true);
  doc2.location.pathname = '/c/conv-beta-456';
  area2.value = '';
  area2.selectionStart = area2.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area2.value, '', 'a null to non-null conversation switch stops verification');
  assert.equal(ctx2.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx2.runtime.runtime.listContinuationFailure, null);
  assert.equal(ctx2.runtime.runtime.listContinuationAttempt.stopReason, 'async-skipped-conversation');
});

test('non-editing key presses, IME start, and outside keys do not cancel host corruption restore', async () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc, { verifyDelayMs: 50 });
  ctx.runtime.setListContinuationEnabled(true);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  assert.equal(area.value, '- item\n- ');

  const fire = (target, event) => target.dispatchEvent(Object.assign({
    target,
    preventDefault() {},
    stopPropagation() {}
  }, event));
  fire(area, { type: 'keydown', key: 'Shift' });
  fire(area, { type: 'keydown', key: 'ArrowUp' });
  fire(doc.body, { type: 'keydown', key: 'a' });
  fire(area, { type: 'compositionstart' });
  fire(area, { type: 'input' });
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(area.value, '- item\n- ', 'host empty corruption restores the expected form after non-editing events');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure.stage, 'async-verify');
  assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'checkpoint-restored-expected');
  assert.equal(ctx.runtime.runtime.listContinuationFailure.readbackEmpty, true);
  ctx.runtime.stop();
});

test('empty initial message baseline growing later does not cancel host-empty restoration', async () => {
  const doc = buildMuseDom({ messages: [] });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  assert.equal(area.value, '- item\n- ');
  doc.log.appendChild(userItem('u1', 'delayed first prompt'));
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'checkpoint-restored-expected');
});

test('whole replacement success clears a stale failure and disabling skips async verification', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  ctx.runtime.runtime.listContinuationFailure = {
    at: 1, path: 'list-exit', stage: 'sync-verify', method: 'exec-delete',
    readbackEmpty: false, restored: false
  };
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinueSeq, undefined);

  const doc2 = buildMuseDom({});
  const ctx2 = loadContent(doc2, { verifyDelayMs: 40 });
  ctx2.runtime.setListContinuationEnabled(true);
  const area2 = addTextarea(doc2, '- item');
  stubTextareaExec(doc2, area2);
  const entryEvent2 = shiftEnter(area2);
  assert.equal(ctx2.runtime.onListContinuationKeyDown(entryEvent2), true);
  assert.equal(entryEvent2.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  ctx2.runtime.setListContinuationEnabled(false);
  area2.value = '';
  area2.selectionStart = area2.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area2.value, '', 'verification is skipped while the feature is off');
  assert.equal(ctx2.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx2.runtime.runtime.listContinuationFailure, null);
});

test('textarea mirror uses fractional width, resets width constraints, rejects zero marker height, and uses border bottom', () => {
  const precision = setupTextareaDisplayLineCase({
    text: 'wrapped line', caret: 6, cursorTop: 10, firstTop: 10,
    style: {
      lineHeight: '20px', fontSize: '16px', paddingTop: '0px', paddingBottom: '0px',
      paddingLeft: '0px', paddingRight: '0px', width: '300px', whiteSpace: 'pre-wrap'
    }
  });
  precision.area.clientWidth = 285;
  precision.area.offsetWidth = 300;
  precision.area.getBoundingClientRect = () => ({ top: 0, height: 100, width: 300.6 });
  assert.equal(precision.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', precision.area)), true);
  assert.ok(Math.abs(parseFloat(precision.doc.__lastMirror.style.width) - 285.6) < 0.01);
  assert.equal(precision.doc.__lastMirror.style.minWidth, '0');
  assert.equal(precision.doc.__lastMirror.style.maxWidth, 'none');

  const zero = setupTextareaDisplayLineCase({
    text: 'wrapped line', caret: 6, cursorTop: 10, firstTop: 10,
    markerZero: true, mirrorInvalid: true
  });
  assert.equal(zero.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', zero.area)), false);
  const zeroDiag = zero.ctx.runtime.snapshot().displayLineCheck;
  assert.equal(zeroDiag.reason, 'no-mirror-rect');
  assert.equal(zeroDiag.coordinateSpace, null);

  const borderBottom = setupTextareaDisplayLineCase({
    text: 'wrapped line', caret: 6, markerInvalid: true, mirrorHeight: 40, firstTop: 10,
    style: {
      lineHeight: '20px', fontSize: '16px', paddingTop: '0px', paddingBottom: '0px',
      paddingLeft: '0px', paddingRight: '0px', width: '300px', whiteSpace: 'pre-wrap',
      borderTopWidth: '2px', borderBottomWidth: '18px'
    }
  });
  assert.equal(borderBottom.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', borderBottom.area)), true);
  const borderDiag = borderBottom.ctx.runtime.snapshot().displayLineCheck;
  assert.equal(borderDiag.result, 'first-line');
  assert.equal(borderDiag.firstTop, 2);
});

/* Fix tests: send baseline variants, composer-scoped edits, pending diagnostics, mirror details */

test('empty baseline mouse send matching the draft is treated as a send, not host corruption', async () => {
  const doc = buildMuseDom({ messages: [] });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  assert.equal(area.value, '- item\n- ');
  ctx.runtime.runtime.listContinuationFailure = {
    at: 1, path: 'list-exit', stage: 'sync-verify', method: 'exec-delete',
    readbackEmpty: false, restored: false
  };
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  doc.log.appendChild(userItem('u1', '- item\n- '));
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '', 'draft-matching sent message is recognized with an empty baseline');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('empty baseline send detection matches new speaker-labeled messages to the draft', async () => {
  for (const label of ['ユーザーメッセージ: ', 'User message: ']) {
    const doc = buildMuseDom({ messages: [] });
    const ctx = loadContent(doc, { verifyDelayMs: 40 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const entryEvent = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true, label);
    assert.equal(entryEvent.defaultPrevented, true, label);
    await new Promise((resolve) => setTimeout(resolve, 8));
    assert.equal(area.value, '- item\n- ', label);
    ctx.runtime.runtime.listContinuationFailure = {
      at: 1, path: 'list-exit', stage: 'sync-verify', method: 'exec-delete',
      readbackEmpty: false, restored: false
    };
    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    doc.log.appendChild(userItem('u1', label + '- item\n- '));
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(area.value, '', label + ': draft-matching sent message is recognized with an empty baseline');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false, label);
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null, label);
  }
});

test('send detection survives changed existing message keys and non-increasing counts', async () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: 'beta' }
    ]
  });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  assert.equal(area.value, '- item\n- ');
  doc.log.textContent = '';
  doc.log.appendChild(userItem('u2', 'beta edited'));
  doc.log.appendChild(userItem('u9', 'sent replacement'));
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '', 'changed keys and equal count still detect the send');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('mouse send button click cancels verification before the message DOM appears', async () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  assert.equal(area.value, '- item\n- ');
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const sendButton = h('button', { 'aria-label': 'Send' });
  composer.appendChild(sendButton);
  sendButton.dispatchEvent({ type: 'click', target: sendButton, preventDefault() {}, stopPropagation() {} });
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '', 'send click alone prevents restoration before message DOM arrives');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
  doc.log.appendChild(userItem('u2', 'sent later'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(area.value, '');
  ctx.runtime.stop();
});

test('input events outside the composer and internal replacement input do not cancel restore', async () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  assert.equal(area.value, '- item\n- ');
  const outside = h('textarea', {});
  outside.value = 'other';
  doc.body.appendChild(outside);
  ctx.runtime.onPromptHistoryInput({ target: outside, inputType: 'insertFromPaste' });
  ctx.runtime.runtime.promptInserting = true;
  ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertReplacementText' });
  ctx.runtime.runtime.promptInserting = false;
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'checkpoint-restored-expected');
  assert.equal(ctx.runtime.runtime.listContinuationFailure.stage, 'async-verify');
});

test('prompt history replacement and non-key editing inputs count as intervening edits', async () => {
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: 'beta' }
    ]
  });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  assert.equal(area.value, '- item\n- ');
  installTextareaGeometry(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  area.selectionStart = area.selectionEnd = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
  assert.equal(area.value, 'beta');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, 'beta');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);

  for (const inputType of ['insertCompositionText', 'insertText']) {
    const d = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
    const c = loadContent(d, { verifyDelayMs: 40 });
    c.runtime.setListContinuationEnabled(true);
    const a = addTextarea(d, '- item');
    stubTextareaExec(d, a);
    const entry = shiftEnter(a);
    assert.equal(c.runtime.onListContinuationKeyDown(entry), true);
    assert.equal(entry.defaultPrevented, true);
    await new Promise((resolve) => setTimeout(resolve, 8));
    assert.equal(a.value, '- item\n- ');
    a.value = '- item';
    c.runtime.onPromptHistoryInput({ target: a, inputType, data: 'typed' });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(a.value, '- item', inputType);
    assert.equal(c.runtime.runtime.listContinuationDisabled, false, inputType);
    assert.equal(c.runtime.runtime.listContinuationFailure, null, inputType);
  }
});

test('AltGr and Ctrl+W editing keydowns cancel verification while non-editing keys do not', async () => {
  for (const keyEventData of [
    { key: '@', ctrlKey: true, altKey: true },
    { key: 'w', ctrlKey: true }
  ]) {
    const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
    const ctx = loadContent(doc, { verifyDelayMs: 40 });
    ctx.runtime.setListContinuationEnabled(true);
    ctx.runtime.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const entryEvent = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
    assert.equal(entryEvent.defaultPrevented, true);
    await new Promise((resolve) => setTimeout(resolve, 8));
    area.dispatchEvent(Object.assign({
      type: 'keydown',
      target: area,
      preventDefault() {},
      stopPropagation() {}
    }, keyEventData));
    area.value = '- item';
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(area.value, '- item', JSON.stringify(keyEventData));
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
    ctx.runtime.stop();
  }
});

test('non-pending success clears an old failure diagnostic', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  ctx.runtime.runtime.listContinuationFailure = {
    at: 1, path: 'list-exit', stage: 'sync-verify', method: 'exec-delete',
    readbackEmpty: false, restored: false
  };
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await settleListTimers();
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('paste and drop input events dispatched through the document listener are recorded', async () => {
  for (const inputType of ['insertFromPaste', 'insertFromDrop']) {
    const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
    const ctx = loadContent(doc, { verifyDelayMs: 40 });
    ctx.runtime.setListContinuationEnabled(true);
    ctx.runtime.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const entryEvent = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
    assert.equal(entryEvent.defaultPrevented, true);
    await new Promise((resolve) => setTimeout(resolve, 8));
    area.value = 'listener paste';
    area.selectionStart = area.selectionEnd = area.value.length;
    area.dispatchEvent({
      type: 'input', target: area, inputType,
      preventDefault() {}, stopPropagation() {}
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(area.value, 'listener paste', inputType);
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false, inputType);
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null, inputType);
    ctx.runtime.stop();
  }
});

test('unexpected non-matching async representation restores the expected form without disabling', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 30 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  area.value = '- item\n  -';
  area.selectionStart = area.selectionEnd = area.value.length;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.ok(failure);
  assert.equal(failure.reason, 'checkpoint-restored-expected');
  assert.equal(failure.stage, 'async-verify');
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.restored, true);
  const attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(attempt.checkpoints[1].result, 'cp-mismatch');
  assert.equal(attempt.checkpoints[1].restored, true);
});

test('mirror copies writing mode styles and records width, scrollbar, transform diagnostics', () => {
  const fixture = setupTextareaDisplayLineCase({
    text: 'wrapped line', caret: 6, cursorTop: 10, firstTop: 10,
    style: {
      lineHeight: '20px', fontSize: '16px', paddingTop: '0px', paddingBottom: '0px',
      paddingLeft: '0px', paddingRight: '0px', width: '300px', whiteSpace: 'pre-wrap',
      direction: 'rtl', unicodeBidi: 'embed', textAlign: 'right', hyphens: 'auto',
      lineBreak: 'loose', fontVariationSettings: '"wght" 400', fontFeatureSettings: '"liga" 1',
      fontStretch: 'condensed', transform: 'scale(1)'
    }
  });
  fixture.area.clientWidth = 285;
  fixture.area.offsetWidth = 300;
  assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', fixture.area)), true);
  const mirrorStyle = fixture.doc.__lastMirror.style;
  assert.equal(mirrorStyle.direction, 'rtl');
  assert.equal(mirrorStyle.unicodeBidi, 'embed');
  assert.equal(mirrorStyle.textAlign, 'right');
  assert.equal(mirrorStyle.hyphens, 'auto');
  assert.equal(mirrorStyle.lineBreak, 'loose');
  assert.equal(mirrorStyle.fontVariationSettings, '"wght" 400');
  assert.equal(mirrorStyle.fontFeatureSettings, '"liga" 1');
  assert.equal(mirrorStyle.fontStretch, 'condensed');
  const diag = fixture.ctx.runtime.snapshot().displayLineCheck;
  assert.equal(diag.mirrorWidth, 285);
  assert.equal(diag.scrollbarVisible, true);
  assert.equal(diag.hasTransform, true);
});

test('mirror rejects out-of-range fractional correction and outside-range marker rects while using fallback', () => {
  const wide = setupTextareaDisplayLineCase({
    text: 'wrapped line', caret: 6, cursorTop: 10, firstTop: 10,
    style: {
      lineHeight: '20px', fontSize: '16px', paddingTop: '0px', paddingBottom: '0px',
      paddingLeft: '0px', paddingRight: '0px', width: '300px', whiteSpace: 'pre-wrap'
    }
  });
  wide.area.clientWidth = 285;
  wide.area.offsetWidth = 300;
  wide.area.getBoundingClientRect = () => ({ top: 0, height: 100, width: 302 });
  wide.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', wide.area));
  assert.equal(wide.doc.__lastMirror.style.width, '285px', 'fractional correction >= 2px is rejected');

  const zeroFallback = setupTextareaDisplayLineCase({
    text: 'wrapped line', caret: 6, cursorTop: 10, firstTop: 10,
    markerZero: true, mirrorHeight: 40, lineHeight: 20
  });
  assert.equal(zeroFallback.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', zeroFallback.area)), false);
  const zeroDiag = zeroFallback.ctx.runtime.snapshot().displayLineCheck;
  assert.equal(zeroDiag.rectSource, 'mirror-height');
  assert.equal(zeroDiag.result, 'not-first-line');
  assert.equal(zeroDiag.cursorTop, 20);

  const outside = setupTextareaDisplayLineCase({
    text: 'wrapped line', caret: 6, cursorTop: 10, firstTop: 10,
    markerOutside: true, mirrorHeight: 20, lineHeight: 20
  });
  assert.equal(outside.ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', outside.area)), true);
  const outsideDiag = outside.ctx.runtime.snapshot().displayLineCheck;
  assert.equal(outsideDiag.rectSource, 'mirror-height');
  assert.equal(outsideDiag.result, 'first-line');
});

/* Fix tests: post-newline mismatch, send-button filter, insertion suppression, nav exit, diagnostics */

test('host empty after whole replacement restores the expected form and records a checkpoint failure', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- secret item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await settleListTimers();
  assert.equal(area.value, '- secret item\n- ');
  assert.equal(area.selectionStart, 16);
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.stage, 'async-verify');
  assert.equal(failure.reason, 'checkpoint-restored-expected');
  assert.equal(failure.readbackEmpty, true);
  assert.equal(failure.restored, true);
});

test('a draft-valued readback at async verification restores the expected form', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  area.value = '- item';
  area.selectionStart = area.selectionEnd = 6;
  await settleListTimers();
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.stage, 'async-verify');
  assert.equal(failure.reason, 'checkpoint-restored-expected');
  assert.equal(failure.readbackEmpty, false);
  assert.equal(failure.restored, true);
});

test('non-matching host transformation after replacement restores expected without disabling', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  area.value = '- item\n  * ';
  area.selectionStart = area.selectionEnd = area.value.length;
  await settleListTimers();
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.stage, 'async-verify');
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.reason, 'checkpoint-restored-expected');
  assert.equal(failure.readbackEmpty, false);
  assert.equal(failure.restored, true);
});

test('non-send composer button clicks and untrusted clicks do not cancel verification', async () => {
  for (const row of [
    { label: 'Attach file', isTrusted: true },
    { label: 'Send', isTrusted: false },
    { label: 'Resend', isTrusted: true }
  ]) {
    const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
    const ctx = loadContent(doc, { verifyDelayMs: 40 });
    ctx.runtime.setListContinuationEnabled(true);
    ctx.runtime.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const entryEvent = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
    assert.equal(entryEvent.defaultPrevented, true);
    await new Promise((resolve) => setTimeout(resolve, 8));
    const composer = doc.querySelector('[data-hatch-composer-root]');
    const button = h('button', { 'aria-label': row.label });
    composer.appendChild(button);
    button.dispatchEvent({
      type: 'click', target: button, isTrusted: row.isTrusted,
      preventDefault() {}, stopPropagation() {}
    });
    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(area.value, '- item\n- ', row.label + ' click is not treated as send');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    assert.equal(ctx.runtime.runtime.listContinuationFailure.stage, 'async-verify');
    assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'checkpoint-restored-expected');
    ctx.runtime.stop();
  }
});

test('self marker input is suppressed while later same-string input is recorded', async () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const area = addTextarea(doc, '- item');
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    area.value = value;
    area.selectionStart = area.selectionEnd = value.length;
    area.dispatchEvent({
      type: 'input', target: area, inputType: 'insertReplacementText', data: null,
      preventDefault() {}, stopPropagation() {}
    });
    return true;
  };
  const seqBefore = ctx.runtime.runtime.listUserSeq;
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listUserSeq, seqBefore + 1,
    'self insertion input is not counted as an extra user edit');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
  assert.equal(ctx.runtime.runtime.listPendingInsertions, undefined, 'no pending insertion list is used');

  ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: '- ' });
  assert.equal(ctx.runtime.runtime.listUserSeq, seqBefore + 2, 'later same-string input is recorded');
  ctx.runtime.stop();
});

test('user input with the marker string during a pending window is still recorded', async () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const seqBefore = ctx.runtime.runtime.listUserSeq;
  area.value = '- - item\n';
  area.selectionStart = area.selectionEnd = 2;
  ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: '- ' });
  assert.equal(ctx.runtime.runtime.listUserSeq, seqBefore + 1, 'user marker input is recorded');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- - item\n', 'user marker input is not overwritten by restore');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('outside-composer input still exits prompt history navigation', () => {
  const doc = twoEntryDoc();
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const editable = addEditable(doc, 'my draft');
  editable.selectionStart = 0;
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', editable)), true);
  assert.equal(editable.textContent, 'beta');
  const outside = h('textarea', {});
  outside.value = 'outside input';
  doc.body.appendChild(outside);
  ctx.runtime.onPromptHistoryInput({ target: outside, inputType: 'insertFromPaste' });
  assert.equal(ctx.runtime.runtime.promptNav, null, 'outside input exits prompt history navigation');
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'my draft');
  assert.equal(editable.textContent, 'beta');
});

test('sync readback failure restores the draft, disables, and keeps its diagnostic on a disabled retry', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  let calls = 0;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    calls += 1;
    if (calls === 1) {
      area.value = '';
      area.selectionStart = area.selectionEnd = 0;
      return true;
    }
    area.value = value;
    area.selectionStart = area.selectionEnd = value.length;
    return true;
  };
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  assert.equal(area.value, '- item', 'the draft is restored after the sync empty readback');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.stage, 'sync-verify');
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.reason, 'whole-replace-sync-restored');
  assert.equal(failure.readbackEmpty, true);
  assert.equal(failure.restored, true);

  const retry = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(retry), false);
  assert.equal(retry.defaultPrevented, false);
  assert.equal(area.value, '- item');
  assert.equal(ctx.runtime.runtime.listContinuationFailure.stage, 'sync-verify');
  assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'whole-replace-sync-restored');
});

test('non-success cancellations do not clear an existing failure diagnostic', async () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  const stale = {
    at: 1, path: 'list-exit', stage: 'sync-verify', method: 'exec-delete',
    reason: 'corrupt-restored', readbackEmpty: false, restored: true
  };
  ctx.runtime.runtime.listContinuationFailure = stale;
  doc.location.pathname = '/c/conv-beta-456';
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(ctx.runtime.runtime.listContinuationFailure, stale, 'conversation mismatch does not clear failure');
});

test('an intervening edit prevents the earlier async restore and a later attempt still succeeds', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 20 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const first = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
  assert.equal(first.defaultPrevented, true);
  assert.equal(area.value, '- item\n- ');
  await new Promise((resolve) => setTimeout(resolve, 5));
  area.value = '- item\n- typed';
  area.selectionStart = area.selectionEnd = area.value.length;
  ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(area.value, '- item\n- typed', 'earlier verification does not overwrite the edit');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);

  area.value = '- item';
  area.selectionStart = area.selectionEnd = 6;
  const second = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(second), true);
  assert.equal(second.defaultPrevented, true);
  assert.equal(area.value, '- item\n- ');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

/* Fix tests: empty-equivalent readbacks, send label boundaries, self-insert nav exit, diagnostics */

test('whitespace-only readback after whole replacement restores expected like empty', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  area.value = '   ';
  area.selectionStart = area.selectionEnd = area.value.length;
  await settleListTimers();
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.stage, 'async-verify');
  assert.equal(failure.reason, 'checkpoint-restored-expected');
  assert.equal(failure.readbackEmpty, true);
});

test('whitespace-only and zero-width async readbacks restore expected', async () => {
  for (const blank of ['   ', '\u200b\u200c\u200d\ufeff']) {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { verifyDelayMs: 25 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const entryEvent = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
    await new Promise((resolve) => setTimeout(resolve, 8));
    assert.equal(area.value, '- item\n- ');
    area.value = blank;
    area.selectionStart = area.selectionEnd = blank.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(area.value, '- item\n- ', JSON.stringify(blank));
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false, JSON.stringify(blank));
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.stage, 'async-verify');
    assert.equal(failure.reason, 'checkpoint-restored-expected');
    assert.equal(failure.readbackEmpty, true);
  }
});

test('self marker insertion exits prompt history navigation without recording a user edit', async () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: '- item' }] });
  const ctx = loadContent(doc);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.setListContinuationEnabled(true);
  ctx.runtime.snapshot();
  installTextareaGeometry(doc);
  const area = addTextarea(doc, 'draft');
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
  assert.equal(area.value, '- item');
  assert.notEqual(ctx.runtime.runtime.promptNav, null);
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    const start = area.selectionStart;
    const end = area.selectionEnd;
    area.value = area.value.slice(0, start) + value + area.value.slice(end);
    area.selectionStart = area.selectionEnd = start + value.length;
    area.dispatchEvent({
      type: 'input', target: area, inputType: 'insertText', data: value,
      preventDefault() {}, stopPropagation() {}
    });
    return true;
  };
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await settleListTimers();
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.promptNav, null, 'list marker insertion exits history browsing');
  assert.equal(ctx.runtime.runtime.promptDraftStash, 'draft');
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
  ctx.runtime.stop();
});

test('async verification catches the editor becoming empty after whole replacement', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.stage, 'async-verify');
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.reason, 'checkpoint-restored-expected');
  assert.equal(failure.readbackEmpty, true);
  assert.equal(failure.restored, true);
});

test('a later successful continuation clears a stale async checkpoint diagnostic', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const first = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
  assert.equal(first.defaultPrevented, true);
  area.value = '- item\n  * ';
  area.selectionStart = area.selectionEnd = area.value.length;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'checkpoint-restored-expected');
  assert.equal(area.value, '- item\n- ');
  area.value = '- item';
  area.selectionStart = area.selectionEnd = 6;
  const second = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(second), true);
  assert.equal(second.defaultPrevented, true);
  assert.equal(area.value, '- item\n- ');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('async checkpoint restore updates an earlier failure diagnostic to the final result', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 25 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  assert.equal(area.value, '- item\n- ');
  ctx.runtime.runtime.listContinuationFailure = {
    at: 1, path: 'list-continue', stage: 'sync-verify', method: 'whole-replace',
    reason: 'stale-sync-mismatch', readbackEmpty: false, restored: false
  };
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- item\n- ');
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.ok(failure);
  assert.equal(failure.stage, 'async-verify');
  assert.equal(failure.method, 'whole-replace');
  assert.equal(failure.reason, 'checkpoint-restored-expected');
  assert.equal(failure.readbackEmpty, true);
  assert.equal(failure.restored, true);
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
});

test('input handling does not read the full text when no pending insertion exists', () => {
  const doc = buildMuseDom({ messages: [] });
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '');
  let backing = 'long draft text';
  let reads = 0;
  Object.defineProperty(area, 'value', {
    configurable: true,
    get() { reads += 1; return backing; },
    set(next) { backing = String(next); }
  });
  ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'x' });
  assert.equal(reads, 0, 'no full text read occurs when the pending list is empty');
});

/* Attempt diagnostics: per-attempt values and forced snapshots without body text */

test('a successful list continuation records attempt diagnostics and forces a snapshot', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 20 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  const attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.ok(attempt);
  assert.equal(typeof attempt.at, 'number');
  assert.equal(attempt.plan, 'plan-continue');
  assert.equal(attempt.route, 'whole-replace');
  assert.equal(attempt.sync, 'sync-match');
  assert.equal(attempt.async, 'async-not-run');
  assert.equal(attempt.editor, 'textarea');
  assert.equal(attempt.execResult, true);
  assert.equal(attempt.readbackLength, 9);
  assert.equal(attempt.expectedLength, 9);
  assert.equal(attempt.originalLength, 6);
  assert.equal(attempt.caret, 9);
  assert.equal(attempt.restored, null);
  assert.equal(attempt.autoDisabled, false);
  assert.equal(attempt.reason, 'whole-replace-sync-match');
  const forced = ctx.chromeMessages.filter((message) =>
    message.type === 'dom-snapshot' && message.reason === 'list-continuation-attempt');
  assert.equal(forced.length, 1, 'the attempt snapshot is sent');
  assert.equal(forced[0].listContinuationAttempt.plan, 'plan-continue');
  assert.equal(forced[0].listContinuationAttempt.sync, 'sync-match');
  assert.equal(JSON.stringify(forced[0]).includes('item'), false, 'no draft body in diagnostics');

  await new Promise((resolve) => setTimeout(resolve, 40));
  const done = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(done.id, attempt.id);
  assert.equal(done.async, 'async-match');
  assert.equal(done.reason, 'async-match');
  assert.equal(done.autoDisabled, false);
  assert.equal(done.restored, null);
  assert.equal(done.caret, 9);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('failed list continuation attempts record sync and async classifications', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 20 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  let calls = 0;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    calls += 1;
    if (calls === 1) {
      area.value = '';
      area.selectionStart = area.selectionEnd = 0;
      return true;
    }
    area.value = value;
    area.selectionStart = area.selectionEnd = value.length;
    return true;
  };
  const syncEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(syncEvent), true);
  assert.equal(syncEvent.defaultPrevented, true);
  const syncAttempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(syncAttempt.plan, 'plan-continue');
  assert.equal(syncAttempt.route, 'whole-replace');
  assert.equal(syncAttempt.sync, 'sync-empty');
  assert.equal(syncAttempt.async, 'async-not-run');
  assert.equal(syncAttempt.editor, 'textarea');
  assert.equal(syncAttempt.execResult, true);
  assert.equal(syncAttempt.readbackLength, 0);
  assert.equal(syncAttempt.expectedLength, 9);
  assert.equal(syncAttempt.originalLength, 6);
  assert.equal(syncAttempt.caret, 0);
  assert.equal(syncAttempt.restored, true);
  assert.equal(syncAttempt.autoDisabled, true);
  assert.equal(syncAttempt.reason, 'whole-replace-sync-restored');
  const failureSnapshots = ctx.chromeMessages.filter((message) =>
    message.type === 'dom-snapshot' && message.reason === 'list-continuation-disabled');
  assert.equal(failureSnapshots.length, 1);
  assert.equal(failureSnapshots[0].listContinuationAttempt.sync, 'sync-empty');

  const doc2 = buildMuseDom({});
  const ctx2 = loadContent(doc2, { verifyDelayMs: 20 });
  ctx2.runtime.setListContinuationEnabled(true);
  const area2 = addTextarea(doc2, '- item');
  stubTextareaExec(doc2, area2);
  const entryEvent = shiftEnter(area2);
  assert.equal(ctx2.runtime.onListContinuationKeyDown(entryEvent), true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  area2.value = '';
  area2.selectionStart = area2.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 40));
  const asyncAttempt = ctx2.runtime.runtime.listContinuationAttempt;
  assert.equal(asyncAttempt.plan, 'plan-continue');
  assert.equal(asyncAttempt.sync, 'sync-match');
  assert.equal(asyncAttempt.async, 'async-empty');
  assert.equal(asyncAttempt.readbackLength, 0);
  assert.equal(asyncAttempt.expectedLength, 9);
  assert.equal(asyncAttempt.originalLength, 6);
  assert.equal(asyncAttempt.caret, 0);
  assert.equal(asyncAttempt.restored, true);
  assert.equal(asyncAttempt.autoDisabled, false);
  assert.equal(asyncAttempt.reason, 'checkpoint-restored-expected');
  assert.equal(ctx2.runtime.runtime.listContinuationDisabled, false);
  assert.equal(area2.value, '- item\n- ');
});

test('list continuation attempt diagnostics record feature-off, no-plan, and auto-disabled reasons', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  const area = addTextarea(doc, 'plain text');
  const offEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(offEvent), false);
  let attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(attempt.plan, 'plan-none');
  assert.equal(attempt.route, 'none');
  assert.equal(attempt.sync, 'sync-not-run');
  assert.equal(attempt.async, 'async-not-run');
  assert.equal(attempt.restored, null);
  assert.equal(attempt.autoDisabled, false);
  assert.equal(attempt.reason, 'feature-off');
  assert.equal(typeof attempt.at, 'number');

  ctx.runtime.setListContinuationEnabled(true);
  const noPlanEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(noPlanEvent), false);
  attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(attempt.plan, 'plan-none');
  assert.equal(attempt.route, 'none');
  assert.equal(attempt.sync, 'sync-not-run');
  assert.equal(attempt.async, 'async-not-run');
  assert.equal(attempt.restored, null);
  assert.equal(attempt.autoDisabled, false);
  assert.equal(attempt.reason, 'no-plan');

  const area2 = addTextarea(doc, '- item');
  doc.execCommand = () => false;
  const failEvent = shiftEnter(area2);
  assert.equal(ctx.runtime.onListContinuationKeyDown(failEvent), true);
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  const retryEvent = shiftEnter(area2);
  assert.equal(ctx.runtime.onListContinuationKeyDown(retryEvent), false);
  attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(attempt.plan, 'plan-none');
  assert.equal(attempt.route, 'none');
  assert.equal(attempt.sync, 'sync-not-run');
  assert.equal(attempt.async, 'async-not-run');
  assert.equal(attempt.restored, null);
  assert.equal(attempt.autoDisabled, true);
  assert.equal(attempt.reason, 'auto-disabled');

  const snapshots = ctx.chromeMessages.filter((message) =>
    message.type === 'dom-snapshot'
    && (message.reason === 'list-continuation-attempt' || message.reason === 'list-continuation-disabled'));
  assert.equal(snapshots.length, 4, 'each attempt forces a snapshot');
  assert.equal(JSON.stringify(snapshots).includes('plain text'), false);
  assert.equal(JSON.stringify(snapshots).includes('- item'), false);
});

/* Review regression tests: user edits, attempt matching, strict blank lines, exit restore */

test('async verification detects delayed empty or draft loss after user typing and preserves the edit', async () => {
  for (const corrupted of ['', '- ']) {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { verifyDelayMs: 40 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const entryEvent = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
    assert.equal(entryEvent.defaultPrevented, true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    area.value = '- item\n- typed';
    area.selectionStart = area.selectionEnd = area.value.length;
    const seqBefore = ctx.runtime.runtime.listUserSeq;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
    assert.equal(ctx.runtime.runtime.listUserSeq, seqBefore + 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    area.value = corrupted;
    area.selectionStart = area.selectionEnd = corrupted.length;
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true, JSON.stringify(corrupted));
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.ok(failure, JSON.stringify(corrupted));
    assert.equal(failure.path, 'list-continue');
    assert.equal(failure.stage, 'async-verify');
    assert.equal(failure.method, 'whole-replace');
    assert.equal(failure.reason, 'async-user-edit-corrupt-restored');
    assert.equal(failure.readbackEmpty, corrupted === '');
    assert.equal(failure.restored, true);
    assert.equal(area.value, '- item\n- typed', 'the user edit is restored, not the older draft');
    assert.equal(area.selectionStart, '- item\n- typed'.length);
    const attempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(attempt.async, corrupted === '' ? 'async-empty' : 'async-mismatch');
    assert.equal(attempt.restored, true);
    assert.equal(attempt.autoDisabled, true);
    assert.equal(attempt.reason, 'async-user-edit-corrupt-restored');
    assert.equal(attempt.readbackLength, corrupted.length);
    assert.equal(attempt.caret, corrupted.length);
    assert.equal(JSON.stringify(ctx.runtime.snapshot()).includes('typed'), false);
  }
});

test('a typed edit explained by an input event is kept without failure or disable', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  area.value = '- item\n- typed';
  area.selectionStart = area.selectionEnd = area.value.length;
  ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- item\n- typed');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
  const attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(attempt.async, 'async-skipped');
  assert.equal(attempt.reason, 'async-skipped-user-edit');
  assert.equal(attempt.autoDisabled, false);
  assert.equal(attempt.caret, '- item\n- typed'.length);
});

test('an older async failure does not overwrite a newer attempt diagnostic', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 20 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  const firstAttemptId = ctx.runtime.runtime.listContinuationAttempt.id;
  const firstAttemptRecord = ctx.runtime.runtime.listContinuationAttempt;
  area.value = 'plain text';
  area.selectionStart = area.selectionEnd = area.value.length;
  const noneEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(noneEvent), false);
  const secondAttempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.notEqual(secondAttempt.id, firstAttemptId);
  assert.equal(secondAttempt.plan, 'plan-none');
  assert.equal(secondAttempt.reason, 'no-plan');
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.ok(failure);
  assert.equal(failure.stage, 'async-verify');
  assert.equal(failure.reason, 'checkpoint-restored-expected');
  assert.equal(ctx.runtime.runtime.listContinuationAttempt.id, secondAttempt.id);
  assert.equal(ctx.runtime.runtime.listContinuationAttempt.plan, 'plan-none');
  assert.equal(ctx.runtime.runtime.listContinuationAttempt.route, 'none');
  assert.equal(ctx.runtime.runtime.listContinuationAttempt.sync, 'sync-not-run');
  assert.equal(ctx.runtime.runtime.listContinuationAttempt.async, 'async-not-run');
  assert.equal(ctx.runtime.runtime.listContinuationAttempt.reason, 'no-plan');
  assert.equal(ctx.runtime.runtime.listContinuationAttempt.restored, null);
  assert.equal(ctx.runtime.runtime.listContinuationAttempt.autoDisabled, false);
  assert.equal(firstAttemptRecord.checkpoints.length, 2, 'the older attempt records its checkpoint results');
  assert.equal(firstAttemptRecord.readbackLength, 0, 'the older attempt metrics are updated as a whole');
  assert.equal(firstAttemptRecord.expectedLength, 9);
  assert.equal(firstAttemptRecord.originalLength, 6);
  assert.equal(firstAttemptRecord.caret, 0);
  assert.equal(firstAttemptRecord.async, 'async-empty');
  assert.equal(firstAttemptRecord.restored, true);
  assert.equal(firstAttemptRecord.reason, 'checkpoint-restored-expected');
});

test('whole replacement preserves blank lines and trailing spaces in the draft', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 20 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item\n\n  second  ');
  area.selectionStart = area.selectionEnd = 6;
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  assert.equal(area.value, '- item\n- \n\n  second  ');
  assert.equal(area.selectionStart, 9);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(area.value, '- item\n- \n\n  second  ');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
});

test('a failed exit delete restores the draft through a replacement and records the result', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- a\n- ');
  area.selectionStart = area.selectionEnd = 6;
  doc.execCommand = (command, ui, value) => {
    if (command === 'delete') {
      area.value = 'corrupted output';
      area.selectionStart = area.selectionEnd = area.value.length;
      return true;
    }
    if (command === 'insertText') {
      area.value = value;
      area.selectionStart = area.selectionEnd = value.length;
      return true;
    }
    return false;
  };
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), false);
  assert.equal(event.defaultPrevented, false);
  assert.equal(area.value, '- a\n- ');
  assert.equal(area.selectionStart, 6);
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.path, 'list-exit');
  assert.equal(failure.stage, 'sync-verify');
  assert.equal(failure.reason, 'corrupt-restored');
  assert.equal(failure.restored, true);
  const attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(attempt.plan, 'plan-exit');
  assert.equal(attempt.route, 'exec-delete');
  assert.equal(attempt.sync, 'sync-mismatch');
  assert.equal(attempt.execResult, true);
  assert.equal(attempt.readbackLength, 'corrupted output'.length);
  assert.equal(attempt.expectedLength, 4);
  assert.equal(attempt.originalLength, 6);
  assert.equal(attempt.restored, true);
  assert.equal(attempt.autoDisabled, true);
  assert.equal(attempt.reason, 'corrupt-restored');
});

/* Second review regression tests: Enter send, overlapping timers, editor-specific readback */

test('Enter send during async verification skips without failure or disable', async () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  assert.equal(area.value, '- item\n- ');
  await new Promise((resolve) => setTimeout(resolve, 5));
  const sendEvent = Object.assign({ type: 'keydown' }, keyEvent('Enter', area));
  area.dispatchEvent(sendEvent);
  assert.equal(ctx.runtime.runtime.listSendClickSeq > 0, true);
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
  assert.equal(area.value, '', 'a send does not trigger draft restoration');
  const attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(attempt.async, 'async-skipped');
  assert.equal(attempt.reason, 'async-skipped-send');
  assert.equal(attempt.autoDisabled, false);
  assert.equal(ctx.runtime.runtime.listUserEdit, null);
  ctx.runtime.stop();
});

test('Enter outside the composer is not recorded as a list send action', () => {
  const doc = buildMuseDom({ messages: [{ id: 'u1', role: 'user', text: 'alpha' }] });
  const ctx = loadContent(doc);
  ctx.runtime.start();
  const outside = h('textarea', {});
  outside.value = 'outside';
  doc.body.appendChild(outside);
  outside.dispatchEvent(Object.assign({ type: 'keydown' }, keyEvent('Enter', outside)));
  assert.equal(ctx.runtime.runtime.listSendClickSeq, 0);
  ctx.runtime.stop();
});

test('overlapping verification timers preserve the newer attempt user edit and restore it', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { verifyDelayMs: 100 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const first = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
    assert.equal(first.defaultPrevented, true);
    assert.equal(area.value, '- item\n- ');
    assert.equal(timers.length, 1);
    const firstAttempt = ctx.runtime.runtime.listContinuationAttempt;

    area.value = '- item\n- next';
    area.selectionStart = area.selectionEnd = area.value.length;
    const second = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(second), true);
    assert.equal(second.defaultPrevented, true);
    assert.equal(area.value, '- item\n- next\n- ');
    assert.equal(timers.length, 2);
    const secondAttempt = ctx.runtime.runtime.listContinuationAttempt;

    area.value = '- item\n- next\n- typed';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
    assert.equal(ctx.runtime.runtime.listUserEdit.attemptId, secondAttempt.id);
    area.value = '';
    area.selectionStart = area.selectionEnd = 0;

    timers[0].fn();
    assert.equal(ctx.runtime.runtime.listContinuationAttempt.id, secondAttempt.id);
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false,
      'the earlier timer does not auto-disable before the newer attempt verifies');
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null,
      'the earlier timer does not record a failure before the newer attempt verifies');
    assert.equal(ctx.runtime.runtime.listUserEdit && ctx.runtime.runtime.listUserEdit.attemptId, secondAttempt.id,
      'the earlier timer leaves the newer attempt capture intact');
    assert.equal(area.value, '', 'the earlier timer does not restore the older draft');
    assert.equal(firstAttempt.stopReason, 'async-skipped-delegated');
    assert.equal(firstAttempt.checkpoints.length, 2);
    assert.equal(firstAttempt.checkpoints[1].result, 'cp-skipped');
    assert.equal(firstAttempt.checkpoints[1].reason, 'async-skipped-delegated');

    timers[1].fn();
    assert.equal(area.value, '- item\n- next\n- typed', 'the newer attempt restores the user edit');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.stage, 'async-verify');
    assert.equal(failure.reason, 'async-user-edit-corrupt-restored');
    assert.equal(failure.restored, true);
    const attempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(attempt.id, secondAttempt.id);
    assert.equal(attempt.restored, true);
    assert.equal(attempt.autoDisabled, true);
    assert.equal(attempt.reason, 'async-user-edit-corrupt-restored');
  });
});

test('captured user edit takes priority over a forward-prefix async match', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  area.value = '- item\n- typed';
  area.selectionStart = area.selectionEnd = area.value.length;
  ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
  await new Promise((resolve) => setTimeout(resolve, 5));
  area.value = '- item\n- ';
  area.selectionStart = area.selectionEnd = area.value.length;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  assert.equal(area.value, '- item\n- typed', 'the rolled-back typing is detected and restored');
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.reason, 'async-user-edit-corrupt-restored');
  assert.equal(failure.restored, true);
  const attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(attempt.async, 'async-mismatch');
  assert.equal(attempt.restored, true);
  assert.equal(attempt.reason, 'async-user-edit-corrupt-restored');
});

test('an editing keydown without text change keeps the capture for a later empty restore', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  area.value = '- item\n- typed';
  area.selectionStart = area.selectionEnd = area.value.length;
  ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
  area.dispatchEvent(Object.assign({ type: 'keydown' }, keyEvent('a', area)));
  assert.equal(ctx.runtime.runtime.listUserEdit.seq < ctx.runtime.runtime.listUserSeq, true);
  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  assert.equal(area.value, '- item\n- typed', 'the capture is not invalidated by a no-change editing keydown');
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.reason, 'async-user-edit-corrupt-restored');
  assert.equal(failure.restored, true);
  const attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(attempt.restored, true);
  assert.equal(attempt.reason, 'async-user-edit-corrupt-restored');
  ctx.runtime.stop();
});

test('pending user edit capture is preserved while verification is pending and released on completion', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { verifyDelayMs: 40 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(area)), true);
    area.value = '- item\n- typed';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
    assert.ok(ctx.runtime.runtime.listUserEdit);
    ctx.runtime.setListContinuationEnabled(false);
    assert.ok(ctx.runtime.runtime.listUserEdit, 'feature off keeps a capture that is still pending verification');
    timers[0].fn();
    assert.equal(ctx.runtime.runtime.listUserEdit, null, 'completed verification releases the capture');
    assert.equal(ctx.runtime.runtime.listContinuationAttempt.async, 'async-skipped');
    assert.equal(ctx.runtime.runtime.listContinuationAttempt.reason, 'async-skipped-feature-off');

    const doc2 = buildMuseDom({});
    const ctx2 = loadContent(doc2, { verifyDelayMs: 40 });
    ctx2.runtime.setListContinuationEnabled(true);
    const area2 = addTextarea(doc2, '- item');
    stubTextareaExec(doc2, area2);
    assert.equal(ctx2.runtime.onListContinuationKeyDown(shiftEnter(area2)), true);
    area2.value = '- item\n- typed';
    area2.selectionStart = area2.selectionEnd = area2.value.length;
    ctx2.runtime.onPromptHistoryInput({ target: area2, inputType: 'insertText', data: 'typed' });
    assert.ok(ctx2.runtime.runtime.listUserEdit);
    area2.value = '- item';
    area2.selectionStart = area2.selectionEnd = 6;
    assert.equal(ctx2.runtime.onListContinuationKeyDown(shiftEnter(area2)), true);
    assert.equal(ctx2.runtime.runtime.listUserEdit, null, 'a newer continue attempt releases the previous capture');
  });
});

test('editor-specific readback keeps contenteditable equivalence and textarea strictness', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = h('div', { contenteditable: 'true' }, ['- item']);
  composer.appendChild(editable);
  const textNode = editable.childNodes[0];
  let caretRange = {
    startContainer: textNode,
    startOffset: 6,
    collapsed: true,
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; this.collapsed = true; },
    cloneRange() { return this; },
    toString() { return ''; }
  };
  ctx.fakeWindow.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: true,
    getRangeAt: () => caretRange,
    removeAllRanges() {},
    addRange(range) { if (range) caretRange = range; },
    modify() {}
  });
  doc.createRange = () => ({
    startContainer: null,
    startOffset: 0,
    selectNodeContents() {},
    collapse() {},
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
    cloneRange() { return this; },
    toString() { return ''; }
  });
  let expectedActual = '';
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    expectedActual = value.replace('\n', '\n\n') + '  ';
    textNode.nodeValue = expectedActual;
    caretRange = {
      startContainer: textNode,
      startOffset: expectedActual.length,
      collapsed: true,
      setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
      cloneRange() { return this; },
      toString() { return ''; }
    };
    return true;
  };
  const contentEvent = shiftEnter(editable);
  assert.equal(ctx.runtime.onListContinuationKeyDown(contentEvent), true);
  assert.equal(contentEvent.defaultPrevented, true);
  assert.equal(editable.textContent, expectedActual, 'contenteditable equivalent readback is accepted');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
  assert.equal(ctx.runtime.runtime.listContinuationAttempt.sync, 'sync-match');

  const doc2 = buildMuseDom({});
  const ctx2 = loadContent(doc2);
  ctx2.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc2, '- item');
  doc2.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    area.value = value === '- item\n- ' ? '- item\n-' : value;
    area.selectionStart = area.selectionEnd = area.value.length;
    return true;
  };
  const areaEvent = shiftEnter(area);
  assert.equal(ctx2.runtime.onListContinuationKeyDown(areaEvent), true);
  assert.equal(areaEvent.defaultPrevented, true);
  assert.equal(area.value, '- item');
  assert.equal(ctx2.runtime.runtime.listContinuationDisabled, true);
  assert.equal(ctx2.runtime.runtime.listContinuationFailure.method, 'whole-replace');
  assert.equal(ctx2.runtime.runtime.listContinuationFailure.stage, 'sync-verify');
  assert.equal(ctx2.runtime.runtime.listContinuationAttempt.sync, 'sync-mismatch');
});

test('failed exit passes through the default newline without losing the draft', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- a\n- ');
  area.selectionStart = area.selectionEnd = 6;
  doc.execCommand = () => false;
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), false);
  assert.equal(event.defaultPrevented, false);
  assert.equal(area.value, '- a\n- ');
  applyTextareaNewline(area);
  assert.equal(area.value, '- a\n- \n');
  assert.equal(area.selectionStart, 7);
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'exit-unchanged');
});

function withFakeListTimers(fn) {
  const scheduled = [];
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (handler, delay) => {
    const timer = { fn: handler, delay, handle: null };
    scheduled.push(timer);
    return timer;
  };
  try {
    return fn(scheduled);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
}

test('older timer does not fail or disable when a newer continue attempt intentionally clears the editor', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { verifyDelayMs: 300 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const first = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
    assert.equal(timers.length, 1);

    area.value = '- item\n- typed';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
    const second = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(second), true);
    assert.equal(second.defaultPrevented, true);
    assert.equal(area.value, '- item\n- typed\n- ');
    assert.equal(timers.length, 2);
    const secondAttempt = ctx.runtime.runtime.listContinuationAttempt;

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'deleteContentBackward' });
    assert.equal(ctx.runtime.runtime.listUserEdit.attemptId, secondAttempt.id);
    assert.equal(ctx.runtime.runtime.listUserEdit.text, '');

    timers[0].fn();
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false,
      'the earlier timer defers without auto-disabling');
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null,
      'the earlier timer defers without recording a failure');
    assert.equal(ctx.runtime.runtime.listUserEdit.attemptId, secondAttempt.id,
      'the newer attempt capture survives the earlier timer');
    assert.equal(ctx.runtime.runtime.listContinuationAttempt.id, secondAttempt.id);

    timers[1].fn();
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false,
      'intentional clearing through the newer attempt does not auto-disable');
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null,
      'intentional clearing through the newer attempt records no failure');
    assert.equal(area.value, '');
    assert.equal(ctx.runtime.runtime.listUserEdit, null);
    const attempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(attempt.id, secondAttempt.id);
    assert.equal(attempt.async, 'async-skipped');
    assert.equal(attempt.reason, 'async-skipped-user-edit');
  });
});

test('older timer defers when a transient empty recovers before the newer attempt verifies', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { verifyDelayMs: 300 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(shiftEnter(area)), true);
    assert.equal(timers.length, 1);

    area.value = '- item\n- next';
    area.selectionStart = area.selectionEnd = area.value.length;
    const second = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(second), true);
    assert.equal(area.value, '- item\n- next\n- ');
    assert.equal(timers.length, 2);
    const secondAttempt = ctx.runtime.runtime.listContinuationAttempt;

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[0].fn();
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
    assert.equal(ctx.runtime.runtime.listContinuationAttempt.id, secondAttempt.id);

    area.value = '- item\n- next\n- ';
    area.selectionStart = area.selectionEnd = area.value.length;
    timers[1].fn();
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false,
      'recovered content does not auto-disable');
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null,
      'recovered content records no failure');
    assert.equal(area.value, '- item\n- next\n- ');
    const attempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(attempt.id, secondAttempt.id);
    assert.equal(attempt.async, 'async-match');
    assert.equal(attempt.reason, 'async-match');
  });
});

test('plan-none attempt record keeps a pending user edit capture for delayed empty restore', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { verifyDelayMs: 300 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const first = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
    const firstAttempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(timers.length, 1);

    area.value = '- item\n- typed';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
    assert.equal(ctx.runtime.runtime.listUserEdit.attemptId, firstAttempt.id);

    area.value = '- item\n- typed\nplain';
    area.selectionStart = area.selectionEnd = area.value.length;
    const noneEvent = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(noneEvent), false);
    const noneAttempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.notEqual(noneAttempt.id, firstAttempt.id);
    assert.equal(noneAttempt.plan, 'plan-none');
    assert.equal(ctx.runtime.runtime.listUserEdit.attemptId, firstAttempt.id,
      'a non-verifying attempt record keeps the pending capture');

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[0].fn();
    assert.equal(area.value, '- item\n- typed', 'delayed empty still restores the captured user edit');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.path, 'list-continue');
    assert.equal(failure.stage, 'async-verify');
    assert.equal(failure.reason, 'async-user-edit-corrupt-restored');
    assert.equal(failure.restored, true);
    assert.equal(ctx.runtime.runtime.listContinuationAttempt.id, noneAttempt.id);
    assert.equal(ctx.runtime.runtime.listContinuationAttempt.plan, 'plan-none');
    assert.equal(ctx.runtime.runtime.listContinuationAttempt.autoDisabled, false,
      'an unrelated plan-none attempt is not marked auto-disabled by an older failure');
  });
});

test('feature off and on during the window keeps a pending user edit capture for restore', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { verifyDelayMs: 300 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const first = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
    assert.equal(timers.length, 1);

    area.value = '- item\n- typed';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
    assert.ok(ctx.runtime.runtime.listUserEdit);
    ctx.runtime.setListContinuationEnabled(false);
    ctx.runtime.setListContinuationEnabled(true);
    assert.ok(ctx.runtime.runtime.listUserEdit,
      'toggling the feature off and on keeps the pending capture');

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[0].fn();
    assert.equal(area.value, '- item\n- typed');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.reason, 'async-user-edit-corrupt-restored');
    assert.equal(failure.restored, true);
    const attempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(attempt.restored, true);
    assert.equal(attempt.autoDisabled, true);
    assert.equal(attempt.reason, 'async-user-edit-corrupt-restored');
  });
});

test('pending capture follows a plan-none line break without restoring over it', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { verifyDelayMs: 300 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const first = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
    assert.equal(timers.length, 1);
    const firstAttempt = ctx.runtime.runtime.listContinuationAttempt;

    area.value = '- item\n- typed';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
    assert.equal(ctx.runtime.runtime.listUserEdit.attemptId, firstAttempt.id);

    area.value = '- item\n- typed\nplain';
    area.selectionStart = area.selectionEnd = area.value.length;
    const noneEvent = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(noneEvent), false);
    assert.equal(noneEvent.defaultPrevented, false);
    const noneAttempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(noneAttempt.plan, 'plan-none');

    area.value += '\n';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertLineBreak' });
    assert.equal(ctx.runtime.runtime.listUserEdit.attemptId, firstAttempt.id);
    assert.equal(ctx.runtime.runtime.listUserEdit.text, '- item\n- typed\nplain\n');

    timers[0].fn();
    assert.equal(area.value, '- item\n- typed\nplain\n', 'the legitimate line break is kept');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false,
      'a legitimate plan-none line break does not auto-disable');
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null,
      'a legitimate plan-none line break records no failure');
    assert.equal(ctx.runtime.runtime.listContinuationAttempt.id, noneAttempt.id);
    assert.equal(ctx.runtime.runtime.listContinuationAttempt.plan, 'plan-none');
  });
});

test('pending capture follows typing after plan-none and restores the latest edit on delayed empty', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { verifyDelayMs: 300 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const first = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
    const firstAttempt = ctx.runtime.runtime.listContinuationAttempt;

    area.value = '- item\n- typed';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
    area.value = '- item\n- typed\nplain';
    area.selectionStart = area.selectionEnd = area.value.length;
    const noneEvent = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(noneEvent), false);
    const noneAttempt = ctx.runtime.runtime.listContinuationAttempt;

    area.value += '\n';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertLineBreak' });
    area.value += 'more';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'more' });
    const latest = '- item\n- typed\nplain\nmore';
    assert.equal(ctx.runtime.runtime.listUserEdit.attemptId, firstAttempt.id);
    assert.equal(ctx.runtime.runtime.listUserEdit.text, latest);

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[0].fn();
    assert.equal(area.value, latest, 'the latest typed edit is restored on delayed empty');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.path, 'list-continue');
    assert.equal(failure.stage, 'async-verify');
    assert.equal(failure.reason, 'async-user-edit-corrupt-restored');
    assert.equal(failure.restored, true);
    const current = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(current.id, noneAttempt.id);
    assert.equal(current.plan, 'plan-none');
    assert.equal(current.autoDisabled, false);
  });
});

test('plan-exit schedules its own verification and restores the exit result on delayed empty', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { verifyDelayMs: 300 });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const first = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
    assert.equal(timers.length, 1);

    area.value = '- item\n- typed';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });

    area.value = '- item\n- typed\n- ';
    area.selectionStart = area.selectionEnd = area.value.length;
    const exitEvent = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(exitEvent), true);
    assert.equal(exitEvent.defaultPrevented, true);
    assert.equal(area.value, '- item\n- typed\n');
    assert.equal(timers.length, 2, 'plan-exit schedules its own verification timer');
    const exitAttempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(exitAttempt.plan, 'plan-exit');
    assert.equal(ctx.runtime.runtime.listUserEdit.attemptId, exitAttempt.id);

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[0].fn();
    assert.equal(area.value, '', 'the older continue timer defers to the exit verification');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
    assert.equal(ctx.runtime.runtime.listContinuationAttempt.id, exitAttempt.id);

    timers[1].fn();
    assert.equal(area.value, '- item\n- typed\n', 'the exit verification restores the latest exit result');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.path, 'list-exit');
    assert.equal(failure.stage, 'async-verify');
    assert.equal(failure.reason, 'checkpoint-restored-expected');
    assert.equal(failure.restored, true);
    const attempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(attempt.id, exitAttempt.id);
    assert.equal(attempt.restored, true);
    assert.equal(attempt.autoDisabled, false);
    assert.equal(attempt.reason, 'checkpoint-restored-expected');
  });
});

/* Late-clear multi-stage checkpoints */

test('multi-stage checkpoints detect a late clear and restore the expected form', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40, 60] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    assert.equal(area.value, '- item\n- ');
    const attempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(attempt.checkpoints.length, 1);
    assert.equal(attempt.checkpoints[0].checkpoint, 'cp-sync');
    assert.equal(attempt.checkpoints[0].result, 'cp-match');
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 20);

    timers[0].fn();
    assert.equal(timers.length, 2, 'the next checkpoint is scheduled after a match');
    assert.equal(timers[1].delay, 20);
    assert.equal(attempt.checkpoints.length, 2);
    assert.equal(attempt.checkpoints[1].checkpoint, 'cp-20ms');
    assert.equal(attempt.checkpoints[1].result, 'cp-match');
    assert.equal(attempt.checkpoints[1].readbackLength, 9);
    assert.equal(attempt.checkpoints[1].expectedLength, 9);

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[1].fn();
    assert.equal(area.value, '- item\n- ', 'the expected form is restored at the later checkpoint');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.stage, 'async-verify');
    assert.equal(failure.reason, 'checkpoint-restored-expected');
    assert.equal(failure.restored, true);
    assert.equal(failure.readbackEmpty, true);
    assert.equal(attempt.checkpoints.length, 3);
    assert.equal(attempt.checkpoints[2].checkpoint, 'cp-40ms');
    assert.equal(attempt.checkpoints[2].result, 'cp-empty');
    assert.equal(attempt.checkpoints[2].editSignal, 'edit-none');
    assert.equal(attempt.checkpoints[2].restored, true);
    assert.equal(attempt.checkpoints[2].reason, 'checkpoint-restored-expected');
    assert.equal(timers.length, 3);

    timers[2].fn();
    assert.equal(area.value, '- item\n- ');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
    assert.equal(attempt.checkpoints.length, 4);
    assert.equal(attempt.checkpoints[3].checkpoint, 'cp-60ms');
    assert.equal(attempt.checkpoints[3].result, 'cp-match');
    assert.equal(attempt.async, 'async-match');
    assert.equal(ctx.runtime.runtime.listPendingVerifyIds.length, 0);
  });
});

test('a repeated clear after restoring the expected form restores the original draft and disables', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40, 60] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    const attempt = ctx.runtime.runtime.listContinuationAttempt;

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[0].fn();
    assert.equal(area.value, '- item\n- ', 'first clear restores the expected form');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'checkpoint-restored-expected');
    assert.equal(attempt.checkpoints.length, 2);
    assert.equal(attempt.checkpoints[1].result, 'cp-empty');
    assert.equal(attempt.checkpoints[1].restored, true);
    assert.equal(timers.length, 2);

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[1].fn();
    assert.equal(area.value, '- item', 'second clear restores the original pre-newline draft');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.reason, 'async-corrupt-restored');
    assert.equal(failure.restored, true);
    assert.equal(attempt.checkpoints.length, 3);
    assert.equal(attempt.checkpoints[2].checkpoint, 'cp-40ms');
    assert.equal(attempt.checkpoints[2].result, 'cp-empty');
    assert.equal(attempt.checkpoints[2].restored, true);
    assert.equal(attempt.checkpoints[2].reason, 'async-corrupt-restored');
    assert.equal(attempt.autoDisabled, true);
    assert.equal(timers.length, 2, 'no further checkpoints are scheduled after auto-disable');
    assert.equal(ctx.runtime.runtime.listPendingVerifyIds.length, 0);
  });
});

test('multi-stage checkpoints do not restore when the user keeps editing', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    const attempt = ctx.runtime.runtime.listContinuationAttempt;

    area.value = '- item\n- typed';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
    timers[0].fn();
    assert.equal(area.value, '- item\n- typed');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
    assert.equal(attempt.checkpoints.length, 2);
    assert.equal(attempt.checkpoints[1].result, 'cp-user-edit');
    assert.equal(attempt.checkpoints[1].editSignal, 'edit-prefix');
    assert.equal(attempt.checkpoints[1].restored, false);
    assert.equal(timers.length, 2);

    timers[1].fn();
    assert.equal(area.value, '- item\n- typed');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
    assert.equal(attempt.checkpoints.length, 3);
    assert.equal(attempt.checkpoints[2].checkpoint, 'cp-40ms');
    assert.equal(attempt.checkpoints[2].result, 'cp-user-edit');
    assert.equal(attempt.checkpoints[2].restored, false);
    assert.equal(attempt.async, 'async-skipped');
    assert.equal(attempt.reason, 'async-skipped-user-edit');
  });
});

test('multi-stage checkpoints stop on conversation change, send detection, and editor replacement', () => {
  const cases = ['conversation', 'send', 'editor'];
  for (const kind of cases) {
    withFakeListTimers((timers) => {
      const doc = buildMuseDom({});
      const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40, 60] });
      ctx.runtime.setListContinuationEnabled(true);
      const area = addTextarea(doc, '- item');
      stubTextareaExec(doc, area);
      const event = shiftEnter(area);
      assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
      const attempt = ctx.runtime.runtime.listContinuationAttempt;
      timers[0].fn();
      assert.equal(timers.length, 2);

      if (kind === 'conversation') {
        doc.location.pathname = '/c/conv-beta-456';
        area.value = '';
        area.selectionStart = area.selectionEnd = 0;
      } else if (kind === 'send') {
        area.value = '';
        area.selectionStart = area.selectionEnd = 0;
        doc.log.appendChild(userItem('u-sent', 'sent message'));
      } else {
        doc.querySelector('[data-hatch-composer-root]').removeChild(area);
      }
      timers[1].fn();
      const expectedReason = kind === 'conversation' ? 'async-skipped-conversation'
        : (kind === 'send' ? 'async-skipped-send' : 'async-skipped-editor');
      assert.equal(ctx.runtime.runtime.listContinuationDisabled, false, kind);
      assert.equal(ctx.runtime.runtime.listContinuationFailure, null, kind);
      if (kind !== 'editor') assert.equal(area.value, '', kind + ' skips restoration');
      assert.equal(attempt.stopReason, expectedReason, kind);
      assert.equal(attempt.reason, expectedReason, kind);
      assert.equal(attempt.checkpoints.length, 3, kind);
      assert.equal(attempt.checkpoints[2].result, 'cp-skipped', kind);
      assert.equal(attempt.checkpoints[2].reason, expectedReason, kind);
      assert.equal(timers.length, 2, kind + ' stops remaining checkpoints');
      assert.equal(ctx.runtime.runtime.listPendingVerifyIds.length, 0, kind);
    });
  }
});

test('diagnostics retain the last five list continuation attempts with checkpoint lists', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, 'plain text');
  for (let i = 0; i < 6; i += 1) {
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), false);
  }
  const attempts = Array.from(ctx.runtime.runtime.listContinuationAttempts);
  assert.equal(attempts.length, 5);
  assert.deepEqual(attempts.map((item) => item.id), [2, 3, 4, 5, 6]);
  for (const item of attempts) {
    assert.equal(item.plan, 'plan-none');
    assert.equal(Array.isArray(item.checkpoints), true);
  }
  const snap = ctx.runtime.snapshot();
  assert.equal(snap.listContinuationAttempts.length, 5);
  assert.deepEqual(Array.from(snap.listContinuationAttempts, (item) => item.id), [2, 3, 4, 5, 6]);
  assert.equal(snap.listContinuationAttempt.id, 6);
  for (const item of snap.listContinuationAttempts) {
    assert.equal(Array.isArray(item.checkpoints), true);
  }
  assert.equal(JSON.stringify(snap).includes('plain text'), false);
});

test('exit path uses multi-stage checkpoints to restore expected then draft on reclear', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40, 60] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item\n- ');
    stubTextareaExec(doc, area);
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    assert.equal(event.defaultPrevented, true);
    assert.equal(area.value, '- item\n');
    const attempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(attempt.plan, 'plan-exit');
    assert.equal(attempt.checkpoints.length, 1);
    assert.equal(attempt.checkpoints[0].checkpoint, 'cp-sync');
    assert.equal(attempt.checkpoints[0].result, 'cp-match');

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[0].fn();
    assert.equal(area.value, '- item\n', 'exit verification restores the exit result first');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    let failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.path, 'list-exit');
    assert.equal(failure.reason, 'checkpoint-restored-expected');
    assert.equal(failure.restored, true);
    assert.equal(attempt.checkpoints.length, 2);
    assert.equal(attempt.checkpoints[1].result, 'cp-empty');
    assert.equal(attempt.checkpoints[1].restored, true);

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[1].fn();
    assert.equal(area.value, '- item\n- ', 're-clear restores the original draft');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.path, 'list-exit');
    assert.equal(failure.reason, 'async-corrupt-restored');
    assert.equal(failure.restored, true);
    assert.equal(attempt.checkpoints.length, 3);
    assert.equal(attempt.checkpoints[2].result, 'cp-empty');
    assert.equal(attempt.checkpoints[2].restored, true);
    assert.equal(attempt.autoDisabled, true);
    assert.equal(timers.length, 2);
  });
});

/* Review regression tests: capture targeting, restore failure, repeat, retention, handoff */

test('history replacement updates the pending capture and restores it on delayed empty', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({
      messages: [
        { id: 'u1', role: 'user', text: 'alpha' },
        { id: 'u2', role: 'user', text: 'beta' }
      ]
    });
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    installTextareaGeometry(doc);
    ctx.runtime.setPromptHistoryEnabled(true);
    ctx.runtime.snapshot();
    area.selectionStart = area.selectionEnd = 0;
    assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true);
    assert.equal(area.value, 'beta');
    assert.equal(ctx.runtime.runtime.listUserEdit.text, 'beta');

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[0].fn();
    assert.equal(area.value, 'beta', 'history replacement is restored after delayed empty');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.reason, 'async-user-edit-corrupt-restored');
    assert.equal(failure.restored, true);
  });
});

test('editing another composer editable does not drop the pending capture of the target', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    const other = addTextarea(doc, '');
    stubTextareaExec(doc, area);
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    area.value = '- item\n- typed';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
    assert.equal(ctx.runtime.runtime.listUserEdit.editable, area);

    other.value = 'other draft';
    other.selectionStart = other.selectionEnd = other.value.length;
    ctx.runtime.onPromptHistoryInput({ target: other, inputType: 'insertText', data: 'other' });
    assert.equal(ctx.runtime.runtime.listUserEdit.editable, area,
      'editing another editable keeps the target capture');

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[0].fn();
    assert.equal(area.value, '- item\n- typed', 'the target capture is restored');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'async-user-edit-corrupt-restored');
  });
});

test('failed expected restore escalates to draft restore and auto-disable on the next corruption', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    let backing = area.value;
    let blockExpected = false;
    Object.defineProperty(area, 'value', {
      configurable: true,
      get() { return backing; },
      set(next) {
        const value = String(next == null ? '' : next);
        if (blockExpected && value === '- item\n- ') return;
        backing = value;
      }
    });
    doc.execCommand = (command, ui, value) => {
      if (command !== 'insertText') return false;
      if (blockExpected && value === '- item\n- ') return false;
      area.value = value;
      area.selectionStart = area.selectionEnd = area.value.length;
      return true;
    };
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    const attempt = ctx.runtime.runtime.listContinuationAttempt;
    blockExpected = true;
    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[0].fn();
    assert.equal(area.value, '');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'checkpoint-restore-expected-failed');
    assert.equal(attempt.checkpoints.length, 2);
    assert.equal(attempt.checkpoints[1].result, 'cp-empty');
    assert.equal(attempt.checkpoints[1].restored, false);
    assert.equal(attempt.checkpoints[1].reason, 'checkpoint-restore-expected-failed');
    assert.equal(timers.length, 2);

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[1].fn();
    assert.equal(area.value, '- item', 'after a failed expected restore, the next corruption restores the draft');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.reason, 'async-corrupt-restored');
    assert.equal(failure.restored, true);
    assert.equal(attempt.checkpoints.length, 3);
    assert.equal(attempt.checkpoints[2].restored, true);
    assert.equal(attempt.checkpoints[2].reason, 'async-corrupt-restored');
    assert.equal(attempt.autoDisabled, true);
  });
});

test('expected restore failure at the final checkpoint still auto-disables', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    let backing = area.value;
    let blockWrites = false;
    Object.defineProperty(area, 'value', {
      configurable: true,
      get() { return backing; },
      set(next) {
        if (blockWrites) return;
        backing = String(next == null ? '' : next);
      }
    });
    doc.execCommand = (command, ui, value) => {
      if (command !== 'insertText') return false;
      if (blockWrites) return false;
      area.value = value;
      area.selectionStart = area.selectionEnd = area.value.length;
      return true;
    };
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    const attempt = ctx.runtime.runtime.listContinuationAttempt;
    blockWrites = true;
    backing = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[0].fn();
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.reason, 'async-corrupt-restore-failed');
    assert.equal(failure.restored, false);
    assert.equal(attempt.checkpoints.length, 2);
    assert.equal(attempt.checkpoints[1].restored, false);
    assert.equal(attempt.checkpoints[1].reason, 'async-corrupt-restore-failed');
    assert.equal(attempt.autoDisabled, true);
  });
});

test('Shift+Enter repeat events are ignored without recording attempts or snapshots', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const beforeMessages = ctx.chromeMessages.length;
    const repeatEvent = shiftEnter(area, { repeat: true });
    assert.equal(ctx.runtime.onListContinuationKeyDown(repeatEvent), false);
    assert.equal(area.value, '- item');
    assert.equal(ctx.runtime.runtime.listContinuationAttempts.length, 0);
    assert.equal(ctx.runtime.runtime.listContinuationAttempt, null);
    assert.equal(ctx.runtime.runtime.listContinuationAttemptSeq, 0);
    assert.equal(ctx.chromeMessages.length, beforeMessages);
    assert.equal(timers.length, 0);
  });
});

test('plan-none attempts do not evict failed or verifying attempts from history', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const first = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
    const verifyingAttempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(ctx.runtime.runtime.listPendingVerifyIds.indexOf(verifyingAttempt.id) !== -1, true);

    const area2 = addTextarea(doc, '- second');
    doc.execCommand = () => false;
    const failEvent = shiftEnter(area2);
    assert.equal(ctx.runtime.onListContinuationKeyDown(failEvent), true);
    const failedAttempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.notEqual(failedAttempt.id, verifyingAttempt.id);
    assert.equal(failedAttempt.autoDisabled, true);
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);

    const area3 = addTextarea(doc, 'plain text');
    for (let i = 0; i < 6; i += 1) {
      const noneEvent = shiftEnter(area3);
      assert.equal(ctx.runtime.onListContinuationKeyDown(noneEvent), false);
    }
    const history = Array.from(ctx.runtime.runtime.listContinuationAttempts);
    assert.equal(history.length, 5);
    const ids = history.map((item) => item.id);
    assert.equal(ids.includes(verifyingAttempt.id), true, 'the verifying attempt stays in history');
    assert.equal(ids.includes(failedAttempt.id), true, 'the failed attempt stays in history');
    assert.equal(history[history.length - 1].id, ctx.runtime.runtime.listContinuationAttempt.id);
    assert.equal(history[history.length - 1].plan, 'plan-none');
    assert.equal(timers.length, 1);
  });
});

test('a failed later continue attempt keeps the earlier verification alive for delayed empty', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const first = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
    const firstAttempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(timers.length, 1);

    area.value = '- item\n- next';
    area.selectionStart = area.selectionEnd = area.value.length;
    doc.execCommand = () => false;
    const failedSecond = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(failedSecond), true);
    const secondAttempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.notEqual(secondAttempt.id, firstAttempt.id);
    assert.equal(secondAttempt.plan, 'plan-continue');
    assert.equal(secondAttempt.autoDisabled, true);
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    assert.equal(timers.length, 1, 'the failed sync attempt schedules no new verification');
    assert.equal(ctx.runtime.runtime.listPendingVerifyIds.includes(firstAttempt.id), true);

    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    timers[0].fn();
    assert.equal(area.value, '- item\n- ', 'the earlier verification still restores on delayed empty');
    assert.equal(firstAttempt.checkpoints.length >= 2, true);
    assert.equal(firstAttempt.stopReason, null);
    assert.equal(ctx.runtime.runtime.listContinuationAttempt.id, secondAttempt.id);
  });
});

test('the production checkpoint delays remain the five-step schedule and invalid configs fall back', () => {
  const sandbox = createSandbox({ document: buildMuseDom({}) });
  assert.deepEqual(Array.from(sandbox.Muse.config.listContinuation.checkpointDelaysMs),
    [300, 1000, 2000, 5000]);

  for (const invalid of [[], [-1, 'bad']]) {
    withFakeListTimers((timers) => {
      const doc = buildMuseDom({});
      const ctx = loadContent(doc, { checkpointDelaysMs: invalid });
      ctx.runtime.setListContinuationEnabled(true);
      const area = addTextarea(doc, '- item');
      stubTextareaExec(doc, area);
      const event = shiftEnter(area);
      assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
      assert.equal(timers.length, 1);
      assert.equal(timers[0].delay, 300);
    });
  }
});

/* Follow-up review regression tests: no-capture no-change keys, cross-editable isolation, protected history */

test('continue success without capture restores expected after a no-change editing keydown and empty', async () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc, { verifyDelayMs: 40 });
  ctx.runtime.setListContinuationEnabled(true);
  ctx.runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  const entryEvent = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(entryEvent), true);
  assert.equal(entryEvent.defaultPrevented, true);
  await new Promise((resolve) => setTimeout(resolve, 8));
  assert.equal(area.value, '- item\n- ');
  assert.equal(ctx.runtime.runtime.listUserEdit, null, 'continue success creates no explicit capture');
  const beforeSeq = ctx.runtime.runtime.listEditableUserSeq.get(area) || 0;
  area.dispatchEvent(Object.assign({ type: 'keydown' }, keyEvent('Delete', area)));
  assert.equal(area.value, '- item\n- ', 'the keydown does not change the text');
  assert.equal((ctx.runtime.runtime.listEditableUserSeq.get(area) || 0) > beforeSeq, true);

  area.value = '';
  area.selectionStart = area.selectionEnd = 0;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(area.value, '- item\n- ', 'expected is restored without a capture');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.reason, 'checkpoint-restored-expected');
  assert.equal(failure.restored, true);
  const attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(attempt.checkpoints.length, 2);
  assert.equal(attempt.checkpoints[1].result, 'cp-empty');
  assert.equal(attempt.checkpoints[1].editSignal, 'edit-input');
  assert.equal(attempt.checkpoints[1].restored, true);
  ctx.runtime.stop();
});

test('a later continue success on another editable does not delegate or clear the earlier verification', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const areaA = addTextarea(doc, '- alpha');
    const areaB = addTextarea(doc, '- beta');
    stubTextareaExec(doc, areaA);
    const first = shiftEnter(areaA);
    assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
    const attemptA = ctx.runtime.runtime.listContinuationAttempt;
    areaA.value = '- alpha\n- typed';
    areaA.selectionStart = areaA.selectionEnd = areaA.value.length;
    ctx.runtime.onPromptHistoryInput({ target: areaA, inputType: 'insertText', data: 'typed' });
    assert.equal(ctx.runtime.runtime.listUserEdit.editable, areaA);

    stubTextareaExec(doc, areaB);
    const second = shiftEnter(areaB);
    assert.equal(ctx.runtime.onListContinuationKeyDown(second), true);
    const attemptB = ctx.runtime.runtime.listContinuationAttempt;
    assert.notEqual(attemptB.id, attemptA.id);
    assert.equal(timers.length, 2);
    assert.equal(ctx.runtime.runtime.listUserEdit.editable, areaA,
      'a continue success on another editable keeps the earlier capture');

    areaA.value = '';
    areaA.selectionStart = areaA.selectionEnd = 0;
    timers[0].fn();
    assert.equal(areaA.value, '- alpha\n- typed', 'the earlier editable verification still restores');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.path, 'list-continue');
    assert.equal(failure.reason, 'async-user-edit-corrupt-restored');
    assert.equal(failure.restored, true);
    assert.equal(attemptA.checkpoints.length, 2);
    assert.equal(attemptA.checkpoints[1].result, 'cp-empty');
    assert.equal(attemptA.stopReason, 'async-user-edit-corrupt-restored',
      'the earlier attempt is not delegated');
    assert.equal(attemptB.stopReason, null);
    assert.equal(ctx.runtime.runtime.listContinuationAttempt.id, attemptB.id);
    assert.equal(attemptB.autoDisabled, false);
    assert.equal(timers.length, 2, 'the second editable verification remains scheduled');
  });
});

test('delegated attempt diagnostics keep readback and edit signals and do not overwrite the reason', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    const first = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
    const attempt1 = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(attempt1.reason, 'whole-replace-sync-match');

    area.value = '- item\n- next';
    area.selectionStart = area.selectionEnd = area.value.length;
    const second = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(second), true);
    assert.equal(timers.length, 2);

    area.value = '- item\n- next\n- typed';
    area.selectionStart = area.selectionEnd = area.value.length;
    ctx.runtime.onPromptHistoryInput({ target: area, inputType: 'insertText', data: 'typed' });
    const currentTextLength = area.value.length;
    timers[0].fn();
    assert.equal(attempt1.stopReason, 'async-skipped-delegated');
    assert.equal(attempt1.reason, 'whole-replace-sync-match',
      'delegation does not overwrite the earlier attempt reason');
    assert.equal(attempt1.checkpoints.length, 2);
    const delegated = attempt1.checkpoints[1];
    assert.equal(delegated.result, 'cp-skipped');
    assert.equal(delegated.reason, 'async-skipped-delegated');
    assert.equal(delegated.readbackLength, currentTextLength);
    assert.equal(delegated.editSignal, 'edit-prefix');
    assert.equal(ctx.runtime.runtime.listUserEdit.attemptId,
      ctx.runtime.runtime.listContinuationAttempt.id,
      'delegation does not clear the newer attempt capture');
  });
});

test('a new attempt is never self-evicted when five protected attempts fill the history', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    doc.execCommand = () => false;
    for (let i = 1; i <= 5; i += 1) {
      ctx.runtime.setListContinuationEnabled(false);
      ctx.runtime.setListContinuationEnabled(true);
      const failedArea = addTextarea(doc, '- fail ' + i);
      const failedEvent = shiftEnter(failedArea);
      assert.equal(ctx.runtime.onListContinuationKeyDown(failedEvent), true);
      const failed = ctx.runtime.runtime.listContinuationAttempt;
      assert.equal(failed.autoDisabled, true);
      assert.equal(failed.restored, true);
    }
    assert.equal(ctx.runtime.runtime.listContinuationAttempts.length, 5);
    const oldestId = ctx.runtime.runtime.listContinuationAttempts[0].id;

    ctx.runtime.setListContinuationEnabled(false);
    ctx.runtime.setListContinuationEnabled(true);
    const finalArea = addTextarea(doc, '- final');
    stubTextareaExec(doc, finalArea);
    const finalEvent = shiftEnter(finalArea);
    assert.equal(ctx.runtime.onListContinuationKeyDown(finalEvent), true);
    const current = ctx.runtime.runtime.listContinuationAttempt;
    assert.notEqual(current.id, oldestId);
    const history = Array.from(ctx.runtime.runtime.listContinuationAttempts);
    assert.equal(history.length, 5);
    assert.equal(history.some((item) => item.id === current.id), true,
      'the new attempt remains in history');
    assert.equal(history.some((item) => item.id === oldestId), false,
      'the oldest protected attempt is replaced when all five are protected');
    assert.equal(current.checkpoints.length, 1, 'the new attempt checkpoint is recorded');
    assert.equal(current.checkpoints[0].checkpoint, 'cp-sync');
    assert.equal(current.checkpoints[0].result, 'cp-match');
    assert.equal(timers.length, 1);
  });
});

/* Follow-up review: per-editable captures, pending history protection, cross-editable failure isolation */

test('captures stay separated per editable across interleaved continue attempts', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const areaA = addTextarea(doc, '- alpha');
    const areaB = addTextarea(doc, '- beta');
    stubTextareaExec(doc, areaA);
    const first = shiftEnter(areaA);
    assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
    const attemptA = ctx.runtime.runtime.listContinuationAttempt;
    areaA.value = '- alpha\n- typedA';
    areaA.selectionStart = areaA.selectionEnd = areaA.value.length;
    ctx.runtime.onPromptHistoryInput({ target: areaA, inputType: 'insertText', data: 'typedA' });
    assert.equal(ctx.runtime.runtime.listUserEdits.get(attemptA.id).text, '- alpha\n- typedA');

    stubTextareaExec(doc, areaB);
    const second = shiftEnter(areaB);
    assert.equal(ctx.runtime.onListContinuationKeyDown(second), true);
    const attemptB = ctx.runtime.runtime.listContinuationAttempt;
    assert.notEqual(attemptB.id, attemptA.id);
    areaB.value = '- beta\n- typedB';
    areaB.selectionStart = areaB.selectionEnd = areaB.value.length;
    ctx.runtime.onPromptHistoryInput({ target: areaB, inputType: 'insertText', data: 'typedB' });
    assert.equal(ctx.runtime.runtime.listUserEdits.get(attemptA.id).text, '- alpha\n- typedA',
      'the earlier editable capture is not overwritten by the later editable capture');
    assert.equal(ctx.runtime.runtime.listUserEdits.get(attemptB.id).text, '- beta\n- typedB');
    assert.equal(timers.length, 2);

    areaA.value = '';
    areaA.selectionStart = areaA.selectionEnd = 0;
    stubTextareaExec(doc, areaA);
    timers[0].fn();
    assert.equal(areaA.value, '- alpha\n- typedA', 'the earlier editable restores its own typed text');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.path, 'list-continue');
    assert.equal(failure.reason, 'async-user-edit-corrupt-restored');
    assert.equal(failure.restored, true);
    assert.equal(attemptA.checkpoints.length, 2);
    assert.equal(attemptA.checkpoints[1].result, 'cp-empty');
    assert.equal(attemptA.checkpoints[1].restored, true);
    assert.equal(ctx.runtime.runtime.listUserEdits.get(attemptB.id).text, '- beta\n- typedB',
      'the later editable capture remains stored');
    assert.equal(areaB.value, '- beta\n- typedB');
  });
});

test('plan-none attempts do not evict pending verification attempts from history', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const areaPending = addTextarea(doc, '- pending');
    stubTextareaExec(doc, areaPending);
    const pendingEvent = shiftEnter(areaPending);
    assert.equal(ctx.runtime.onListContinuationKeyDown(pendingEvent), true);
    const pendingAttempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(timers.length, 1);

    for (let i = 1; i <= 4; i += 1) {
      ctx.runtime.setListContinuationEnabled(false);
      ctx.runtime.setListContinuationEnabled(true);
      const failedArea = addTextarea(doc, '- fail ' + i);
      doc.execCommand = () => false;
      const failedEvent = shiftEnter(failedArea);
      assert.equal(ctx.runtime.onListContinuationKeyDown(failedEvent), true);
    }
    assert.equal(ctx.runtime.runtime.listContinuationAttempts.length, 5);
    const protectedIds = Array.from(ctx.runtime.runtime.listContinuationAttempts, (item) => item.id);
    assert.equal(protectedIds.includes(pendingAttempt.id), true);

    const plainArea = addTextarea(doc, 'plain text');
    for (let i = 0; i < 6; i += 1) {
      const noneEvent = shiftEnter(plainArea);
      assert.equal(ctx.runtime.onListContinuationKeyDown(noneEvent), false);
    }
    const history = Array.from(ctx.runtime.runtime.listContinuationAttempts);
    assert.equal(history.length, 5);
    assert.deepEqual(Array.from(history, (item) => item.id), protectedIds,
      'plan-none spam does not evict protected attempts including the pending verification');
    assert.equal(history.every((item) => item.plan !== 'plan-none'), true);

    areaPending.value = '';
    areaPending.selectionStart = areaPending.selectionEnd = 0;
    timers[0].fn();
    assert.equal(areaPending.value, '- pending\n- ', 'the pending verification still restores');
    assert.equal(pendingAttempt.checkpoints.length, 2,
      'checkpoint results still attach to the pending attempt record');
    assert.equal(pendingAttempt.checkpoints[1].result, 'cp-empty');
    assert.equal(pendingAttempt.checkpoints[1].restored, true);
    assert.equal(ctx.runtime.runtime.listContinuationAttempts.some(
      (item) => item.id === pendingAttempt.id), true);
  });
});

test('cross-editable failures and matches keep failure records and auto-disable attribution isolated', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const areaB = addTextarea(doc, '- beta');
    stubTextareaExec(doc, areaB);
    const first = shiftEnter(areaB);
    assert.equal(ctx.runtime.onListContinuationKeyDown(first), true);
    const attemptB = ctx.runtime.runtime.listContinuationAttempt;
    areaB.value = '- beta\n- typedB';
    areaB.selectionStart = areaB.selectionEnd = areaB.value.length;
    ctx.runtime.onPromptHistoryInput({ target: areaB, inputType: 'insertText', data: 'typedB' });

    const areaA = addTextarea(doc, '- alpha');
    stubTextareaExec(doc, areaA);
    const second = shiftEnter(areaA);
    assert.equal(ctx.runtime.onListContinuationKeyDown(second), true);
    const attemptA = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(timers.length, 2);

    areaB.value = '';
    areaB.selectionStart = areaB.selectionEnd = 0;
    stubTextareaExec(doc, areaB);
    timers[0].fn();
    assert.equal(areaB.value, '- beta\n- typedB');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'async-user-edit-corrupt-restored');
    assert.equal(ctx.runtime.runtime.listContinuationFailureAttemptId, attemptB.id);
    assert.equal(attemptB.autoDisabled, true);
    assert.equal(attemptA.autoDisabled, false,
      'the failure on another editable does not mark this attempt auto-disabled');

    stubTextareaExec(doc, areaA);
    timers[1].fn();
    assert.equal(areaA.value, '- alpha\n- ', 'the other editable still verifies normally');
    assert.equal(ctx.runtime.runtime.listContinuationFailure.reason, 'async-user-edit-corrupt-restored',
      'a match on another editable does not clear the failure record');
    assert.equal(ctx.runtime.runtime.listContinuationFailureAttemptId, attemptB.id);
    assert.equal(attemptA.async, 'async-match');
    assert.equal(attemptA.autoDisabled, false,
      'the other editable match does not inherit the global disable flag');
  });
});

test('Shift+Enter behavior table preserves lone empty markers and exits after list items', () => {
  const rows = [
    { input: '- ', expected: '- \n' },
    { input: '1. ', expected: '1. \n' },
    { input: '1) ', expected: '1) \n' },
    { input: '- [ ] ', expected: '- [ ] \n' },
    { input: '前文\n- ', expected: '前文\n- \n' },
    { input: '前文\n1. ', expected: '前文\n1. \n' },
    { input: '- a\n- ', expected: '- a\n' },
    { input: '- a\n- b\n- ', expected: '- a\n- b\n' },
    { input: '1. a\n2. ', expected: '1. a\n' },
    { input: '- a', expected: '- a\n- ' },
    { input: '1. a', expected: '1. a\n2. ' }
  ];
  withFakeListTimers((timers) => {
    for (const row of rows) {
      const doc = buildMuseDom({});
      const ctx = loadContent(doc);
      ctx.runtime.setListContinuationEnabled(true);
      const area = addTextarea(doc, row.input);
      stubTextareaExec(doc, area);
      const beforeTimers = timers.length;
      const event = shiftEnter(area);
      assert.equal(ctx.runtime.onListContinuationKeyDown(event), true, row.input);
      assert.equal(event.defaultPrevented, true, row.input);
      assert.equal(area.value, row.expected, row.input);
      assert.equal(area.selectionStart, row.expected.length, row.input);
      assert.equal(area.selectionEnd, row.expected.length, row.input);
      assert.equal(timers.length, beforeTimers + 1, row.input + ': checkpoint timer scheduled');
      const attempt = ctx.runtime.runtime.listContinuationAttempt;
      assert.equal(attempt.checkpoints[0].checkpoint, 'cp-sync', row.input);
      assert.equal(attempt.checkpoints[0].result, 'cp-match', row.input);
    }
  });
});

/* Review fixes: lone empty marker newline path checkpoints and contenteditable */

test('lone empty marker newline insertion does not record success when the host drops or skips it', () => {
  const variants = [
    { name: 'unchanged success', makeExec: (area) => {
      let calls = 0;
      return {
        exec: (command) => { if (command === 'insertText') { calls += 1; return true; } return false; },
        get calls() { return calls; }
      };
    } },
    { name: 'dropped trailing newline', makeExec: (area) => {
      let calls = 0;
      return {
        exec: (command, ui, value) => {
          if (command !== 'insertText') return false;
          calls += 1;
          area.value = String(value).replace(/\n+$/g, '');
          area.selectionStart = area.selectionEnd = area.value.length;
          return true;
        },
        get calls() { return calls; }
      };
    } }
  ];
  for (const row of variants) {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc);
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- ');
    area.selectionStart = area.selectionEnd = 2;
    const exec = row.makeExec(area);
    doc.execCommand = exec.exec;
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), false, row.name);
    assert.equal(exec.calls >= 1, true, row.name + ': execCommand was actually called');
    assert.equal(event.defaultPrevented, false, row.name);
    assert.equal(area.value, '- ', row.name);
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true, row.name);
    const attempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(attempt.sync, 'sync-mismatch', row.name);
    assert.equal(attempt.reason, 'newline-unchanged', row.name);
    assert.equal(attempt.checkpoints.length, 1, row.name);
    assert.equal(attempt.checkpoints[0].result, 'cp-mismatch', row.name);
    assert.equal(attempt.checkpoints[0].restored, false, row.name);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.path, 'list-continue', row.name);
    assert.equal(failure.stage, 'sync-verify', row.name);
    assert.equal(failure.reason, 'newline-unchanged', row.name);
    assert.equal(failure.restored, false, row.name);
    applyTextareaNewline(area);
    assert.equal(area.value, '- \n', row.name + ': default newline supplies the result');
  }
});

test('lone empty marker sync corruption falls back to the default newline after restoring the marker', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- ');
  area.selectionStart = area.selectionEnd = 2;
  let calls = 0;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    calls += 1;
    if (calls === 1) {
      area.value = '- \n\n';
      area.selectionStart = area.selectionEnd = area.value.length;
      return true;
    }
    area.value = value;
    area.selectionStart = area.selectionEnd = value.length;
    return true;
  };
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), false);
  assert.equal(event.defaultPrevented, false);
  assert.equal(area.value, '- ');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.reason, 'newline-sync-restored');
  assert.equal(failure.restored, true);
  assert.equal(ctx.runtime.runtime.listContinuationAttempt.sync, 'sync-mismatch');
  applyTextareaNewline(area);
  assert.equal(area.value, '- \n');
});

test('lone empty marker async checkpoints detect dropped newline and delayed empty', () => {
  for (const corrupted of ['', '- ']) {
    withFakeListTimers((timers) => {
      const doc = buildMuseDom({});
      const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
      ctx.runtime.setListContinuationEnabled(true);
      const area = addTextarea(doc, '- ');
      area.selectionStart = area.selectionEnd = 2;
      stubTextareaExec(doc, area);
      const event = shiftEnter(area);
      assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
      assert.equal(event.defaultPrevented, true);
      assert.equal(area.value, '- \n', 'initial newline insertion succeeds');
      assert.equal(timers.length, 1);
      area.value = corrupted;
      area.selectionStart = area.selectionEnd = corrupted.length;
      timers[0].fn();
      assert.equal(area.value, '- \n', JSON.stringify(corrupted) + ': expected newline is restored');
      assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
      const failure = ctx.runtime.runtime.listContinuationFailure;
      assert.equal(failure.reason, 'checkpoint-restored-expected');
      assert.equal(failure.restored, true);
      const attempt = ctx.runtime.runtime.listContinuationAttempt;
      assert.equal(attempt.checkpoints.length, 2);
      assert.equal(attempt.checkpoints[1].result, corrupted === '' ? 'cp-empty' : 'cp-mismatch');
      assert.equal(attempt.checkpoints[1].restored, true);
      assert.equal(timers.length, 2);
    });
  }
});

test('lone empty marker repeated newline loss escalates to draft restore and auto-disable', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- ');
    area.selectionStart = area.selectionEnd = 2;
    stubTextareaExec(doc, area);
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    assert.equal(area.value, '- \n');
    const attempt = ctx.runtime.runtime.listContinuationAttempt;

    area.value = '- ';
    area.selectionStart = area.selectionEnd = 2;
    timers[0].fn();
    assert.equal(area.value, '- \n');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    assert.equal(attempt.checkpoints[1].restored, true);

    area.value = '- ';
    area.selectionStart = area.selectionEnd = 2;
    timers[1].fn();
    assert.equal(area.value, '- ', 'second loss restores the original draft marker');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
    const failure = ctx.runtime.runtime.listContinuationFailure;
    assert.equal(failure.reason, 'async-corrupt-restored');
    assert.equal(failure.restored, true);
    assert.equal(attempt.checkpoints.length, 3);
    assert.equal(attempt.checkpoints[2].result, 'cp-mismatch');
    assert.equal(attempt.checkpoints[2].restored, true);
    assert.equal(attempt.autoDisabled, true);
  });
});

test('contenteditable keeps a lone empty marker and inserts a newline', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = h('div', { contenteditable: 'true' }, ['- ']);
  composer.appendChild(editable);
  const textNode = editable.childNodes[0];
  let caretRange = {
    startContainer: textNode,
    startOffset: 2,
    collapsed: true,
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; this.collapsed = true; },
    cloneRange() { return this; },
    toString() { return ''; }
  };
  ctx.fakeWindow.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: true,
    getRangeAt: () => caretRange,
    removeAllRanges() {},
    addRange(range) { if (range) caretRange = range; },
    modify() {}
  });
  doc.createRange = () => ({
    startContainer: null,
    startOffset: 0,
    selectNodeContents() {},
    collapse() {},
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
    cloneRange() { return this; },
    toString() { return ''; }
  });
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    textNode.nodeValue = value;
    caretRange = {
      startContainer: textNode,
      startOffset: value.length,
      collapsed: true,
      setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
      cloneRange() { return this; },
      toString() { return ''; }
    };
    return true;
  };
  const event = shiftEnter(editable);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true);
  assert.equal(editable.textContent, '- \n');
  assert.equal(caretRange.startOffset, 3);
  assert.equal(ctx.runtime.runtime.listContinuationAttempt.plan, 'plan-continue');
  assert.equal(ctx.runtime.runtime.listContinuationAttempt.checkpoints[0].result, 'cp-match');
});

test('lone empty marker normal async checkpoints stay matched without disable or failure', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- ');
    area.selectionStart = area.selectionEnd = 2;
    stubTextareaExec(doc, area);
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    assert.equal(area.value, '- \n');
    const attempt = ctx.runtime.runtime.listContinuationAttempt;
    assert.equal(timers.length, 1);

    timers[0].fn();
    assert.equal(area.value, '- \n');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
    assert.equal(attempt.checkpoints.length, 2);
    assert.equal(attempt.checkpoints[1].result, 'cp-match');
    assert.equal(attempt.checkpoints[1].restored, false);

    timers[1].fn();
    assert.equal(area.value, '- \n');
    assert.equal(ctx.runtime.runtime.listContinuationDisabled, false);
    assert.equal(ctx.runtime.runtime.listContinuationFailure, null);
    assert.equal(attempt.checkpoints.length, 3);
    assert.equal(attempt.checkpoints.every((cp) => cp.result === 'cp-match'), true);
    assert.equal(attempt.async, 'async-match');
    assert.equal(attempt.autoDisabled, false);
    assert.equal(attempt.reason, 'async-match');
    assert.equal(ctx.runtime.runtime.listPendingVerifyIds.length, 0);
  });
});

test('lone empty marker sync restore failure blocks the default newline and records failure', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- ');
  area.selectionStart = area.selectionEnd = 2;
  let backing = '- ';
  let blockWrites = false;
  Object.defineProperty(area, 'value', {
    configurable: true,
    get() { return backing; },
    set(next) { if (!blockWrites) backing = String(next == null ? '' : next); }
  });
  let calls = 0;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    calls += 1;
    if (calls === 1) {
      backing = '- \n\n';
      area.selectionStart = area.selectionEnd = backing.length;
      blockWrites = true;
      return true;
    }
    return false;
  };
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(event.defaultPrevented, true, 'restore failure keeps the default newline blocked');
  assert.equal(area.value, '- \n\n');
  assert.equal(ctx.runtime.runtime.listContinuationDisabled, true);
  const failure = ctx.runtime.runtime.listContinuationFailure;
  assert.equal(failure.reason, 'newline-sync-restore-failed');
  assert.equal(failure.restored, false);
  const attempt = ctx.runtime.runtime.listContinuationAttempt;
  assert.equal(attempt.sync, 'sync-mismatch');
  assert.equal(attempt.reason, 'newline-sync-restore-failed');
  assert.equal(attempt.restored, false);
  assert.equal(attempt.autoDisabled, true);
});

/* Scroll jump prevention for list continuation and prompt history */

test('list continuation preserves textarea scroll position for continue, exit, and newline-only writes', () => {
  const makeLong = (tail) => Array.from({ length: 40 }, (_, index) => 'line ' + index).join('\n') + '\n' + tail;

  {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc);
    ctx.runtime.setListContinuationEnabled(true);
    const long = makeLong('- item');
    const area = addTextarea(doc, long);
    doc.execCommand = (command, ui, value) => {
      if (command !== 'insertText') return false;
      area.value = value;
      area.selectionStart = area.selectionEnd = value.length;
      area.scrollTop = 0;
      return true;
    };
    area.scrollTop = 120;
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    assert.equal(area.value, long + '\n- ');
    assert.equal(area.scrollTop, 120, 'continue keeps the scroll position');
    assert.equal(area.selectionStart, area.value.length);
  }

  {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc);
    ctx.runtime.setListContinuationEnabled(true);
    const long = makeLong('- a\n- ');
    const area = addTextarea(doc, long);
    doc.execCommand = (command) => {
      if (command !== 'delete') return false;
      area.value = area.value.slice(0, -2);
      area.selectionStart = area.selectionEnd = area.value.length;
      area.scrollTop = 0;
      return true;
    };
    area.scrollTop = 180;
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    assert.equal(area.value, long.slice(0, -2));
    assert.equal(area.scrollTop, 180, 'exit keeps the scroll position');
  }

  {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc);
    ctx.runtime.setListContinuationEnabled(true);
    const long = makeLong('前文\n- ');
    const area = addTextarea(doc, long);
    doc.execCommand = (command, ui, value) => {
      if (command !== 'insertText') return false;
      area.value = value;
      area.selectionStart = area.selectionEnd = value.length;
      area.scrollTop = 0;
      return true;
    };
    area.scrollTop = 160;
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    assert.equal(area.value, long + '\n');
    assert.equal(area.scrollTop, 160, 'newline-only insertion keeps the scroll position');
  }
});

test('list continuation scrolls to the new caret when the textarea was already at the bottom', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  area.clientHeight = 100;
  area.scrollHeight = 500;
  area.scrollTop = 400;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    area.value = value;
    area.selectionStart = area.selectionEnd = value.length;
    area.scrollHeight = 540;
    area.scrollTop = 0;
    return true;
  };
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(area.value, '- item\n- ');
  assert.equal(area.scrollTop, 440, 'a bottom-scrolled textarea follows the new final line');
});

test('list continuation preserves contenteditable scroll position across full replacement', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = h('div', { contenteditable: 'true' }, ['- item']);
  composer.appendChild(editable);
  const textNode = editable.childNodes[0];
  let caretRange = {
    startContainer: textNode,
    startOffset: 6,
    collapsed: true,
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; this.collapsed = true; },
    cloneRange() { return this; },
    toString() { return ''; }
  };
  ctx.fakeWindow.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: true,
    getRangeAt: () => caretRange,
    removeAllRanges() {},
    addRange(range) { if (range) caretRange = range; },
    modify() {}
  });
  doc.createRange = () => ({
    startContainer: null,
    startOffset: 0,
    selectNodeContents() {},
    collapse() {},
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
    cloneRange() { return this; },
    toString() { return ''; }
  });
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    textNode.nodeValue = value;
    editable.scrollTop = 0;
    caretRange = {
      startContainer: textNode,
      startOffset: value.length,
      collapsed: true,
      setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
      cloneRange() { return this; },
      toString() { return ''; }
    };
    return true;
  };
  editable.scrollTop = 260;
  const event = shiftEnter(editable);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(editable.textContent, '- item\n- ');
  assert.equal(editable.scrollTop, 260, 'contenteditable keeps its scroll position');
});

test('prompt history full replacement preserves textarea scroll position', () => {
  const doc = twoEntryDoc();
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const area = addHistoryArea(doc, 'my draft');
  area.scrollTop = 150;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    area.value = value;
    area.selectionStart = area.selectionEnd = value.length;
    area.scrollTop = 0;
    return true;
  };
  const event = keyEvent('ArrowUp', area);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(event), true);
  assert.equal(area.value, 'beta');
  assert.equal(area.scrollTop, 150, 'history replacement keeps the scroll position');
});

test('textarea scrolls to keep the caret line visible near the lower limit', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const lines = Array.from({ length: 40 }, (_, index) => '- item ' + index);
  const area = addTextarea(doc, lines.join('\n'));
  area.selectionStart = area.selectionEnd = area.value.length;
  area.clientHeight = 100;
  area.scrollHeight = 900;
  area.scrollTop = 300;
  const originalCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const node = originalCreate(tag);
    const lower = String(tag).toLowerCase();
    if (lower === 'div') {
      node.style = {};
      node.getBoundingClientRect = () => ({ top: 0, height: 900, width: 300 });
    } else if (lower === 'span') {
      node.getBoundingClientRect = () => {
        const mirror = node.parentElement;
        const before = mirror ? mirror.textContent : '';
        const lineIndex = (before.match(/\n/g) || []).length;
        return { top: 10 + lineIndex * 20, height: 20, width: 1 };
      };
    }
    return node;
  };
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    area.value = value;
    area.selectionStart = area.selectionEnd = value.length;
    area.scrollTop = 0;
    return true;
  };
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(area.value, lines.join('\n') + '\n- ');
  assert.equal(area.scrollTop, 730, 'scroll follows the new line without jumping to the top');
  assert.equal(area.scrollTop + area.clientHeight >= 830, true);
});

test('textarea preserves the view when the caret line is already visible', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const lines = Array.from({ length: 40 }, (_, index) => '- item ' + index);
  const area = addTextarea(doc, lines.join('\n'));
  area.selectionStart = area.selectionEnd = area.value.length;
  area.clientHeight = 100;
  area.scrollHeight = 900;
  area.scrollTop = 740;
  const originalCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const node = originalCreate(tag);
    const lower = String(tag).toLowerCase();
    if (lower === 'div') {
      node.style = {};
      node.getBoundingClientRect = () => ({ top: 0, height: 900, width: 300 });
    } else if (lower === 'span') {
      node.getBoundingClientRect = () => {
        const mirror = node.parentElement;
        const before = mirror ? mirror.textContent : '';
        const lineIndex = (before.match(/\n/g) || []).length;
        return { top: 10 + lineIndex * 20, height: 20, width: 1 };
      };
    }
    return node;
  };
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    area.value = value;
    area.selectionStart = area.selectionEnd = value.length;
    area.scrollTop = 0;
    return true;
  };
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(area.scrollTop, 740, 'an already visible caret does not move the view');
});

test('contenteditable scrolls only enough to bring an off-screen caret into view', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = h('div', { contenteditable: 'true' }, ['- item']);
  composer.appendChild(editable);
  editable.clientHeight = 120;
  editable.scrollHeight = 500;
  editable.scrollTop = 100;
  editable.getBoundingClientRect = () => ({ top: 0, height: 120, width: 300 });
  const textNode = editable.childNodes[0];
  let caretRange = {
    startContainer: textNode,
    startOffset: 6,
    collapsed: true,
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; this.collapsed = true; },
    cloneRange() { return this; },
    getBoundingClientRect() { return { top: 140, bottom: 160, height: 20, width: 0 }; },
    toString() { return ''; }
  };
  ctx.fakeWindow.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: true,
    getRangeAt: () => caretRange,
    removeAllRanges() {},
    addRange(range) { if (range) caretRange = range; },
    modify() {}
  });
  doc.createRange = () => ({
    startContainer: null,
    startOffset: 0,
    selectNodeContents() {},
    collapse() {},
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
    cloneRange() { return this; },
    getBoundingClientRect() { return { top: 140, bottom: 160, height: 20, width: 0 }; },
    toString() { return ''; }
  });
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    textNode.nodeValue = value;
    editable.scrollTop = 0;
    caretRange = {
      startContainer: textNode,
      startOffset: value.length,
      collapsed: true,
      setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
      cloneRange() { return this; },
      getBoundingClientRect() { return { top: 140, bottom: 160, height: 20, width: 0 }; },
      toString() { return ''; }
    };
    return true;
  };
  const event = shiftEnter(editable);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(editable.textContent, '- item\n- ');
  assert.equal(editable.scrollTop, 144, 'contenteditable adjusts by the off-screen delta only');
});

/* Scroll follow-up review regressions */

function installLineMirrorGeometry(doc) {
  const originalCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const node = originalCreate(tag);
    const lower = String(tag).toLowerCase();
    if (lower === 'div') {
      node.style = {};
      node.getBoundingClientRect = () => ({ top: 0, height: 900, width: 300 });
    } else if (lower === 'span') {
      node.getBoundingClientRect = () => {
        const mirror = node.parentElement;
        const before = mirror ? mirror.textContent : '';
        const lineIndex = (before.match(/\n/g) || []).length;
        return { top: lineIndex * 20, height: 20, width: 1 };
      };
    }
    return node;
  };
}

function setupContentEditable(doc, ctx, options) {
  const opts = options || {};
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const editable = h('div', { contenteditable: 'true' }, ['- item']);
  composer.appendChild(editable);
  const textNode = editable.childNodes[0];
  const makeRange = (container) => ({
    startContainer: container,
    startOffset: 6,
    collapsed: true,
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; this.collapsed = true; },
    cloneRange() { return this; },
    getBoundingClientRect() {
      return typeof opts.caretRect === 'function' ? opts.caretRect() : opts.caretRect;
    },
    toString() { return ''; }
  });
  let caretRange = makeRange(textNode);
  const outsideNode = h('div', {});
  const outsideRange = makeRange(outsideNode);
  const selection = {
    rangeCount: 1,
    isCollapsed: true,
    getRangeAt: () => caretRange,
    removeAllRanges() {},
    addRange(range) {
      if (opts.keepSelectionOutside) return;
      if (range) caretRange = range;
    },
    modify() {}
  };
  ctx.fakeWindow.getSelection = () => selection;
  doc.createRange = () => {
    const range = makeRange(null);
    range.selectNodeContents = () => {};
    range.collapse = () => {};
    return range;
  };
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    textNode.nodeValue = value;
    if (opts.resetScroll) editable.scrollTop = 0;
    if (opts.keepSelectionOutside) {
      caretRange = outsideRange;
    } else {
      const next = makeRange(textNode);
      next.startOffset = value.length;
      caretRange = next;
    }
    return true;
  };
  return { editable, textNode };
}

test('contenteditable caret follow keeps viewport coordinates for page scrolling elements', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const page = h('div', {});
  page.clientHeight = 900;
  page.scrollHeight = 2000;
  page.scrollTop = 500;
  page.getBoundingClientRect = () => ({ top: -500, height: 900, width: 1200 });
  doc.scrollingElement = page;
  const { editable } = setupContentEditable(doc, ctx, {
    resetScroll: false,
    caretRect: { top: 700, bottom: 720, height: 20, width: 0 }
  });
  const event = shiftEnter(editable);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(editable.textContent, '- item\n- ');
  assert.equal(page.scrollTop, 500, 'a visible caret does not jump the page');
});

test('contenteditable caret follow ignores a zero-height collapsed caret rect', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const { editable } = setupContentEditable(doc, ctx, {
    resetScroll: true,
    caretRect: { top: 0, bottom: 0, height: 0, width: 0 }
  });
  editable.clientHeight = 120;
  editable.scrollHeight = 500;
  editable.scrollTop = 100;
  editable.getBoundingClientRect = () => ({ top: 100, height: 120, width: 300 });
  const event = shiftEnter(editable);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(editable.scrollTop, 100, 'a zero rect does not jump to the top');
});

test('contenteditable caret follow skips adjustments when selection is outside the editable', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const { editable } = setupContentEditable(doc, ctx, {
    resetScroll: true,
    keepSelectionOutside: true,
    caretRect: { top: 140, bottom: 160, height: 20, width: 0 }
  });
  editable.clientHeight = 120;
  editable.scrollHeight = 500;
  editable.scrollTop = 100;
  editable.getBoundingClientRect = () => ({ top: 0, height: 120, width: 300 });
  const event = shiftEnter(editable);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(editable.scrollTop, 100, 'selection outside the editable does not move its scroll');
});

test('prompt history short draft to long history replacement keeps the end caret visible', () => {
  const long = Array.from({ length: 41 }, (_, index) => 'history line ' + index).join('\n');
  const doc = buildMuseDom({
    messages: [
      { id: 'u1', role: 'user', text: 'alpha' },
      { id: 'u2', role: 'user', text: long }
    ]
  });
  const ctx = loadContent(doc);
  ctx.runtime.setPromptHistoryEnabled(true);
  ctx.runtime.snapshot();
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const area = h('textarea', {});
  area.value = 'short draft';
  area.selectionStart = 0;
  area.selectionEnd = 0;
  composer.appendChild(area);
  installLineMirrorGeometry(doc);
  area.clientHeight = 100;
  area.scrollHeight = 100;
  area.scrollTop = 0;
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    area.value = value;
    area.selectionStart = area.selectionEnd = value.length;
    area.scrollHeight = 900;
    area.scrollTop = 0;
    return true;
  };
  const event = keyEvent('ArrowUp', area);
  assert.equal(ctx.runtime.onPromptHistoryKeyDown(event), true);
  assert.equal(area.value, long);
  assert.equal(area.scrollTop + area.clientHeight >= 820, true,
    'the replaced history text shows the end caret line');
});

test('textarea keeps the new marker visible when scrolled up with the caret line at the bottom edge', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const lines = Array.from({ length: 40 }, (_, index) => '- item ' + index);
  const area = addTextarea(doc, lines.join('\n'));
  area.selectionStart = area.selectionEnd = area.value.length;
  area.clientHeight = 100;
  area.scrollHeight = 900;
  area.scrollTop = 710;
  installLineMirrorGeometry(doc);
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    area.value = value;
    area.selectionStart = area.selectionEnd = value.length;
    area.scrollTop = 0;
    return true;
  };
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(area.value, lines.join('\n') + '\n- ');
  assert.equal(area.scrollTop + area.clientHeight >= 820, true,
    'the newly inserted marker line is visible after restore');
});

test('auto-growing textarea scrolls its ancestor container to show the new marker', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const ancestor = h('div', {});
  composer.appendChild(ancestor);
  const lines = Array.from({ length: 40 }, (_, index) => '- item ' + index);
  const area = h('textarea', {});
  area.value = lines.join('\n');
  area.selectionStart = area.selectionEnd = area.value.length;
  ancestor.appendChild(area);
  installLineMirrorGeometry(doc);
  ancestor.clientHeight = 100;
  ancestor.scrollHeight = 900;
  ancestor.scrollTop = 300;
  ancestor.getBoundingClientRect = () => ({ top: 0, height: 100, width: 300 });
  area.clientHeight = 820;
  area.scrollHeight = 820;
  area.scrollTop = 0;
  area.getBoundingClientRect = () => ({ top: -ancestor.scrollTop, height: 820, width: 300 });
  doc.execCommand = (command, ui, value) => {
    if (command !== 'insertText') return false;
    area.value = value;
    area.selectionStart = area.selectionEnd = value.length;
    area.scrollTop = 0;
    return true;
  };
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(area.value, lines.join('\n') + '\n- ');
  assert.ok(ancestor.scrollTop >= 720,
    'ancestor scroll follows the new line instead of leaving it hidden');
});

test('contenteditable caret follow scrolls an ancestor container and skips when visible', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const composer = doc.querySelector('[data-hatch-composer-root]');
  const ancestor = h('div', {});
  composer.appendChild(ancestor);
  const { editable } = setupContentEditable(doc, ctx, {
    resetScroll: false,
    caretRect: () => ({ top: 300 - ancestor.scrollTop, bottom: 320 - ancestor.scrollTop, height: 20, width: 0 })
  });
  ancestor.appendChild(editable);
  editable.clientHeight = 500;
  editable.scrollHeight = 500;
  ancestor.clientHeight = 100;
  ancestor.scrollHeight = 500;
  ancestor.scrollTop = 0;
  ancestor.getBoundingClientRect = () => ({ top: 0, height: 100, width: 300 });
  const event = shiftEnter(editable);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.ok(ancestor.scrollTop > 0, 'ancestor scrolls to show the caret');
  assert.ok(320 - ancestor.scrollTop <= 100, 'caret ends inside the ancestor viewport');
});

test('contenteditable caret follow scrolls up and leaves visible carets untouched', () => {
  {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc);
    ctx.runtime.setListContinuationEnabled(true);
    let edit = null;
    const { editable } = setupContentEditable(doc, ctx, {
      resetScroll: true,
      caretRect: () => ({ top: 180 - edit.scrollTop, bottom: 200 - edit.scrollTop, height: 20, width: 0 })
    });
    edit = editable;
    editable.clientHeight = 120;
    editable.scrollHeight = 500;
    editable.scrollTop = 200;
    editable.getBoundingClientRect = () => ({ top: 0, height: 120, width: 300 });
    const event = shiftEnter(editable);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    assert.ok(editable.scrollTop < 200, 'caret above the viewport scrolls up');
    assert.ok(180 - editable.scrollTop >= 0, 'caret ends inside the editable viewport');
  }
  {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc);
    ctx.runtime.setListContinuationEnabled(true);
    const { editable } = setupContentEditable(doc, ctx, {
      resetScroll: true,
      caretRect: { top: 40, bottom: 60, height: 20, width: 0 }
    });
    editable.clientHeight = 120;
    editable.scrollHeight = 500;
    editable.scrollTop = 100;
    editable.getBoundingClientRect = () => ({ top: 0, height: 120, width: 300 });
    const event = shiftEnter(editable);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    assert.equal(editable.scrollTop, 100, 'a caret already inside the viewport does not scroll');
  }
});

test('async restore uses the pre-operation scroll state when the page jumped meanwhile', () => {
  withFakeListTimers((timers) => {
    const doc = buildMuseDom({});
    const ctx = loadContent(doc, { checkpointDelaysMs: [20, 40] });
    ctx.runtime.setListContinuationEnabled(true);
    const area = addTextarea(doc, '- item');
    stubTextareaExec(doc, area);
    area.clientHeight = 100;
    area.scrollHeight = 900;
    area.scrollTop = 730;
    const event = shiftEnter(area);
    assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
    assert.equal(area.value, '- item\n- ');
    area.value = '';
    area.selectionStart = area.selectionEnd = 0;
    area.scrollTop = 0;
    timers[0].fn();
    assert.equal(area.value, '- item\n- ', 'the expected form is restored');
    assert.ok(area.scrollTop >= 730,
      'async restore returns to the pre-operation scroll position instead of the jumped one');
  });
});

test('scroll capture exceptions do not interrupt list continuation', () => {
  const doc = buildMuseDom({});
  const ctx = loadContent(doc);
  ctx.runtime.setListContinuationEnabled(true);
  const area = addTextarea(doc, '- item');
  stubTextareaExec(doc, area);
  Object.defineProperty(area, 'scrollTop', {
    configurable: true,
    get() { throw new Error('scrollTop unavailable'); },
    set() {}
  });
  const event = shiftEnter(area);
  assert.equal(ctx.runtime.onListContinuationKeyDown(event), true);
  assert.equal(area.value, '- item\n- ');
});

/* Prompt history wrapped-line boundary (v1.3.8) */

test('textarea prompt history entry follows the wrapped-line behavior table', () => {
  const long = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const rows = [
    {
      name: 'display first line without wrapping', text: 'short draft', caret: 5,
      cursorTop: 10, firstTop: 10, probeTop: 10,
      expect: true, result: 'first-line', reason: null, diagCursor: 0
    },
    {
      name: 'display first line with wrapping', text: 'wrapped line', caret: 6,
      cursorTop: 10, firstTop: 10, probeTop: 10,
      expect: true, result: 'first-line', reason: null, diagCursor: 0
    },
    {
      name: 'start of visual second line', text: long, caret: 12,
      cursorTop: 10, firstTop: 10, probeTop: 30,
      expect: false, result: 'not-first-line', reason: 'wrap-boundary', diagCursor: 20, diagDiff: 20
    },
    {
      name: 'middle of visual second line', text: long, caret: 20,
      cursorTop: 30, firstTop: 10, probeTop: 30,
      expect: false, result: 'not-first-line', reason: null, diagCursor: 20
    },
    {
      name: 'end of visual second line', text: long, caret: 36,
      cursorTop: 30, firstTop: 10,
      expect: false, result: 'not-first-line', reason: null, diagCursor: 20
    },
    {
      name: 'logical second line', text: 'line one\nline two', caret: 9,
      expect: false, result: 'not-first-line', reason: 'prefix-newline'
    },
    {
      name: 'empty body', text: '', caret: 0,
      expect: true, result: 'first-line', reason: 'empty-text'
    }
  ];
  for (const row of rows) {
    const fixture = setupTextareaDisplayLineCase(row);
    const event = keyEvent('ArrowUp', fixture.area);
    const entered = fixture.ctx.runtime.onPromptHistoryKeyDown(event);
    assert.equal(entered, row.expect, row.name);
    if (row.expect) {
      assert.equal(fixture.area.value, 'alpha', row.name + ': latest history entry is shown');
      assert.equal(event.defaultPrevented, true, row.name);
    } else {
      assert.equal(fixture.area.value, row.text, row.name + ': draft text is left alone');
      assert.equal(event.defaultPrevented, false, row.name);
    }
    const diag = fixture.ctx.runtime.snapshot().displayLineCheck;
    assert.equal(diag.elementType, 'textarea', row.name);
    assert.equal(diag.result, row.result, row.name);
    assert.equal(diag.reason, row.reason, row.name);
    if (row.diagCursor !== undefined) assert.equal(diag.cursorTop, row.diagCursor, row.name);
    if (row.diagDiff !== undefined) assert.equal(diag.diff, row.diagDiff, row.name);
    if (row.reason === 'wrap-boundary') {
      assert.equal(diag.firstTop, 0, row.name);
      assert.equal(diag.coordinateSpace, 'mirror-relative', row.name);
      assert.equal(diag.rectSource, 'mirror-span', row.name);
    }
    if (row.text) {
      assert.equal(JSON.stringify(fixture.ctx.runtime.snapshot()).includes(row.text), false, row.name);
    }
  }
});

test('contenteditable prompt history entry follows the wrapped-line behavior table', () => {
  const long = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const rows = [
    {
      name: 'display first line without wrapping', text: 'short draft',
      cursorRects: [rectStub(10, 20)], firstTop: 10,
      expect: true, result: 'first-line', reason: null
    },
    {
      name: 'display first line with wrapping', text: long,
      cursorRects: [rectStub(10, 20)], firstTop: 10,
      expect: true, result: 'first-line', reason: null
    },
    {
      name: 'start of visual second line', text: long,
      cursorRects: [rectStub(10, 20), rectStub(30, 20)], firstTop: 10,
      expect: false, result: 'not-first-line', reason: 'wrap-boundary',
      rectIndex: 1, diagCursor: 20, diagDiff: 20
    },
    {
      name: 'middle of visual second line', text: long,
      cursorRects: [rectStub(30, 20)], firstTop: 10,
      expect: false, result: 'not-first-line', reason: null
    },
    {
      name: 'end of visual second line', text: long,
      cursorRects: [rectStub(30, 20)], firstTop: 10,
      expect: false, result: 'not-first-line', reason: null
    },
    {
      name: 'logical second line', text: 'line one\nline two',
      cursorRects: [rectStub(30, 20)], firstTop: 10,
      expect: false, result: 'not-first-line', reason: null
    },
    {
      name: 'empty body', text: '',
      cursorRects: [], firstTop: 10,
      expect: true, result: 'first-line', reason: 'empty-text'
    }
  ];
  for (const row of rows) {
    const fixture = setupDisplayLineCase(row);
    const event = keyEvent('ArrowUp', fixture.editable);
    const entered = fixture.ctx.runtime.onPromptHistoryKeyDown(event);
    assert.equal(entered, row.expect, row.name);
    if (row.expect) {
      assert.equal(fixture.editable.textContent, 'alpha', row.name + ': latest history entry is shown');
      assert.equal(event.defaultPrevented, true, row.name);
    } else {
      assert.equal(fixture.editable.textContent, row.text, row.name + ': draft text is left alone');
      assert.equal(event.defaultPrevented, false, row.name);
    }
    const diag = fixture.ctx.runtime.snapshot().displayLineCheck;
    assert.equal(diag.elementType, 'contenteditable', row.name);
    assert.equal(diag.result, row.result, row.name);
    assert.equal(diag.reason, row.reason, row.name);
    if (row.reason === 'wrap-boundary') {
      assert.equal(diag.rectSource, 'client-rects', row.name);
      assert.equal(diag.rectIndex, row.rectIndex, row.name);
      assert.equal(diag.cursorTop, row.diagCursor, row.name);
      assert.equal(diag.firstTop, 0, row.name);
      assert.equal(diag.diff, row.diagDiff, row.name);
    }
    if (row.text) {
      assert.equal(JSON.stringify(fixture.ctx.runtime.snapshot()).includes(row.text), false, row.name);
    }
  }
});

test('wrapped-line boundary preserves the draft and later first-line history recall restores it', () => {
  const long = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const fixture = setupTextareaDisplayLineCase({
    text: long, caret: 12, cursorTop: 10, firstTop: 10, probeTop: 30
  });
  const boundary = keyEvent('ArrowUp', fixture.area);
  assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(boundary), false);
  assert.equal(boundary.defaultPrevented, false);
  assert.equal(fixture.area.value, long);
  assert.equal(fixture.ctx.runtime.runtime.promptNav, null);
  assert.equal(fixture.ctx.runtime.runtime.promptDraftStash, null);
  assert.equal(fixture.ctx.runtime.runtime.promptHistoryEntries.length, 1);

  fixture.area.selectionStart = 2;
  fixture.area.selectionEnd = 2;
  fixture.doc.__mirrorConfig.probeTop = 10;
  const entry = keyEvent('ArrowUp', fixture.area);
  assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(entry), true);
  assert.equal(fixture.area.value, 'alpha');
  assert.equal(fixture.ctx.runtime.runtime.promptNav.draft, long);
  const escape = keyEvent('Escape', fixture.area);
  assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(escape), true);
  assert.equal(fixture.area.value, long, 'Escape restores the preserved draft');
  assert.equal(fixture.ctx.runtime.runtime.promptNav, null);
});

/* Review fixes for v1.3.8 prompt history wrap boundary */

test('contenteditable wrap boundary uses the line-height threshold for multi-rect tops', () => {
  const long = 'abcdefghijklmnopqrstuvwxyz0123456789';
  {
    const fixture = setupDisplayLineCase({
      text: long,
      cursorRects: [rectStub(10, 20), rectStub(13, 12)],
      firstTop: 10
    });
    const event = keyEvent('ArrowUp', fixture.editable);
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), true,
      'a small top difference inside one display line still enters history');
    assert.equal(fixture.editable.textContent, 'alpha');
    const diag = fixture.ctx.runtime.snapshot().displayLineCheck;
    assert.equal(diag.result, 'first-line');
    assert.equal(diag.reason, null);
  }
  {
    const fixture = setupDisplayLineCase({
      text: long,
      cursorRects: [rectStub(10, 20), rectStub(19, 20)],
      firstTop: 10
    });
    const event = keyEvent('ArrowUp', fixture.editable);
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), true,
      'a top difference below half a line height stays first-line');
    assert.equal(fixture.editable.textContent, 'alpha');
    const diag = fixture.ctx.runtime.snapshot().displayLineCheck;
    assert.equal(diag.result, 'first-line');
    assert.equal(diag.reason, null);
  }
  {
    const fixture = setupDisplayLineCase({
      text: long,
      cursorRects: [rectStub(10, 20), rectStub(20, 20)],
      firstTop: 10
    });
    const event = keyEvent('ArrowUp', fixture.editable);
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), false,
      'exactly half a line height is a wrap boundary');
    assert.equal(fixture.editable.textContent, long);
    assert.equal(event.defaultPrevented, false);
    const diag = fixture.ctx.runtime.snapshot().displayLineCheck;
    assert.equal(diag.result, 'not-first-line');
    assert.equal(diag.reason, 'wrap-boundary');
    assert.equal(diag.rectIndex, 1);
    assert.equal(diag.diff, 10);
  }
  {
    const fixture = setupDisplayLineCase({
      text: long,
      cursorRects: [rectStub(10, 20), rectStub(30, 20)],
      firstTop: 10
    });
    const event = keyEvent('ArrowUp', fixture.editable);
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), false,
      'a normal wrapped second line is still rejected');
    const diag = fixture.ctx.runtime.snapshot().displayLineCheck;
    assert.equal(diag.result, 'not-first-line');
    assert.equal(diag.reason, 'wrap-boundary');
    assert.equal(diag.rectIndex, 1);
  }
});

test('textarea wrap probe reconstructs the original text with grapheme units', () => {
  const long = 'abcdefghijklmnopqrstuvwxyz0123456789';
  {
    const fixture = setupTextareaDisplayLineCase({
      text: long, caret: 12, cursorTop: 10, firstTop: 10, probeTop: 30
    });
    const event = keyEvent('ArrowUp', fixture.area);
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), false);
    assert.deepEqual(fixture.doc.__lastProbeAudit, { text: 'm', mirrorText: long });
    const diag = fixture.ctx.runtime.snapshot().displayLineCheck;
    assert.equal(diag.reason, 'wrap-boundary');
  }
  {
    const text = 'abcdefghijkl😀mnopqrstuvwxyz';
    const fixture = setupTextareaDisplayLineCase({
      text, caret: 12, cursorTop: 10, firstTop: 10, probeTop: 30
    });
    const event = keyEvent('ArrowUp', fixture.area);
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), false);
    assert.deepEqual(fixture.doc.__lastProbeAudit, { text: '😀', mirrorText: text },
      'a surrogate pair is probed as one code point');
    assert.equal(fixture.ctx.runtime.snapshot().displayLineCheck.reason, 'wrap-boundary');
  }
  {
    const cluster = '👨\u200d👩\u200d👧\u200d👦';
    const text = 'abcdefghijkl' + cluster + 'xyz';
    const fixture = setupTextareaDisplayLineCase({
      text, caret: 12, cursorTop: 10, firstTop: 10, probeTop: 30
    });
    const event = keyEvent('ArrowUp', fixture.area);
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), false);
    assert.deepEqual(fixture.doc.__lastProbeAudit, { text: cluster, mirrorText: text },
      'a ZWJ sequence is probed as one grapheme cluster');
    assert.equal(fixture.ctx.runtime.snapshot().displayLineCheck.reason, 'wrap-boundary');
  }
});

test('textarea wrap probe thresholds and fail-open behavior are fixed', () => {
  const long = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const cases = [
    {
      name: 'probe diff exactly half a line height', probeTop: 20,
      expect: false, result: 'not-first-line', reason: 'wrap-boundary', diff: 10
    },
    {
      name: 'probe diff below half a line height', probeTop: 19,
      expect: true, result: 'first-line', reason: null, diff: 0
    },
    {
      name: 'probe rect invalid falls back to marker', probeTop: 30, probeInvalid: true,
      expect: true, result: 'first-line', reason: null, diff: 0
    },
    {
      name: 'probe height zero falls back to marker', probeTop: 30, probeHeight: 0,
      expect: true, result: 'first-line', reason: null, diff: 0
    },
    {
      name: 'probe rect outside mirror falls back to marker', probeTop: 50,
      expect: true, result: 'first-line', reason: null, diff: 0
    }
  ];
  for (const row of cases) {
    const fixture = setupTextareaDisplayLineCase({
      text: long, caret: 12, cursorTop: 10, firstTop: 10,
      probeTop: row.probeTop, probeInvalid: row.probeInvalid, probeHeight: row.probeHeight
    });
    const event = keyEvent('ArrowUp', fixture.area);
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), row.expect, row.name);
    if (row.expect) {
      assert.equal(fixture.area.value, 'alpha', row.name);
      assert.equal(event.defaultPrevented, true, row.name);
    } else {
      assert.equal(fixture.area.value, long, row.name);
      assert.equal(event.defaultPrevented, false, row.name);
    }
    assert.deepEqual(fixture.doc.__lastProbeAudit, { text: 'm', mirrorText: long },
      row.name + ': probe reconstruction is still checked');
    const diag = fixture.ctx.runtime.snapshot().displayLineCheck;
    assert.equal(diag.result, row.result, row.name);
    assert.equal(diag.reason, row.reason, row.name);
    assert.equal(diag.diff, row.diff, row.name);
  }
});

test('non-collapsed range selections do not enter prompt history', () => {
  {
    const text = 'draft line';
    const fixture = setupTextareaDisplayLineCase({
      text, caret: 0, selectionEnd: text.length, cursorTop: 10, firstTop: 10
    });
    const event = keyEvent('ArrowUp', fixture.area);
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), false);
    assert.equal(fixture.area.value, text);
    assert.equal(event.defaultPrevented, false);
    assert.equal(fixture.ctx.runtime.runtime.promptNav, null);
  }
  {
    const text = 'draft line';
    const fixture = setupDisplayLineCase({
      text,
      cursorRects: [rectStub(10, 20)],
      firstTop: 10,
      collapsed: false
    });
    const event = keyEvent('ArrowUp', fixture.editable);
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), false);
    assert.equal(fixture.editable.textContent, text);
    assert.equal(event.defaultPrevented, false);
    assert.equal(fixture.ctx.runtime.runtime.promptNav, null);
  }
  {
    const text = 'line one\nline two';
    const fixture = setupDisplayLineCase({
      text,
      cursorRects: [rectStub(10, 20), rectStub(30, 20)],
      firstTop: 10,
      collapsed: false
    });
    const event = keyEvent('ArrowUp', fixture.editable);
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), false,
      'a multi-line selection is rejected independent of wrap-boundary detection');
    assert.equal(fixture.editable.textContent, text);
    assert.equal(event.defaultPrevented, false);
    assert.equal(fixture.ctx.runtime.runtime.promptNav, null);
  }
});

test('history entry stays available at the end of a full first line and before a newline', () => {
  {
    const fixture = setupTextareaDisplayLineCase({
      text: 'abcdefghijkl', caret: 12, cursorTop: 10, firstTop: 10
    });
    const event = keyEvent('ArrowUp', fixture.area);
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), true,
      'the end of an exactly filled first line remains display line one');
    assert.equal(fixture.area.value, 'alpha');
    assert.equal(fixture.ctx.runtime.snapshot().displayLineCheck.result, 'first-line');
    assert.equal(fixture.doc.__lastProbeAudit, null, 'no probe runs when there is no next character');
  }
  {
    const fixture = setupTextareaDisplayLineCase({
      text: 'abcdefghijkl\nnext', caret: 12, cursorTop: 10, firstTop: 10
    });
    const event = keyEvent('ArrowUp', fixture.area);
    assert.equal(fixture.ctx.runtime.onPromptHistoryKeyDown(event), true,
      'a caret directly before a newline remains display line one');
    assert.equal(fixture.area.value, 'alpha');
    assert.equal(fixture.ctx.runtime.snapshot().displayLineCheck.result, 'first-line');
    assert.equal(fixture.doc.__lastProbeAudit, null, 'a newline is not probed');
  }
});

test('prompt history speaker label stripping follows the behavior table and preserves drafts', () => {
  const table = [
    { display: 'ユーザーメッセージ: abc', history: 'abc' },
    { display: 'ユーザーメッセージ：abc', history: 'abc' },
    { display: 'ユーザーメッセージ\nabc', history: 'abc' },
    { display: 'User message: abc', history: 'abc' },
    { display: '自分: abc', history: 'abc' },
    { display: 'abc', history: 'abc' },
    { display: 'ユーザーメッセージ: ユーザーメッセージ: abc', history: 'ユーザーメッセージ: abc' },
    { display: 'ユーザーメッセージ: ユーザーメッセージ\nabc', history: 'ユーザーメッセージ\nabc' },
    { display: 'ユーザーメッセージ\nユーザーメッセージ: abc', history: 'ユーザーメッセージ: abc' },
    { display: 'ユーザーメッセージ\n:abc', history: ':abc' },
    { display: 'User message\n:abc', history: ':abc' },
    { display: 'ユーザーメッセージ\n：abc', history: '：abc' },
    { display: 'You\n:30 meeting', history: ':30 meeting' },
    { display: '自分: You\nabc', history: 'You\nabc' },
    { display: 'Me: abc', history: 'abc' },
    { display: 'Me\nabc', history: 'abc' }
  ];
  for (const row of table) {
    const doc = buildMuseDom({
      messages: [
        { id: 'u1', role: 'user', text: 'older prompt' },
        { id: 'u2', role: 'user', text: row.display }
      ]
    });
    const ctx = loadContent(doc);
    ctx.runtime.setPromptHistoryEnabled(true);
    ctx.runtime.snapshot();
    assert.deepEqual(historyTexts(ctx), ['older prompt', row.history], row.display);

    const area = addHistoryArea(doc, 'draft text');
    doc.execCommand = (command, ui, value) => {
      if (command !== 'insertText') return false;
      area.value = value;
      area.selectionStart = area.selectionEnd = value.length;
      return true;
    };
    assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true, row.display);
    assert.equal(area.value, row.history, row.display + ': recalled text');
    assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowUp', area)), true, row.display);
    assert.equal(area.value, 'older prompt', row.display);
    assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowDown', area)), true, row.display);
    assert.equal(area.value, row.history, row.display);
    assert.equal(ctx.runtime.onPromptHistoryKeyDown(keyEvent('ArrowDown', area)), true, row.display);
    assert.equal(area.value, 'draft text', row.display + ': draft restored');
  }
});
