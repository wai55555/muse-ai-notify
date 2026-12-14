'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSandbox } = require('./harness');

function load() {
  const sandbox = createSandbox({});
  return sandbox.Muse;
}

const plain = (value) => JSON.parse(JSON.stringify(value));

test('default settings follow the REQ-8.1 structure', () => {
  const Muse = load();
  const settings = Muse.settings.defaults();
  assert.deepEqual(plain(Object.keys(settings.types).sort()), ['approval', 'background', 'failure', 'reply'].sort());
  assert.equal(typeof settings.global.enabled, 'boolean');
  assert.deepEqual(plain(settings.global.mute), { all: false, until: null });

  for (const kind of ['reply', 'approval', 'background', 'failure']) {
    const type = settings.types[kind];
    for (const field of ['soundEnabled', 'soundId', 'volume', 'foregroundSound', 'foregroundBalloon', 'priority']) {
      assert.ok(field in type, `${kind}.${field} が無い`);
    }
  }
  assert.equal('minDurationMs' in settings.types.approval, false);
  assert.equal('minDurationMs' in settings.types.failure, false);
  assert.equal('visual' in settings.types.failure, false);
  assert.equal(settings.types.reply.minDurationMs, 0);
  assert.equal(settings.types.background.minDurationMs, 0);
  const sounds = ['reply', 'approval', 'background', 'failure'].map((kind) => settings.types[kind].soundId);
  assert.equal(new Set(sounds).size, 4);
});

test('normalize falls back to defaults for broken values and missing keys (REQ-8.2)', () => {
  const Muse = load();
  const normalized = Muse.settings.normalize({
    global: { enabled: 'yes', mute: { all: 1, until: 'later' } },
    types: {
      reply: { soundEnabled: 'no', volume: 42, priority: 99, minDurationMs: -5, visual: 'x' },
      approval: { soundId: 5 },
      background: null,
      failure: { visual: true, minDurationMs: 1000 }
    }
  });
  assert.equal(normalized.global.enabled, true);
  assert.deepEqual(plain(normalized.global.mute), { all: false, until: null });
  assert.equal(normalized.types.reply.soundEnabled, true);
  assert.equal(normalized.types.reply.volume, 1);
  assert.equal(normalized.types.reply.priority, 2);
  assert.equal(normalized.types.reply.minDurationMs, 0);
  assert.equal(normalized.types.reply.visual, true);
  assert.equal(typeof normalized.types.approval.soundId, 'string');
  assert.equal('minDurationMs' in normalized.types.failure, false);
  assert.equal('visual' in normalized.types.failure, false);
});

test('normalize is idempotent', () => {
  const Muse = load();
  const once = Muse.settings.normalize({ types: { reply: { volume: 0.2, minDurationMs: 1234 } } });
  const twice = Muse.settings.normalize(once);
  assert.deepEqual(plain(twice), plain(once));
});

test('migrates legacy flat settings (REQ-8.2)', () => {
  const Muse = load();
  const migrated = Muse.settings.normalize({
    enabled: false,
    volume: 0.4,
    selectedSound: 'soft-tap.wav',
    notifyOnActiveTab: false,
    showSystemNotification: false,
    minWorkingSeconds: 15
  });
  assert.equal(migrated.global.enabled, false);
  assert.equal(migrated.types.reply.volume, 0.4);
  assert.equal(migrated.types.reply.soundId, 'preset:soft-chime', '旧プリセット名は現行へ寄せる');
  assert.equal(migrated.types.reply.foregroundSound, false);
  assert.equal(migrated.types.reply.foregroundBalloon, false);
  assert.equal(migrated.types.reply.minDurationMs, 15000);
  assert.equal(migrated.types.background.minDurationMs, 15000);
});

test('mute checks distinguish global and timed mutes (REQ-6.11 / REQ-1.13)', () => {
  const Muse = load();
  const base = Muse.settings.defaults();
  const now = 1_000_000;

  assert.equal(Muse.settings.isMuted(base, now), false);

  const all = Muse.settings.normalize({ global: { mute: { all: true, until: null } } });
  assert.equal(Muse.settings.isMuted(all, now), true);
  assert.equal(Muse.settings.muteRemainingMs(all, now), 0);

  const timed = Muse.settings.normalize({ global: { mute: { all: false, until: now + 60_000 } } });
  assert.equal(Muse.settings.isMuted(timed, now), true);
  assert.equal(Muse.settings.muteRemainingMs(timed, now), 60_000);
  assert.equal(Muse.settings.needsMuteExpiry(timed, now), false);
  assert.equal(Muse.settings.needsMuteExpiry(timed, now + 61_000), true);
});

test('typeSettings never throws for unknown kinds', () => {
  const Muse = load();
  const settings = Muse.settings.defaults();
  const value = Muse.settings.typeSettings(settings, 'unknown-kind');
  assert.equal(typeof value.volume, 'number');
});

test('unknown sound ids fall back to defaults while custom: ids are kept (REQ-6.5 / REQ-6.6)', () => {
  const Muse = load();
  const normalized = Muse.settings.normalize({
    types: {
      reply: { soundId: 'bogus.wav' },
      approval: { soundId: 'custom:snd-1' }
    }
  });
  assert.equal(normalized.types.reply.soundId, Muse.settings.defaults().types.reply.soundId);
  assert.equal(normalized.types.approval.soundId, 'custom:snd-1');
  const preset = Muse.settings.defaults().types.background.soundId;
  assert.equal(Muse.settings.normalize({ types: { background: { soundId: preset } } }).types.background.soundId, preset);
});

