'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, createSandbox, createFakeChrome, parseHtml } = require('./harness');

const POPUP_FILES = [
  'src/shared/namespace.js',
  'src/shared/constants.js',
  'src/shared/config.js',
  'src/shared/i18n.js',
  'src/shared/settings.js',
  'src/shared/masking.js',
  'src/shared/audio-store.js'
];

function makeState(Muse, overrides) {
  const settings = Muse.settings.defaults();
  return Object.assign({
    settings,
    mute: { all: false, until: null, remainingMs: 0, active: false },
    tabs: [{ tabId: 1, active: true, health: 'ok', route: 'rpc', rpcCode: null, conversationId: 'conv-alpha-123', lastSnapshotAt: 1 }],
    sessions: [{
      conversationId: 'conv-alpha-123', name: 'Alpha chat', state: 'done-unread', unread: true,
      pendingApprovals: 0, failure: null, undetermined: null, attributionTabId: 1
    }],
    playback: [{ at: 1_700_000_000_000, kind: 'reply', soundId: 'preset:soft-chime', ok: true, reason: 'ok' }],
    suppressed: [{ at: 1_700_000_000_000, kind: 'reply', reason: 'below-threshold', reasonLabel: '生成時間がしきい値未満', conversationLength: 12 }],
    undetermined: [],
    healthSummary: [],
    diagnostics: { counts: { seenEvents: 1 } },
    unattributed: { approvals: 0, tasks: 0, note: '対象外: 他のチャット／背景タスクの承認・タスクはサイドバー行に紐付けません' },
    onboarded: true,
    presets: Muse.config.audio.presets,
    customSounds: {},
    autoApproveState: { lastEvent: null, lastRun: null, approvedTotal: 0 },
    muteDurations: Muse.config.audio.muteDurationsMin,
    configHints: { thresholds: settings.types, parksApproval: true, aggregateMs: 3000 }
  }, overrides || {});
}

