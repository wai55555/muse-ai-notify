'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSandbox, createFakeChrome, BG_FILES } = require('./harness');

const CONV = 'conv-alpha-123';
const plain = (value) => JSON.parse(JSON.stringify(value));

function merge(target, source) {
  for (const key of Object.keys(source)) {
    const value = source[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      target[key] = merge(target[key] && typeof target[key] === 'object' ? target[key] : {}, value);
    } else {
      target[key] = value;
    }
  }
  return target;
}

const INIT_OK = {
  ok: true,
  route: 'rpc',
  targetKeyHash: 'abc12345',
  subscribed: ['approvals.snapshot', 'task.status'],
  connectionState: 'connected'
};
const TASKS_MISSING = { ok: false, code: 'task-request-missing', tried: ['egress.tasks'] };

function approvals(pending) {
  return {
    ok: true,
    route: 'rpc',
    targetKeyHash: 'abc12345',
    pending: pending.map((item) => ({
      id: item.id,
      type: item.type || 'network',
      expiresAt: null,
      sessionId: item.sessionId || null
    })),
    pendingCount: pending.length,
    doubleListed: false,
    responseKeys: ['pending_approvals'],
    lists: ['pending_approvals']
  };
}

function setup(options) {
  const opts = options || {};
  const clock = { value: 1_000_000 };
  const tabSnapshots = opts.tabSnapshots || {};
  const tabMessages = [];
  const notificationCreates = [];
  const audioCalls = [];

  const fake = createFakeChrome({
    tabs: opts.tabs || [
      { id: 1, url: 'https://muse.ai/c/' + CONV, active: true, windowId: 1, lastAccessed: 100 }
    ],
    windows: opts.windows || [{ id: 1, focused: true, state: 'normal' }],
    local: opts.local,
    session: opts.session,
    scriptResults: opts.scriptResults || [],
    offscreenFails: opts.offscreenFails,
    notificationError: opts.notificationError,
    onTabMessage: (tabId, message) => {
      tabMessages.push({ tabId, message });
      if (opts.tabMessage) return opts.tabMessage(tabId, message);
      if (message.type === 'ping') {
        if (opts.pingFails) return null;
        const snapshot = tabSnapshots[tabId];
        return snapshot ? { ok: true, snapshot } : null;
      }
      if (message.type === 'probe-visibility') {
        return { ok: true, visibility: opts.visibility || { visible: true, hasFocus: true } };
      }
      if (message.type === 'sidebar-states') return { ok: true };
      if (message.type === 'apply-visual') return { ok: true };
      if (message.type === 'ping-health') return { ok: true };
      return { ok: true };
    }
  });

  const originalCreate = fake.chrome.notifications.create;
  fake.chrome.notifications.create = (id, notificationOptions, callback) => {
    notificationCreates.push({ id, options: notificationOptions });
    return originalCreate(id, notificationOptions, callback);
  };

  const sandbox = createSandbox({ files: BG_FILES, chrome: fake.chrome, lang: 'ja' });
  const config = merge(sandbox.Muse.config, opts.config || {});
  const core = sandbox.Muse.core.createRuntime({
    chrome: fake.chrome,
    config,
    now: () => clock.value,
    lang: 'ja',
    audio: {
      async play(job) {
        audioCalls.push(job);
        return { ok: true, reason: 'ok', at: clock.value, soundId: job.soundId, kind: job.kind };
      }
    }
  });

  return {
    Muse: sandbox.Muse,
    core,
    fake,
    config,
    clock,
    tabMessages,
    tabSnapshots,
    notificationCreates,
    audioCalls,
    sendSnapshot: (snapshot, tabId) => core.handleMessage(snapshot, { tab: { id: tabId || 1, url: 'https://muse.ai/' } }),
    async scan(reason) {
      await core.scan(reason || 'test');
    }
  };
}

function snapshot(overrides) {
  return Object.assign({
    type: 'dom-snapshot',
    at: 1_000_000,
    conversationId: CONV,
    hasLog: true,
    hasComposer: true,
    anchorCount: 1,
    stopActive: 0,
    ariaBusy: false,
    messages: {
      count: 2,
      lastAssistantId: 'm1',
      lastAssistantLength: 10,
      lastAssistantHash: 'h1',
      lastRole: 'assistant',
      textStableMs: 3000
    },
    userStopSeq: 0,
    runArmed: false,
    runStartedAt: null,
    approvalsDom: [],
    failure: null,
    media: { anchored: true, candidates: 0, readyAll: false, stableMs: 0, ambiguous: null },
    backgroundPill: { present: false, busy: false, hash: null },
    deadShell: false,
    visibility: { hidden: false, hasFocus: false, visible: false },
    rows: [],
    learnedNames: 0,
    contentGeneration: 1,
    listContinuationAutoDisabled: false,
    composerDetected: true,
    healthCode: 'ok'
  }, overrides);
}

test('detects approvals, notifies immediately, and clears on resolution (REQ-3.1 / REQ-2.19 / REQ-5.10)', async () => {
  const ctx = setup({
    scriptResults: [
      INIT_OK, approvals([{ id: 'ap-1' }]), TASKS_MISSING,
      INIT_OK, approvals([]), TASKS_MISSING
    ]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.notificationCreates.length, 1, '承認は集約せず即時に通知する');
  const created = ctx.notificationCreates[0];
  assert.equal(created.id, 'muse:1:approval:ap-1');
  assert.ok(created.options.title.indexOf('承認') !== -1);
  assert.equal(created.options.requireInteraction, false, 'U-15 の叩き台: requireInteraction は使わない');
  assert.equal(ctx.audioCalls.length, 1);
  assert.ok(ctx.core.memory.notificationMap['muse:1:approval:ap-1']);

  await ctx.scan();
  assert.equal(Object.keys(ctx.fake.created.notifications).length, 0, 'pending から消えたら通知も消す');
  assert.equal(ctx.notificationCreates.length, 1, '追加の通知は出さない');
});

test('drives notification, unread, badge, and visual flags on reply completion (REQ-3.7 / REQ-7.1 / REQ-7.6)', async () => {
  const ctx = setup({ config: { notification: { aggregateWindowMs: 0 } } });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.core.init();
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 1, runArmed: true, runStartedAt: ctx.clock.value, ariaBusy: true }));
  ctx.clock.value += 6000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 0, runArmed: true, messages: {
    count: 3, lastAssistantId: 'm2', lastAssistantLength: 42, lastAssistantHash: 'h2', lastRole: 'assistant', textStableMs: 3000
  } }));

  assert.equal(ctx.notificationCreates.length, 1);
  const created = ctx.notificationCreates[0];
  assert.equal(created.id, 'muse:1:reply:m2');
  assert.equal(created.options.title, '返信が完了しました');
  assert.equal(created.options.priority, 1);
  assert.equal(created.options.silent, true, '音は offscreen が鳴らす');
  assert.equal(ctx.audioCalls.length, 1);
  assert.ok(ctx.core.memory.journal.sessions[CONV].unread);
  assert.equal(ctx.core.memory.journal.sessions[CONV].run, null);
  const badgeText = ctx.fake.created.badges[ctx.fake.created.badges.length - 1];
  assert.equal(badgeText, '1');
  assert.ok(ctx.tabMessages.some((entry) => entry.message.type === 'apply-visual' && entry.message.on === true));
  assert.ok(ctx.fake.created['clear:' + created.id]);
});

test('suppresses sound and balloon below the threshold while unread, badge, and visuals continue (REQ-2.6)', async () => {
  const ctx = setup({
    config: { notification: { aggregateWindowMs: 0 } },
    local: {
      settings: (() => {
        const sandbox = createSandbox({});
        const settings = sandbox.Muse.settings.defaults();
        settings.types.reply.minDurationMs = 60000;
        return settings;
      })()
    }
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.core.init();
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 1, runArmed: true, runStartedAt: ctx.clock.value, ariaBusy: true }));
  ctx.clock.value += 6000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 0, runArmed: true }));

  assert.equal(ctx.notificationCreates.length, 0, '音もバルーンも出さない');
  assert.equal(ctx.audioCalls.length, 0);
  assert.ok(ctx.core.memory.journal.sessions[CONV].unread, '未読は通常どおり');
  assert.equal(ctx.core.memory.suppressLog[0].reason, 'below-threshold');
  assert.ok(ctx.tabMessages.some((entry) => entry.message.type === 'apply-visual' && entry.message.on === true));
  assert.equal(ctx.fake.created.badges[ctx.fake.created.badges.length - 1], '1');
});

test('mutes only sound and balloon, then notifies pending approvals on unmute (REQ-5.17 / REQ-2.24)', async () => {
  const sandbox = createSandbox({});
  const muteSettings = sandbox.Muse.settings.defaults();
  muteSettings.global.mute = { all: true, until: null };
  const ctx = setup({
    local: { settings: muteSettings },
    scriptResults: [INIT_OK, approvals([{ id: 'ap-7' }]), TASKS_MISSING]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.notificationCreates.length, 0);
  assert.equal(ctx.audioCalls.length, 0);
  assert.ok(ctx.core.memory.suppressLog.some((entry) => entry.reason === 'muted'));
  assert.ok(ctx.core.memory.suppressedApprovals['ap-7']);

  await ctx.core.setMute('all-off');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ctx.notificationCreates.length, 1, '解除時に未通知の承認を通知する');
  assert.ok(ctx.notificationCreates[0].id.indexOf('approval-unmuted') !== -1);
  assert.equal(ctx.core.memory.journal.sessions.__approvals__.pendingApprovals.length, 1);
});

test('applies foreground suppression to sound independently (REQ-5.14 / REQ-5.15)', async () => {
  const sandbox = createSandbox({});
  const settings = sandbox.Muse.settings.defaults();
  settings.types.reply.foregroundSound = false;
  settings.types.reply.foregroundBalloon = true;
  const ctx = setup({
    local: { settings },
    config: { notification: { aggregateWindowMs: 0 } }
  });
  ctx.tabSnapshots[1] = snapshot({ visibility: { hidden: false, hasFocus: true, visible: true } });
  await ctx.core.init();
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 1, runArmed: true, runStartedAt: ctx.clock.value, ariaBusy: true, visibility: { hidden: false, hasFocus: true, visible: true } }));
  ctx.clock.value += 6000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 0, runArmed: true, visibility: { hidden: false, hasFocus: true, visible: true } }));

  assert.equal(ctx.audioCalls.length, 0, '前面表示のため音は出さない');
  assert.equal(ctx.notificationCreates.length, 1, 'バルーンは設定どおり出す');
  assert.ok(ctx.core.memory.suppressLog.some((entry) => entry.reason === 'foreground-sound'));
  assert.equal(ctx.core.memory.journal.sessions[CONV].unread, false, '見ているセッションは未読にしない');
});

test('aggregates completions in the window into one notification with a count (REQ-2.18 / U-5)', async () => {
  const ctx = setup({ config: { notification: { aggregateWindowMs: 60000 } } });
  await ctx.core.init();
  await ctx.core.dispatchNotify({
    type: 'notify', kind: 'reply', at: 1000, conversationId: 'c1', dedupeKey: 'reply:c1:m1', eventId: 'm1', thresholdMet: true
  }, { tabId: 1 });
  await ctx.core.dispatchNotify({
    type: 'notify', kind: 'reply', at: 1200, conversationId: 'c2', dedupeKey: 'reply:c2:m2', eventId: 'm2', thresholdMet: true
  }, { tabId: 1 });
  assert.equal(ctx.notificationCreates.length, 0, 'ウィンドウ中は出さない');
  await ctx.core.flushAggregations();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ctx.notificationCreates.length, 1);
  assert.ok(ctx.notificationCreates[0].options.title.indexOf('2') !== -1);
  assert.equal(ctx.audioCalls.length, 1, '音は集約で 1 回だけ');
});

test('notification clicks focus the tab without reloading (REQ-5.5 / REQ-0.8)', async () => {
  const ctx = setup({
    scriptResults: [INIT_OK, approvals([{ id: 'ap-3' }]), TASKS_MISSING],
    tabs: [
      { id: 1, url: 'https://muse.ai/c/' + CONV, active: false, windowId: 1, lastAccessed: 10 },
      { id: 2, url: 'https://muse.ai/c/other-999', active: true, windowId: 1, lastAccessed: 20 }
    ]
  });
  ctx.tabSnapshots[1] = snapshot({});
  ctx.tabSnapshots[2] = snapshot({ conversationId: 'other-999' });
  await ctx.scan();
  const id = ctx.notificationCreates[0].id;

  const result = await ctx.core.onNotificationClicked(id);
  assert.equal(result.navigated, true);
  assert.equal(ctx.fake.created.lastWindowUpdate.patch.focused, true);
  assert.equal(id.indexOf('muse:2:approval:'), 0);
  assert.equal(ctx.fake.tabs.find((tab) => tab.id === 2).active, true);
  assert.equal(Object.keys(ctx.fake.created.notifications).length, 0, 'クリック後に通知を消す');
  assert.equal(typeof ctx.fake.chrome.tabs.reload, 'undefined', 'リロード API を呼ばない');
});

test('surfaces undetectable tabs with a badge "!" (REQ-3.19 / REQ-3.21)', async () => {
  const ctx = setup({ pingFails: true });
  for (let i = 0; i < 3; i += 1) await ctx.scan();
  assert.equal(ctx.core.memory.healthByTab[1].code, 'tab-gone');
  const badges = ctx.fake.created.badges;
  assert.equal(badges[badges.length - 1], '!');
  assert.ok(ctx.fake.created.titles[ctx.fake.created.titles.length - 1].indexOf('検出異常') !== -1);
});

