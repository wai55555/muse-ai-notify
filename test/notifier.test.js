'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSandbox } = require('./harness');

function load() {
  return createSandbox({ files: [
    'src/shared/namespace.js',
    'src/shared/constants.js',
    'src/shared/config.js',
    'src/shared/selectors.js',
    'src/shared/settings.js',
    'src/shared/i18n.js',
    'src/shared/masking.js',
    'src/shared/state-machine.js',
    'src/background/notifier.js',
    'src/background/badge.js'
  ] }).Muse;
}

const plain = (value) => JSON.parse(JSON.stringify(value));

test('by default, sound and balloon are emitted even in the foreground (REQ-5.14)', () => {
  const Muse = load();
  const plan = Muse.notifier.plan({
    kind: 'reply',
    settings: Muse.settings.defaults(),
    foreground: true,
    thresholdMet: true,
    muted: false
  });
  assert.equal(plan.sound, true);
  assert.equal(plan.balloon, true);
  assert.equal(plan.visual, true);
  assert.deepEqual(plain(plan.reasons), []);
});

test('mute suppresses sound and balloon but not visual notifications (REQ-5.17 / REQ-6.11)', () => {
  const Muse = load();
  const plan = Muse.notifier.plan({
    kind: 'reply',
    settings: Muse.settings.defaults(),
    foreground: false,
    thresholdMet: true,
    muted: true
  });
  assert.equal(plan.sound, false);
  assert.equal(plan.balloon, false);
  assert.equal(plan.visual, true);
  assert.deepEqual(plain(plan.reasons), ['muted']);
});

test('below the threshold, sound and balloon are suppressed while visuals remain (REQ-2.6)', () => {
  const Muse = load();
  const plan = Muse.notifier.plan({
    kind: 'reply',
    settings: Muse.settings.defaults(),
    foreground: false,
    thresholdMet: false,
    muted: false
  });
  assert.equal(plan.sound, false);
  assert.equal(plan.balloon, false);
  assert.equal(plan.visual, true);
  assert.ok(plan.reasons.includes('below-threshold'));
});

test('foreground permission is configured independently for sound and balloon (REQ-5.14 / REQ-5.16)', () => {
  const Muse = load();
  const settings = Muse.settings.normalize({
    types: { reply: { foregroundSound: false, foregroundBalloon: true } }
  });
  const plan = Muse.notifier.plan({
    kind: 'reply', settings, foreground: true, thresholdMet: true, muted: false
  });
  assert.equal(plan.sound, false);
  assert.equal(plan.balloon, true);
  assert.ok(plan.reasons.includes('foreground-sound'));

  const approvalSettings = Muse.settings.normalize({
    types: { approval: { foregroundSound: true, foregroundBalloon: true } }
  });
  const approvalPlan = Muse.notifier.plan({
    kind: 'approval', settings: approvalSettings, foreground: true, thresholdMet: true, muted: false
  });
  assert.equal(approvalPlan.sound, true, '承認は設定で前面でも出す形を表現できる');
  assert.equal(approvalPlan.balloon, true);
});

test('the failure pseudo-kind has no visual-notification setting (REQ-8.1 / REQ-7.11)', () => {
  const Muse = load();
  const plan = Muse.notifier.plan({
    kind: 'failure',
    settings: Muse.settings.defaults(),
    foreground: false,
    thresholdMet: true,
    muted: false
  });
  assert.equal(plan.visual, false);
});

test('test fires bypass mute and foreground suppression (REQ-8.5)', () => {
  const Muse = load();
  const settings = Muse.settings.normalize({ types: { reply: { foregroundSound: false } } });
  const plan = Muse.notifier.plan({
    kind: 'reply', settings, foreground: true, thresholdMet: true, muted: true, forced: true
  });
  assert.equal(plan.sound, true);
  assert.equal(plan.balloon, true);
  assert.ok(plan.bypassed.includes('muted'));
  assert.ok(plan.bypassed.includes('foreground-sound'));
});

