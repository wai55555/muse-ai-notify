// Single source of truth for DOM selectors and label vocabularies (REQ-3.22).

(function defineSelectors(globalScope) {
  'use strict';
  const Muse = globalScope.Muse;

  const selectors = Object.freeze({
    chatMessagesAnchor: '[aria-label="Chat messages"]',
    messageLog: '[role="log"][aria-label="Chat messages"]',
    chatAnchorCandidates: [
      '[aria-label="Chat messages"]',
      '[role="log"]',
      '[data-message-item]'
    ],
    messageLogCandidates: [
      '[role="log"][aria-label="Chat messages"]',
      '[data-testid="hatch-message-list"]',
      '[role="log"]',
      '[data-hatch-message-list]'
    ],
    messageItem: '[data-message-item]',
    messageRoleAttr: 'data-message-role',
    messageIdAttr: 'data-message-id',
    assistantRole: 'assistant',
    userRole: 'user',

    composerRoot: '[data-hatch-composer-root]',
    composerChrome: '[data-hatch-composer-chrome]',
    composerEditable: 'textarea, [contenteditable="true"], [role="textbox"]',
    composerAttachment: '[data-testid*="attachment"], [data-hatch-attachment], [data-attachment-id]',
    stopButton: '[data-testid="hatch-composer-stop-button"]',
    progressbar: '[role="progressbar"]',
    ariaBusyAttr: 'aria-busy',
    inactiveAncestors: '[inert], [aria-hidden="true"]',

    approvalStack: '[data-hatch-composer-approval-stack]',
    approvalCard: '[data-testid="hatch-inline-approval-card"]',
    backgroundApprovalSurface: '[data-hatch-background-approval-surface="true"]',
    approvalSurfaceAttr: 'data-hatch-approval-surface',
    approvalPrimaryAction: '[data-hatch-approval-primary-action="true"]',
    approvalsPanelTabCandidates: '[role="tab"], [role="button"], button',
    approvalPanelPreviewRow: 'button[aria-expanded="false"]',

    responseErrorNotice: '[data-testid="assistant-response-error-notice"]',
    statusPill: '[data-hatch-avatar-accessory="status-pill"]',
    statusLeafSelector: '[data-testid*="status"], [role="status"], [data-hatch-status]',

    threadRow: '[data-testid="hatch-thread-row"][data-slot="context-menu-trigger"]',
    threadRowAny: '[data-testid="hatch-thread-row"]',
    threadRowTitleChild: '[title]',
    threadRowActive: '[aria-current="page"], [data-active="true"]',
    paneThreadIdSelector: '[data-hatch-thread-id], [data-thread-id], [data-route-key]',

    mediaVideo: '[data-hatch-video-wrapper]',
    mediaVideoSrcAttr: 'data-hatch-video-src',
    mediaImage: '[data-testid="hatch-chat-attachment-presentation-image"] img',
    mediaAny: '[data-hatch-video-wrapper], [data-testid="hatch-chat-attachment-presentation-image"] img',
    mediaLoadingIndicator: '[role="progressbar"]',

    appShell: '[data-hatch-shell-hydration-state]',
    shellHydratedValue: 'hydrated',
    main: 'main',

    /* ---- favicon / title（§7.2） ---- */
    faviconLink: 'link[rel~="icon"]',
    titleElement: 'title',

    rowStateAttr: 'data-muse-ext-state',
    rowAmbiguousAttr: 'data-muse-ext-ambiguous',
    rowIdAttr: 'data-muse-ext-conversation-id',
    styleElementId: 'muse-ext-style'
  });

  const patterns = Object.freeze({
    denyButtonLabels: [
      'deny', 'deny once', 'decline', 'reject', 'cancel', 'dismiss', 'no thanks',
      '拒否', '拒否する', '送信しない', 'キャンセル', '許可しない', '不同意',
      '拒绝', '拒絕', '取消', '不允许',
      'refuser', 'ablehnen', 'rechazar', 'rifiuta', 'recusar', 'weigeren'
    ],
    allowButtonLabels: [
      'allow', 'allow once', 'always allow', 'approve', 'accept', 'continue', 'confirm', 'ok',
      '許可', '許可する', '常に許可', '承認', '続行', '確認',
      '允许', '允許', '批准', '同意', '批准工具',
      'autoriser', 'zulassen', 'permitir', 'consenti', 'permitir'
    ],
    approvalClues: [
      'approval', 'approve', 'permission', 'requires', 'request', 'review',
      '承認', '承認待ち', '許可', '権限', 'リクエスト', '確認',
      '批准', '审批', '审批助手', '工具', '权限',
      'approbation', 'genehmigung', 'aprobación', 'approvazione', 'goedkeuring'
    ],
    approvalsTabLabels: [
      'approvals', 'approval', 'approvals waiting', 'pending approvals',
      '承認', '承認待ち', 'ツールの承認', '許可', '批准', '核可工具', '审批', '审批等待'
    ],
    busyStatusWords: [
      'working', 'generating', 'running', 'thinking', 'in progress', 'background',
      '作業中', '生成中', '実行中', '考え中', 'バックグラウンド',
      '処理中', '生成', '工作中', '运行中', '后台'
    ],
    stoppedStatusWords: [
      'stopped', 'cancelled', 'canceled', 'paused', '中断', '停止', 'キャンセル', '已停止', '已取消'
    ]
  });

  const failurePatterns = Object.freeze({
    quota: [
      'out of credits', 'credit limit', 'limit reached', 'quota', 'usage limit',
      'try again tomorrow', 'no credits', 'insufficient credit', 'rate limit',
      '上限に達', '制限に達', 'クレジット', '利用上限', '上限到達', '回数制限',
      '额度', '配额', '上限', '次数'
    ],
    refusal: [
      "can't generate", 'cannot generate', 'unable to generate', 'violates policy',
      'policy violation', 'content policy', 'not able to help', 'refus',
      '生成できません', '生成不可', 'ポリシー', '違反', 'お手伝いできません',
      '无法生成', '无法', '违规', '拒绝'
    ],
    deliveryUnconfirmed: [
      'delivery unconfirmed', 'not delivered', 'failed to deliver', 'still sending',
      'sending failed', 'delivery failed', '配信未確定', '送信できません', '送信失敗'
    ],
    typeMismatch: [
      'type mismatch', 'unsupported format', 'wrong file type', 'cannot use this file',
      '種別不一致', '形式が異', '対応していない形式', '类型不匹配'
    ]
  });

  const approvalTypeLabels = Object.freeze({
    network: 'network',
    connector: 'connector',
    device: 'device',
    browser_action: 'browser_action',
    browser_task_confirmation: 'browser_task_confirmation',
    outgoing_media: 'outgoing_media',
    browser_checkout: 'browser_checkout',
    stripe_link_checkout: 'stripe_link_checkout',
    shopify_checkout: 'shopify_checkout',
    unknown: 'unknown'
  });

  Muse.selectors = selectors;
  Muse.selectorPatterns = patterns;
  Muse.failurePatterns = failurePatterns;
  Muse.approvalTypeLabels = approvalTypeLabels;
})(typeof globalThis !== 'undefined' ? globalThis : this);