test('records dead shells with a distinct code from missing selectors (REQ-3.20)', async () => {
  const ctx = setup({});
  ctx.tabSnapshots[1] = snapshot({ deadShell: true, hasLog: false, anchorCount: 0 });
  await ctx.scan();
  assert.equal(ctx.core.memory.healthByTab[1].code, 'dead-shell');
  assert.equal(ctx.fake.created.badges[ctx.fake.created.badges.length - 1], '!');
});

test('uses the DOM fallback for approvals only while RPC is unavailable (REQ-3.3)', async () => {
  const ctx = setup({
    scriptResults: [
      { ok: false, code: 'provider-missing' },
      { ok: false, code: 'provider-missing' },
      { ok: false, code: 'provider-missing' }
    ]
  });
  ctx.tabSnapshots[1] = snapshot({ approvalsDom: [{ id: 'dom:card:abc', surface: 'card', type: 'network', hint: 'deny-pair' }] });
  await ctx.scan();
  assert.equal(ctx.core.memory.rpcState[1].route, 'dom');
  assert.equal(ctx.notificationCreates.length, 1);
  assert.ok(ctx.notificationCreates[0].id.indexOf('approval:dom_card_abc') !== -1 || ctx.notificationCreates[0].id.indexOf('dom') !== -1);
  assert.equal(ctx.core.memory.journal.sessions[CONV].pendingApprovals.length, 1);

  await ctx.scan();
  assert.equal(ctx.notificationCreates.length, 1);
});

test('dedupe survives a service-worker restart (REQ-1.7 / REQ-2.17)', async () => {
  const scriptResults = [
    INIT_OK, approvals([{ id: 'ap-1' }]), TASKS_MISSING,
    INIT_OK, approvals([]), TASKS_MISSING,
    INIT_OK, approvals([{ id: 'ap-1' }]), TASKS_MISSING
  ];
  const ctx = setup({ scriptResults });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.notificationCreates.length, 1);

  await ctx.scan();
  await new Promise((resolve) => setTimeout(resolve, 500));

  const sandbox = createSandbox({ files: BG_FILES, chrome: ctx.fake.chrome, lang: 'ja' });
  const runtime2 = sandbox.Muse.core.createRuntime({
    chrome: ctx.fake.chrome,
    config: ctx.config,
    now: () => ctx.clock.value,
    lang: 'ja',
    audio: {
      async play(job) {
        ctx.audioCalls.push(job);
        return { ok: true, reason: 'ok', at: ctx.clock.value, soundId: job.soundId, kind: job.kind };
      }
    }
  });
  await runtime2.init();
  await runtime2.scan('restart');
  assert.equal(ctx.notificationCreates.length, 1, '再起動後も同じ承認で再通知しない');
  assert.ok(Object.keys(runtime2.memory.journal.seen).some((key) => key === 'approval:ap-1'));
});

test('masks diagnostics and excludes conversation names and content (REQ-8.9 / REQ-8.10)', async () => {
  const ctx = setup({ scriptResults: [INIT_OK, approvals([{ id: 'ap-1' }]), TASKS_MISSING] });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  const diagnostics = ctx.core.buildDiagnostics();
  const json = JSON.stringify(diagnostics);
  assert.equal(json.includes(CONV), false, '会話 ID の実値は出さない');
  assert.equal(json.includes('ap-1'), false, '承認 ID の実値は出さない');
  assert.equal(json.includes('muse.ai/c/'), false);
  assert.equal(diagnostics.counts.seenEvents >= 1, true);
  assert.equal(typeof diagnostics.version, 'string');
});

test('runs RPC for a single leader tab per scan (REQ-1.6 / REQ-1.10)', async () => {
  const ctx = setup({
    tabs: [
      { id: 1, url: 'https://muse.ai/c/one-111', active: false, windowId: 1, lastAccessed: 10 },
      { id: 2, url: 'https://muse.ai/c/two-222', active: false, windowId: 1, lastAccessed: 20 }
    ],
    scriptResults: [
      INIT_OK, approvals([]), TASKS_MISSING
    ]
  });
  ctx.tabSnapshots[1] = snapshot({ conversationId: 'one-111' });
  ctx.tabSnapshots[2] = snapshot({ conversationId: 'two-222' });
  await ctx.scan();
  assert.equal(ctx.fake.created.injected.length, 3);
  assert.equal(ctx.fake.created.injected[0].target.tabId, 1);
});

test('confirms failures after persistence and maps reason codes to copy (REQ-2.12 / REQ-2.10)', async () => {
  const ctx = setup({ config: { notification: { aggregateWindowMs: 0 } } });
  await ctx.core.init();
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.sendSnapshot(snapshot({ at: 1_000_000, stopActive: 1, runArmed: true, runStartedAt: 1_000_000, failure: { code: 'quota', surface: 'error-notice' } }));
  ctx.clock.value = 1_000_500;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 1, runArmed: true, failure: { code: 'quota', surface: 'error-notice' } }));
  assert.equal(ctx.notificationCreates.length, 0, '持続時間未満では確定しない');

  ctx.clock.value = 1_002_000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 1, runArmed: true, failure: { code: 'quota', surface: 'error-notice' } }));
  assert.equal(ctx.notificationCreates.length, 1);
  assert.ok(ctx.notificationCreates[0].id.indexOf(':failure:') !== -1);
  assert.ok(ctx.notificationCreates[0].options.title.indexOf('制限到達') !== -1);
  assert.equal(ctx.core.memory.journal.sessions[CONV].unread, false, '失敗は未読にしない');
  assert.equal(ctx.core.memory.journal.sessions[CONV].failure.code, 'quota');

  ctx.clock.value = 1_003_000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 0, runArmed: true, failure: null, messages: {
    count: 4, lastAssistantId: 'm9', lastAssistantLength: 20, lastAssistantHash: 'h9', lastRole: 'assistant', textStableMs: 3000
  } }));
  assert.equal(ctx.core.memory.journal.sessions[CONV].failure, null);
});

test('treats status-pill background work as the background kind (REQ-3.11 / P-1)', async () => {
  const ctx = setup({ config: { notification: { aggregateWindowMs: 0 } } });
  await ctx.core.init();
  await ctx.sendSnapshot(snapshot({ at: 1_000_000, stopActive: 0, backgroundPill: { present: true, busy: true, hash: 'p1' } }));
  assert.equal(ctx.core.memory.journal.sessions[CONV].run.kinds[0], 'background');

  ctx.clock.value = 1_007_000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 0, backgroundPill: { present: false, busy: false, hash: null } }));
  assert.equal(ctx.notificationCreates.length, 1);
  assert.equal(ctx.notificationCreates[0].options.title, '背景作業が完了しました');
  assert.ok(ctx.notificationCreates[0].id.indexOf(':background:') !== -1);
});

test('records generations above the busy limit as stalled without a completion (REQ-2.8 / U-9)', async () => {
  const ctx = setup({ config: { notification: { aggregateWindowMs: 0 } } });
  await ctx.core.init();
  await ctx.sendSnapshot(snapshot({ at: 1_000_000, stopActive: 1, runArmed: true, runStartedAt: 1_000_000 }));
  ctx.clock.value = 1_000_000 + 31 * 60 * 1000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 1, runArmed: true }));
  const failure = ctx.notificationCreates.find((entry) => entry.id.indexOf(':failure:') !== -1);
  assert.ok(failure, '失敗系（stalled）で通知する');
  assert.ok(failure.options.title.indexOf('停滞') !== -1);
  assert.equal(ctx.notificationCreates.filter((entry) => entry.id.indexOf(':reply:') !== -1).length, 0);
});

test('auto-clears timed mutes and restores state from storage (REQ-1.13 / REQ-6.11)', async () => {
  const sandbox = createSandbox({});
  const settings = sandbox.Muse.settings.defaults();
  settings.global.mute = { all: false, until: 999_000 };
  const ctx = setup({ local: { settings } });
  await ctx.core.init();
  assert.equal(ctx.core.memory.settings.global.mute.until, 999_000);
  await ctx.scan();
  assert.equal(ctx.core.memory.settings.global.mute.until, null, '期限を過ぎたら解除する');
  assert.equal(ctx.fake.created['mute-expiry'], undefined);

  await ctx.core.setMute('temp', 15);
  const alarm = ctx.fake.created['mute-expiry'];
  assert.ok(alarm, '解除時刻に alarm を仕掛ける');
  assert.ok(alarm.when > ctx.clock.value);
});

test('toggles a 15-minute mute from the keyboard command (U-18)', async () => {
  const ctx = setup({});
  await ctx.core.init();
  await ctx.core.handleCommand('toggle-mute');
  assert.equal(ctx.core.memory.settings.global.mute.all, false);
  assert.ok(ctx.core.memory.settings.global.mute.until > ctx.clock.value);
  await ctx.core.handleCommand('toggle-mute');
  assert.equal(ctx.core.memory.settings.global.mute.until, null);
});

test('clears completion notifications through the auto-clear alarm (REQ-5.9 / U-4)', async () => {
  const ctx = setup({
    scriptResults: [INIT_OK, approvals([{ id: 'ap-2' }]), TASKS_MISSING]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  const id = ctx.notificationCreates[0].id;
  assert.ok(ctx.fake.created.notifications[id]);
  await ctx.core.handleAlarm({ name: 'clear:' + id });
  assert.equal(ctx.fake.created.notifications[id], undefined);
});

test('cleans health, pending, and attribution when a tab closes (REQ-3.19 / REQ-7.3)', async () => {
  const ctx = setup({ scriptResults: [INIT_OK, approvals([{ id: 'ap-4' }]), TASKS_MISSING] });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.ok(ctx.core.memory.healthByTab[1] === undefined);
  await ctx.core.handleTabRemoved(1);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.core.memory.pendingByTab)), {});
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.core.memory.attribution)), {});
});

test('test fires play sound and balloon even while muted (REQ-8.5)', async () => {
  const sandbox = createSandbox({});
  const settings = sandbox.Muse.settings.defaults();
  settings.global.mute = { all: true, until: null };
  const ctx = setup({ local: { settings } });
  await ctx.core.init();
  const result = await ctx.core.runTest('approval');
  assert.equal(result.ok, true);
  assert.equal(result.muted, true);
  assert.equal(result.balloonCreated, true);
  assert.equal(result.soundOk, true);
  assert.equal(ctx.notificationCreates.length, 1);
  assert.ok(ctx.notificationCreates[0].id.indexOf(':test_') !== -1, 'テスト由来のイベント ID が埋め込まれる');
});

test('shows health, playback attempts, suppression reasons, and undetermined sessions (REQ-8.8 / REQ-8.11)', async () => {
  const ctx = setup({ config: { notification: { aggregateWindowMs: 0 } } });
  await ctx.core.init();
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.sendSnapshot(snapshot({ at: 1_000_000, stopActive: 1, runArmed: true, runStartedAt: 1_000_000, media: {
    anchored: true, candidates: 2, readyAll: false, stableMs: 0, ambiguous: 'multiple-media'
  } }));
  const during = await ctx.core.getPopupState();
  assert.equal(during.sessions[0].state, 'running');
  assert.equal(during.undetermined.length, 1, '確定不能は popup に提示する');
  assert.equal(during.undetermined[0].reason, 'multiple-media');

  ctx.clock.value += 7000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 0, runArmed: true }));

  const state = await ctx.core.getPopupState();
  assert.equal(state.ok, true, 'popup は ok を見て表示可否を決める');
  assert.equal(state.settings.types.reply.minDurationMs, 0, '既定はしきい値なし（通知オン）');
  assert.equal(state.tabs.length, 1);
  assert.equal(state.tabs[0].health, 'ok');
  assert.equal(state.sessions.length, 1);
  assert.equal(state.sessions[0].state, 'done-unread');
  assert.ok(state.playback.length >= 1);
  assert.ok(Array.isArray(state.suppressed));
  assert.ok(state.diagnostics);
  assert.equal(state.mute.active, false);
  assert.equal(state.undetermined.length, 0, '完了が確定したら確定不能は解消する');
});

test('persists onboarding completion (REQ-8.7)', async () => {
  const ctx = setup({});
  await ctx.core.init();
  const settings = await ctx.core.handleMessage({ type: 'onboarding-complete' }, {});
  assert.equal(settings.ok, true);
  assert.equal(settings.settings.global.onboarded, true);
  assert.equal(typeof settings.settings.global.onboardedAt, 'number');
});

test('sets discard prevention only when P-12 is enabled, without reloading (REQ-1.12)', async () => {
  const ctx = setup({ config: { driving: { preventDiscard: true } } });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  const tab = ctx.fake.tabs.find((item) => item.id === 1);
  assert.equal(tab.autoDiscardable, false);
  assert.equal(typeof ctx.fake.chrome.tabs.reload, 'undefined');

  const ctx2 = setup({});
  ctx2.tabSnapshots[1] = snapshot({});
  await ctx2.scan();
  assert.equal(ctx2.fake.tabs[0].autoDiscardable, undefined);
});

test('skips a completion decision when controls are missing (REQ-2.4)', async () => {
  const ctx = setup({ config: { notification: { aggregateWindowMs: 0 } } });
  await ctx.core.init();
  await ctx.sendSnapshot(snapshot({ at: 1_000_000, stopActive: 1, runArmed: true, runStartedAt: 1_000_000, hasComposer: true }));
  ctx.clock.value += 7000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 0, hasComposer: false, runArmed: true }));
  assert.equal(ctx.notificationCreates.length, 0, 'composer が無いときは鳴らさない');
  assert.equal(ctx.core.memory.journal.sessions[CONV].run !== null, true, '判定は見送り、run は保持する');
});