test('notification ids embed tabId, kind, and event id and round-trip (REQ-5.4)', () => {
  const Muse = load();
  const id = Muse.notifier.notificationId(42, 'approval', 'ap-1:2');
  assert.ok(id.indexOf('muse:42:approval:') === 0);
  const parsed = Muse.notifier.parseNotificationId(id);
  assert.equal(parsed.tabId, 42);
  assert.equal(parsed.kind, 'approval');
  assert.equal(parsed.eventId, 'ap-1_2');
  assert.equal(Muse.notifier.parseNotificationId('not-a-muse-id'), null);
  assert.notEqual(
    Muse.notifier.notificationId(1, 'reply', 'm1'),
    Muse.notifier.notificationId(2, 'reply', 'm1')
  );
  assert.notEqual(
    Muse.notifier.notificationId(1, 'reply', 'm1'),
    Muse.notifier.notificationId(1, 'background', 'm1')
  );
  const icons = plain(Muse.notifier.iconFor('approval'));
  assert.ok(icons['128'].indexOf('icon-approval') !== -1);
});

test('the badge prefers detection errors ("!") over counts (REQ-7.1 / REQ-7.2)', () => {
  const Muse = load();
  const sessions = [
    { conversationId: 'c1', state: 'done-unread' },
    { conversationId: 'c2', state: 'waiting' }
  ];
  const ok = Muse.badge.compute({
    sessions,
    healthByTab: {},
    settings: Muse.settings.defaults(),
    config: Muse.config
  });
  assert.equal(ok.text, '1', '件数は完了（未読）数のみ（U-19 の叩き台）');
  assert.equal(ok.waiting, 1);
  assert.equal(ok.issues, 0);

  const withIssue = Muse.badge.compute({
    sessions,
    healthByTab: { 7: { code: 'selector-missing' }, 8: { code: 'ok' } },
    settings: Muse.settings.defaults(),
    config: Muse.config
  });
  assert.equal(withIssue.text, '!');
  assert.equal(withIssue.color, Muse.config.badge.errorColor);
  assert.equal(withIssue.issues, 1);

  const idle = Muse.badge.compute({
    sessions: [{ conversationId: 'c3', state: 'idle' }],
    healthByTab: {},
    settings: Muse.settings.defaults(),
    config: Muse.config
  });
  assert.equal(idle.text, '');
});

test('diagnostics masking keeps only string lengths while retaining dates, numbers, booleans, and enum codes (REQ-8.10 / U-20)', () => {
  const Muse = load();
  const masked = plain(Muse.masking.maskValue({
    name: 'a very long conversation title',
    when: '2026-11-27T10:00:00.000Z',
    count: 3,
    flag: true,
    uuid: '123e4567-e89b-12d3-a456-426614174000',
    longNumber: '1234567890',
    code: 'selector-missing',
    list: [1, 2, 'hello world'],
    nested: { approvalId: 'abcdef0123456789abcdef01' }
  }, { keepCodes: true }));

  assert.equal(masked.name, '<str:' + 'a very long conversation title'.length + '>');
  assert.equal(masked.when, '2026-11-27T10:00:00.000Z');
  assert.equal(masked.count, 3);
  assert.equal(masked.flag, true);
  assert.equal(masked.uuid, '<uuid>');
  assert.equal(masked.longNumber, '<number>');
  assert.equal(masked.code, 'selector-missing');
  assert.deepEqual(masked.list, [1, 2, '<str:11>']);
  assert.equal(masked.nested.approvalId, '<str:24>');
});

