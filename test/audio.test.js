'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSandbox, createFakeChrome } = require('./harness');

const AUDIO_FILES = [
  'src/shared/namespace.js',
  'src/shared/constants.js',
  'src/shared/config.js',
  'src/background/audio.js'
];

function setup(options) {
  const opts = options || {};
  let handlerCalls = 0;
  let active = 0;
  let maxActive = 0;
  const fake = createFakeChrome({
    onRuntimeMessage: async (message) => {
      handlerCalls += 1;
      assert.equal(message.type, 'audio-play');
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        if (opts.handler) return await opts.handler(message);
        return { ok: true, reason: 'ok', startedAt: Date.now() };
      } finally {
        active -= 1;
      }
    },
    offscreenFails: opts.offscreenFails
  });
  const sandbox = createSandbox({ files: AUDIO_FILES, chrome: fake.chrome });
  const config = sandbox.Muse.config;
  if (opts.delayMs) {
    const baseHandler = opts.handler;
    fake.chrome.runtime.sendMessage = (message, callback) => {
      handlerCalls += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      setTimeout(() => {
        active -= 1;
        callback(baseHandler ? baseHandler(message) : { ok: true, reason: 'ok', startedAt: Date.now() });
      }, opts.delayMs);
    };
  }
  const player = sandbox.Muse.audio.createPlayer({ chrome: fake.chrome, config, now: () => 5000 });
  return { fake, player, calls: () => handlerCalls, maxActive: () => maxActive, sandbox };
}

test('creates the offscreen document once with AUDIO_PLAYBACK as the only reason (REQ-6.1)', async () => {
  const ctx = setup({});
  const first = await ctx.player.play({ soundId: 'preset:soft-chime', volume: 0.7, kind: 'reply' });
  const second = await ctx.player.play({ soundId: 'preset:bright-bell', volume: 0.5, kind: 'approval' });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(ctx.fake.created.offscreenDocs.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.fake.created.offscreenDocs[0].reasons)), ['AUDIO_PLAYBACK']);
  assert.equal(ctx.calls(), 2);
  assert.equal(ctx.player.getLog().length, 2);
  assert.equal(ctx.player.getLog()[0].soundId, 'preset:bright-bell');
});

test('serializes playback jobs so simultaneous completions never overlap (REQ-6.2)', async () => {
  const ctx = setup({ delayMs: 30, handler: () => ({ ok: true, reason: 'ok', startedAt: 1 }) });
  const results = await Promise.all([
    ctx.player.play({ soundId: 'preset:soft-chime', volume: 0.7, kind: 'reply' }),
    ctx.player.play({ soundId: 'preset:soft-chime', volume: 0.7, kind: 'reply' }),
    ctx.player.play({ soundId: 'preset:alert', volume: 0.7, kind: 'failure' })
  ]);
  assert.equal(results.every((result) => result.ok), true);
  assert.equal(ctx.maxActive(), 1, '同時に 1 再生だけ');
  assert.equal(ctx.player.getLog().length, 3);
});

test('does not treat failed playback as success (REQ-6.1)', async () => {
  const ctx = setup({ handler: () => ({ ok: false, reason: 'play-rejected' }) });
  const result = await ctx.player.play({ soundId: 'preset:soft-chime', volume: 0.7, kind: 'reply' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'play-rejected');
  assert.equal(ctx.player.getLog()[0].ok, false);
});

test('fails with a reason when the offscreen document cannot be created', async () => {
  const ctx = setup({ offscreenFails: true });
  const result = await ctx.player.play({ soundId: 'preset:soft-chime', volume: 0.7, kind: 'reply' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'offscreen-failed');
});

test('synthesizes presets with Web Audio and ships no audio files (REQ-6.4 / U-10)', () => {
  const sandbox = createSandbox({ files: [
    'src/shared/namespace.js',
    'src/shared/constants.js',
    'src/shared/config.js',
    'src/offscreen/offscreen.js'
  ] });
  const presets = Object.keys(sandbox.Muse.offscreen.PRESETS);
  assert.deepEqual(presets.slice().sort(), JSON.parse(JSON.stringify(sandbox.Muse.config.audio.presets)).slice().sort());
  for (const id of presets) assert.equal(typeof sandbox.Muse.offscreen.PRESETS[id], 'function');
  const fs = require('node:fs');
  const path = require('node:path');
  const root = require('./harness').ROOT;
  const sounds = fs.existsSync(path.join(root, 'sounds'));
  assert.equal(sounds, false);
});

test('a late sendMessage callback after timeout still reads runtime.lastError', async () => {
  const fake = createFakeChrome({});
  let lateCallback = null;
  fake.chrome.runtime.sendMessage = (message, callback) => {
    lateCallback = callback;
    return undefined;
  };
  let reads = 0;
  let lastErrorValue = null;
  Object.defineProperty(fake.chrome.runtime, 'lastError', {
    configurable: true,
    get() { reads += 1; return lastErrorValue; }
  });
  const sandbox = createSandbox({ files: AUDIO_FILES, chrome: fake.chrome });
  const config = sandbox.Muse.config;
  config.audio.startConfirmTimeoutMs = 10;
  const player = sandbox.Muse.audio.createPlayer({ chrome: fake.chrome, config, now: () => 5000 });
  const result = await player.play({ soundId: 'preset:soft-chime', volume: 0.7, kind: 'reply' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'offscreen-timeout');
  assert.equal(typeof lateCallback, 'function');
  const before = reads;
  lastErrorValue = { message: 'Could not establish connection. Receiving end does not exist.' };
  lateCallback(undefined);
  assert.equal(reads, before + 1, 'the offscreen callback reads lastError even after timeout');
});