test('records the load-time baseline from snapshot message ids (REQ-2.1)', async () => {
  const ctx = setup({});
  await ctx.core.init();
  await ctx.sendSnapshot(snapshot({ at: 1_000_000, messages: {
    count: 2, ids: ['m0', 'm1'], lastAssistantId: 'm1', lastAssistantLength: 10, lastAssistantHash: 'h1', lastRole: 'assistant', textStableMs: 5000
  } }));
  const session = ctx.core.memory.journal.sessions[CONV];
  assert.deepEqual(Array.from(session.baseline.messageIds), ['m0', 'm1']);
  assert.equal(session.baseline.at, 1_000_000);
  assert.equal(ctx.notificationCreates.length, 0);
});

test('prefers the last active tab as the attribution tab (REQ-5.4)', async () => {
  const ctx = setup({
    tabs: [
      { id: 1, url: 'https://muse.ai/c/' + CONV, active: true, windowId: 1, lastAccessed: 30 },
      { id: 2, url: 'https://muse.ai/c/' + CONV, active: false, windowId: 1, lastAccessed: 10 }
    ]
  });
  await ctx.core.init();
  await ctx.sendSnapshot(snapshot({ at: 1_000_000, visibility: { hidden: false, hasFocus: true, visible: true } }), 1);
  assert.equal(ctx.core.memory.attribution[CONV].tabId, 1);
  await ctx.sendSnapshot(snapshot({ at: 1_000_100, visibility: { hidden: true, hasFocus: false, visible: false } }), 2);
  assert.equal(ctx.core.memory.attribution[CONV].tabId, 1);
  await ctx.sendSnapshot(snapshot({ at: 1_000_200, visibility: { hidden: false, hasFocus: true, visible: true } }), 2);
  assert.equal(ctx.core.memory.attribution[CONV].tabId, 2);
});

