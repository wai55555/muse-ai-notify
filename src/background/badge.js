// Badge and tooltip computation.

(function defineBadge(globalScope) {
  'use strict';
  const Muse = globalScope.Muse;
  const { STATE, SESSION_KEY } = Muse.constants;

  /**
   * @param {object} input
   * @param {Array<{conversationId:string,state:string}>} input.sessions
   * @param {object} input.healthByTab tabId -> {code, since}
   * @param {object} input.settings
   * @param {object} input.config
   * @param {string} [input.lang]
   * @returns {{text:string, color:string, title:string, unread:number, waiting:number, issues:number}}
   */
  function compute(input) {
    const opts = input || {};
    const cfg = (opts.config || Muse.config).badge;
    const sessions = Array.isArray(opts.sessions) ? opts.sessions : [];
    const healthByTab = opts.healthByTab || {};
    const settings = opts.settings || Muse.settings.defaults();
    const lang = opts.lang;

    let unread = 0;
    let waiting = 0;
    for (const session of sessions) {
      if (session.state === STATE.DONE_UNREAD) unread += 1;
      if (session.state === STATE.WAITING) waiting += 1;
    }
    const issueCount = Object.keys(healthByTab).filter((tabId) => {
      const entry = healthByTab[tabId];
      return entry && entry.code && entry.code !== Muse.constants.HEALTH_CODE.OK;
    }).length;
    const auto = settings.global && settings.global.autoApprove;
    const autoOn = !!(auto && auto.enabled);
    const autoScope = Muse.i18n.t(auto && auto.scope === 'all'
      ? 'ui.autoApprove.scopeAll' : 'ui.autoApprove.scopeNetwork', null, lang);
    const autoTitle = autoOn ? Muse.i18n.t('badge.autoApprove', { scope: autoScope }, lang) : '';
    const withAuto = (title) => (autoOn ? autoTitle + ' · ' + title : title);
    const autoColor = cfg.autoApproveColor || '#7c3aed';

    if (issueCount > 0) {
      return {
        text: '!',
        color: cfg.errorColor,
        title: withAuto(Muse.i18n.t('badge.title.issue', { n: issueCount }, lang)),
        unread,
        waiting,
        issues: issueCount
      };
    }
    const count = unread + (cfg.includeWaiting ? waiting : 0);
    if (count <= 0) {
      if (autoOn) {
        // U-A3 option A: keep an always-visible marker when there is no count.
        return {
          text: cfg.autoApproveMarker || 'A',
          color: autoColor,
          title: autoTitle,
          unread,
          waiting,
          issues: 0
        };
      }
      return {
        text: '',
        color: cfg.countColor,
        title: Muse.i18n.t('badge.title.idle', null, lang),
        unread,
        waiting,
        issues: 0
      };
    }
    return {
      text: count > 99 ? '99+' : String(count),
      color: autoOn ? autoColor : cfg.countColor,
      title: withAuto(Muse.i18n.t('badge.title.count', { n: count }, lang)),
      unread,
      waiting,
      issues: 0
    };
  }

  function sessionStateEntries(sessions) {
    const out = [];
    for (const conversationId of Object.keys(sessions || {})) {
      const session = sessions[conversationId];
      out.push({ conversationId, state: Muse.stateMachine.displayState(session) });
    }
    return out;
  }

  Muse.badge = { compute, sessionStateEntries, SESSION_KEY };
})(typeof globalThis !== 'undefined' ? globalThis : this);
