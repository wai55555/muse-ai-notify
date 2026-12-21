// Provisional timings and the Phase 0 mapping. Every tunable lives here.

(function defineConfig(globalScope) {
  'use strict';
  const Muse = globalScope.Muse;

  const config = {
    driving: {
      pushWakeDebounceMs: 100,
      contentPollMs: 3000,
      alarmScanMinutes: 0.5,
      idleAlarmOnly: true,
      tabCoordination: true,
      leaderFreshMs: 10000,
      observerDebounceMs: 250,
      injectionTimeoutMs: 15000,
      readFailureLimit: 3,
      preventDiscard: false,
      reinjectAfterFailures: 1,
      reinjectRetryMs: 60000,
      reinjectSettleMs: 400,
      pingTimeoutMs: 2000,
      lifecycleCheckMs: 15000
    },

    reply: {
      textStableStartedMs: 1200,
      textStableNotStartedMs: 2500,
      minTextLength: 1,
      stopAbsentGraceMs: 2000,
      busyUpperBoundMs: 30 * 60 * 1000
    },

    media: {
      stableMs: 1500,
      imageMinNaturalWidth: 0,
      imageMinNaturalHeight: 0,
      videoMinReadyState: 2,
      videoWaitMs: 240000,
      imageWaitMs: 60000
    },

    approval: {
      backgroundQuietMs: 20000,
      domFallbackOnly: true,
      settleMs: 400
    },

    rpc: {
      approvalRequest: 'egress.approvals',
      taskRequestCandidates: [
        'egress.tasks',
        'egress.task_status',
        'tasks.list',
        'egress.background_tasks'
      ],
      pushEvents: ['approvals.snapshot', 'task.status'],
      extraPushEvents: ['agent.status', 'activity.updated'],
      messageDoneEvents: ['delta.message_done'],
      sourceTag: 'muse-ai-notify',
      bridgeRouteEnabled: false,
      initRefreshMs: 300000,
      taskRetryMs: 600000
    },

    failure: {
      deliveryUnconfirmedMs: 1500,
      refusalMs: 1200,
      typeMismatchMs: 1800,
      quotaMs: 1200,
      cancelledSystemMs: 1200,
      recoveryWindowMs: 4000,
      stalledMs: 30 * 60 * 1000       // REQ-2.8
    },

    notification: {
      aggregateWindowMs: 3000,
      aggregateKinds: ['reply', 'background'],
      completionClearMs: 5000,
      failureClearMs: 5000,
      requireInteractionForApproval: false,
      iconByKind: true,
      priorityByKind: true,
      maxAggregateCount: 20
    },

    visual: {
      faviconEnabled: true,
      titleFallback: true,
      runningLifecycle: false
    },

    badge: {
      includeWaiting: false,
      muteMarker: false,
      errorColor: '#dc2626',
      countColor: '#2563eb',
      autoApproveColor: '#7c3aed',
      autoApproveMarker: 'A'
    },

    health: {
      missingMs: 60000,
      deadShellMinTextLength: 40,
      snapshotSilenceMs: 60000,
      tabGoneAfterFailures: 3
    },

    sidebar: {
      nameLearningHoldMs: 1000,
      showIdle: false,
      suppressDuplicateNames: true    // REQ-4.5
    },

    audio: {
      playTimeoutMs: 5000,
      startConfirmTimeoutMs: 3000,
      maxCustomBytes: 5 * 1024 * 1024, // REQ-6.7（5MB）
      maxCustomTotalBytes: 15 * 1024 * 1024,
      maxCustomCount: 10,
      acceptedTypes: ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/ogg'],
      acceptedExtensions: ['mp3', 'wav', 'ogg'],
      presets: ['preset:soft-chime', 'preset:bright-bell', 'preset:low-pulse', 'preset:alert'],
      muteDurationsMin: [15, 30, 60],
      shortcutMuteMinutes: 15
    },

    diagnostics: {
      playbackLogLimit: 20,
      suppressLogLimit: 20,
      stringMaskThreshold: 20,
      maxDomTextChars: 0
    },

    autoApprove: {
      retryMs: 60000,
      runDeadlineMs: 60000,
      maxPerRun: 20,
      authorizationMs: 5000,
      defaultScope: 'network'
    },

    promptHistory: {
      maxEntries: 50,
      maxChars: 1000000,
      maxIds: 500
    },

    listContinuation: {
      markerDelayMs: 0,
      verifyDelayMs: 300,
      checkpointDelaysMs: [300, 1000, 2000, 5000]
    },

    thresholds: {
      defaultReplyMs: 0,
      defaultBackgroundMs: 0,
      applyToApproval: false,
      parkDuringApproval: true,
      useMinDelta: false
    },

    settings: {
      storageKey: 'settings',
      exportImport: false,
      dryRunOnboarding: false
    }
  };

  const phase0Map = {
    'P-0': ['driving', 'reply', 'visual'],
    'P-1': ['approval', 'background'],
    'P-2': ['reply'],
    'P-3': ['approval', 'background'],
    'P-4': ['approval'],
    'P-5': ['approval'],
    'P-6': ['reply'],
    'P-7': ['reply'],
    'P-8': ['sidebar'],
    'P-9': ['approval'],
    'P-10': ['visual'],
    'P-11': ['media'],
    'P-12': ['driving'],
    'P-13': ['driving'],
    'P-14': ['failure'],
    'P-15': ['reply'],
    'P-16': ['approval', 'reply']
  };

  Muse.config = config;
  Muse.phase0Map = Object.freeze(phase0Map);
})(typeof globalThis !== 'undefined' ? globalThis : this);