test('drops RPC pending approvals and switches to the DOM route when RPC fails (REQ-3.3)', async () => {
  const ctx = setup({
    scriptResults: [
      INIT_OK, approvals([{ id: 'ap-1' }]), TASKS_MISSING,
      { ok: false, code: 'provider-missing' }
    ]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.notificationCreates.length, 1);
  assert.equal(ctx.core.memory.journal.sessions.__approvals__.pendingApprovals.length, 1);

  await ctx.scan();
  assert.equal(ctx.core.memory.rpcState[1].route, 'dom');
  assert.equal(ctx.core.memory.journal.sessions.__approvals__.pendingApprovals.length, 0);
  assert.equal(Object.keys(ctx.fake.created.notifications).length, 0, 'RPC 由来の承認通知も解消する');

  ctx.tabSnapshots[1] = snapshot({ approvalsDom: [{ id: 'dom:card:xyz', surface: 'card', type: 'network', hint: 'deny-pair' }] });
  await ctx.scan();
  assert.equal(ctx.notificationCreates.length, 2);
  assert.equal(ctx.core.memory.journal.sessions[CONV].pendingApprovals.length, 1);
});

test('does not rebroadcast identical sidebar states (cost control)', async () => {
  const ctx = setup({ config: { notification: { aggregateWindowMs: 0 } } });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  const before = ctx.tabMessages.filter((entry) => entry.message.type === 'sidebar-states').length;
  await ctx.scan();
  const after = ctx.tabMessages.filter((entry) => entry.message.type === 'sidebar-states').length;
  assert.equal(after, before, '状態が変わらない限り再送しない');
});

test('throttles idle re-query cost (REQ-1.10 / P-13)', async () => {
  const ctx = setup({
    scriptResults: [
      INIT_OK, approvals([{ id: 'ap-1' }]), TASKS_MISSING,
      approvals([{ id: 'ap-1' }]),
      INIT_OK, approvals([{ id: 'ap-1' }]), { ok: true, tasks: [] }
    ]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.fake.created.injected.length, 3, 'first scan runs init, approvals, and tasks');

  await ctx.scan();
  assert.equal(ctx.fake.created.injected.length, 4, 'second scan runs only the approvals re-query (init and tasks are throttled)');

  ctx.clock.value += 11 * 60 * 1000;
  await ctx.scan();
  assert.equal(ctx.fake.created.injected.length, 7, 'refresh plus approvals and tasks');
});

test('never passes an unknown approval payload.type into notification copy (REQ-0.7)', async () => {
  const ctx = setup({
    config: { notification: { aggregateWindowMs: 0 } },
    scriptResults: [INIT_OK, approvals([{ id: 'ap-x', type: 'invite me to <script>' }]), TASKS_MISSING]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  const created = ctx.notificationCreates[0];
  assert.ok(created);
  assert.equal(created.options.message.indexOf('<script>'), -1);
  assert.ok(created.options.message.indexOf('承認') !== -1);
});

test('persists attribution tabId in the journal (REQ-1.7)', async () => {
  const ctx = setup({});
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  await new Promise((resolve) => setTimeout(resolve, 500));
  const stored = ctx.fake.storage.local._data();
  assert.ok(stored.sessionJournal);
  assert.equal(stored.sessionJournal.attribution[CONV].tabId, 1);

  const sandbox = createSandbox({ files: BG_FILES, chrome: ctx.fake.chrome, lang: 'ja' });
  const runtime2 = sandbox.Muse.core.createRuntime({
    chrome: ctx.fake.chrome,
    config: ctx.config,
    now: () => ctx.clock.value,
    audio: { async play(job) { return { ok: true, reason: 'ok', at: 0, soundId: job.soundId, kind: job.kind }; } }
  });
  await runtime2.init();
  assert.equal(runtime2.memory.attribution[CONV].tabId, 1);
});

test('notifies task completion only on a running-to-terminal transition (REQ-2.1 arming)', async () => {
  const runningTask = { ok: true, request: 'egress.tasks', tasks: [{ id: 't1', status: 'running' }] };
  const completedTask = { ok: true, request: 'egress.tasks', tasks: [{ id: 't1', status: 'completed' }] };
  const ctx = setup({
    config: { notification: { aggregateWindowMs: 0 } },
    scriptResults: [
      INIT_OK, approvals([]), { ok: true, request: 'egress.tasks', tasks: [{ id: 't0', status: 'completed' }] },
      approvals([]), completedTask,
      approvals([]), runningTask,
      approvals([]), completedTask
    ]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.notificationCreates.length, 0, '最初から終端のタスクは履歴として通知しない');

  await ctx.scan();
  assert.equal(ctx.notificationCreates.length, 0, '観測していない完了へは飛ばない');

  await ctx.scan();
  ctx.clock.value += 5000;
  await ctx.scan();
  const background = ctx.notificationCreates.filter((entry) => entry.id.indexOf(':background:') !== -1);
  assert.equal(background.length, 1);
});

test('notifies approvals suppressed by mute on unmute, even across a restart (REQ-2.24 / U-18)', async () => {
  const sandbox = createSandbox({});
  const settings = sandbox.Muse.settings.defaults();
  settings.global.mute = { all: true, until: null };
  const ctx = setup({
    local: { settings },
    scriptResults: [INIT_OK, approvals([{ id: 'ap-9' }]), TASKS_MISSING]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.ok(ctx.core.memory.suppressedApprovals['ap-9']);
  await new Promise((resolve) => setTimeout(resolve, 500));

  const sandbox2 = createSandbox({ files: BG_FILES, chrome: ctx.fake.chrome, lang: 'ja' });
  const runtime2 = sandbox2.Muse.core.createRuntime({
    chrome: ctx.fake.chrome,
    config: ctx.config,
    now: () => ctx.clock.value,
    audio: { async play(job) { return { ok: true, reason: 'ok', at: 1, soundId: job.soundId, kind: job.kind }; } }
  });
  await runtime2.init();
  assert.ok(runtime2.memory.suppressedApprovals['ap-9'], '未通知の承認を復元する');
  await runtime2.setMute('all-off');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ctx.notificationCreates.length, 1);
});

test('attributes approvals to a known conversation when session_id matches (REQ-2.14)', async () => {
  const ctx = setup({
    config: { notification: { aggregateWindowMs: 0 } },
    scriptResults: [
      INIT_OK, approvals([{ id: 'ap-a', sessionId: CONV }, { id: 'ap-b', sessionId: 'unknown-conv' }]), TASKS_MISSING
    ]
  });
  await ctx.core.init();
  const base = snapshot({ at: 1_000_000, messages: {
    count: 1, ids: ['m0'], lastAssistantId: 'm0', lastAssistantLength: 3, lastAssistantHash: 'h', lastRole: 'assistant', textStableMs: 1
  } });
  ctx.tabSnapshots[1] = base;
  await ctx.sendSnapshot(base);
  await ctx.scan();

  const known = ctx.core.memory.journal.sessions[CONV];
  assert.equal(known.pendingApprovals.length, 1);
  assert.equal(known.pendingApprovals[0].id, 'ap-a');
  assert.equal(ctx.Muse.stateMachine.displayState(known), 'waiting', 'サイドバーは承認待ちになる');

  const pseudo = ctx.core.memory.journal.sessions.__approvals__;
  assert.equal(pseudo.pendingApprovals.length, 1);
  assert.equal(pseudo.pendingApprovals[0].id, 'ap-b', '未知の session_id は誤帰属させない');
  assert.equal(ctx.notificationCreates.length, 2);
});

test('drops volatile per-tab state on reload (REQ-7.3 / REQ-1.9)', async () => {
  const ctx = setup({
    scriptResults: [INIT_OK, approvals([{ id: 'ap-1' }]), TASKS_MISSING]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.core.memory.rpcState[1].route, 'rpc');
  assert.ok(ctx.core.memory.tabSnapshots[1]);

  await ctx.core.handleTabUpdated(1, { status: 'loading' });
  assert.equal(ctx.core.memory.rpcState[1], undefined, 'RPC 経路は作り直す');
  assert.equal(ctx.core.memory.tabSnapshots[1], undefined);
  assert.equal(ctx.core.memory.pendingByTab[1], undefined);
  assert.equal(ctx.core.memory.journal.sessions.__approvals__.pendingApprovals.length, 1);
  assert.equal(Object.keys(ctx.fake.created.notifications).length, 1);
});

test('plays sound and balloon for short replies at the default threshold of 0 (user decision)', async () => {
  const ctx = setup({ config: { notification: { aggregateWindowMs: 0 } } });
  await ctx.core.init();
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 1, runArmed: true, runStartedAt: ctx.clock.value, ariaBusy: true }));
  ctx.clock.value += 1500;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 0, runArmed: true, messages: {
    count: 3, lastAssistantId: 'm2', lastAssistantLength: 5, lastAssistantHash: 'h2', lastRole: 'assistant', textStableMs: 2000
  } }));
  assert.equal(ctx.notificationCreates.length, 1, 'しきい値未満でも通知する');
  assert.equal(ctx.audioCalls.length, 1);
  assert.equal(ctx.core.memory.suppressLog.filter((entry) => entry.reason === 'below-threshold').length, 0);
  assert.equal(ctx.core.memory.journal.sessions[CONV].unread, true);
});

test('recovers an orphaned content script by reinjection without reloading the tab (REQ-8.13)', async () => {
  let injected = 0;
  const ctx = setup({
    tabMessage: (tabId, message) => {
      if (message.type === 'ping') {
        return injected > 0 ? { ok: true, snapshot: snapshot({}) } : null;
      }
      if (message.type === 'probe-visibility') return { ok: true, visibility: { visible: false, hasFocus: false } };
      return { ok: true };
    }
  });
  const original = ctx.fake.chrome.scripting.executeScript;
  ctx.fake.chrome.scripting.executeScript = async (injection) => {
    if (Array.isArray(injection.files)) injected += 1;
    return original(injection);
  };

  await ctx.scan();
  const fileInjections = ctx.fake.created.injected.filter((entry) => Array.isArray(entry.files));
  assert.equal(fileInjections.length, 1, 'content script を再注入する');
  assert.ok(fileInjections[0].files.indexOf('src/content/content.js') !== -1);
  assert.equal(ctx.core.memory.healthByTab[1], undefined, '回復したら検出異常にしない');
  assert.ok(ctx.core.memory.tabSnapshots[1], '再注入後にスナップショットを取得する');
  assert.equal(typeof ctx.fake.chrome.tabs.reload, 'undefined', 'タブをリロードしない');
});

test('throttles failed reinjections and marks tab-gone after repeated failures (REQ-8.13 / REQ-3.19)', async () => {
  const ctx = setup({
    tabMessage: (tabId, message) => {
      if (message.type === 'ping') return null;
      if (message.type === 'probe-visibility') return { ok: true, visibility: { visible: false, hasFocus: false } };
      return { ok: true };
    }
  });
  await ctx.scan();
  await ctx.scan();
  await ctx.scan();
  const fileInjections = ctx.fake.created.injected.filter((entry) => Array.isArray(entry.files));
  assert.equal(fileInjections.length, 1, '再試行間隔内は再注入しない');
  assert.equal(ctx.core.memory.healthByTab[1].code, 'tab-gone');
});

test('migrates and persists v1 settings on load (default threshold 5s to 0)', async () => {
  const ctx = setup({
    local: {
      settings: {
        version: 1,
        global: { enabled: true, mute: { all: false, until: null } },
        types: {
          reply: { minDurationMs: 5000, volume: 0.5 },
          background: { minDurationMs: 5000 }
        }
      }
    }
  });
  await ctx.core.init();
  assert.equal(ctx.core.memory.settings.version, 5);
  assert.equal(ctx.core.memory.settings.types.reply.minDurationMs, 0);
  assert.equal(ctx.core.memory.settings.types.reply.volume, 0.5);
  const stored = ctx.fake.storage.local._data().settings;
  assert.equal(stored.version, 5, '移行結果を storage に書き戻す');
  assert.equal(stored.types.reply.minDurationMs, 0);
});

test('includes build identification (version and capabilities) in diagnostics', async () => {
  const ctx = setup({});
  const diagnostics = ctx.core.buildDiagnostics();
  assert.match(diagnostics.version, /^\d+\.\d+\.\d+$/, 'バージョンはマスクせず出す');
  assert.equal(diagnostics.build.settingsSchema, 5);
  assert.ok(diagnostics.build.capabilities.indexOf('reinject-content-script') !== -1);
  assert.ok(diagnostics.build.capabilities.indexOf('threshold-default-zero') !== -1);
  assert.ok(diagnostics.build.capabilities.indexOf('list-continuation') !== -1);
  assert.ok(diagnostics.reinject, 'includes reinjection state (build identifier)');
});

test('drops stale runs and failure codes on restart', async () => {
  const clockNow = 10_000_000;
  const journal = {
    version: 1,
    seen: {},
    attribution: {},
    sessions: {
      stale: {
        conversationId: 'stale',
        baseline: { messageIds: [], mediaSigs: [], at: 1 },
        armed: true,
        run: { startedAt: clockNow - 60 * 60 * 1000, kinds: ['reply'], parkedMs: 0, parkedAt: null, stopSeqAtStart: 0 },
        pendingApprovals: [],
        unread: false,
        failure: { code: 'stalled', at: clockNow - 2 * 60 * 60 * 1000, eventId: null },
        undetermined: null,
        lastEventAt: clockNow - 2 * 60 * 60 * 1000
      }
    }
  };
  const fake = createFakeChrome({
    tabs: [],
    local: { sessionJournal: journal }
  });
  const sandbox = createSandbox({ files: BG_FILES, chrome: fake.chrome, lang: 'ja' });
  const core = sandbox.Muse.core.createRuntime({
    chrome: fake.chrome,
    config: sandbox.Muse.config,
    now: () => clockNow,
    lang: 'ja',
    audio: { async play() { return { ok: true, reason: 'ok', at: 0, soundId: 'x', kind: 'y' }; } }
  });
  await core.init();
  const session = core.memory.journal.sessions.stale;
  assert.equal(session.run, null, 'busy 上限を超えた古い実行は捨てる');
  assert.equal(session.failure, null, '1 時間より前の失敗は捨てる');
});

test('keeps health ok when messages are readable without a log element (P-9)', async () => {
  const ctx = setup({});
  await ctx.core.init();
  await ctx.sendSnapshot(snapshot({
    hasLog: false,
    anchorCount: 0,
    selectorCounts: { primaryAnchor: 0, logRole: 0, messageItems: 5, stopButtons: 0, approvalCards: 0, threadRows: 20, statusPills: 1 },
    messages: { count: 5, ids: ['m0'], lastAssistantId: 'm0', lastAssistantLength: 3, lastAssistantHash: 'h', lastRole: 'assistant', textStableMs: 5000 }
  }));
  ctx.clock.value += 61 * 1000;
  await ctx.sendSnapshot(snapshot({
    at: ctx.clock.value,
    hasLog: false,
    anchorCount: 0,
    selectorCounts: { primaryAnchor: 0, logRole: 0, messageItems: 5, stopButtons: 0, approvalCards: 0, threadRows: 20, statusPills: 1 },
    messages: { count: 5, ids: ['m0'], lastAssistantId: 'm0', lastAssistantLength: 3, lastAssistantHash: 'h', lastRole: 'assistant', textStableMs: 5000 }
  }));
  assert.equal(ctx.core.memory.healthByTab[1], undefined, 'メッセージが取れていれば selector-missing にしない');
});

test('detects approvals through the React Query bridge when the provider is unavailable (REQ-3.2 / P-5)', async () => {
  const bridgeWith = (pending) => ({ ok: true, pending, queryCount: 69 });
  const ctx = setup({
    config: { notification: { aggregateWindowMs: 0 } },
    scriptResults: [
      { ok: false, code: 'anchor-count', detail: 'anchor-count:0' },
      bridgeWith([{ id: 'ap-b', type: 'network', sessionId: null }]),
      bridgeWith([]),
      bridgeWith([])
    ]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.core.memory.rpcState[1].route, 'bridge');
  assert.equal(ctx.core.memory.rpcState[1].ok, true);
  assert.equal(ctx.notificationCreates.length, 1);
  assert.equal(ctx.notificationCreates[0].id, 'muse:1:approval:ap-b');
  assert.equal(ctx.core.memory.journal.sessions.__approvals__.pendingApprovals.length, 1);

  await ctx.scan();
  assert.equal(ctx.core.memory.rpcState[1].route, 'bridge');
  assert.equal(Object.keys(ctx.fake.created.notifications).length, 0, '解消で通知も消える');
  const injectionsAfterFirst = ctx.fake.created.injected.length;
  await ctx.scan();
  assert.equal(ctx.fake.created.injected.length, injectionsAfterFirst + 1);
});

test('scan silently expires stale runs for conversations no tab is displaying', async () => {
  const start = 1_000_000;
  const staleRun = {
    conversationId: 'ghost',
    baseline: { messageIds: [], mediaSigs: [], at: 1 },
    armed: true,
    run: { startedAt: start, kinds: ['reply'], parkedMs: 0, parkedAt: null, stopSeqAtStart: 0 },
    pendingApprovals: [],
    unread: false,
    failure: null,
    undetermined: { reason: 'multiple-media', at: start + 1000 },
    lastEventAt: start
  };
  const ctx = setup({
    tabs: [],
    local: {
      sessionJournal: { version: 1, seen: {}, attribution: {}, sessions: { ghost: staleRun } }
    }
  });
  await ctx.core.init();
  assert.notEqual(ctx.core.memory.journal.sessions.ghost.run, null, 'run is kept at load time');

  ctx.clock.value = start + 31 * 60 * 1000;
  await ctx.core.applyEvent('fresh', { type: 'run-start', at: ctx.clock.value, kind: 'reply', conversationId: 'fresh' });
  await ctx.scan();

  const ghost = ctx.core.memory.journal.sessions.ghost;
  const fresh = ctx.core.memory.journal.sessions.fresh;
  assert.equal(ghost.run, null, 'stale run is expired by scan');
  assert.equal(ghost.armed, false);
  assert.equal(ghost.undetermined, null);
  assert.equal(ghost.failure, null, 'expiry is silent (no stalled failure)');
  assert.notEqual(fresh.run, null, 'a run within the limit is kept');
  assert.equal(ctx.notificationCreates.length, 0);
  assert.equal(ctx.audioCalls.length, 0);
  assert.equal(ctx.core.memory.suppressLog.length, 0);
});

test('notification icons use an absolute extension URL', async () => {
  const ctx = setup({
    config: { notification: { aggregateWindowMs: 0 } },
    scriptResults: [INIT_OK, approvals([{ id: 'ap-icon' }]), TASKS_MISSING]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  const created = ctx.notificationCreates[0];
  assert.ok(created);
  assert.ok(created.options.iconUrl.indexOf('chrome-extension://test/') === 0, created.options.iconUrl);
  assert.ok(created.options.iconUrl.indexOf('icons/icon-approval-128.png') !== -1);
});

test('a failed notification creation is consumed and recorded, not shown as sent', async () => {
  const ctx = setup({
    config: { notification: { aggregateWindowMs: 0 } },
    scriptResults: [INIT_OK, approvals([{ id: 'ap-fail' }]), TASKS_MISSING],
    notificationError: 'Unable to download all specified images.'
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.notificationCreates.length, 1, 'creation was attempted');
  assert.equal(Object.keys(ctx.fake.created.notifications).length, 0, 'nothing was actually shown');
  assert.equal(Object.keys(ctx.core.memory.notificationMap).length, 0, 'failed notification is not recorded as shown');
  assert.equal(ctx.core.memory.notificationErrors.length, 1);
  assert.equal(ctx.core.memory.notificationErrors[0].reason, 'create-failed');
  const diagnostics = ctx.core.buildDiagnostics();
  assert.equal(diagnostics.notificationErrors.length, 1);
});

function autoSettings(enabled, scope) {
  const sandbox = createSandbox({});
  const settings = sandbox.Muse.settings.defaults();
  settings.global.autoApprove = { enabled: enabled === true, scope: scope === 'all' ? 'all' : 'network' };
  return settings;
}

test('auto-approve does not even list approvals while disabled', async () => {
  const ctx = setup({ local: { settings: autoSettings(false) } });
  const result = await ctx.core.runAutoApprove(1, { reason: 'push' });
  assert.deepEqual(plain(result), { ok: true, status: 'disabled' });
  assert.equal(ctx.fake.created.injected.length, 0);
  assert.equal(ctx.core.memory.autoApproveState.lastRun, null);
});

test('auto-approve lists eligible approvals, decides them, and records the result', async () => {
  const ctx = setup({
    local: { settings: autoSettings(true, 'network') },
    scriptResults: [
      { ok: true, pending: [
        { id: 'a', type: 'network', eligible: true },
        { id: 'b', type: 'connector', eligible: false }
      ] },
      { ok: true, status: 'approved', decision: 'allow_once' }
    ]
  });
  const result = await ctx.core.runAutoApprove(1, { reason: 'push' });
  assert.equal(result.ok, true);
  assert.equal(result.approved, 1);
  assert.deepEqual(Array.from(result.approvedIds), ['a']);
  const payloads = ctx.fake.created.injected.map((entry) => entry.args[0]);
  assert.equal(payloads.length, 2);
  assert.equal(payloads[0].op, 'approvals');
  assert.equal(payloads[0].scope, 'network');
  assert.equal(payloads[1].op, 'decide-approval');
  assert.equal(payloads[1].approvalId, 'a');
  assert.equal(payloads[1].scope, 'network');
  assert.equal(payloads[1].authorizedUntil, ctx.clock.value + 5000);
  assert.equal(ctx.core.memory.autoApproveState.lastEvent.status, 'approved');
  assert.equal(ctx.core.memory.autoApproveState.lastEvent.code, null);
  assert.equal(ctx.core.memory.autoApproveState.lastEvent.type, 'network');
  assert.equal(ctx.core.memory.autoApproveState.lastEvent.decision, 'allow_once');
  assert.equal(ctx.core.memory.autoApproveState.approvedTotal, 1);
  assert.deepEqual(plain(ctx.core.memory.autoApproveState.lastRun), { at: ctx.clock.value, reason: 'push' });
});

test('auto-approve processes at most 20 approvals per run', async () => {
  const pending = Array.from({ length: 25 }, (_, index) => ({ id: 'id' + index, type: 'network', eligible: true }));
  const results = [{ ok: true, pending }];
  for (let index = 0; index < 20; index += 1) results.push({ ok: true, status: 'approved', decision: 'allow_once' });
  const ctx = setup({ local: { settings: autoSettings(true) }, scriptResults: results });
  const result = await ctx.core.runAutoApprove(1, { reason: 'scan' });
  assert.equal(result.approved, 20);
  assert.equal(ctx.fake.created.injected.length, 21);
});

test('auto-approve cools failed approvals down for 60 seconds and retries later', async () => {
  const ctx = setup({
    local: { settings: autoSettings(true) },
    scriptResults: [
      { ok: true, pending: [{ id: 'a', type: 'network', eligible: true }, { id: 'b', type: 'network', eligible: true }] },
      { ok: false, code: 'approval_not_confirmed' },
      { ok: true, status: 'approved', decision: 'allow_once' },
      { ok: true, pending: [{ id: 'a', type: 'network', eligible: true }, { id: 'b', type: 'network', eligible: true }] },
      { ok: true, status: 'approved', decision: 'allow_once' },
      { ok: true, pending: [{ id: 'a', type: 'network', eligible: true }, { id: 'b', type: 'network', eligible: true }] },
      { ok: true, status: 'approved', decision: 'allow_once' },
      { ok: true, status: 'approved', decision: 'allow_once' }
    ]
  });
  const first = await ctx.core.runAutoApprove(1, { reason: 'push' });
  assert.equal(first.approved, 1);
  assert.equal(ctx.core.memory.autoApproveState.lastEvent.code, null);
  const second = await ctx.core.runAutoApprove(1, { reason: 'push' });
  assert.equal(second.approved, 1, 'the failed approval is skipped during cooldown');
  const decidePayloads = ctx.fake.created.injected
    .map((entry) => entry.args[0])
    .filter((payload) => payload.op === 'decide-approval');
  assert.deepEqual(decidePayloads.map((payload) => payload.approvalId), ['a', 'b', 'b']);

  ctx.clock.value += 60_000;
  const third = await ctx.core.runAutoApprove(1, { reason: 'scan' });
  assert.equal(third.approved, 2);
  const later = ctx.fake.created.injected
    .map((entry) => entry.args[0])
    .filter((payload) => payload.op === 'decide-approval')
    .slice(-2);
  assert.deepEqual(later.map((payload) => payload.approvalId), ['a', 'b']);
});

test('auto-approve re-reads settings before every submission and stops mid-batch', async () => {
  const ctx = setup({
    local: { settings: autoSettings(true) },
    scriptResults: [
      { ok: true, pending: [{ id: 'a', type: 'network', eligible: true }, { id: 'b', type: 'network', eligible: true }] },
      { ok: true, status: 'approved', decision: 'allow_once' }
    ]
  });
  const original = ctx.fake.chrome.scripting.executeScript;
  ctx.fake.chrome.scripting.executeScript = async (injection) => {
    const payload = injection.args && injection.args[0];
    if (payload && payload.op === 'decide-approval' && payload.approvalId === 'a') {
      await ctx.fake.storage.local.set({ settings: autoSettings(false) });
    }
    return original(injection);
  };
  const result = await ctx.core.runAutoApprove(1, { reason: 'push' });
  assert.equal(result.status, 'disabled');
  assert.equal(result.approved, 1);
  const decidePayloads = ctx.fake.created.injected
    .map((entry) => entry.args[0])
    .filter((payload) => payload.op === 'decide-approval');
  assert.deepEqual(decidePayloads.map((payload) => payload.approvalId), ['a']);
});

test('auto-approve stops when the scope changes mid-batch', async () => {
  const ctx = setup({
    local: { settings: autoSettings(true, 'network') },
    scriptResults: [
      { ok: true, pending: [{ id: 'a', type: 'network', eligible: true }, { id: 'b', type: 'network', eligible: true }] },
      { ok: true, status: 'approved', decision: 'allow_once' }
    ]
  });
  const original = ctx.fake.chrome.scripting.executeScript;
  ctx.fake.chrome.scripting.executeScript = async (injection) => {
    const payload = injection.args && injection.args[0];
    if (payload && payload.op === 'decide-approval') {
      await ctx.fake.storage.local.set({ settings: autoSettings(true, 'all') });
    }
    return original(injection);
  };
  const result = await ctx.core.runAutoApprove(1, { reason: 'push' });
  assert.equal(result.status, 'disabled');
  assert.equal(result.approved, 1);
  assert.equal(ctx.fake.created.injected.filter((entry) => entry.args[0].op === 'decide-approval').length, 1);
});

test('auto-approve serializes runs and schedules exactly one follow-up', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const ctx = setup({
    local: { settings: autoSettings(true) },
    scriptResults: [
      { ok: true, pending: [] },
      { ok: true, route: 'rpc', targetKeyHash: 'abc', subscribed: [], connectionState: 'connected' },
      { ok: true, pending: [] },
      { ok: false, code: 'task-request-missing' }
    ]
  });
  const original = ctx.fake.chrome.scripting.executeScript;
  let first = true;
  ctx.fake.chrome.scripting.executeScript = async (injection) => {
    const payload = injection.args && injection.args[0];
    if (first && payload && payload.op === 'approvals') {
      first = false;
      await gate;
    }
    return original(injection);
  };
  const running = ctx.core.runAutoApprove(1, { reason: 'push' });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const busy = await ctx.core.runAutoApprove(1, { reason: 'push' });
  const busyAgain = await ctx.core.runAutoApprove(1, { reason: 'push' });
  assert.deepEqual(plain(busy), { ok: false, code: 'busy' });
  assert.deepEqual(plain(busyAgain), { ok: false, code: 'busy' });
  release();
  const result = await running;
  assert.equal(result.ok, true);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const ops = ctx.fake.created.injected.map((entry) => entry.args[0].op);
  assert.equal(ops.filter((op) => op === 'init').length, 1, 'exactly one follow-up run');
  assert.equal(ops.filter((op) => op === 'approvals').length, 2, 'initial list plus follow-up list');
  assert.equal(ops.filter((op) => op === 'tasks').length, 1, 'follow-up scan runs once');
});

test('a successful auto-approval suppresses approval notifications and clears state', async () => {
  const ctx = setup({
    local: { settings: autoSettings(true) },
    scriptResults: [
      { ok: true, route: 'rpc', targetKeyHash: 'abc', subscribed: ['approvals.snapshot'], connectionState: 'connected' },
      { ok: true, pending: [{ id: 'ap-auto', type: 'network', eligible: true }] },
      { ok: true, status: 'approved', decision: 'allow_once' },
      { ok: false, code: 'task-request-missing' }
    ]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.notificationCreates.length, 0);
  assert.equal(ctx.audioCalls.length, 0);
  assert.equal(ctx.core.memory.journal.sessions.__approvals__.pendingApprovals.length, 0);
  assert.equal(ctx.core.memory.approvalConversation['ap-auto'], undefined);
  assert.equal(ctx.core.memory.autoApproveState.lastEvent.status, 'approved');
  assert.equal(ctx.core.memory.autoApproveState.approvedTotal, 1);
});

test('an ineligible approval still notifies normally', async () => {
  const ctx = setup({
    local: { settings: autoSettings(true) },
    scriptResults: [
      { ok: true, route: 'rpc', targetKeyHash: 'abc', subscribed: [], connectionState: 'connected' },
      { ok: true, pending: [{ id: 'ap-ineligible', type: 'connector', eligible: false }] },
      { ok: false, code: 'task-request-missing' }
    ]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.notificationCreates.length, 1);
  assert.equal(ctx.notificationCreates[0].id, 'muse:1:approval:ap-ineligible');
  assert.equal(ctx.fake.created.injected.filter((entry) => entry.args[0].op === 'decide-approval').length, 0);
});

test('a failed auto-approval notifies once, then a later success clears the notification', async () => {
  const ctx = setup({
    local: { settings: autoSettings(true) },
    scriptResults: [
      { ok: true, route: 'rpc', targetKeyHash: 'abc', subscribed: [], connectionState: 'connected' },
      { ok: true, pending: [{ id: 'ap-retry', type: 'network', eligible: true }] },
      { ok: false, code: 'approval_not_confirmed' },
      { ok: false, code: 'task-request-missing' },
      { ok: true, route: 'rpc', targetKeyHash: 'abc', subscribed: [], connectionState: 'connected' },
      { ok: true, pending: [{ id: 'ap-retry', type: 'network', eligible: true }] },
      { ok: true, status: 'approved', decision: 'allow_once' },
      { ok: false, code: 'task-request-missing' }
    ]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.notificationCreates.length, 1, 'failure notifies normally');
  assert.equal(ctx.core.memory.autoApproveState.lastEvent.status, 'retrying');
  ctx.clock.value += 60_000;
  await ctx.scan();
  assert.equal(Object.keys(ctx.fake.created.notifications).length, 0, 'later success clears the notification');
  assert.equal(ctx.core.memory.journal.sessions.__approvals__.pendingApprovals.length, 0);
});

test('auto-approve probe works while disabled, reports counts, and never decides', async () => {
  const ctx = setup({
    local: { settings: autoSettings(false) },
    scriptResults: [{ ok: true, pending: [
      { id: 'a', type: 'network', eligible: true },
      { id: 'b', type: 'network', eligible: false }
    ] }]
  });
  const result = await ctx.core.probeAutoApprove();
  assert.equal(result.ok, true);
  assert.deepEqual(plain(result.probe), { pending: 2, eligible: 1 });
  assert.equal(result.pending.length, 2);
  assert.equal(ctx.fake.created.injected.filter((entry) => entry.args[0].op === 'decide-approval').length, 0);
  assert.equal(ctx.core.memory.autoApproveState.lastRun, null);
  assert.equal(ctx.core.memory.autoApproveState.lastEvent.status, 'connected');
});

test('auto-approve toggles autoDiscardable only while enabled (D-5)', async () => {
  const ctx = setup({
    tabs: [{ id: 1, url: 'https://muse.ai/c/' + CONV, active: true, windowId: 1, lastAccessed: 100, autoDiscardable: true }],
    local: { settings: autoSettings(true) },
    scriptResults: [
      { ok: false, code: 'anchor-count' },
      { ok: false, code: 'task-request-missing' }
    ]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.fake.tabs[0].autoDiscardable, false);
  await ctx.core.handleMessage({ type: 'popup-set-settings', settings: autoSettings(false) }, {});
  assert.equal(ctx.fake.tabs[0].autoDiscardable, true);
});

test('discarded muse.ai tabs are skipped and never reloaded (D-2)', async () => {
  const ctx = setup({
    tabs: [{ id: 1, url: 'https://muse.ai/c/' + CONV, active: true, windowId: 1, discarded: true }],
    local: { settings: autoSettings(true) }
  });
  await ctx.scan();
  assert.equal(ctx.core.memory.healthByTab[1].code, 'tab-gone');
  assert.equal(ctx.fake.created.injected.length, 0);
  assert.equal(typeof ctx.fake.chrome.tabs.reload, 'undefined');
});

test('a vanished approval is resolved silently instead of notified', async () => {
  const ctx = setup({
    local: { settings: autoSettings(true) },
    scriptResults: [
      { ok: true, route: 'rpc', targetKeyHash: 'abc', subscribed: [], connectionState: 'connected' },
      { ok: true, pending: [{ id: 'ap-gone', type: 'network', eligible: true }] },
      { ok: true, status: 'no_longer_pending' },
      { ok: false, code: 'task-request-missing' }
    ]
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.notificationCreates.length, 0);
  assert.equal(ctx.core.memory.journal.sessions.__approvals__.pendingApprovals.length, 0);
  assert.equal(ctx.core.memory.autoApproveState.approvedTotal, 0);
});

test('auto-approve never writes the enabled setting and persists only run state', async () => {
  const ctx = setup({
    local: { settings: autoSettings(true) },
    scriptResults: [{ ok: true, pending: [] }]
  });
  await ctx.core.runAutoApprove(1, { reason: 'poll' });
  const stored = ctx.fake.storage.local._data();
  assert.equal(stored.settings.global.autoApprove.enabled, true, 'the run does not change the switch');
  assert.ok(stored.autoApproveState);
  assert.deepEqual(Object.keys(stored.autoApproveState).sort(), ['approvedTotal', 'lastEvent', 'lastRun']);
  assert.equal(stored.autoApproveState.lastRun.reason, 'poll');
  assert.equal(stored.autoApproveState.approvedTotal, 0);
});

test('auto-approve restores only the tabs it changed and preserves preventDiscard', async () => {
  const ctx = setup({
    config: { driving: { preventDiscard: true } },
    tabs: [{ id: 1, url: 'https://muse.ai/c/' + CONV, active: true, windowId: 1, lastAccessed: 100, autoDiscardable: true }],
    local: { settings: autoSettings(true) }
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.fake.tabs[0].autoDiscardable, false);
  await ctx.core.handleMessage({ type: 'popup-set-settings', settings: autoSettings(false) }, {});
  assert.equal(ctx.fake.tabs[0].autoDiscardable, false, 'preventDiscard-owned tab stays protected');
});

test('auto-approve never restores a false flag it did not set', async () => {
  const ctx = setup({
    tabs: [{ id: 1, url: 'https://muse.ai/c/' + CONV, active: true, windowId: 1, lastAccessed: 100, autoDiscardable: false }],
    local: { settings: autoSettings(false) }
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.fake.tabs[0].autoDiscardable, false, 'an externally protected tab is left alone');
});

test('a decide timeout is not cooled down and is confirmed by the next list', async () => {
  const ctx = setup({
    local: { settings: autoSettings(true) },
    scriptResults: [
      { ok: true, pending: [{ id: 'a', type: 'network', eligible: true }] },
      { ok: false, code: 'timeout' },
      { ok: true, pending: [{ id: 'a', type: 'network', eligible: true }] },
      { ok: true, status: 'approved', decision: 'allow_once' }
    ]
  });
  const first = await ctx.core.runAutoApprove(1, { reason: 'push' });
  assert.equal(first.ok, true);
  assert.equal(first.unconfirmed, true);
  assert.equal(first.pending, undefined);
  assert.equal(ctx.core.memory.autoRetry.size, 0, 'a timeout does not start the cooldown');
  const second = await ctx.core.runAutoApprove(1, { reason: 'push' });
  assert.equal(second.approved, 1);
  const decides = ctx.fake.created.injected
    .map((entry) => entry.args[0])
    .filter((payload) => payload.op === 'decide-approval')
    .map((payload) => payload.approvalId);
  assert.deepEqual(decides, ['a', 'a'], 'the timed-out approval is retried on the next run');
});

test('auto-approve list failures record the mapped code', async () => {
  const empty = setup({ local: { settings: autoSettings(true) } });
  const noResult = await empty.core.runAutoApprove(1, { reason: 'push' });
  assert.equal(noResult.code, 'no_result');
  assert.equal(empty.core.memory.autoApproveState.lastEvent.status, 'waiting');
  assert.equal(empty.core.memory.autoApproveState.lastEvent.code, 'no_result');

  const injected = setup({
    local: { settings: autoSettings(true) },
    scriptResults: [{ ok: false, code: 'injection-failed' }]
  });
  const failed = await injected.core.runAutoApprove(1, { reason: 'push' });
  assert.equal(failed.code, 'interrupted');
  assert.equal(injected.core.memory.autoApproveState.lastEvent.code, 'interrupted');

  const wrong = setup({
    tabs: [{ id: 1, url: 'https://example.com/', active: true, windowId: 1 }],
    local: { settings: autoSettings(true) }
  });
  const wrongResult = await wrong.core.runAutoApprove(1, { reason: 'push' });
  assert.equal(wrongResult.code, 'wrong_origin');
  assert.equal(wrong.core.memory.autoApproveState.lastEvent.code, 'wrong_origin');
  assert.equal(wrong.fake.created.injected.length, 0);
});

test('auto-approve probe reports no_muse_tab and tries the next tab after a failure', async () => {
  const none = setup({ tabs: [], local: { settings: autoSettings(false) } });
  assert.deepEqual(plain(await none.core.probeAutoApprove()), { ok: false, code: 'no_muse_tab' });
  assert.equal(none.fake.created.injected.length, 0);

  const ctx = setup({
    tabs: [
      { id: 1, url: 'https://muse.ai/a', active: true, windowId: 1 },
      { id: 2, url: 'https://muse.ai/b', active: false, windowId: 1 }
    ],
    local: { settings: autoSettings(false) },
    scriptResults: [
      { ok: false, code: 'rpc_unavailable_or_ambiguous' },
      { ok: true, pending: [{ id: 'a', type: 'network', eligible: true }] }
    ]
  });
  const result = await ctx.core.probeAutoApprove();
  assert.equal(result.ok, true);
  assert.deepEqual(plain(result.probe), { pending: 1, eligible: 1 });
  assert.deepEqual(ctx.fake.created.injected.map((entry) => entry.target.tabId), [1, 2]);
});

test('auto-approve discard tracking survives a service-worker restart', async () => {
  const ctx = setup({
    tabs: [{ id: 1, url: 'https://muse.ai/c/' + CONV, active: true, windowId: 1, lastAccessed: 100, autoDiscardable: true }],
    local: { settings: autoSettings(true) }
  });
  ctx.tabSnapshots[1] = snapshot({});
  await ctx.scan();
  assert.equal(ctx.fake.tabs[0].autoDiscardable, false);
  assert.equal(ctx.fake.storage.session._data().autoApproveDiscardableTabs.join(','), '1');

  // Simulate a worker restart with the switch now off.
  await ctx.fake.storage.local.set({ settings: autoSettings(false) });
  const sandbox = createSandbox({ files: BG_FILES, chrome: ctx.fake.chrome, lang: 'ja' });
  const runtime2 = sandbox.Muse.core.createRuntime({
    chrome: ctx.fake.chrome,
    config: ctx.config,
    now: () => ctx.clock.value,
    lang: 'ja',
    audio: { async play(job) { return { ok: true, reason: 'ok', at: 0, soundId: job.soundId, kind: job.kind }; } }
  });
  await runtime2.init();
  assert.equal(runtime2.memory.autoDiscardableTabs.has(1), true);
  await runtime2.scan('restart');
  assert.equal(ctx.fake.tabs[0].autoDiscardable, true);
});

test('auto-approve stops at its run deadline and defers the rest', async () => {
  const ctx = setup({
    local: { settings: autoSettings(true) },
    scriptResults: [
      { ok: true, pending: [
        { id: 'a', type: 'network', eligible: true },
        { id: 'b', type: 'network', eligible: true },
        { id: 'c', type: 'network', eligible: true }
      ] },
      { ok: true, status: 'approved', decision: 'allow_once' },
      { ok: true, pending: [
        { id: 'b', type: 'network', eligible: true },
        { id: 'c', type: 'network', eligible: true }
      ] },
      { ok: true, status: 'approved', decision: 'allow_once' }
    ]
  });
  const original = ctx.fake.chrome.scripting.executeScript;
  ctx.fake.chrome.scripting.executeScript = async (injection) => {
    const payload = injection.args && injection.args[0];
    const result = await original(injection);
    if (payload && payload.op === 'decide-approval') ctx.clock.value += 61000;
    return result;
  };

  const first = await ctx.core.runAutoApprove(1, { reason: 'push' });
  assert.equal(first.approved, 1);
  assert.equal(first.deferred, 2);
  assert.equal(ctx.core.memory.autoApproveState.lastEvent.code, 'run_deadline');
  assert.equal(ctx.core.memory.autoRetry.size, 0, 'deferred approvals are not cooled down');
  assert.deepEqual(
    ctx.fake.created.injected
      .map((entry) => entry.args[0])
      .filter((payload) => payload.op === 'decide-approval')
      .map((payload) => payload.approvalId),
    ['a']
  );

  const second = await ctx.core.runAutoApprove(1, { reason: 'push' });
  assert.equal(second.approved, 1);
  assert.equal(second.deferred, 1);
  assert.deepEqual(
    ctx.fake.created.injected
      .map((entry) => entry.args[0])
      .filter((payload) => payload.op === 'decide-approval')
      .map((payload) => payload.approvalId),
    ['a', 'b']
  );
});

test('share pages are excluded from tab monitoring and probing', async () => {
  const ctx = setup({
    tabs: [
      { id: 1, url: 'https://muse.ai/s', active: false, windowId: 1 },
      { id: 2, url: 'https://muse.ai/s/shared-video/abc', active: false, windowId: 1 },
      { id: 3, url: 'https://muse.ai/s?x=1', active: false, windowId: 1 },
      { id: 4, url: 'https://muse.ai/s#frag', active: false, windowId: 1 },
      { id: 5, url: 'https://muse.ai/c/' + CONV, active: true, windowId: 1 }
    ],
    local: { settings: autoSettings(false) }
  });
  ctx.tabSnapshots[5] = snapshot({});
  const state = await ctx.core.getPopupState();
  assert.deepEqual(state.tabs.map((tab) => tab.tabId), [5]);
  assert.equal(state.healthSummary.some((entry) => [1, 2, 3, 4].includes(entry.tabId)), false);

  for (const tabId of [1, 2, 3, 4]) {
    ctx.core.memory.healthByTab[tabId] = { code: 'selector-missing', since: 1 };
    ctx.core.memory.rpcState[tabId] = { ok: false, route: 'dom', code: 'anchor-count' };
  }
  await ctx.scan('test');
  for (const tabId of [1, 2, 3, 4]) {
    assert.equal(ctx.core.memory.healthByTab[tabId], undefined, `health remains for ${tabId}`);
    assert.equal(ctx.core.memory.rpcState[tabId], undefined, `rpc state remains for ${tabId}`);
  }

  const onlyShare = setup({
    tabs: [{ id: 5, url: 'https://muse.ai/s/shared-video/abc', active: true, windowId: 1 }],
    local: { settings: autoSettings(false) }
  });
  assert.deepEqual(plain(await onlyShare.core.probeAutoApprove()), { ok: false, code: 'no_muse_tab' });
});

test('scan expires stale runs even when one tab snapshot throws', async () => {
  const bad = snapshot({});
  Object.defineProperty(bad, 'messages', {
    get() { throw new Error('snapshot failure'); }
  });
  const ctx = setup({
    tabs: [{ id: 1, url: 'https://muse.ai/c/' + CONV, active: true, windowId: 1 }],
    local: { settings: autoSettings(false) },
    tabMessage: (tabId, message) => {
      if (message.type === 'ping') return { ok: true, snapshot: bad };
      return { ok: true };
    }
  });
  await ctx.core.init();
  await ctx.core.applyEvent('ghost', {
    type: 'run-start', at: 0, kind: 'reply', conversationId: 'ghost'
  });
  ctx.clock.value = 31 * 60 * 1000;

  await ctx.scan('test');
  const ghost = ctx.core.memory.journal.sessions.ghost;
  assert.equal(ghost.run, null, 'stale run is expired before tab snapshots are handled');
  assert.equal(ctx.core.memory.snapshotErrors.length, 1);
  assert.equal(ctx.core.memory.snapshotErrors[0].tabId, 1);
});

test('a stalled run is notified once when busy-tick repeats after inheritance', async () => {
  const ctx = setup({ config: { notification: { aggregateWindowMs: 0 } } });
  await ctx.core.init();
  await ctx.sendSnapshot(snapshot({ at: 1_000_000, stopActive: 1, runArmed: true, runStartedAt: 1_000_000 }));

  ctx.clock.value = 1_000_000 + 31 * 60 * 1000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 1, runArmed: true, runStartedAt: 1_000_000 }));
  ctx.clock.value += 30_000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 1, runArmed: true, runStartedAt: 1_000_000 }));

  const failures = ctx.notificationCreates.filter((entry) => entry.id.indexOf(':failure:') !== -1);
  assert.equal(failures.length, 1);
  assert.equal(ctx.audioCalls.length, 1);
});

test('a new run after a stalled run starts at its own time and completes', async () => {
  const ctx = setup({ config: { notification: { aggregateWindowMs: 0 } } });
  await ctx.core.init();
  await ctx.sendSnapshot(snapshot({ at: 1_000_000, stopActive: 1, runArmed: true, runStartedAt: 1_000_000 }));

  ctx.clock.value = 1_000_000 + 31 * 60 * 1000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 1, runArmed: true, runStartedAt: 1_000_000 }));
  assert.equal(ctx.notificationCreates.filter((entry) => entry.id.indexOf(':failure:') !== -1).length, 1);

  const nextStart = ctx.clock.value + 30_000;
  ctx.clock.value = nextStart;
  await ctx.sendSnapshot(snapshot({ at: nextStart, stopActive: 1, runArmed: true, runStartedAt: nextStart }));
  let session = ctx.core.memory.journal.sessions[CONV];
  assert.equal(session.run.startedAt, nextStart, 'new run keeps its own start');
  assert.notEqual(session.run, null, 'new run is not immediately stalled');

  ctx.clock.value = nextStart + 1_000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 1, runArmed: true, runStartedAt: nextStart }));
  assert.notEqual(ctx.core.memory.journal.sessions[CONV].run, null, 'new run remains running');

  ctx.clock.value = nextStart + 10_000;
  await ctx.sendSnapshot(snapshot({ at: ctx.clock.value, stopActive: 0, runArmed: true, runStartedAt: nextStart }));
  session = ctx.core.memory.journal.sessions[CONV];
  assert.equal(session.run, null);
  assert.equal(ctx.notificationCreates.filter((entry) => entry.id.indexOf(':reply:') !== -1).length, 1);
  assert.equal(ctx.notificationCreates.filter((entry) => entry.id.indexOf(':failure:') !== -1).length, 1);
});

