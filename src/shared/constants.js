// Enum-like constants: kinds, states, failure/health codes, message types, storage keys.

(function defineConstants(globalScope) {
  'use strict';
  const Muse = globalScope.Muse;

  const KIND = Object.freeze({
    REPLY: 'reply',
    APPROVAL: 'approval',
    BACKGROUND: 'background',
    FAILURE: 'failure'
  });

  const COMPLETION_KINDS = Object.freeze([KIND.REPLY, KIND.BACKGROUND]);

  const CONFIG_KINDS = Object.freeze([KIND.REPLY, KIND.APPROVAL, KIND.BACKGROUND, KIND.FAILURE]);

  const STATE = Object.freeze({
    IDLE: 'idle',
    RUNNING: 'running',
    WAITING: 'waiting',
    DONE_UNREAD: 'done-unread'
  });

  const FAILURE_CODE = Object.freeze({
    QUOTA: 'quota',
    REFUSAL: 'refusal',
    DELIVERY_UNCONFIRMED: 'delivery-unconfirmed',
    TYPE_MISMATCH: 'type-mismatch',
    CANCELLED_SYSTEM: 'cancelled-system',
    STALLED: 'stalled'
  });

  const HEALTH_CODE = Object.freeze({
    OK: 'ok',
    SELECTOR_MISSING: 'selector-missing',
    DEAD_SHELL: 'dead-shell',
    TAB_GONE: 'tab-gone',
    ORPHAN_DETECTED: 'orphan-detected',
    PROVIDER_UNAVAILABLE: 'provider-unavailable'
  });

  const SUPPRESS = Object.freeze({
    MUTED: 'muted',
    TYPE_DISABLED: 'type-disabled',
    FOREGROUND_SOUND: 'foreground-sound',
    FOREGROUND_BALLOON: 'foreground-balloon',
    BELOW_THRESHOLD: 'below-threshold',
    STOPPED_BY_USER: 'stopped-by-user',
    DEDUPE: 'dedupe',
    AGGREGATED: 'aggregated',
    NOT_ARMED: 'not-armed',
    UNDETERMINED: 'undetermined'
  });

  const ROUTE = Object.freeze({
    RPC: 'rpc',
    BRIDGE: 'bridge',
    DOM: 'dom',
    NONE: 'none'
  });

  const MSG = Object.freeze({
    // content -> SW
    CONTENT_READY: 'content-ready',
    DOM_SNAPSHOT: 'dom-snapshot',
    PUSH_WAKE: 'push-wake',
    DOM_APPROVALS: 'dom-approvals',
    USER_STOP: 'user-stop',
    ROWS: 'rows',
    SIDEBAR_STATES_REQUEST: 'sidebar-states-request',
    VISIBILITY: 'visibility',
    CONTENT_HEALTH: 'content-health',
    UNDETERMINED: 'undetermined',
    // SW -> content
    SIDEBAR_STATES: 'sidebar-states',
    VISUAL_FLAG: 'visual-flag',
    PROBE_VISIBILITY: 'probe-visibility',
    APPLY_VISUAL: 'apply-visual',
    PING: 'ping',
    // SW -> MAIN world (executeScript args use OP instead; these are postMessage)
    MAIN_WAKE: 'muse-ext-wake',
    // SW <-> offscreen
    AUDIO_PLAY: 'audio-play',
    AUDIO_STOP: 'audio-stop',
    AUDIO_RESULT: 'audio-result',
    AUDIO_PRESETS: 'audio-presets',
    // popup -> SW
    POPUP_GET_STATE: 'popup-get-state',
    POPUP_GET_SETTINGS: 'popup-get-settings',
    POPUP_SET_SETTINGS: 'popup-set-settings',
    POPUP_TEST: 'popup-test',
    POPUP_MUTE: 'popup-mute',
    POPUP_DIAGNOSTICS: 'popup-diagnostics',
    POPUP_RECONCILE: 'popup-reconcile',
    POPUP_CLEAR_UNREAD: 'popup-clear-unread',
    POPUP_PROBE: 'popup-probe',
    POPUP_AUTO_APPROVE_PROBE: 'popup-auto-approve-probe'
  });

  const STORAGE_KEY = Object.freeze({
    SETTINGS: 'settings',
    JOURNAL: 'sessionJournal',
    SEEN: 'seenEvents',
    THREAD_NAMES: 'threadNameMap',
    CUSTOM_SOUNDS: 'customSounds',
    AUTO_APPROVE_STATE: 'autoApproveState',
    SESSION_STATE: 'runtimeState'
  });

  const SESSION_KEY = Object.freeze({
    PENDING_BY_TAB: 'pendingByTab',
    HEALTH_BY_TAB: 'healthByTab',
    NOTIFICATION_MAP: 'notificationMap',
    BADGE: 'badge',
    AGGREGATION: 'aggregationBuffer',
    UNREAD: 'unreadByConversation',
    UNDETERMINED: 'undeterminedByConversation',
    PLAYBACK_LOG: 'playbackLog',
    SUPPRESS_LOG: 'suppressLog',
    SUPPRESSED_APPROVALS: 'suppressedApprovals',
    AUTO_APPROVE_DISCARDABLE: 'autoApproveDiscardableTabs',
    TAB_DIAGNOSTICS: 'tabDiagnostics',
    LEADER: 'leaderStamp'
  });

  Muse.constants = {
    KIND,
    COMPLETION_KINDS,
    CONFIG_KINDS,
    STATE,
    FAILURE_CODE,
    HEALTH_CODE,
    SUPPRESS,
    ROUTE,
    MSG,
    STORAGE_KEY,
    SESSION_KEY
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