test('notifies for short replies by default (threshold 0, user decision)', () => {
  const Muse = load();
  const settings = Muse.settings.normalize({});
  assert.equal(settings.types.reply.minDurationMs, 0);
  assert.equal(settings.types.background.minDurationMs, 0);

  const plan = Muse.notifier ? null : null;
  void plan;

  const withThreshold = Muse.settings.normalize({ types: { reply: { minDurationMs: 15000 } } });
  assert.equal(withThreshold.types.reply.minDurationMs, 15000);
});

test('migrates the v1 default threshold (5s) to the new default (0) (settings schema v3)', () => {
  const Muse = load();
  assert.equal(Muse.settings.VERSION, 5);

  const migrated = Muse.settings.normalize({
    version: 1,
    types: {
      reply: { minDurationMs: 5000, volume: 0.4 },
      background: { minDurationMs: 5000 },
      approval: { soundId: 'preset:bright-bell' }
    }
  });
  assert.equal(migrated.types.reply.minDurationMs, 0);
  assert.equal(migrated.types.background.minDurationMs, 0);
  assert.equal(migrated.types.reply.volume, 0.4, '他の設定は保持する');
  assert.equal(migrated.version, 5);

  const explicit = Muse.settings.normalize({
    version: 1,
    types: { reply: { minDurationMs: 15000 }, background: { minDurationMs: 3000 } }
  });
  assert.equal(explicit.types.reply.minDurationMs, 15000);
  assert.equal(explicit.types.background.minDurationMs, 3000);
});

test('auto-approve settings default OFF and normalize invalid scopes to network (schema v3)', () => {
  const Muse = load();
  const defaults = Muse.settings.defaults();
  assert.equal(Muse.settings.VERSION, 5);
  assert.deepEqual(plain(defaults.global.autoApprove), { enabled: false, scope: 'network' });

  const enabled = Muse.settings.normalize({ global: { autoApprove: { enabled: true, scope: 'all' } } });
  assert.deepEqual(plain(enabled.global.autoApprove), { enabled: true, scope: 'all' });

  const broken = Muse.settings.normalize({ global: { autoApprove: { enabled: 'yes', scope: 'everything' } } });
  assert.deepEqual(plain(broken.global.autoApprove), { enabled: false, scope: 'network' });

  const missing = Muse.settings.normalize({ global: { enabled: true } });
  assert.deepEqual(plain(missing.global.autoApprove), { enabled: false, scope: 'network' });
  assert.equal(missing.version, 5);

  const wrongType = Muse.settings.normalize({ global: { listContinuation: { enabled: 'false' } } });
  assert.deepEqual(plain(wrongType.global.listContinuation), { enabled: true }, 'a non-boolean falls back to the default ON');

  const migrated = Muse.settings.normalize({
    version: 4,
    global: { promptHistory: { enabled: false } }
  });
  assert.equal(migrated.version, 5);
  assert.deepEqual(plain(migrated.global.promptHistory), { enabled: false }, 'existing values are preserved');
  assert.deepEqual(plain(migrated.global.listContinuation), { enabled: true }, 'a missing field gets the default ON');
});

test('prompt history settings default ON in schema v4', () => {
  const Muse = load();
  assert.deepEqual(plain(Muse.settings.defaults().global.promptHistory), { enabled: true });
  const caught = Muse.settings.normalize({ global: { promptHistory: { enabled: true } } });
  assert.deepEqual(plain(caught.global.promptHistory), { enabled: true });
  const off = Muse.settings.normalize({ global: { promptHistory: { enabled: false } } });
  assert.deepEqual(plain(off.global.promptHistory), { enabled: false });
  const broken = Muse.settings.normalize({ global: { promptHistory: { enabled: 'yes' } } });
  assert.deepEqual(plain(broken.global.promptHistory), { enabled: true });
  const missing = Muse.settings.normalize({ global: { enabled: true } });
  assert.deepEqual(plain(missing.global.promptHistory), { enabled: true });
});

test('list continuation settings default ON in schema v5', () => {
  const Muse = load();
  assert.deepEqual(plain(Muse.settings.defaults().global.listContinuation), { enabled: true });
  const off = Muse.settings.normalize({ global: { listContinuation: { enabled: false } } });
  assert.deepEqual(plain(off.global.listContinuation), { enabled: false });
  const missing = Muse.settings.normalize({ global: { enabled: true } });
  assert.deepEqual(plain(missing.global.listContinuation), { enabled: true });
  assert.equal(missing.version, 5);

  const wrongType = Muse.settings.normalize({ global: { listContinuation: { enabled: 'false' } } });
  assert.deepEqual(plain(wrongType.global.listContinuation), { enabled: true }, 'a non-boolean falls back to the default ON');

  const migrated = Muse.settings.normalize({
    version: 4,
    global: { promptHistory: { enabled: false } }
  });
  assert.equal(migrated.version, 5);
  assert.deepEqual(plain(migrated.global.promptHistory), { enabled: false }, 'existing values are preserved');
  assert.deepEqual(plain(migrated.global.listContinuation), { enabled: true }, 'a missing field gets the default ON');
});