test('records a snapshot processing failure without stopping the message path', async () => {
  const bad = snapshot({ at: 1_000_000 });
  Object.defineProperty(bad, 'messages', {
    get() { throw new Error('snapshot failure'); }
  });
  const ctx = setup({
    tabs: [{ id: 1, url: 'https://muse.ai/c/' + CONV, active: true, windowId: 1 }],
    local: { settings: autoSettings(false) }
  });
  await ctx.core.init();
  await ctx.sendSnapshot(bad);
  assert.equal(ctx.core.memory.snapshotErrors.length, 1);
  assert.equal(ctx.core.memory.snapshotErrors[0].tabId, 1);
  assert.equal(ctx.core.memory.snapshotErrors[0].length, 'snapshot failure'.length);
});

test('a late tabs.sendMessage callback after timeout still reads runtime.lastError', async () => {
  const ctx = setup({
    config: { driving: { pingTimeoutMs: 15, reinjectAfterFailures: 5 } }
  });
  const original = ctx.fake.chrome.tabs.sendMessage;
  let pingCallback = null;
  ctx.fake.chrome.tabs.sendMessage = (tabId, message, callback) => {
    if (message && message.type === 'ping') {
      pingCallback = callback;
      return undefined;
    }
    return original(tabId, message, callback);
  };
  let reads = 0;
  let lastErrorValue = null;
  Object.defineProperty(ctx.fake.chrome.runtime, 'lastError', {
    configurable: true,
    get() { reads += 1; return lastErrorValue; }
  });
  const startedAt = Date.now();
  await ctx.scan();
  assert.ok(Date.now() - startedAt >= 10, 'the ping timeout elapsed');
  assert.equal(typeof pingCallback, 'function');
  const before = reads;
  lastErrorValue = { message: 'Could not establish connection. Receiving end does not exist.' };
  pingCallback(undefined);
  assert.equal(reads, before + 1, 'the tabSend callback reads lastError even after timeout');
});

