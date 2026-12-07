// Pure per-conversation state machine and dedupe key builders.

(function defineStateMachine(globalScope) {
  'use strict';
  const Muse = globalScope.Muse;
  const { KIND, STATE, SUPPRESS } = Muse.constants;

  const ALL_STATES = [STATE.IDLE, STATE.RUNNING, STATE.WAITING, STATE.DONE_UNREAD];

  function createSession(conversationId) {
    return {
      conversationId: conversationId || null,
      baseline: { messageIds: [], mediaSigs: [], at: null },
      armed: false,
      run: null,
      pendingApprovals: [],
      unread: false,
      lastCompletionAt: null,
      failure: null,
      undetermined: null,
      lastRunStartedAt: null,
      lastEventAt: null
    };
  }

  function cloneSession(session) {
    return {
      conversationId: session.conversationId,
      baseline: {
        messageIds: session.baseline.messageIds.slice(),
        mediaSigs: session.baseline.mediaSigs.slice(),
        at: session.baseline.at
      },
      armed: session.armed,
      run: session.run ? Object.assign({}, session.run, { kinds: session.run.kinds.slice() }) : null,
      pendingApprovals: session.pendingApprovals.map((item) => Object.assign({}, item)),
      unread: session.unread,
      lastCompletionAt: session.lastCompletionAt,
      failure: session.failure ? Object.assign({}, session.failure) : null,
      undetermined: session.undetermined ? Object.assign({}, session.undetermined) : null,
      lastRunStartedAt: session.lastRunStartedAt === null || session.lastRunStartedAt === undefined
        ? null : session.lastRunStartedAt,
      lastEventAt: session.lastEventAt
    };
  }

  function displayState(session) {
    if (!session) return STATE.IDLE;
    if (session.pendingApprovals.length > 0) return STATE.WAITING;
    if (session.run) return STATE.RUNNING;
    if (session.unread) return STATE.DONE_UNREAD;
    return STATE.IDLE;
  }

  function parkedTotal(run, at, parkDuringApproval) {
    let total = run.parkedMs || 0;
    if (parkDuringApproval && run.parkedAt !== null && run.parkedAt !== undefined) {
      total += Math.max(0, at - run.parkedAt);
    }
    return total;
  }

  function hasKind(run, kind) {
    if (!run) return false;
    if (!run.kinds || run.kinds.length === 0) return true;
    return run.kinds.indexOf(kind) !== -1;
  }

  function startRun(session, event, cfg) {
    const at = event.at;
    const kind = event.kind || KIND.REPLY;
    if (session.run) {
      if (hasKind(session.run, kind)) return { started: false, effects: [] };
      session.run.kinds = session.run.kinds.concat([kind]);
      return { started: false, effects: [] };
    }
    const inheritedStartedAt = typeof session.lastRunStartedAt === 'number'
      && session.lastRunStartedAt === at ? session.lastRunStartedAt : null;
    session.lastRunStartedAt = null;
    session.run = {
      startedAt: inheritedStartedAt === null ? at : inheritedStartedAt,
      kinds: [kind],
      parkedMs: 0,
      parkedAt: null,
      stopSeqAtStart: typeof event.userStopSeq === 'number' ? event.userStopSeq : 0,
      armedAt: at
    };
    session.armed = true;
    session.undetermined = null;
    session.failure = null;
    return { started: true, effects: [{ type: 'display' }] };
  }

  function completeRun(session, event, cfg) {
    const at = event.at;
    const kind = event.kind || KIND.REPLY;
    const effects = [];
    if (!session.run) {
      effects.push({ type: 'suppressed', reason: SUPPRESS.NOT_ARMED, kind, at });
      return effects;
    }
    if (!session.armed) {
      effects.push({ type: 'suppressed', reason: SUPPRESS.NOT_ARMED, kind, at });
      return effects;
    }
    if (session.run.kinds && session.run.kinds.length > 0
      && session.run.kinds.indexOf(kind) === -1) {
      effects.push({ type: 'suppressed', reason: SUPPRESS.NOT_ARMED, kind, at });
      return effects;
    }
    const stopSeq = typeof event.userStopSeq === 'number' ? event.userStopSeq : 0;
    if (stopSeq > (session.run.stopSeqAtStart || 0)) {
      session.run = null;
      session.undetermined = null;
      effects.push({ type: 'suppressed', reason: SUPPRESS.STOPPED_BY_USER, kind, at });
      effects.push({ type: 'display' });
      return effects;
    }

    const parkDuring = !!(cfg && cfg.thresholds && cfg.thresholds.parkDuringApproval);
    const durationMs = Math.max(0, at - session.run.startedAt - parkedTotal(session.run, at, parkDuring));
    const thresholdMs = typeof event.minDurationMs === 'number' ? event.minDurationMs : 0;
    const thresholdMet = thresholdMs <= 0 || durationMs >= thresholdMs;

    const remainingKinds = (session.run.kinds || [kind]).filter((item) => item !== kind);
    if (remainingKinds.length > 0) {
      session.run.kinds = remainingKinds;
    } else {
      session.run = null;
    }
    session.undetermined = null;
    session.lastCompletionAt = at;

    const viewed = !!event.viewed;
    if (!viewed) session.unread = true;
    else session.unread = false;

    effects.push({
      type: 'notify',
      kind,
      at,
      conversationId: session.conversationId,
      dedupeKey: event.dedupeKey || null,
      eventId: event.eventId || event.messageId || event.taskId || null,
      durationMs,
      thresholdMet,
      thresholdMs,
      count: 1
    });
    effects.push({ type: 'display' });
    return effects;
  }

  function addApprovals(session, event, cfg) {
    const at = event.at;
    const items = Array.isArray(event.items) ? event.items : [];
    const effects = [];
    let added = 0;
    for (const item of items) {
      if (!item || !item.id) continue;
      const exists = session.pendingApprovals.some((entry) => entry.id === item.id);
      if (exists) continue;
      session.pendingApprovals.push({
        id: item.id,
        type: item.type || 'unknown',
        since: at,
        expiresAt: typeof item.expiresAt === 'number' ? item.expiresAt : null,
        surface: item.surface || null
      });
      added += 1;
      if (event.silent !== true) {
        effects.push({
          type: 'notify',
          kind: KIND.APPROVAL,
          at,
          conversationId: session.conversationId,
          dedupeKey: event.dedupeKeyFor ? event.dedupeKeyFor(item) : null,
          eventId: item.id,
          approvalType: item.type || 'unknown',
          thresholdMet: true,
          durationMs: 0,
          count: 1
        });
      }
    }
    if (added === 0) return effects;
    if (session.run && session.run.parkedAt === null && cfg && cfg.thresholds && cfg.thresholds.parkDuringApproval) {
      session.run.parkedAt = at;
    }
    effects.push({ type: 'display' });
    return effects;
  }

  function removeApprovals(session, event, cfg) {
    const at = event.at;
    const ids = Array.isArray(event.ids) ? event.ids : [];
    if (ids.length === 0) return [];
    const before = session.pendingApprovals.length;
    session.pendingApprovals = session.pendingApprovals.filter((entry) => ids.indexOf(entry.id) === -1);
    if (session.pendingApprovals.length === before) return [];
    const effects = [{ type: 'approval-resolved', ids, at }, { type: 'display' }];
    if (session.run && session.pendingApprovals.length === 0
      && session.run.parkedAt !== null && session.run.parkedAt !== undefined) {
      session.run.parkedMs = (session.run.parkedMs || 0) + Math.max(0, at - session.run.parkedAt);
      session.run.parkedAt = null;
    }
    return effects;
  }

  function clearFailure(session) {
    if (!session.failure) return [];
    session.failure = null;
    return [{ type: 'display' }];
  }

  function failRun(session, event) {
    const at = event.at;
    const code = event.code || 'refusal';
    session.failure = { code, at, eventId: event.eventId || null };
    session.run = null;
    session.undetermined = null;
    session.lastRunStartedAt = null;
    return [
      {
        type: 'notify',
        kind: KIND.FAILURE,
        at,
        conversationId: session.conversationId,
        dedupeKey: event.dedupeKey || null,
        eventId: event.eventId || null,
        failureCode: code,
        thresholdMet: true,
        durationMs: 0,
        count: 1
      },
      { type: 'display' }
    ];
  }

  function reduce(session, event, cfg) {
    const next = cloneSession(session || createSession(event && event.conversationId));
    const evt = event || {};
    const at = typeof evt.at === 'number' ? evt.at : Date.now();
    let effects = [];

    switch (evt.type) {
      case 'baseline': {
        next.baseline = {
          messageIds: Array.isArray(evt.messageIds) ? evt.messageIds.slice() : [],
          mediaSigs: Array.isArray(evt.mediaSigs) ? evt.mediaSigs.slice() : [],
          at
        };
        next.armed = false;
        next.run = null;
        next.undetermined = null;
        effects = [{ type: 'display' }];
        break;
      }
      case 'run-start': {
        effects = startRun(next, Object.assign({}, evt, { at }), cfg).effects;
        break;
      }
      case 'run-park': {
        if (next.run && next.run.parkedAt === null) {
          next.run.parkedAt = at;
          effects = [{ type: 'display' }];
        }
        break;
      }
      case 'run-resume': {
        if (next.run && next.run.parkedAt !== null && next.run.parkedAt !== undefined) {
          next.run.parkedMs = (next.run.parkedMs || 0) + Math.max(0, at - next.run.parkedAt);
          next.run.parkedAt = null;
        }
        break;
      }
      case 'complete': {
        effects = completeRun(next, Object.assign({}, evt, { at }), cfg);
        next.lastRunStartedAt = null;
        break;
      }
      case 'approval-added': {
        effects = addApprovals(next, Object.assign({}, evt, { at }), cfg);
        break;
      }
      case 'approval-removed': {
        effects = removeApprovals(next, Object.assign({}, evt, { at }), cfg);
        break;
      }
      case 'view': {
        if (next.unread) {
          next.unread = false;
          effects = [{ type: 'unread-cleared' }, { type: 'display' }];
        }
        next.lastRunStartedAt = null;
        break;
      }
      case 'user-stop': {
        if (next.run) {
          next.run = null;
          next.undetermined = null;
          effects = [{ type: 'suppressed', reason: SUPPRESS.STOPPED_BY_USER, kind: KIND.REPLY, at }, { type: 'display' }];
        }
        next.lostByUserStop = true;
        next.lastRunStartedAt = null;
        break;
      }
      case 'failure': {
        effects = failRun(next, Object.assign({}, evt, { at }));
        break;
      }
      case 'failure-cleared': {
        effects = clearFailure(next);
        break;
      }
      case 'stalled': {
        effects = failRun(next, Object.assign({}, evt, { at, code: 'stalled' }));
        break;
      }
      case 'undetermined': {
        next.undetermined = { reason: evt.reason || 'ambiguous', at };
        effects = [{ type: 'undetermined', conversationId: next.conversationId, reason: evt.reason || 'ambiguous', at }];
        break;
      }
      case 'busy-tick': {
        if (next.run && (at - next.run.startedAt) > evt.limitMs) {
          const startedAt = next.run.startedAt;
          effects = failRun(next, { at, code: 'stalled', eventId: 'stalled:' + (startedAt || 0) });
          next.lastRunStartedAt = typeof startedAt === 'number' ? startedAt : null;
        }
        break;
      }
      case 'expire-run': {
        const limit = typeof evt.limitMs === 'number' ? evt.limitMs : 0;
        if (next.run && (at - (next.run.startedAt || 0)) > limit) {
          next.lastRunStartedAt = typeof next.run.startedAt === 'number' ? next.run.startedAt : null;
          next.run = null;
          next.undetermined = null;
          next.armed = false;
          effects = [{ type: 'display' }];
        }
        break;
      }
      default:
        effects = [];
    }
    next.lastEventAt = at;
    return { session: next, effects };
  }

  /* ------------------------------------------------------------------ */
  /* dedupe（REQ-2.16 / REQ-2.17 / REQ-2.24）                            */
  /* ------------------------------------------------------------------ */

  function sanitizeKeyPart(value) {
    if (value === null || value === undefined) return '-';
    return String(value).replace(/[|:]/g, '_').slice(0, 96);
  }

  const dedupe = {
    reply(conversationId, messageId) {
      return ['reply', sanitizeKeyPart(conversationId), sanitizeKeyPart(messageId)].join(':');
    },
    approval(approvalId) {
      return ['approval', sanitizeKeyPart(approvalId)].join(':');
    },
    background(taskId) {
      return ['background', sanitizeKeyPart(taskId)].join(':');
    },
    failure(conversationId, code, eventId) {
      return ['failure', sanitizeKeyPart(conversationId), sanitizeKeyPart(code), sanitizeKeyPart(eventId)].join(':');
    },
    domApproval(surface, titleHash) {
      return ['approval-dom', sanitizeKeyPart(surface), sanitizeKeyPart(titleHash)].join(':');
    },
    remember(seen, key, now, ttlMs) {
      if (!key) return false;
      if (Object.prototype.hasOwnProperty.call(seen, key)) {
        seen[key] = now;
        if (ttlMs) dedupe.prune(seen, now, ttlMs);
        return false;
      }
      seen[key] = now;
      if (ttlMs) dedupe.prune(seen, now, ttlMs);
      return true;
    },
    prune(seen, now, ttlMs) {
      const keys = Object.keys(seen);
      for (const key of keys) {
        if (now - seen[key] > ttlMs) delete seen[key];
      }
      return seen;
    }
  };

  Muse.stateMachine = {
    ALL_STATES,
    createSession,
    cloneSession,
    displayState,
    reduce,
    dedupe,
    totalStates: () => ALL_STATES.length
  };
  Muse.dedupe = dedupe;
})(typeof globalThis !== 'undefined' ? globalThis : this);