test('notification copy is per-kind boilerplate with no body text beyond the session name (REQ-5.1 / REQ-0.7)', () => {
  const Muse = load();
  const reply = plain(Muse.i18n.compose({ kind: 'reply', sessionName: 'Alpha chat', lang: 'ja' }));
  assert.equal(reply.title, '返信が完了しました');
  assert.equal(reply.body, 'Alpha chat');

  const approval = plain(Muse.i18n.compose({ kind: 'approval', sessionName: 'Alpha', approvalType: 'network', lang: 'ja' }));
  assert.ok(approval.title.indexOf('承認') !== -1);
  assert.ok(approval.body.indexOf('network') !== -1);

  const failure = plain(Muse.i18n.compose({ kind: 'failure', sessionName: 'Alpha', failureCode: 'quota', lang: 'ja' }));
  assert.ok(failure.title.indexOf('制限到達') !== -1);
  assert.notEqual(failure.title, reply.title);

  const aggregate = plain(Muse.i18n.compose({ kind: 'reply', sessionName: 'Alpha', count: 3, lang: 'ja' }));
  assert.ok(aggregate.title.indexOf('3') !== -1, '集約は件数を文面に含める（REQ-2.18）');

  const fallback = plain(Muse.i18n.compose({ kind: 'reply', lang: 'ja' }));
  assert.equal(fallback.body, 'muse.ai');
});

test('disabling notifications stops sound, balloon, and visuals (state and badge remain)', () => {
  const Muse = load();
  const settings = Muse.settings.normalize({ global: { enabled: false } });
  const plan = Muse.notifier.plan({
    kind: 'approval', settings, foreground: false, thresholdMet: true, muted: false
  });
  assert.equal(plan.sound, false);
  assert.equal(plan.balloon, false);
  assert.equal(plan.visual, false);
  assert.ok(plan.reasons.includes('type-disabled'));
});

test('diagnostics masking keeps semantic versions for build identification', () => {
  const Muse = load();
  assert.equal(Muse.masking.maskString('1.0.0'), '1.0.0');
  assert.equal(Muse.masking.maskString('1.0.0-beta'), '<str:10>');
  assert.equal(Muse.masking.maskString('1234567890'), '<number>');
});

test('the badge marks automatic approval while keeping counts and error priority (U-A3 A)', () => {
  const Muse = load();
  const base = Muse.settings.defaults();
  const enabled = Muse.settings.normalize({
    global: { autoApprove: { enabled: true, scope: 'all' } }
  });
  const onlyAuto = Muse.badge.compute({
    sessions: [],
    healthByTab: {},
    settings: enabled,
    config: Muse.config,
    lang: 'ja'
  });
  assert.equal(onlyAuto.text, 'A');
  assert.equal(onlyAuto.color, Muse.config.badge.autoApproveColor);
  assert.ok(onlyAuto.title.indexOf('自動承認') !== -1);

  const withCount = Muse.badge.compute({
    sessions: [{ conversationId: 'c1', state: 'done-unread' }],
    healthByTab: {},
    settings: enabled,
    config: Muse.config,
    lang: 'ja'
  });
  assert.equal(withCount.text, '1');
  assert.equal(withCount.color, Muse.config.badge.autoApproveColor);
  assert.ok(withCount.title.indexOf('自動承認') !== -1);
  assert.ok(withCount.title.indexOf('1') !== -1);

  const withIssue = Muse.badge.compute({
    sessions: [{ conversationId: 'c1', state: 'done-unread' }],
    healthByTab: { 7: { code: 'selector-missing' } },
    settings: enabled,
    config: Muse.config,
    lang: 'ja'
  });
  assert.equal(withIssue.text, '!');
  assert.equal(withIssue.color, Muse.config.badge.errorColor);
  assert.ok(withIssue.title.indexOf('自動承認') !== -1);
  assert.ok(withIssue.title.indexOf('検出異常') !== -1);

  const disabled = Muse.badge.compute({
    sessions: [],
    healthByTab: {},
    settings: base,
    config: Muse.config,
    lang: 'ja'
  });
  assert.equal(disabled.text, '');
  assert.equal(disabled.color, Muse.config.badge.countColor);
});