/* Fix tests: orphan generation reinjection and diagnostics */

test('diagnostics expose per-tab health, ping, reinjection, generation, auto-disable, composer, and last scan without body text', async () => {
  const ctx = setup({});
  ctx.tabSnapshots[1] = snapshot({
    contentGeneration: 4,
    composerDetected: true,
    listContinuationAutoDisabled: true,
    messages: {
      count: 2,
      ids: ['m0', 'm1'],
      lastAssistantId: 'm1',
      lastAssistantLength: 10,
      lastAssistantHash: 'h1',
      lastRole: 'assistant',
      textStableMs: 3000
    }
  });
  await ctx.scan();
  const diagnostics = ctx.core.buildDiagnostics();
  assert.equal(typeof diagnostics.lastScanAt, 'number');
  assert.ok(Array.isArray(diagnostics.tabs));
  const entry = diagnostics.tabs.find((item) => item.tabId === 1);
  assert.ok(entry, 'tab entry exists');
  assert.equal(entry.healthCode, 'ok');
  assert.equal(entry.lastPing.ok, true);
  assert.equal(entry.lastPing.code, 'ok');
  assert.equal(entry.reinjectCount, 0);
  assert.equal(entry.contentGeneration, 4);
  assert.equal(entry.orphanDetected, false);
  assert.equal(entry.composerDetected, true);
  assert.equal(entry.listContinuationAutoDisabled, true);
  assert.equal(typeof diagnostics.generatedAt, 'string');
  assert.ok(Date.parse(diagnostics.generatedAt) >= 0);
  assert.equal(typeof entry.snapshotAt, 'number');
  assert.equal(JSON.stringify(diagnostics).includes('m0'), false);
  assert.equal(JSON.stringify(diagnostics).includes(CONV), false);
});

