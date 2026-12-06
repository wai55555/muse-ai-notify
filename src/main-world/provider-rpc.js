// Self-contained MAIN-world function: provider discovery, push wake, read-only RPC, bridge, fiber stamping.

function museProviderRpc(payload) {
  'use strict';
  var opts = payload || {};
  var doc = document;
  var win = window;
  var TIMEOUT_MS = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 15000;
  var SOURCE = opts.sourceTag || 'muse-ext';
  var MAX_FIBER_NODES = 30000;
  var MAX_CLIMB = 600;
  // Ported from Tompes/muse-auto-approve (MIT, Copyright (c) 2026 Tompes),
  // commit 3b43ba8. See THIRD_PARTY_NOTICES.md.
  // D-1: checkout types are always excluded from automatic approval.
  var APPROVABLE_TYPES = [
    'network', 'connector', 'device', 'browser_action', 'browser_task_confirmation', 'outgoing_media'
  ];
  var GRANT_SCOPES = ['destination', 'destination_domain', 'entity', 'connector_all_actions', 'recipient'];
  var DECIDE_REQUEST = 'egress.approval.decide';
  var APPROVAL_READ = 'egress.approval';

  function errorInfo(err) {
    if (!err) return 'unknown';
    var name = err && err.name ? String(err.name) : 'Error';
    var message = err && err.message ? String(err.message) : String(err);
    return name + ':' + message.length;
  }

  function withTimeout(promise, label) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error('timeout:' + label));
      }, TIMEOUT_MS);
      Promise.resolve(promise).then(function (value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      }, function (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  function hashString(value) {
    var hash = 0x811c9dc5;
    var str = String(value == null ? '' : value);
    for (var i = 0; i < str.length; i += 1) {
      hash ^= str.charCodeAt(i);
      hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
    }
    return ('00000000' + hash.toString(16)).slice(-8);
  }

  function isObject(value) {
    return !!value && typeof value === 'object';
  }

  function looksLikeProvider(value) {
    if (!isObject(value)) return false;
    if (typeof value.sendRequest !== 'function') return false;
    if (typeof value.onEvent !== 'function') return false;
    if (typeof value.ensureLiveConnection !== 'function') return false;
    if (!value.gatewayUrl) return false;
    return true;
  }

  function isConnected(provider) {
    return provider.isReady === true && provider.connectionState === 'connected';
  }

  function targetKeyOf(provider) {
    try {
      return JSON.stringify([provider.gatewayUrl, provider.vmName === undefined ? null : provider.vmName]);
    } catch (err) {
      return String(provider.gatewayUrl);
    }
  }

  function collectCandidatesFromValue(value, bucket, depth) {
    if (!isObject(value) || depth > 3) return;
    if (looksLikeProvider(value)) bucket.push(value);
    var fields = ['value', 'provider', 'rpc', 'hatch', 'context', 'client', 'store', 'hatchRpcProvider'];
    for (var i = 0; i < fields.length; i += 1) {
      var candidate = value[fields[i]];
      if (looksLikeProvider(candidate)) bucket.push(candidate);
    }
  }

  function fiberOf(element) {
    if (!element) return null;
    try {
      var keys = Object.keys(element);
      for (var i = 0; i < keys.length; i += 1) {
        if (keys[i].indexOf('__reactFiber$') === 0 || keys[i].indexOf('__reactInternalInstance$') === 0) {
          return element[keys[i]];
        }
      }
    } catch (err) {
      return null;
    }
    return null;
  }

  function climbAndCollect(startFiber, bucket) {
    var node = startFiber;
    var steps = 0;
    while (node && steps < MAX_CLIMB) {
      try {
        collectCandidatesFromValue(node.memoizedProps, bucket, 0);
        collectCandidatesFromValue(node.memoizedState, bucket, 0);
        if (node.type && node.type._context) {
          collectCandidatesFromValue(node.type._context._currentValue, bucket, 0);
        }
        if (node.stateNode) collectCandidatesFromValue(node.stateNode, bucket, 0);
      } catch (err) {
      }
      node = node.return;
      steps += 1;
    }
  }

  function bfsCollect(rootFiber, bucket) {
    if (!rootFiber) return;
    var queue = [rootFiber];
    var visited = 0;
    while (queue.length > 0 && visited < MAX_FIBER_NODES && bucket.length < 4) {
      var node = queue.shift();
      visited += 1;
      try {
        collectCandidatesFromValue(node.memoizedProps, bucket, 0);
        collectCandidatesFromValue(node.memoizedState, bucket, 0);
        if (node.type && node.type._context) {
          collectCandidatesFromValue(node.type._context._currentValue, bucket, 0);
        }
      } catch (err) {
        /* ignore */
      }
      if (node.child) queue.push(node.child);
      if (node.sibling) queue.push(node.sibling);
    }
  }

  function discover() {
    var primary = (opts.selectors && opts.selectors.chatMessagesAnchor) || '[aria-label="Chat messages"]';
    var candidates = (opts.selectors && opts.selectors.chatAnchorCandidates) || [primary];
    var anchors = null;
    var usedSelector = null;
    for (var c = 0; c < candidates.length; c += 1) {
      var found = doc.querySelectorAll(candidates[c]);
      if (found.length > 0) {
        anchors = found;
        usedSelector = candidates[c];
        break;
      }
    }
    if (!anchors || anchors.length === 0) {
      return { ok: false, code: 'anchor-count', detail: 'anchor-count:0' };
    }
    var anchorElement = usedSelector === (opts.selectors && opts.selectors.messageItem)
      || usedSelector === '[data-message-item]'
      ? anchors[anchors.length - 1]
      : anchors[0];
    var anchorFiber = fiberOf(anchorElement);
    if (!anchorFiber) return { ok: false, code: 'no-fiber', detail: 'no-fiber' };

    var bucket = [];
    climbAndCollect(anchorFiber, bucket);
    var root = anchorFiber;
    while (root.return) root = root.return;
    if (bucket.length === 0) bfsCollect(root, bucket);
    if (bucket.length === 0) return { ok: false, code: 'provider-missing', detail: 'provider-missing' };

    var connected = null;
    var seenKeys = {};
    var providers = [];
    for (var i = 0; i < bucket.length; i += 1) {
      var key = targetKeyOf(bucket[i]) + '|' + (bucket[i].vmName || '');
      if (seenKeys[key]) continue;
      seenKeys[key] = true;
      providers.push(bucket[i]);
      if (isConnected(bucket[i])) { connected = bucket[i]; break; }
    }
    if (!connected) {
      return {
        ok: false,
        code: 'not-connected',
        detail: 'providers:' + providers.length,
        connectionStates: providers.map(function (p) { return String(p.connectionState); })
      };
    }
    var targetKey = targetKeyOf(connected);
    return {
      ok: true,
      provider: connected,
      targetKey: targetKey,
      targetKeyHash: hashString(targetKey),
      anchorSelectorUsed: usedSelector,
      anchorCount: anchors.length
    };
  }

  function ensureProvider(expectedHash) {
    var found = discover();
    if (!found.ok) return found;
    if (expectedHash && found.targetKeyHash !== expectedHash) {
      return { ok: false, code: 'target-changed', detail: 'target-changed' };
    }
    return found;
  }

  function wsReady() {
    var existing = win.__museExtPush;
    if (existing && existing.installed) return existing;
    return null;
  }

  function postWake(eventName) {
    try {
      win.postMessage({ source: SOURCE, type: 'wake', event: String(eventName), at: Date.now() }, win.location.origin);
    } catch (err) {
      try {
        win.postMessage({ source: SOURCE, type: 'wake', event: String(eventName), at: Date.now() }, '*');
      } catch (err2) {  }
    }
  }

  function subscribe(provider) {
    var events = opts.pushEvents || ['approvals.snapshot', 'task.status'];
    var state = wsReady();
    if (state) {
      for (var i = 0; i < events.length; i += 1) {
        if (!state.events[events[i]]) {
          try {
            provider.onEvent(function () { postWake(events[i]); });
            state.events[events[i]] = true;
          } catch (err) { /* ignore */ }
        }
      }
      return Object.keys(state.events);
    }
    var installed = { installed: true, events: {}, at: Date.now() };
    var subscribed = [];
    for (var j = 0; j < events.length; j += 1) {
      var evtName = events[j];
      var handler = (function (name) {
        return function () { postWake(name); };
      })(evtName);
      try {
        provider.onEvent(handler);
        installed.events[evtName] = true;
        subscribed.push(evtName);
      } catch (err) {
        try {
          provider.onEvent(evtName, handler);
          installed.events[evtName] = true;
          subscribed.push(evtName);
        } catch (err2) {  }
      }
    }
    win.__museExtPush = installed;
    return subscribed;
  }

  function send(provider, requestName, params) {
    if (typeof provider.sendRequest !== 'function') {
      return Promise.reject(new Error('sendRequest-missing'));
    }
    return withTimeout(Promise.resolve().then(function () {
      return provider.sendRequest(requestName, params || {});
    }), requestName);
  }

  function requestWithTarget(provider, requestName, params, target) {
    if (typeof provider.sendRequest !== 'function') {
      return Promise.reject(new Error('sendRequest-missing'));
    }
    return withTimeout(Promise.resolve().then(function () {
      return provider.sendRequest(requestName, params || {}, { expectedTargetKey: target });
    }), requestName);
  }

  function keyNamesOf(value) {
    if (!isObject(value)) return [];
    return Object.keys(value).slice(0, 40);
  }

  function extractApprovals(response) {
    var lists = [];
    if (isObject(response)) {
      ['pending_approvals', 'pendingApprovals', 'pending', 'approvals', 'items'].forEach(function (key) {
        if (Array.isArray(response[key])) lists.push({ key: key, value: response[key] });
      });
      if (isObject(response.data) && Array.isArray(response.data.pending)) {
        lists.push({ key: 'data.pending', value: response.data.pending });
      }
    } else if (Array.isArray(response)) {
      lists.push({ key: 'array', value: response });
    }
    var byId = {};
    var order = [];
    var doubleListed = false;
    for (var i = 0; i < lists.length; i += 1) {
      var list = lists[i];
      for (var j = 0; j < list.value.length; j += 1) {
        var item = list.value[j];
        if (!isObject(item)) continue;
        var id = item.approval_id || item.approvalId || item.id || null;
        if (!id) continue;
        var status = item.status || item.state || null;
        if (status && String(status) !== 'pending') continue;
        if (item.decidedAtMs || item.decided_at_ms) continue;
        if (byId[id]) { doubleListed = true; continue; }
        var payloadType = null;
        if (isObject(item.payload) && item.payload.type) payloadType = String(item.payload.type);
        else if (isObject(item.payloadPreview) && item.payloadPreview.type) payloadType = String(item.payloadPreview.type);
        else if (item.type) payloadType = String(item.type);
        byId[id] = {
          id: String(id),
          idIsString: typeof id === 'string',
          type: payloadType || 'unknown',
          sessionId: (function () {
            var candidate = item.session_id || item.sessionId || item.chat_id || item.chatId || null;
            return candidate ? String(candidate) : null;
          })(),
          expiresAt: typeof item.request_expires_at_ms === 'number'
            ? item.request_expires_at_ms
            : (typeof item.requestExpiresAtMs === 'number' ? item.requestExpiresAtMs : null),
          options: Array.isArray(item.decision_options)
            ? item.decision_options.filter(function (option) { return isObject(option); })
            : []
        };
        order.push(String(id));
      }
    }
    var pending = [];
    for (var k = 0; k < order.length; k += 1) pending.push(byId[order[k]]);
    return { pending: pending, doubleListed: doubleListed, lists: lists.map(function (l) { return l.key; }) };
  }

  function decisionFor(approval, scope) {
    if (!approval || approval.idIsString !== true || typeof approval.id !== 'string' || !approval.id) return null;
    if (approval.expiresAt != null && approval.expiresAt <= Date.now()) return null;
    if (scope === 'network' && approval.type !== 'network') return null;
    if (APPROVABLE_TYPES.indexOf(approval.type) === -1) return null;
    var always = approval.options.find(function (option) {
      return option && option.kind === 'allow_always' && option.label &&
        option.label.kind === 'allow_always_scoped' && GRANT_SCOPES.indexOf(option.label.scope) !== -1;
    });
    if (always) {
      var grant = always.label.scope;
      return { decision: 'allow_always', always_scope: grant, allow_always_scope: grant };
    }
    if (approval.options.some(function (option) { return option && option.kind === 'allow_once'; })) {
      return { decision: 'allow_once' };
    }
    return null;
  }

  function normalizeApprovals(response, scope) {
    var detailed = extractApprovals(response);
    var validScope = scope === 'network' || scope === 'all';
    var pending = detailed.pending.map(function (approval) {
      return {
        id: approval.id,
        type: approval.type,
        sessionId: approval.sessionId,
        expiresAt: approval.expiresAt,
        eligible: validScope ? decisionFor(approval, scope) !== null : false
      };
    });
    return {
      pending: pending,
      doubleListed: detailed.doubleListed,
      lists: detailed.lists
    };
  }

  function isApprovedResponse(response, approvalId) {
    return isObject(response) && isObject(response.approval)
      && response.approval.approval_id === approvalId
      && response.approval.status === 'approved';
  }

  /**
   * Decide one approval (ported from muse-auto-approve's decide path).
   * The only write RPC in this extension; it runs only from an explicit,
   * user-enabled automatic-approval run (REQ-A0.1 / REQ-0.5 exception).
   */
  function decideApproval() {
    var scope = opts.scope;
    if (scope !== 'network' && scope !== 'all') {
      return Promise.resolve({ ok: false, code: 'invalid_scope' });
    }
    if (win.location.origin !== 'https://muse.ai') {
      return Promise.resolve({ ok: false, code: 'wrong_origin' });
    }
    var first;
    try {
      first = discover();
    } catch (err) {
      first = { ok: false };
    }
    if (!first.ok) return Promise.resolve({ ok: false, code: 'rpc_unavailable_or_ambiguous' });
    var provider = first.provider;
    var target = first.targetKey;
    var send = provider.sendRequest;
    var approvalRequest = (opts.rpc && opts.rpc.approvalRequest) || 'egress.approvals';

    return Promise.resolve().then(function () {
      return requestWithTarget(provider, approvalRequest, {}, target).then(function (response) {
        var approval = extractApprovals(response).pending.filter(function (item) {
          return item.id === opts.approvalId;
        })[0];
        if (!approval) return { ok: true, status: 'no_longer_pending' };
        var decision = decisionFor(approval, scope);
        if (!decision) return { ok: false, code: 'unsupported_decision' };

        var current;
        try {
          current = discover();
        } catch (err) {
          current = { ok: false };
        }
        if (!current.ok || current.targetKey !== target || current.provider.sendRequest !== send) {
          return { ok: false, code: 'gateway_changed' };
        }
        if (typeof opts.authorizedUntil !== 'number' || !isFinite(opts.authorizedUntil)
          || Date.now() > opts.authorizedUntil) {
          return { ok: false, code: 'authorization_expired' };
        }

        var body = {
          approval_id: approval.id,
          decision: decision.decision,
          notification_channel: 'ui'
        };
        if (decision.always_scope) {
          body.always_scope = decision.always_scope;
          body.allow_always_scope = decision.allow_always_scope;
        }
        return requestWithTarget(current.provider, DECIDE_REQUEST, body, target).then(function (decideResponse) {
          if (isApprovedResponse(decideResponse, approval.id)) {
            return { ok: true, status: 'approved', decision: decision.decision };
          }
          return requestWithTarget(current.provider, APPROVAL_READ, { approval_id: approval.id }, target)
            .then(function (readback) {
              if (isApprovedResponse(readback, approval.id)) {
                return { ok: true, status: 'approved', decision: decision.decision };
              }
              return { ok: false, code: 'approval_not_confirmed' };
            });
        });
      });
    }).catch(function () {
      return { ok: false, code: 'rpc_failed' };
    });
  }

  function normalizeTaskStatus(status) {
    var value = String(status == null ? '' : status).toLowerCase();
    if (value === 'completed' || value === 'complete' || value === 'succeeded' || value === 'success' || value === 'done' || value === 'finished') return 'completed';
    if (value === 'failed' || value === 'failure' || value === 'errored' || value === 'error') return 'failed';
    if (value === 'cancelled' || value === 'canceled' || value === 'aborted') return 'cancelled';
    if (value === 'running' || value === 'started' || value === 'working' || value === 'in_progress' || value === 'pending' || value === 'queued') return 'running';
    return value || 'unknown';
  }

  function normalizeTasks(response) {
    var lists = [];
    if (isObject(response)) {
      ['tasks', 'items', 'results', 'task_statuses', 'data'].forEach(function (key) {
        if (Array.isArray(response[key])) lists.push(response[key]);
        else if (isObject(response[key]) && Array.isArray(response[key].tasks)) lists.push(response[key].tasks);
      });
    } else if (Array.isArray(response)) {
      lists.push(response);
    }
    var tasks = [];
    var seen = {};
    for (var i = 0; i < lists.length; i += 1) {
      for (var j = 0; j < lists[i].length; j += 1) {
        var item = lists[i][j];
        if (!isObject(item)) continue;
        var id = item.task_id || item.taskId || item.id || null;
        if (!id) continue;
        if (seen[id]) continue;
        seen[id] = true;
        var rawStatus = item.status || item.state || (isObject(item.task) ? item.task.status : null);
        tasks.push({ id: String(id), status: normalizeTaskStatus(rawStatus) });
      }
    }
    return tasks;
  }

  function findQueryClient() {
    var startFiber = fiberOf(doc.documentElement);
    if (!startFiber) return null;
    var root = startFiber;
    while (root.return) root = root.return;
    var queue = [root];
    var visited = 0;
    while (queue.length > 0 && visited < MAX_FIBER_NODES) {
      var node = queue.shift();
      visited += 1;
      try {
        var values = [node.memoizedProps, node.memoizedState, node.stateNode];
        for (var i = 0; i < values.length; i += 1) {
          var value = values[i];
          if (!isObject(value)) continue;
          if (value.client && typeof value.client.getQueryCache === 'function') return value.client;
          if (typeof value.getQueryCache === 'function') return value;
          if (value.queryClient && typeof value.queryClient.getQueryCache === 'function') return value.queryClient;
        }
      } catch (err) { /* ignore */ }
      if (node.child) queue.push(node.child);
      if (node.sibling) queue.push(node.sibling);
    }
    return null;
  }

  function bridgeApprovals() {
    var client = findQueryClient();
    if (!client) return { ok: false, code: 'query-client-missing' };
    var cache;
    try {
      cache = client.getQueryCache();
    } catch (err) {
      return { ok: false, code: 'query-cache-error' };
    }
    var queries = [];
    try {
      queries = cache.getAll ? cache.getAll() : [];
    } catch (err) {
      queries = [];
    }
    var pending = [];
    var seen = {};
    for (var i = 0; i < queries.length; i += 1) {
      var data = queries[i] && queries[i].state ? queries[i].state.data : null;
      if (!isObject(data)) continue;
      var lists = [];
      if (Array.isArray(data.pending)) lists.push(data.pending);
      if (Array.isArray(data.pendingApprovals)) lists.push(data.pendingApprovals);
      for (var l = 0; l < lists.length; l += 1) {
        for (var j = 0; j < lists[l].length; j += 1) {
          var item = lists[l][j];
          if (!isObject(item)) continue;
          var id = item.approvalId || item.approval_id || item.id;
          if (!id || seen[id]) continue;
          seen[id] = true;
          var type = null;
          if (isObject(item.payloadPreview) && item.payloadPreview.type) type = String(item.payloadPreview.type);
          else if (item.type) type = String(item.type);
          pending.push({
            id: String(id),
            type: type || 'unknown',
            surface: 'bridge',
            sessionId: (function () {
              var candidate = item.sessionId || item.session_id || item.chatId || item.chat_id || null;
              return candidate ? String(candidate) : null;
            })(),
            expiresAt: typeof item.requestExpiresAtMs === 'number' ? item.requestExpiresAtMs : null
          });
        }
      }
    }
    return { ok: true, pending: pending, queryCount: queries.length };
  }

  function stampCreatedAt() {
    var messageItem = (opts.selectors && opts.selectors.messageItem) || '[data-message-item]';
    var nodes = doc.querySelectorAll(messageItem);
    var stamped = 0;
    var found = 0;
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i];
      var start = fiberOf(node);
      if (!start) continue;
      var value = null;
      var cursor = start;
      var hops = 0;
      while (cursor && hops < 60 && value === null) {
        try {
          var memo = cursor.memoizedProps;
          if (isObject(memo) && typeof memo.createdAt === 'number') value = memo.createdAt;
          if (isObject(memo) && isObject(memo.message) && typeof memo.message.createdAt === 'number') value = memo.message.createdAt;
          var stateNode = cursor.memoizedState;
          if (stateNode && stateNode.memoizedState && typeof stateNode.memoizedState.createdAt === 'number') {
            value = stateNode.memoizedState.createdAt;
          }
          if (stateNode && Array.isArray(stateNode.memoizedState)) {
            for (var s = 0; s < stateNode.memoizedState.length; s += 1) {
              var hook = stateNode.memoizedState[s];
              if (isObject(hook) && typeof hook.createdAt === 'number') { value = hook.createdAt; break; }
            }
          }
        } catch (err) { /* ignore */ }
        cursor = cursor.return;
        hops += 1;
      }
      if (typeof value === 'number') {
        found += 1;
        try {
          node.setAttribute('data-muse-ext-created-at', String(Math.round(value)));
          stamped += 1;
        } catch (err) { /* ignore */ }
      }
    }
    return { ok: true, messages: nodes.length, found: found, stamped: stamped };
  }

  function probeProvider() {
    var found = discover();
    if (!found.ok) return { ok: false, code: found.code, detail: found.detail };
    var provider = found.provider;
    return {
      ok: true,
      route: 'rpc',
      connectionState: String(provider.connectionState),
      isReady: provider.isReady === true,
      targetKeyHash: found.targetKeyHash,
      anchorSelectorUsed: found.anchorSelectorUsed || null,
      anchorCount: found.anchorCount || null,
      hasVmName: !!provider.vmName,
      providerKeys: Object.keys(provider).filter(function (key) {
        return typeof provider[key] === 'function';
      }).slice(0, 20),
      pushEvents: (wsReady() && Object.keys(wsReady().events)) || []
    };
  }

  function run(op) {
    if (op === 'decide-approval') return decideApproval();
    if (op === 'probe-provider') return Promise.resolve(probeProvider());

    if (op === 'bridge-approvals') return Promise.resolve(bridgeApprovals());
    if (op === 'stamp-created-at') return Promise.resolve(stampCreatedAt());
    if (op === 'probe-events') {
      var probeFound = discover();
      if (!probeFound.ok) return Promise.resolve({ ok: false, code: probeFound.code });
      var subscribed = subscribe(probeFound.provider);
      return Promise.resolve({ ok: true, subscribed: subscribed, targetKeyHash: probeFound.targetKeyHash });
    }

    var found = ensureProvider(opts.expectedTargetKeyHash);
    if (!found.ok) return Promise.resolve({ ok: false, code: found.code, detail: found.detail || '' });
    var provider = found.provider;
    var base = { ok: true, route: 'rpc', targetKeyHash: found.targetKeyHash };

    if (op === 'init') {
      if (!isConnected(provider)) return Promise.resolve({ ok: false, code: 'not-connected' });
      var subscribedEvents = subscribe(provider);
      base.subscribed = subscribedEvents;
      base.connectionState = String(provider.connectionState);
      return Promise.resolve(base);
    }

    if (op === 'approvals') {
      var scope = opts.scope || 'network';
      if (scope !== 'network' && scope !== 'all') {
        return Promise.resolve({ ok: false, code: 'invalid_scope' });
      }
      var requestName = opts.rpc && opts.rpc.approvalRequest ? opts.rpc.approvalRequest : 'egress.approvals';
      return requestWithTarget(provider, requestName, {}, found.targetKey).then(function (response) {
        var normalized = normalizeApprovals(response, scope);
        base.pending = normalized.pending;
        base.pendingCount = normalized.pending.length;
        base.doubleListed = normalized.doubleListed;
        base.responseKeys = keyNamesOf(response);
        base.lists = normalized.lists;
        return base;
      }, function (err) {
        return { ok: false, code: 'rpc_failed', detail: errorInfo(err) };
      });
    }

    if (op === 'tasks') {
      var candidates = (opts.rpc && opts.rpc.taskRequestCandidates) || ['egress.tasks'];
      var index = 0;
      var attempt = function () {
        if (index >= candidates.length) {
          return { ok: false, code: 'task-request-missing', tried: candidates.slice(0, 6) };
        }
        var name = candidates[index];
        index += 1;
        return send(provider, name, {}).then(function (response) {
          var tasks = normalizeTasks(response);
          var keys = keyNamesOf(response);
          var looksLikeList = tasks.length > 0 || keys.indexOf('tasks') !== -1 || keys.indexOf('items') !== -1;
          if (!looksLikeList) return attempt();
          var withBase = Object.assign({}, base, { ok: true, request: name, tasks: tasks, responseKeys: keys });
          return withBase;
        }, function () {
          return attempt();
        });
      };
      return Promise.resolve(attempt());
    }

    return Promise.resolve({ ok: false, code: 'unknown-op', detail: String(op) });
  }

  try {
    var op = opts.op || 'init';
    return Promise.resolve(run(op)).then(function (result) {
      return result;
    }, function (err) {
      return { ok: false, code: 'unexpected', detail: errorInfo(err) };
    });
  } catch (err) {
    return Promise.resolve({ ok: false, code: 'threw', detail: errorInfo(err) });
  }
}

(function exposeInjected(globalScope) {
  'use strict';
  globalScope.MuseInjected = globalScope.MuseInjected || {};
  globalScope.MuseInjected.providerRpc = museProviderRpc;
  if (globalScope.Muse) {
    globalScope.Muse.injected = globalScope.MuseInjected;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