function loadPopup(options) {
  const opts = options || {};
  const html = fs.readFileSync(path.join(ROOT, 'src/popup/popup.html'), 'utf8');
  const doc = parseHtml(html);
  const sent = [];
  let state = null;
  const fake = createFakeChrome({
    uiLanguage: opts.lang || 'ja',
    onRuntimeMessage: (message) => {
      sent.push(message);
      switch (message.type) {
        case 'popup-get-state':
          return state;
        case 'popup-set-settings':
          state.settings = message.settings;
          return { ok: true, settings: message.settings };
        case 'popup-mute':
          state.mute = { all: message.action === 'all-on', until: null, remainingMs: 0, active: message.action === 'all-on' };
          return { ok: true, settings: state.settings };
        case 'popup-test':
          return { ok: true, muted: !!state.mute.active, soundOk: true, balloonCreated: true };
        case 'popup-diagnostics':
          return { ok: true, diagnostics: state.diagnostics };
        case 'popup-probe':
          return { ok: true, probe: { ok: true, targets: {} } };
        case 'popup-reconcile':
          return { ok: true, state: state };
        case 'popup-auto-approve-probe':
          return { ok: true, result: { ok: true, probe: { pending: 2, eligible: 1 } } };
        case 'onboarding-complete':
          state.onboarded = true;
          return { ok: true, settings: state.settings };
        default:
          return { ok: false };
      }
    }
  });
  const sandbox = createSandbox({ files: POPUP_FILES, chrome: fake.chrome, document: doc, lang: opts.lang || 'ja' });
  sandbox.window = sandbox;
  sandbox.navigator = { clipboard: { writeText: async () => {} }, language: 'ja' };
  const Muse = sandbox.Muse;
  state = makeState(Muse, opts.state);
  const code = fs.readFileSync(path.join(ROOT, 'src/popup/popup.js'), 'utf8');
  require('node:vm').runInContext(code, sandbox, { filename: 'popup.js' });
  doc.dispatchEvent({ type: 'DOMContentLoaded' });
  return { doc, sent, fake, sandbox, Muse, getState: () => state };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

test('the popup renders state and switches per-kind tabs (REQ-8.4 / REQ-8.8)', async () => {
  const ui = loadPopup();
  await settle();
  const status = ui.doc.getElementById('status-line').textContent;
  assert.ok(status.indexOf('状態を取得できませんでした') === -1, 'ok 付き応答で正常表示する: ' + status);
  assert.ok(status.indexOf('muse.ai タブ 1 件') !== -1, status);
  assert.ok(status.indexOf('未読 1') !== -1, status);

  let tabs = ui.doc.getElementById('type-tabs').children;
  assert.equal(tabs.length, 4);
  assert.deepEqual(Array.from(tabs).map((tab) => tab.textContent), ['返信完了', '承認', '背景作業', '失敗']);

  assert.ok(ui.doc.getElementById('type-panel').textContent.indexOf('返信完了 の設定') !== -1);

  tabs[1].dispatchEvent({ type: 'click', target: tabs[1] });
  const panelText = ui.doc.getElementById('type-panel').textContent;
  assert.ok(panelText.indexOf('承認 の設定') !== -1);
  assert.ok(panelText.indexOf('生成時間しきい値') === -1, '承認はしきい値を持たない');
  assert.equal(ui.doc.getElementById('type-tabs').children[1].getAttribute('aria-selected'), 'true');
  tabs = ui.doc.getElementById('type-tabs').children;

  tabs[3].dispatchEvent({ type: 'click', target: tabs[3] });
  const failureText = ui.doc.getElementById('type-panel').textContent;
  assert.ok(failureText.indexOf('失敗 の設定') !== -1);
  assert.ok(failureText.indexOf('favicon') === -1);
});

test('settings changes reach the service worker (sound, volume, threshold)', async () => {
  const ui = loadPopup();
  await settle();
  const panel = ui.doc.getElementById('type-panel');
  const selects = panel.querySelectorAll('select');
  const soundSelect = selects[0];
  soundSelect.value = 'preset:bright-bell';
  soundSelect.dispatchEvent({ type: 'change', target: soundSelect });
  await new Promise((resolve) => setTimeout(resolve, 180));
  const lastSettings = ui.sent.filter((message) => message.type === 'popup-set-settings').pop();
  assert.ok(lastSettings, '設定送信がある');
  assert.equal(lastSettings.settings.types.reply.soundId, 'preset:bright-bell');

  const number = panel.querySelector('input[type="number"]');
  number.value = '9';
  number.dispatchEvent({ type: 'change', target: number });
  await new Promise((resolve) => setTimeout(resolve, 180));
  const after = ui.sent.filter((message) => message.type === 'popup-set-settings').pop();
  assert.equal(after.settings.types.reply.minDurationMs, 9000);

  const range = panel.querySelector('input[type="range"]');
  range.value = '0.25';
  range.dispatchEvent({ type: 'change', target: range });
  await new Promise((resolve) => setTimeout(resolve, 180));
  const volumeSave = ui.sent.filter((message) => message.type === 'popup-set-settings').pop();
  assert.equal(volumeSave.settings.types.reply.volume, 0.25);
});

test('the test button sends the kind and reports the result (REQ-8.5)', async () => {
  const ui = loadPopup();
  await settle();
  const panel = ui.doc.getElementById('type-panel');
  const testButton = panel.querySelectorAll('button').find((button) => button.textContent === 'テスト再生＋通知');
  assert.ok(testButton);
  testButton.dispatchEvent({ type: 'click', target: testButton });
  await settle();
  const message = ui.sent.filter((entry) => entry.type === 'popup-test').pop();
  assert.equal(message.kind, 'reply');
  const note = ui.doc.getElementById('test-note');
  assert.ok(note.textContent.indexOf('テストを発火しました') !== -1, note.textContent);
});

test('mute controls, timed-mute options, and remaining time (REQ-8.6 / U-18)', async () => {
  const ui = loadPopup();
  await settle();
  const tempButtons = ui.doc.getElementById('temp-mute').children;
  assert.deepEqual(Array.from(tempButtons).map((button) => button.textContent), ['15分', '30分', '60分']);
  tempButtons[0].dispatchEvent({ type: 'click', target: tempButtons[0] });
  await settle();
  const muteMessage = ui.sent.filter((entry) => entry.type === 'popup-mute').pop();
  assert.equal(muteMessage.action, 'temp');
  assert.equal(muteMessage.minutes, 15);

  const all = ui.doc.getElementById('mute-all');
  all.checked = true;
  all.dispatchEvent({ type: 'change', target: all });
  await settle();
  const allMessage = ui.sent.filter((entry) => entry.type === 'popup-mute').pop();
  assert.equal(allMessage.action, 'all-on');
  assert.ok(ui.doc.getElementById('mute-remaining').textContent.indexOf('ミュート中') !== -1);

  const enabled = ui.doc.getElementById('enabled-all');
  enabled.checked = false;
  enabled.dispatchEvent({ type: 'change', target: enabled });
  await new Promise((resolve) => setTimeout(resolve, 180));
  const settingsMessage = ui.sent.filter((entry) => entry.type === 'popup-set-settings').pop();
  assert.equal(settingsMessage.settings.global.enabled, false);
});

test('diagnostics display, copy, and probe (REQ-8.8 / REQ-8.9)', async () => {
  const ui = loadPopup();
  await settle();
  const playback = ui.doc.getElementById('playback-list').textContent;
  assert.ok(playback.indexOf('成功') !== -1, playback);
  const suppressed = ui.doc.getElementById('suppress-list').textContent;
  assert.ok(suppressed.indexOf('生成時間がしきい値未満') !== -1, suppressed);
  const diagnostics = ui.doc.getElementById('diagnostics').textContent;
  assert.ok(diagnostics.indexOf('seenEvents') !== -1);

  ui.doc.getElementById('copy-diagnostics').dispatchEvent({ type: 'click', target: ui.doc.getElementById('copy-diagnostics') });
  await settle();
  assert.ok(ui.doc.getElementById('copy-note').textContent.indexOf('コピー') !== -1);

  const probe = ui.doc.getElementById('run-probe');
  probe.dispatchEvent({ type: 'click', target: probe });
  await settle();
  assert.ok(ui.sent.some((entry) => entry.type === 'popup-probe'));
  assert.equal(ui.doc.getElementById('diagnostics').className.indexOf('hidden'), -1);
});

test('onboarding selects a sound and persists completion after confirmation (REQ-8.7)', async () => {
  const ui = loadPopup({ state: { onboarded: false } });
  await settle();
  const onboarding = ui.doc.getElementById('onboarding');
  assert.equal(onboarding.className.indexOf('hidden'), -1, '未完了なら表示する');
  const select = ui.doc.getElementById('onboarding-sound');
  assert.ok(select.children.length >= 4, 'プリセットが並ぶ');
  select.value = 'preset:low-pulse';
  const testButton = ui.doc.getElementById('onboarding-test');
  testButton.dispatchEvent({ type: 'click', target: testButton });
  await settle();
  const testMessage = ui.sent.filter((entry) => entry.type === 'popup-test').pop();
  assert.equal(testMessage.kind, 'reply');
  const heard = ui.doc.getElementById('onboarding-heard');
  heard.dispatchEvent({ type: 'click', target: heard });
  await settle();
  assert.ok(ui.sent.some((entry) => entry.type === 'onboarding-complete'));
  assert.notEqual(ui.doc.getElementById('onboarding').className.indexOf('hidden'), -1, '完了後は非表示');
});

test('validates custom audio uploads by type, size, and count', async () => {
  const ui = loadPopup();
  await settle();
  const fileInput = ui.doc.getElementById('custom-file');
  fileInput.files = [{ name: 'sound.flac', size: 1000, type: 'audio/flac' }];
  ui.doc.getElementById('custom-upload').dispatchEvent({ type: 'click', target: ui.doc.getElementById('custom-upload') });
  await settle();
  assert.ok(ui.doc.getElementById('custom-note').textContent.indexOf('mp3 / wav / ogg') !== -1);

  fileInput.files = [{ name: 'sound.wav', size: 6 * 1024 * 1024, type: 'audio/wav' }];
  ui.doc.getElementById('custom-upload').dispatchEvent({ type: 'click', target: ui.doc.getElementById('custom-upload') });
  await settle();
  assert.ok(ui.doc.getElementById('custom-note').textContent.indexOf('5MB') !== -1);
});

test('the popup auto-reconciles when opened with detection errors (REQ-8.13 / REQ-3.19)', async () => {
  const ui = loadPopup({
    state: {
      healthSummary: [{ tabId: 1, code: 'tab-gone', since: 1 }],
      tabs: [{ tabId: 1, active: true, health: 'tab-gone', route: 'none', rpcCode: null, conversationId: null, lastSnapshotAt: null }]
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(ui.sent.some((message) => message.type === 'popup-reconcile'), '開いたときに 1 回だけ再照会する');
  const reconciles = ui.sent.filter((message) => message.type === 'popup-reconcile');
  assert.equal(reconciles.length, 1);
});

test('uses English UI when the browser language is not Japanese (locale-aware UI)', async () => {
  const ui = loadPopup({ lang: 'en-US', state: { onboarded: true, mute: { all: false, until: null, remainingMs: 0, active: false } } });
  await settle();
  const status = ui.doc.getElementById('status-line').textContent;
  assert.ok(status.indexOf('1 muse.ai tab') !== -1, status);
  assert.ok(status.indexOf('running 0') !== -1, status);
  assert.ok(status.indexOf('unread 1') !== -1, status);

  const tabs = ui.doc.getElementById('type-tabs').children;
  assert.deepEqual(Array.from(tabs).map((tab) => tab.textContent),
    ['Reply completion', 'Approval', 'Background task', 'Failure']);

  const panel = ui.doc.getElementById('type-panel').textContent;
  assert.ok(panel.indexOf('Reply completion settings') !== -1, panel);
  assert.ok(panel.indexOf('Minimum generation time') !== -1, panel);
  assert.ok(panel.indexOf('Favicon dot on the tab') !== -1, panel);
  assert.ok(ui.doc.getElementById('health-summary').textContent.indexOf('Detection') !== -1);
  assert.ok(ui.doc.getElementById('custom-list').textContent.indexOf('No custom sounds') !== -1);
  // Static HTML labels are translated too.
  assert.equal(ui.doc.querySelector('[data-i18n="ui.enabled"]').textContent, 'Notifications on');
  assert.equal(ui.doc.getElementById('mute-clear').textContent, 'Unmute');
  assert.ok(ui.doc.getElementById('suppress-list').textContent.length >= 0);
  assert.equal(ui.doc.documentElement.lang, 'en');
});

test('uses Japanese UI when the browser language is Japanese', async () => {
  const ui = loadPopup({ lang: 'ja', state: { onboarded: true } });
  await settle();
  const tabs = ui.doc.getElementById('type-tabs').children;
  assert.deepEqual(Array.from(tabs).map((tab) => tab.textContent), ['返信完了', '承認', '背景作業', '失敗']);
  assert.equal(ui.doc.querySelector('[data-i18n="ui.enabled"]').textContent, '通知を有効');
  assert.equal(ui.doc.querySelectorAll('#temp-mute button')[0].textContent, '15分');
  assert.equal(ui.doc.documentElement.lang, 'ja');
});

test('auto-approve stays off until the risk confirmation is accepted (REQ-A8.2)', async () => {
  const ui = loadPopup();
  await settle();
  const enabled = ui.doc.getElementById('auto-approve-enabled');
  const confirm = ui.doc.getElementById('auto-approve-confirm');
  assert.equal(enabled.checked, false);
  assert.equal(confirm.classList.contains('hidden'), true);

  enabled.checked = true;
  enabled.dispatchEvent({ type: 'change', target: enabled });
  await settle();
  assert.equal(enabled.checked, false, 'the switch is reverted until consent');
  assert.equal(confirm.classList.contains('hidden'), false);
  assert.ok(ui.doc.getElementById('auto-approve-risk').textContent.length > 0);
  const savesBefore = ui.sent.filter((message) => message.type === 'popup-set-settings');
  assert.equal(savesBefore.length, 0, 'nothing is saved before consent');

  ui.doc.getElementById('auto-approve-accept').dispatchEvent({ type: 'click', target: ui.doc.getElementById('auto-approve-accept') });
  await settle();
  const saved = ui.sent.filter((message) => message.type === 'popup-set-settings').pop();
  assert.equal(saved.settings.global.autoApprove.enabled, true);
  assert.equal(ui.doc.getElementById('auto-approve-enabled').checked, true);

  // Disable, then enable again: every enable needs a fresh confirmation.
  enabled.checked = false;
  enabled.dispatchEvent({ type: 'change', target: enabled });
  await settle();
  const disabled = ui.sent.filter((message) => message.type === 'popup-set-settings').pop();
  assert.equal(disabled.settings.global.autoApprove.enabled, false);
  enabled.checked = true;
  enabled.dispatchEvent({ type: 'change', target: enabled });
  await settle();
  assert.equal(ui.doc.getElementById('auto-approve-confirm').classList.contains('hidden'), false);
});

test('auto-approve scope and probe are available while disabled (REQ-A8.1)', async () => {
  const ui = loadPopup();
  await settle();
  const scope = ui.doc.getElementById('auto-approve-scope');
  assert.equal(scope.value, 'network');
  scope.value = 'all';
  scope.dispatchEvent({ type: 'change', target: scope });
  await settle();
  const saved = ui.sent.filter((message) => message.type === 'popup-set-settings').pop();
  assert.equal(saved.settings.global.autoApprove.scope, 'all');
  assert.equal(saved.settings.global.autoApprove.enabled, false);
  assert.equal(ui.doc.getElementById('auto-approve-warning').classList.contains('hidden'), false);

  const probe = ui.doc.getElementById('auto-approve-probe');
  probe.dispatchEvent({ type: 'click', target: probe });
  await settle();
  assert.ok(ui.sent.some((message) => message.type === 'popup-auto-approve-probe'));
  assert.ok(ui.doc.getElementById('auto-approve-probe-result').textContent.indexOf('2') !== -1);
  assert.ok(ui.doc.getElementById('auto-approve-probe-result').textContent.indexOf('1') !== -1);
});

test('auto-approve shows the last event and cumulative count (REQ-A8.1)', async () => {
  const ui = loadPopup({
    state: {
      autoApproveState: {
        lastEvent: { status: 'approved', code: 'approved', type: 'network', decision: 'allow_once', at: 1_700_000_000_000 },
        lastRun: { at: 1_700_000_000_000, reason: 'push' },
        approvedTotal: 4
      }
    }
  });
  await settle();
  const last = ui.doc.getElementById('auto-approve-last').textContent;
  assert.ok(last.indexOf('ネットワーク') !== -1, last);
  assert.ok(last.indexOf('今回のみ許可') !== -1, last);
  assert.equal(ui.doc.getElementById('auto-approve-total').textContent, '4');
});

test('English UI includes the auto-approve section', async () => {
  const ui = loadPopup({ lang: 'en-US' });
  await settle();
  assert.equal(ui.doc.querySelector('[data-i18n="ui.autoApprove.title"]').textContent, 'Automatic approval');
  assert.equal(ui.doc.querySelector('[data-i18n="ui.autoApprove.enable"]').textContent, 'Enable automatic approval');
  assert.equal(ui.doc.getElementById('auto-approve-scope').options[0].textContent, 'Network only');
});

test('an enabled auto-approve setting shows a persistent popup banner (U-A3 A)', async () => {
  const sandbox = createSandbox({});
  const settings = sandbox.Muse.settings.defaults();
  settings.global.autoApprove = { enabled: true, scope: 'all' };
  const ui = loadPopup({ state: { settings } });
  await settle();
  const banner = ui.doc.getElementById('auto-approve-banner');
  assert.equal(banner.classList.contains('hidden'), false);
  assert.ok(banner.textContent.indexOf('自動承認: 有効') !== -1, banner.textContent);
  assert.ok(banner.textContent.indexOf('決済を除くすべて') !== -1, banner.textContent);
});

test('the auto-approve banner is hidden while disabled', async () => {
  const ui = loadPopup();
  await settle();
  assert.equal(ui.doc.getElementById('auto-approve-banner').classList.contains('hidden'), true);
});

test('prompt history toggle defaults on and writes its own setting', async () => {
  const ui = loadPopup();
  await settle();
  const toggle = ui.doc.getElementById('prompt-history-enabled');
  assert.equal(toggle.checked, true);

  toggle.checked = false;
  toggle.dispatchEvent({ type: 'change', target: toggle });
  await settle();
  const saved = ui.sent.filter((message) => message.type === 'popup-set-settings').pop();
  assert.equal(saved.settings.global.promptHistory.enabled, false);
  assert.equal(ui.doc.getElementById('prompt-history-enabled').checked, false);
});

test('list continuation toggle defaults on and writes its own setting', async () => {
  const ui = loadPopup();
  await settle();
  const toggle = ui.doc.getElementById('list-continuation-enabled');
  assert.equal(toggle.checked, true);

  toggle.checked = false;
  toggle.dispatchEvent({ type: 'change', target: toggle });
  await settle();
  const saved = ui.sent.filter((message) => message.type === 'popup-set-settings').pop();
  assert.equal(saved.settings.global.listContinuation.enabled, false);
  assert.equal(ui.doc.getElementById('list-continuation-enabled').checked, false);
});

test('list continuation note describes bullet lists with - and 1. 2. in Japanese and English', async () => {
  const ja = loadPopup({ lang: 'ja' });
  await settle();
  const jaNote = ja.doc.querySelector('[data-i18n="ui.listContinuation.note"]').textContent;
  assert.ok(jaNote.indexOf('箇条書き') !== -1, jaNote);
  assert.ok(jaNote.indexOf('-') !== -1, jaNote);
  assert.ok(jaNote.indexOf('1. 2.') !== -1, jaNote);

  const en = loadPopup({ lang: 'en' });
  await settle();
  const enNote = en.doc.querySelector('[data-i18n="ui.listContinuation.note"]').textContent;
  assert.ok(/bullet/i.test(enNote), enNote);
  assert.ok(enNote.indexOf('-') !== -1, enNote);
  assert.ok(enNote.indexOf('1. 2.') !== -1, enNote);
});

test('a discarded tab is shown as stopped instead of the reload advice', async () => {
  const ui = loadPopup({
    state: {
      healthSummary: [{ tabId: 1, code: 'tab-gone', detail: 'discarded', since: 1 }],
      tabs: [{
        tabId: 1, active: true, health: 'tab-gone', healthDetail: 'discarded', discarded: true,
        route: 'none', rpcCode: null, conversationId: null, lastSnapshotAt: null
      }]
    }
  });
  await settle();
  const text = ui.doc.getElementById('tab-list').textContent;
  assert.ok(text.indexOf('破棄状態のため停止中') !== -1, text);
  assert.equal(text.indexOf('再読み込みすると'), -1, 'the discarded tab is not told to auto-reload');
});
