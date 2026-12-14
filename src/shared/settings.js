// Settings schema, defaults, normalization, legacy migration, and mute helpers.

(function defineSettings(globalScope) {
  'use strict';
  const Muse = globalScope.Muse;
  const { KIND, CONFIG_KINDS } = Muse.constants;

  const SETTINGS_VERSION = 5;

  function typeDefaults(kind) {
    const base = {
      soundEnabled: true,
      soundId: 'preset:soft-chime',
      volume: 0.7,
      foregroundSound: true,
      foregroundBalloon: true,
      visual: true,
      priority: 1
    };
    if (kind === KIND.APPROVAL) {
      return Object.assign({}, base, {
        soundId: 'preset:bright-bell',
        priority: 2,
        visual: true
      });
    }
    if (kind === KIND.BACKGROUND) {
      return Object.assign({}, base, {
        soundId: 'preset:low-pulse',
        minDurationMs: Muse.config.thresholds.defaultBackgroundMs
      });
    }
    if (kind === KIND.REPLY) {
      return Object.assign({}, base, {
        soundId: 'preset:soft-chime',
        minDurationMs: Muse.config.thresholds.defaultReplyMs
      });
    }
    const failure = Object.assign({}, base, {
      soundId: 'preset:alert',
      priority: 1
    });
    delete failure.visual;
    return failure;
  }

  function defaults() {
    const types = {};
    for (const kind of CONFIG_KINDS) types[kind] = typeDefaults(kind);
    return {
      version: SETTINGS_VERSION,
      global: {
        enabled: true,
        onboarded: false,
        onboardedAt: null,
        mute: { all: false, until: null },
        theme: 'auto',
        autoApprove: { enabled: false, scope: 'network' },
        promptHistory: { enabled: true },
        listContinuation: { enabled: true }
      },
      types
    };
  }

  const clampNumber = (value, min, max, fallback) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    if (value < min) return min;
    if (value > max) return max;
    return value;
  };

  const asBool = (value, fallback) => (typeof value === 'boolean' ? value : fallback);
  const asString = (value, fallback, allowed) => {
    if (typeof value !== 'string') return fallback;
    if (allowed && allowed.indexOf(value) === -1 && value.indexOf('custom:') !== 0) return fallback;
    return value;
  };

  const isPlainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

  function migrateLegacy(raw) {
    if (!isPlainObject(raw)) return {};
    const migrated = {};
    if (typeof raw.enabled === 'boolean') {
      migrated.global = { enabled: raw.enabled };
      migrated.types = {};
    }
    const hasFlatType = typeof raw.volume === 'number' || typeof raw.selectedSound === 'string'
      || typeof raw.notifyOnActiveTab === 'boolean' || typeof raw.showSystemNotification === 'boolean'
      || typeof raw.minWorkingSeconds === 'number';
    if (hasFlatType) {
      migrated.types = {};
      let sound;
      if (typeof raw.selectedSound === 'string') {
        const presets = (Muse.config.audio && Muse.config.audio.presets) || [];
        const asId = raw.selectedSound.indexOf('preset:') === 0 || raw.selectedSound.indexOf('custom:') === 0
          ? raw.selectedSound
          : 'preset:' + raw.selectedSound.replace(/\.(wav|mp3|ogg)$/i, '');
        const legacyMap = {
          'preset:soft-tap': 'preset:soft-chime',
          'preset:chime': 'preset:soft-chime',
          'preset:ding': 'preset:bright-bell',
          'preset:bell': 'preset:bright-bell',
          'preset:pulse': 'preset:low-pulse'
        };
        sound = legacyMap[asId] || (presets.indexOf(asId) !== -1 || asId.indexOf('custom:') === 0
          ? asId
          : (presets[0] || 'preset:soft-chime'));
      }
      for (const kind of CONFIG_KINDS) {
        const patch = {};
        if (typeof raw.volume === 'number') patch.volume = raw.volume;
        if (sound) patch.soundId = sound;
        if (typeof raw.notifyOnActiveTab === 'boolean') patch.foregroundSound = raw.notifyOnActiveTab;
        if (typeof raw.showSystemNotification === 'boolean') patch.foregroundBalloon = raw.showSystemNotification;
        if (typeof raw.minWorkingSeconds === 'number' && kind !== KIND.APPROVAL && kind !== KIND.FAILURE) {
          patch.minDurationMs = Math.round(raw.minWorkingSeconds * 1000);
        }
        migrated.types[kind] = patch;
      }
    }
    if (typeof raw.muted === 'boolean' || typeof raw.muteAll === 'boolean') {
      migrated.global = Object.assign({}, migrated.global, {
        mute: { all: !!(raw.muted || raw.muteAll), until: raw.muteUntil || null }
      });
    }
    return migrated;
  }

  function normalize(raw) {
    const base = defaults();
    const legacy = migrateLegacy(raw);
    const source = isPlainObject(raw) ? raw : {};
    const merged = {
      version: SETTINGS_VERSION,
      global: Object.assign({}, base.global, legacy.global || {}, isPlainObject(source.global) ? source.global : {}),
      types: {}
    };

    // global
    merged.global.enabled = asBool(merged.global.enabled, true);
    merged.global.onboarded = asBool(merged.global.onboarded, false);
    merged.global.onboardedAt = typeof merged.global.onboardedAt === 'number'
      ? merged.global.onboardedAt : null;
    const mute = isPlainObject(merged.global.mute) ? merged.global.mute : {};
    merged.global.mute = {
      all: asBool(mute.all, false),
      until: typeof mute.until === 'number' && Number.isFinite(mute.until) ? mute.until : null
    };
    merged.global.theme = asString(merged.global.theme, 'auto', ['auto', 'light', 'dark']);
    // Auto-approve (v1.1): default OFF; only the popup writes `enabled`.
    const auto = isPlainObject(merged.global.autoApprove) ? merged.global.autoApprove : {};
    merged.global.autoApprove = {
      enabled: asBool(auto.enabled, false),
      scope: asString(auto.scope, 'network', ['network', 'all'])
    };
    // Prompt history (v1.2): default ON; text stays in the content script only.
    const promptHistory = isPlainObject(merged.global.promptHistory) ? merged.global.promptHistory : {};
    merged.global.promptHistory = {
      enabled: asBool(promptHistory.enabled, true)
    };
    // List continuation (v1.3): default ON.
    const listContinuation = isPlainObject(merged.global.listContinuation) ? merged.global.listContinuation : {};
    merged.global.listContinuation = {
      enabled: asBool(listContinuation.enabled, true)
    };

    // types
    const rawTypes = Object.assign({}, legacy.types || {}, isPlainObject(source.types) ? source.types : {});
    for (const kind of CONFIG_KINDS) {
      const defaultsForKind = base.types[kind];
      const coin = isPlainObject(rawTypes[kind]) ? rawTypes[kind] : {};
      const outType = {
        soundEnabled: asBool(coin.soundEnabled, defaultsForKind.soundEnabled),
        soundId: asString(coin.soundId, defaultsForKind.soundId,
          (Muse.config.audio && Muse.config.audio.presets) || []),
        volume: clampNumber(coin.volume, 0, 1, defaultsForKind.volume),
        foregroundSound: asBool(coin.foregroundSound, defaultsForKind.foregroundSound),
        foregroundBalloon: asBool(coin.foregroundBalloon, defaultsForKind.foregroundBalloon),
        priority: Math.round(clampNumber(coin.priority, -2, 2, defaultsForKind.priority))
      };
      if (kind !== KIND.FAILURE) {
        outType.visual = asBool(coin.visual, defaultsForKind.visual);
      } else {
        delete outType.visual;
      }
      if (kind !== KIND.APPROVAL && kind !== KIND.FAILURE) {
        outType.minDurationMs = Math.round(clampNumber(coin.minDurationMs, 0, 600000, defaultsForKind.minDurationMs));
      }
      merged.types[kind] = outType;
    }

    if (isPlainObject(raw) && raw.version === 1 && isPlainObject(raw.types)) {
      for (const kind of [KIND.REPLY, KIND.BACKGROUND]) {
        const stored = isPlainObject(raw.types[kind]) ? raw.types[kind] : null;
        if (stored && stored.minDurationMs === 5000) {
          merged.types[kind].minDurationMs = kind === KIND.REPLY
            ? Muse.config.thresholds.defaultReplyMs
            : Muse.config.thresholds.defaultBackgroundMs;
        }
      }
    }

    merged.version = SETTINGS_VERSION;
    return merged;
  }

  function isMuted(settings, now) {
    const mute = settings && settings.global && settings.global.mute;
    if (!mute) return false;
    if (mute.all) return true;
    return typeof mute.until === 'number' && mute.until > now;
  }

  function needsMuteExpiry(settings, now) {
    const mute = settings && settings.global && settings.global.mute;
    if (!mute || mute.all) return false;
    return typeof mute.until === 'number' && mute.until <= now;
  }

  function muteRemainingMs(settings, now) {
    const mute = settings && settings.global && settings.global.mute;
    if (!mute || mute.all) return 0;
    if (typeof mute.until !== 'number') return 0;
    return Math.max(0, mute.until - now);
  }

  function typeSettings(settings, kind) {
    const types = (settings && settings.types) || {};
    return types[kind] || types[KIND.FAILURE] || defaults().types[kind];
  }

  Muse.settings = {
    VERSION: SETTINGS_VERSION,
    defaults,
    normalize,
    migrateLegacy,
    isMuted,
    needsMuteExpiry,
    muteRemainingMs,
    typeSettings,
    typeDefaults
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