test('detects a stale generation response and reinjects the content script', async () => {
  let pingCount = 0;
  const ctx = setup({
    config: { driving: { reinjectSettleMs: 0 } },
    tabMessage: (tabId, message) => {
      if (message.type === 'ping') {
        pingCount += 1;
        // First scan: generation 2. Second scan: stale generation 1.
        // After reinjection: fresh generation 3.
        if (pingCount === 1) return { ok: true, snapshot: snapshot({ contentGeneration: 2 }), generation: 2 };
        if (pingCount === 2) return { ok: true, snapshot: snapshot({ contentGeneration: 1 }), generation: 1 };
        return { ok: true, snapshot: snapshot({ contentGeneration: 3 }), generation: 3 };
      }
      if (message.type === 'probe-visibility') return { ok: true, visibility: { visible: false, hasFocus: false } };
      return { ok: true };
    }
  });
  await ctx.scan();
  assert.equal(ctx.core.memory.tabContentGeneration[1], 2);
  await ctx.scan();
  const injections = ctx.fake.created.injected.filter((entry) => Array.isArray(entry.files));
  assert.equal(injections.length, 1, 'stale generation triggers reinjection');
  assert.equal(ctx.core.memory.tabOrphan[1], undefined, 'healthy retry generation clears the orphan marker');
  assert.equal(ctx.core.memory.tabContentGeneration[1], 3);
  assert.equal(ctx.fake.tabs[0].discarded, undefined);
});

test('discarded tabs stay stopped and surface the discarded detail without reload', async () => {
  const ctx = setup({
    tabs: [{ id: 1, url: 'https://muse.ai/c/' + CONV, active: true, windowId: 1, discarded: true }]
  });
  await ctx.scan();
  const state = await ctx.core.getPopupState();
  assert.equal(state.tabs[0].discarded, true);
  assert.equal(state.tabs[0].healthDetail, 'discarded');
  const diagnostics = ctx.core.buildDiagnostics();
  const entry = diagnostics.tabs.find((item) => item.tabId === 1);
  assert.equal(entry.discarded, true);
  assert.equal(entry.lastPing.code, 'tab-discarded');
  assert.equal(typeof ctx.fake.chrome.tabs.reload, 'undefined');
});

/* Fix tests: orphan retries, recovery, concurrency, diagnostics persistence, ping reasons */

test('unresolved orphan with missing generation retries after throttle and clears on recovery', async () => {
  let pingCount = 0;
  const ctx = setup({
    config: { driving: { reinjectSettleMs: 0, reinjectRetryMs: 10, reinjectAfterFailures: 1 } },
    tabMessage: (tabId, message) => {
      if (message.type === 'ping') {
        pingCount += 1;
        if (pingCount === 1) return null;
        if (pingCount === 2) return { ok: true, snapshot: snapshot({ contentGeneration: null }) };
        if (pingCount === 3) return { ok: true, snapshot: snapshot({ contentGeneration: null }) };
        return { ok: true, snapshot: snapshot({ contentGeneration: 2 }) };
      }
      if (message.type === 'probe-visibility') return { ok: true, visibility: { visible: false, hasFocus: false } };
      return { ok: true };
    }
  });
  await ctx.scan();
  assert.equal(ctx.core.memory.reinjectCount[1], 1);
  assert.equal(ctx.core.memory.tabOrphan[1].reason, 'missing-generation');
  assert.equal(ctx.core.memory.tabSnapshots[1], undefined, 'stale snapshot is not processed while orphan remains');
  assert.equal(ctx.core.memory.tabLastPing[1].code, 'ok');
  assert.equal(ctx.core.memory.healthByTab[1].code, 'orphan-detected');

  ctx.clock.value += 100;
  await ctx.scan();
  assert.equal(ctx.core.memory.reinjectCount[1], 2, 'unresolved orphan is retried on a later scan after throttle');
  assert.equal(ctx.core.memory.tabOrphan[1], undefined, 'recovery clears the orphan marker');
  assert.equal(ctx.core.memory.tabContentGeneration[1], 2);
  assert.ok(ctx.core.memory.tabSnapshots[1], 'recovered snapshot is processed normally');
  assert.equal(ctx.core.memory.healthByTab[1], undefined, 'recovery clears the orphan health code');
});

test('orphan retry with an older generation does not lower the known generation', async () => {
  let pingCount = 0;
  const ctx = setup({
    config: { driving: { reinjectSettleMs: 0, reinjectRetryMs: 10 } },
    tabMessage: (tabId, message) => {
      if (message.type === 'ping') {
        pingCount += 1;
        if (pingCount === 1) return { ok: true, snapshot: snapshot({ contentGeneration: 5 }) };
        if (pingCount === 2) return { ok: true, snapshot: snapshot({ contentGeneration: 3 }) };
        return { ok: true, snapshot: snapshot({ contentGeneration: 1 }) };
      }
      if (message.type === 'probe-visibility') return { ok: true, visibility: { visible: false, hasFocus: false } };
      return { ok: true };
    }
  });
  await ctx.scan();
  assert.equal(ctx.core.memory.tabContentGeneration[1], 5);
  await ctx.scan();
  assert.equal(ctx.core.memory.tabContentGeneration[1], 5, 'known generation is never downgraded');
  assert.ok(ctx.core.memory.tabOrphan[1], 'stale retry keeps the orphan marker');
  assert.equal(ctx.core.memory.tabSnapshots[1].contentGeneration, 5, 'stale snapshot is not accepted as current');
});

test('diagnostics orphan detection and reinjection timestamps survive a service worker restart', async () => {
  let pingCount = 0;
  const first = setup({
    session: {},
    config: { driving: { reinjectSettleMs: 0, reinjectRetryMs: 60000 } },
    tabMessage: (tabId, message) => {
      if (message.type === 'ping') {
        pingCount += 1;
        if (pingCount === 1) {
          return { ok: true, snapshot: snapshot({ contentGeneration: 4, composerDetected: true, listContinuationAutoDisabled: true }) };
        }
        if (pingCount === 2) return { ok: true, snapshot: snapshot({ contentGeneration: 2 }) };
        return { ok: true, snapshot: snapshot({ contentGeneration: 1 }) };
      }
      if (message.type === 'probe-visibility') return { ok: true, visibility: { visible: false, hasFocus: false } };
      return { ok: true };
    }
  });
  await first.scan();
  first.clock.value += 1000;
  await first.scan();
  const before = first.core.buildDiagnostics();
  const entryBefore = before.tabs.find((item) => item.tabId === 1);
  assert.equal(entryBefore.orphanDetected, true);
  assert.ok(entryBefore.lastReinjectAt > 0);
  assert.equal(entryBefore.reinjectCount, 1);
  assert.ok(entryBefore.snapshotAt > 0);
  assert.equal(entryBefore.composerDetected, true);
  assert.equal(entryBefore.listContinuationAutoDisabled, true);

  const persisted = first.fake.storage.session._data();
  const second = setup({
    session: persisted,
    config: { driving: { reinjectSettleMs: 0 } }
  });
  await second.core.init();
  const after = second.core.buildDiagnostics();
  const entryAfter = after.tabs.find((item) => item.tabId === 1);
  assert.ok(entryAfter, 'diagnostics entry survives restart');
  assert.equal(after.lastScanAt, before.lastScanAt);
  assert.equal(entryAfter.reinjectCount, 1);
  assert.equal(entryAfter.lastReinjectAt, entryBefore.lastReinjectAt);
  assert.equal(entryAfter.orphanDetected, true);
  assert.equal(entryAfter.orphanReason, entryBefore.orphanReason);
  assert.equal(entryAfter.contentGeneration, 4, 'known generation is persisted');
  assert.equal(entryAfter.snapshotAt, entryBefore.snapshotAt);
  assert.equal(entryAfter.composerDetected, true);
  assert.equal(entryAfter.listContinuationAutoDisabled, true);
});

test('diagnostics mark snapshot-derived fields unknown when no snapshot exists after restart', async () => {
  const first = setup({
    session: {},
    config: { driving: { reinjectAfterFailures: 9 } }
  });
  first.fake.chrome.tabs.sendMessage = (tabId, message, callback) => {
    if (message && message.type === 'ping') {
      callback(undefined);
      return;
    }
    callback({ ok: true });
  };
  await first.scan();
  const persisted = first.fake.storage.session._data();
  const second = setup({
    session: persisted,
    config: { driving: { reinjectAfterFailures: 9 } }
  });
  await second.core.init();
  const diagnostics = second.core.buildDiagnostics();
  const entry = diagnostics.tabs.find((item) => item.tabId === 1);
  assert.ok(entry);
  assert.equal(entry.lastPing.code, 'empty-response');
  assert.equal(entry.listContinuationAutoDisabled, null, 'no snapshot means unknown, not false');
  assert.equal(entry.composerDetected, null);
  assert.equal(entry.snapshotAt, null);
});

test('scan cleanup removes diagnostics for non-live tabs and loading resets reinjection state', async () => {
  const ctx = setup({
    tabs: [
      { id: 1, url: 'https://muse.ai/c/' + CONV, active: true, windowId: 1 },
      { id: 2, url: 'https://muse.ai/c/conv-other-222', active: false, windowId: 1 }
    ],
    local: { settings: (() => {
      const sandbox = createSandbox({});
      return sandbox.Muse.settings.defaults();
    })() }
  });
  ctx.tabSnapshots[1] = snapshot({});
  ctx.core.memory.reinjectAt[2] = 500;
  ctx.core.memory.reinjectCount[2] = 2;
  ctx.core.memory.tabLastPing[2] = { at: 500, ok: false, code: 'no-receiver' };
  ctx.core.memory.tabContentGeneration[2] = 3;
  ctx.core.memory.tabOrphan[2] = { at: 500, reason: 'stale-generation', generation: 2 };
  ctx.core.memory.tabDiscarded[2] = true;
  ctx.core.memory.tabSnapshotMeta[2] = { at: 500, composerDetected: true, listContinuationAutoDisabled: false };
  const removedIndex = ctx.fake.tabs.findIndex((tab) => tab.id === 2);
  ctx.fake.tabs.splice(removedIndex, 1);
  await ctx.scan();
  assert.equal(ctx.core.memory.tabLastPing[2], undefined);
  assert.equal(ctx.core.memory.tabContentGeneration[2], undefined);
  assert.equal(ctx.core.memory.tabOrphan[2], undefined);
  assert.equal(ctx.core.memory.tabDiscarded[2], undefined);
  assert.equal(ctx.core.memory.tabSnapshotMeta[2], undefined);
  assert.equal(ctx.core.memory.reinjectAt[2], undefined);
  assert.equal(ctx.core.memory.reinjectCount[2], undefined);

  ctx.core.memory.reinjectAt[1] = 700;
  ctx.core.memory.reinjectCount[1] = 4;
  await ctx.core.handleTabUpdated(1, { status: 'loading' });
  assert.equal(ctx.core.memory.reinjectAt[1], undefined);
  assert.equal(ctx.core.memory.reinjectCount[1], undefined);
});

test('concurrent scans do not inject twice into the same tab', async () => {
  let injected = false;
  const ctx = setup({
    config: { driving: { reinjectSettleMs: 0, pingTimeoutMs: 50 } },
    tabMessage: (tabId, message) => {
      if (message.type === 'ping') {
        return injected ? { ok: true, snapshot: snapshot({ contentGeneration: 2 }) } : null;
      }
      if (message.type === 'probe-visibility') return { ok: true, visibility: { visible: false, hasFocus: false } };
      return { ok: true };
    }
  });
  const original = ctx.fake.chrome.scripting.executeScript;
  ctx.fake.chrome.scripting.executeScript = async (injection) => {
    if (Array.isArray(injection.files) && !injected) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      injected = true;
    }
    return original(injection);
  };
  await Promise.all([ctx.scan(), ctx.scan()]);
  const injections = ctx.fake.created.injected.filter((entry) => Array.isArray(entry.files));
  assert.equal(injections.length, 1, 'parallel scans share one reinjection');
});

test('notification clear and alarm get callbacks read runtime.lastError', async () => {
  const ctx = setup({});
  let reads = 0;
  let lastErrorValue = { message: 'test error' };
  Object.defineProperty(ctx.fake.chrome.runtime, 'lastError', {
    configurable: true,
    get() { reads += 1; return lastErrorValue; }
  });
  await ctx.core.init();
  const beforeAlarm = reads;
  ctx.core.ensureScanAlarm();
  assert.equal(reads, beforeAlarm + 1, 'alarms.get callback reads lastError');
  const beforeClear = reads;
  await ctx.core.handleAlarm({ name: 'clear:muse:1:reply:test' });
  assert.equal(reads, beforeClear + 1, 'notifications.clear callback reads lastError');
  void lastErrorValue;
});

test('diagnostics distinguish ping timeout from a missing receiver lastError', async () => {
  const timeoutCtx = setup({
    config: { driving: { pingTimeoutMs: 15, reinjectAfterFailures: 9 } },
    tabMessage: () => undefined
  });
  timeoutCtx.fake.chrome.tabs.sendMessage = (tabId, message, callback) => {
    if (message && message.type === 'ping') {
      void callback;
      return undefined;
    }
    callback({ ok: true });
  };
  await timeoutCtx.scan();
  const timeoutEntry = timeoutCtx.core.buildDiagnostics().tabs.find((item) => item.tabId === 1);
  assert.equal(timeoutEntry.lastPing.code, 'ping-timeout');

  const errorCtx = setup({
    config: { driving: { reinjectAfterFailures: 9 } }
  });
  let lastErrorValue = { message: 'Could not establish connection. Receiving end does not exist.' };
  Object.defineProperty(errorCtx.fake.chrome.runtime, 'lastError', {
    configurable: true,
    get() { return lastErrorValue; }
  });
  errorCtx.fake.chrome.tabs.sendMessage = (tabId, message, callback) => {
    if (message && message.type === 'ping') {
      callback(undefined);
      return;
    }
    callback({ ok: true });
  };
  await errorCtx.scan();
  const errorEntry = errorCtx.core.buildDiagnostics().tabs.find((item) => item.tabId === 1);
  assert.equal(errorEntry.lastPing.code, 'no-receiver');
  void lastErrorValue;
});

