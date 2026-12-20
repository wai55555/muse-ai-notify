// Offscreen audio orchestration and serialized playback.

(function defineAudioPlayer(globalScope) {
  'use strict';
  const Muse = globalScope.Muse;

  const OFFSCREEN_URL = 'src/offscreen/offscreen.html';

  function createPlayer(deps) {
    const chromeApi = deps.chrome;
    const cfg = deps.config || Muse.config;
    const now = deps.now || (() => Date.now());
    const logLimit = (cfg.diagnostics && cfg.diagnostics.playbackLogLimit) || 20;

    let createPromise = null;
    let chain = Promise.resolve();
    const log = [];

    async function hasOffscreen() {
      if (chromeApi.runtime && typeof chromeApi.runtime.getContexts === 'function') {
        const contexts = await chromeApi.runtime.getContexts({
          contextTypes: ['OFFSCREEN_DOCUMENT'],
          documentUrls: [chromeApi.runtime.getURL(OFFSCREEN_URL)]
        });
        return Array.isArray(contexts) && contexts.length > 0;
      }
      if (chromeApi.runtime && typeof chromeApi.runtime.getContexts !== 'function' && chromeApi.offscreen) {
        return false;
      }
      return false;
    }

    async function ensureOffscreen() {
      if (!chromeApi.offscreen || typeof chromeApi.offscreen.createDocument !== 'function') {
        throw new Error('offscreen-unavailable');
      }
      if (await hasOffscreen()) return true;
      if (createPromise) return createPromise;
      createPromise = Promise.resolve().then(async () => {
        try {
          await chromeApi.offscreen.createDocument({
            url: OFFSCREEN_URL,
            reasons: ['AUDIO_PLAYBACK'],
            justification: 'Play notification sounds (audio output only)'
          });
        } catch (err) {
          const message = err && err.message ? String(err.message) : '';
          if (message.indexOf('single offscreen') === -1 && message.indexOf('already') === -1) {
            throw err;
          }
        }
        return true;
      }).finally(() => {
        createPromise = null;
      });
      return createPromise;
    }

    function record(entry) {
      log.unshift(entry);
      if (log.length > logLimit) log.length = logLimit;
      return entry;
    }

    function sendToOffscreen(message, timeoutMs) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error('offscreen-timeout'));
        }, timeoutMs);
        try {
          chromeApi.runtime.sendMessage(message, (response) => {
            const lastError = chromeApi.runtime.lastError;
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (lastError) {
              reject(new Error('offscreen-error'));
              return;
            }
            resolve(response || { ok: false, reason: 'empty-response' });
          });
        } catch (err) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
    }

    function play(job) {
      const run = async () => {
        const at = now();
        const entry = { at, kind: job.kind, soundId: job.soundId, ok: false, reason: 'not-started' };
        try {
          await ensureOffscreen();
          const response = await sendToOffscreen({
            type: Muse.constants.MSG.AUDIO_PLAY,
            soundId: job.soundId,
            volume: typeof job.volume === 'number' ? job.volume : 0.7,
            kind: job.kind
          }, cfg.audio.startConfirmTimeoutMs);
          entry.ok = !!response.ok;
          entry.reason = response.reason || (response.ok ? 'ok' : 'failed');
          entry.startedAt = response.startedAt || null;
        } catch (err) {
          entry.ok = false;
          entry.reason = err && err.message ? String(err.message) : 'unknown';
        }
        record(entry);
        return entry;
      };
      const result = chain.then(run, run);
      chain = result.catch(() => {});
      return result;
    }

    function getLog() {
      return log.slice();
    }

    return { play, ensureOffscreen, getLog, OFFSCREEN_URL };
  }

  Muse.audio = { createPlayer, OFFSCREEN_URL };
})(typeof globalThis !== 'undefined' ? globalThis : this);