test('diagnostics expose orphanDetected and lastReinjectAt for active orphan entries', async () => {
  let pingCount = 0;
  const ctx = setup({
    config: { driving: { reinjectSettleMs: 0, reinjectRetryMs: 60000 } },
    tabMessage: (tabId, message) => {
      if (message.type === 'ping') {
        pingCount += 1;
        if (pingCount === 1) return { ok: true, snapshot: snapshot({ contentGeneration: 3 }) };
        if (pingCount === 2) return { ok: true, snapshot: snapshot({ contentGeneration: 1 }) };
        return { ok: true, snapshot: snapshot({ contentGeneration: 1 }) };
      }
      if (message.type === 'probe-visibility') return { ok: true, visibility: { visible: false, hasFocus: false } };
      return { ok: true };
    }
  });
  await ctx.scan();
  ctx.clock.value += 10;
  await ctx.scan();
  const entry = ctx.core.buildDiagnostics().tabs.find((item) => item.tabId === 1);
  assert.equal(entry.orphanDetected, true);
  assert.equal(entry.orphanReason, 'stale-generation');
  assert.ok(entry.lastReinjectAt >= 1_000_000);
  assert.equal(entry.reinjectCount, 1);
});

/* Fix tests: push snapshot validation, query failure, ping code, stale orphan retry */

test('DOM snapshot push rejects stale or orphaned generation snapshots', async () => {
  const ctx = setup({});
  await ctx.core.init();
  const fresh = snapshot({ contentGeneration: 5, at: 1000 });
  await ctx.core.handleMessage(fresh, { tab: { id: 1, url: 'https://muse.ai/c/' + CONV } });
  assert.equal(ctx.core.memory.tabContentGeneration[1], 5);
  assert.equal(ctx.core.memory.tabSnapshots[1].at, 1000);
  const metaBefore = JSON.stringify(ctx.core.memory.tabSnapshotMeta[1]);

  const stale = snapshot({ contentGeneration: 3, at: 2000 });
  await ctx.core.handleMessage(stale, { tab: { id: 1, url: 'https://muse.ai/c/' + CONV } });
  assert.equal(ctx.core.memory.tabSnapshots[1].at, 1000, 'stale push snapshot is not processed');
  assert.equal(JSON.stringify(ctx.core.memory.tabSnapshotMeta[1]), metaBefore);
  assert.equal(ctx.core.memory.tabOrphan[1].reason, 'stale-generation');

  ctx.core.memory.tabOrphan[1] = { at: 1, reason: 'missing-generation', generation: null };
  const missing = snapshot({ contentGeneration: null, at: 3000 });
  await ctx.core.handleMessage(missing, { tab: { id: 1, url: 'https://muse.ai/c/' + CONV } });
  assert.equal(ctx.core.memory.tabSnapshots[1].at, 1000, 'missing generation is rejected while orphan is active');
  assert.equal(JSON.stringify(ctx.core.memory.tabSnapshotMeta[1]), metaBefore);
  assert.equal(ctx.core.memory.tabOrphan[1].reason, 'missing-generation');

  const recovered = snapshot({ contentGeneration: 6, at: 4000 });
  await ctx.core.handleMessage(recovered, { tab: { id: 1, url: 'https://muse.ai/c/' + CONV } });
  assert.equal(ctx.core.memory.tabSnapshots[1].at, 4000, 'healthy generation push is processed');
  assert.equal(ctx.core.memory.tabOrphan[1], undefined);
  assert.equal(ctx.core.memory.tabContentGeneration[1], 6);
  assert.equal(ctx.core.memory.tabSnapshotMeta[1].at > 0, true);
});

test('tabs.query failure does not wipe existing tab diagnostics', async () => {
  const ctx = setup({});
  await ctx.core.init();
  ctx.core.memory.tabLastPing[1] = { at: 100, ok: true, code: 'ok', generation: 7 };
  ctx.core.memory.tabContentGeneration[1] = 7;
  ctx.core.memory.tabOrphan[1] = { at: 110, reason: 'stale-generation', generation: 6 };
  ctx.core.memory.tabSnapshotMeta[1] = { at: 120, composerDetected: true, listContinuationAutoDisabled: false };
  ctx.core.memory.reinjectAt[1] = 130;
  ctx.core.memory.reinjectCount[1] = 2;
  ctx.fake.chrome.tabs.query = async () => { throw new Error('query-failed'); };
  await ctx.scan();
  assert.equal(ctx.core.memory.tabLastPing[1].code, 'ok');
  assert.equal(ctx.core.memory.tabContentGeneration[1], 7);
  assert.equal(ctx.core.memory.tabOrphan[1].reason, 'stale-generation');
  assert.equal(ctx.core.memory.tabSnapshotMeta[1].at, 120);
  assert.equal(ctx.core.memory.reinjectAt[1], 130);
  assert.equal(ctx.core.memory.reinjectCount[1], 2);
});

test('a ping response without a snapshot is recorded as no-snapshot, not ok', async () => {
  const ctx = setup({
    config: { driving: { reinjectAfterFailures: 9 } },
    tabMessage: (tabId, message) => {
      if (message.type === 'ping') return { ok: true };
      if (message.type === 'probe-visibility') return { ok: true, visibility: { visible: false, hasFocus: false } };
      return { ok: true };
    }
  });
  await ctx.scan();
  const entry = ctx.core.buildDiagnostics().tabs.find((item) => item.tabId === 1);
  assert.equal(entry.lastPing.ok, false);
  assert.equal(entry.lastPing.code, 'no-snapshot');
});

test('unresolved stale-generation orphan retries on a later scan after throttle', async () => {
  let pingCount = 0;
  const ctx = setup({
    config: { driving: { reinjectSettleMs: 0, reinjectRetryMs: 10 } },
    tabMessage: (tabId, message) => {
      if (message.type === 'ping') {
        pingCount += 1;
        if (pingCount === 1) return { ok: true, snapshot: snapshot({ contentGeneration: 5 }) };
        if (pingCount === 2) return { ok: true, snapshot: snapshot({ contentGeneration: 3 }) };
        if (pingCount === 3) return { ok: true, snapshot: snapshot({ contentGeneration: 2 }) };
        if (pingCount === 4) return { ok: true, snapshot: snapshot({ contentGeneration: 2 }) };
        return { ok: true, snapshot: snapshot({ contentGeneration: 6 }) };
      }
      if (message.type === 'probe-visibility') return { ok: true, visibility: { visible: false, hasFocus: false } };
      return { ok: true };
    }
  });
  await ctx.scan();
  assert.equal(ctx.core.memory.tabContentGeneration[1], 5);
  ctx.clock.value += 100;
  await ctx.scan();
  assert.equal(ctx.core.memory.reinjectCount[1], 1);
  assert.ok(ctx.core.memory.tabOrphan[1], 'stale retry keeps the orphan unresolved');
  assert.equal(ctx.core.memory.tabContentGeneration[1], 5, 'known generation is not downgraded');
  assert.equal(ctx.core.memory.healthByTab[1].code, 'orphan-detected');

  ctx.clock.value += 100;
  await ctx.scan();
  assert.equal(ctx.core.memory.reinjectCount[1], 2, 'stale orphan is retried after throttle');
  assert.equal(ctx.core.memory.tabOrphan[1], undefined);
  assert.equal(ctx.core.memory.tabContentGeneration[1], 6);
  assert.equal(ctx.core.memory.healthByTab[1], undefined);
});

/* Fix tests: list continuation and display line diagnostics */

test('diagnostics retain list continuation failure and display line materials without body text', async () => {
  const ctx = setup({});
  ctx.tabSnapshots[1] = snapshot({
    listContinuationFailure: {
      at: 123, path: 'list-continue', stage: 'async-verify', method: 'exec-insert-text',
      reason: 'async-corrupt-restored', readbackEmpty: true, restored: true, body: 'secret draft body'
    },
    listContinuationAttempt: {
      id: 7, at: 125, plan: 'plan-continue', route: 'whole-replace',
      sync: 'sync-match', async: 'async-empty',
      editor: 'textarea', execResult: true, readbackLength: 0, expectedLength: 9,
      originalLength: 6, caret: 6,
      restored: true, autoDisabled: true,
      reason: 'async-corrupt-restored', stopReason: null,
      checkpoints: [{
        at: 126, checkpoint: 'cp-300ms', result: 'cp-empty', readbackLength: 0,
        expectedLength: 9, restored: true, editSignal: 'edit-none',
        reason: 'checkpoint-restored-expected', body: 'secret draft body'
      }],
      body: 'secret draft body'
    },
    displayLineCheck: {
      at: 124, elementType: 'textarea', cursorTop: 30, firstTop: 10, lineHeight: 20, diff: 20,
      result: 'not-first-line', reason: null, rectSource: 'mirror-span', rectIndex: 0,
      cursorRectHeight: 20, coordinateSpace: 'element-relative',
      mirrorWidth: 280, scrollbarVisible: true, hasTransform: false, body: 'secret draft body'
    }
  });
  await ctx.scan();
  const diagnostics = ctx.core.buildDiagnostics();
  const entry = diagnostics.tabs.find((item) => item.tabId === 1);
  assert.deepEqual(plain(entry.listContinuationFailure), {
    at: 123, path: 'list-continue', stage: 'async-verify', method: 'exec-insert-text',
    reason: 'async-corrupt-restored', readbackEmpty: true, restored: true
  });
  assert.deepEqual(plain(entry.listContinuationAttempt), {
    id: 7, at: 125, plan: 'plan-continue', route: 'whole-replace',
    sync: 'sync-match', async: 'async-empty',
    editor: 'textarea', execResult: true, readbackLength: 0, expectedLength: 9,
    originalLength: 6, caret: 6,
    restored: true, autoDisabled: true,
    reason: 'async-corrupt-restored', stopReason: null,
    checkpoints: [{
      at: 126, checkpoint: 'cp-300ms', result: 'cp-empty', readbackLength: 0,
      expectedLength: 9, restored: true, editSignal: 'edit-none',
      reason: 'checkpoint-restored-expected'
    }]
  });
  assert.deepEqual(plain(entry.displayLineCheck), {
    at: 124, elementType: 'textarea', cursorTop: 30, firstTop: 10, lineHeight: 20, diff: 20,
    result: 'not-first-line', reason: null, rectSource: 'mirror-span', rectIndex: 0,
    cursorRectHeight: 20, coordinateSpace: 'element-relative',
    mirrorWidth: 280, scrollbarVisible: true, hasTransform: false
  });
  const json = JSON.stringify(diagnostics);
  assert.equal(json.includes('secret draft body'), false);
  assert.equal(json.includes('body'), false);

  const persisted = ctx.fake.storage.session._data();
  const restarted = setup({ session: persisted });
  await restarted.core.init();
  const after = restarted.core.buildDiagnostics().tabs.find((item) => item.tabId === 1);
  assert.deepEqual(plain(after.listContinuationFailure), plain(entry.listContinuationFailure));
  assert.deepEqual(plain(after.listContinuationAttempt), plain(entry.listContinuationAttempt));
  assert.deepEqual(plain(after.displayLineCheck), plain(entry.displayLineCheck));
});

test('diagnostics keep up to five list continuation attempts with checkpoints and no body', async () => {
  const attempts = [];
  for (let i = 1; i <= 7; i += 1) {
    attempts.push({
      id: i, at: 100 + i, plan: 'plan-continue', route: 'whole-replace',
      sync: 'sync-match', async: 'async-match', editor: 'textarea',
      execResult: true, readbackLength: 9, expectedLength: 9, originalLength: 6,
      caret: 9, restored: false, autoDisabled: false, reason: 'async-match',
      stopReason: null,
      checkpoints: [{
        at: 200 + i, checkpoint: 'cp-300ms', result: 'cp-match',
        readbackLength: 9, expectedLength: 9, restored: false,
        editSignal: 'edit-none', reason: null, body: 'secret draft body'
      }],
      body: 'secret draft body'
    });
  }
  const ctx = setup({});
  ctx.tabSnapshots[1] = snapshot({ listContinuationAttempts: attempts });
  await ctx.scan();
  const diagnostics = ctx.core.buildDiagnostics();
  const entry = diagnostics.tabs.find((item) => item.tabId === 1);
  assert.equal(entry.listContinuationAttempts.length, 5);
  assert.deepEqual(Array.from(entry.listContinuationAttempts, (item) => item.id), [3, 4, 5, 6, 7]);
  for (const item of entry.listContinuationAttempts) {
    assert.equal(item.checkpoints.length, 1);
    assert.equal(item.checkpoints[0].checkpoint, 'cp-300ms');
    assert.equal(item.checkpoints[0].result, 'cp-match');
    assert.equal(item.checkpoints[0].readbackLength, 9);
    assert.equal(item.checkpoints[0].expectedLength, 9);
    assert.equal(item.checkpoints[0].editSignal, 'edit-none');
  }
  const json = JSON.stringify(diagnostics);
  assert.equal(json.includes('secret draft body'), false);
  assert.equal(json.includes('"body"'), false);

  const persisted = ctx.fake.storage.session._data();
  const restarted = setup({ session: persisted });
  await restarted.core.init();
  const after = restarted.core.buildDiagnostics().tabs.find((item) => item.tabId === 1);
  assert.deepEqual(plain(after.listContinuationAttempts), plain(entry.listContinuationAttempts));
});
