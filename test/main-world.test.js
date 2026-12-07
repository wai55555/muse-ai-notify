'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { ROOT, FakeNode, createDocument, createSandbox, BG_FILES } = require('./harness');

const SOURCE = fs.readFileSync(path.join(ROOT, 'src/main-world/provider-rpc.js'), 'utf8');

const plain = (value) => JSON.parse(JSON.stringify(value));

function makeWorld(options) {
  const opts = options || {};
  const doc = createDocument({});
  const posted = [];
  const win = {
    location: { origin: 'https://muse.ai' },
    postMessage(message) { posted.push(message); }
  };
  const provider = opts.provider === null ? null : makeProvider(Object.assign({ onRequest: opts.onRequest }, opts.provider || {}));
  if (provider) {
    const anchor = new FakeNode('div');
    anchor.setAttribute('aria-label', 'Chat messages');
    doc.body.appendChild(anchor);
    const providerFiber = {
      memoizedProps: { value: provider },
      memoizedState: null,
      stateNode: null,
      type: null,
      return: null,
      child: null,
      sibling: null
    };
    anchor.__reactFiber$test = {
      memoizedProps: {},
      memoizedState: null,
      stateNode: null,
      type: null,
      return: providerFiber,
      child: null,
      sibling: null
    };
  }
  if (opts.queryClient) {
    const rootFiber = doc.documentElement;
    rootFiber.__reactFiber$root = {
      memoizedProps: {},
      memoizedState: null,
      stateNode: { client: opts.queryClient },
      type: null,
      return: null,
      child: null,
      sibling: null
    };
  }
  const context = vm.createContext({
    document: doc,
    window: win,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Error,
    Map,
    Set
  });
  vm.runInContext(SOURCE, context, { filename: 'provider-rpc.js' });
  const fn = context.museProviderRpc;
  return {
    doc,
    win,
    posted,
    provider,
    fn,
    context,
    call: (payload) => Promise.resolve(fn(payload))
  };
}

function makeLoadedWorld(options) {
  const opts = options || {};
  const doc = createDocument({});
  const posted = [];
  const win = {
    location: { origin: 'https://muse.ai' },
    postMessage(message) { posted.push(message); }
  };
  const provider = makeProvider(Object.assign({ onRequest: opts.onRequest }, opts.provider || {}));
  const anchor = new FakeNode('div');
  anchor.setAttribute('aria-label', 'Chat messages');
  doc.body.appendChild(anchor);
  const providerFiber = {
    memoizedProps: { value: provider },
    memoizedState: null,
    stateNode: null,
    type: null,
    return: null,
    child: null,
    sibling: null
  };
  anchor.__reactFiber$test = {
    memoizedProps: {},
    memoizedState: null,
    stateNode: null,
    type: null,
    return: providerFiber,
    child: null,
    sibling: null
  };
  const sandbox = createSandbox({ document: doc, window: win, files: BG_FILES });
  return {
    sandbox,
    fn: sandbox.MuseInjected.providerRpc,
    provider,
    posted,
    call: (payload) => Promise.resolve(sandbox.MuseInjected.providerRpc(payload))
  };
}

function makeProvider(options) {
  const opts = options || {};
  const provider = {
    gatewayUrl: 'wss://hatch.example/v1/noise',
    vmName: 'vm-1',
    isReady: opts.isReady === undefined ? true : opts.isReady,
    connectionState: opts.connectionState || 'connected',
    events: [],
    onEvent(handler) { provider.events.push(handler); },
    ensureLiveConnection() { return Promise.resolve(); },
    async sendRequest(name, params, requestOptions) {
      provider.calls = provider.calls || [];
      provider.calls.push({ name, params, options: requestOptions });
      if (opts.onRequest) return opts.onRequest(name, params);
      return { pending_approvals: [] };
    }
  };
  return provider;
}

const BASE_PAYLOAD = {
  op: 'init',
  selectors: { chatMessagesAnchor: '[aria-label="Chat messages"]', messageItem: '[data-message-item]' },
  rpc: { approvalRequest: 'egress.approvals', taskRequestCandidates: ['egress.tasks', 'tasks.list'] },
  pushEvents: ['approvals.snapshot', 'task.status'],
  sourceTag: 'muse-ai-notify',
  timeoutMs: 2000
};

test('the MAIN-world function is self-contained (REQ-10.4)', () => {
  const world = makeWorld({});
  const source = world.fn.toString();
  const isolated = vm.createContext({
    document: world.doc,
    window: world.win,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Error
  });
  const fn = vm.runInContext('(' + source + ')', isolated);
  assert.equal(typeof fn, 'function');
  assert.equal(/\bMuse\b/.test(source), false);
  assert.equal(/import\s*\(/.test(source), false);
  assert.equal(/\brequire\s*\(/.test(source), false);
});

test('discovers the provider, subscribes once, and posts wakes (REQ-3.1)', async () => {
  const world = makeWorld({});
  const result = plain(await world.call(BASE_PAYLOAD));
  assert.equal(result.ok, true);
  assert.equal(result.route, 'rpc');
  assert.equal(result.connectionState, 'connected');
  assert.deepEqual(Array.from(result.subscribed), ['approvals.snapshot', 'task.status']);
  assert.equal(typeof result.targetKeyHash, 'string');

  assert.equal(world.provider.events.length, 2);
  world.provider.events[0]();
  assert.equal(world.posted.length, 1);
  assert.equal(world.posted[0].type, 'wake');
  assert.equal(world.posted[0].event, 'approvals.snapshot');
  assert.deepEqual(Object.keys(world.posted[0]).sort(), ['at', 'event', 'source', 'type']);

  await world.call(BASE_PAYLOAD);
  assert.equal(world.provider.events.length, 2);
});

test('rejects providers that do not meet the connection conditions (REQ-3.1)', async () => {
  const notReady = makeWorld({ provider: { isReady: false } });
  const result = plain(await notReady.call(BASE_PAYLOAD));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'not-connected');

  const noAnchor = makeWorld({ provider: null });
  const result2 = plain(await noAnchor.call(BASE_PAYLOAD));
  assert.equal(result2.ok, false);
  assert.equal(result2.code, 'anchor-count');
});

test('dedupes approval responses by id and returns allow-listed pending items (REQ-2.16 / REQ-0.7)', async () => {
  const world = makeWorld({
    onRequest: (name) => {
      if (name !== 'egress.approvals') return {};
      return {
        pending_approvals: [
          { approval_id: 'ap-1', status: 'pending', payload: { type: 'network' }, payloadPreview: { type: 'network' }, request_expires_at_ms: 1234 },
          { approval_id: 'ap-2', status: 'pending', payload: { type: 'outgoing_media' }, session_id: 'conv-alpha-123' },
          { approval_id: 'ap-3', status: 'decided', payload: { type: 'network' } }
        ],
        pending: [{ approval_id: 'ap-1', status: 'pending', payload: { type: 'network' } }],
        recent_approvals: [{ approval_id: 'ap-9', status: 'decided' }],
        next_cursor: 'cursor',
        schema_version: 1,
        emitted_at_ms: 99,
        secretText: 'this must not leak'
      };
    }
  });
  const result = plain(await world.call(Object.assign({}, BASE_PAYLOAD, { op: 'approvals' })));
  assert.equal(result.ok, true);
  assert.equal(result.pending.length, 2);
  assert.deepEqual(result.pending.map((item) => item.id), ['ap-1', 'ap-2']);
  assert.equal(result.pending[0].type, 'network');
  assert.equal(result.pending[0].expiresAt, 1234);
  assert.equal(result.pending[1].sessionId, 'conv-alpha-123', 'session_id は帰属判定にだけ使う');
  assert.equal(result.doubleListed, true);
  assert.ok(result.responseKeys.includes('secretText'), 'キー名だけは診断に使える');
  assert.equal(JSON.stringify(result).includes('this must not leak'), false, '値は返さない');
  assert.equal(world.provider.calls[0].params && Object.keys(world.provider.calls[0].params).length, 0);
});

test('detects a changed targetKey right before a request and aborts (REQ-3.1)', async () => {
  const world = makeWorld({});
  const result = plain(await world.call(Object.assign({}, BASE_PAYLOAD, {
    op: 'approvals',
    expectedTargetKeyHash: 'deadbeef'
  })));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'target-changed');
  assert.equal((world.provider.calls || []).length, 0);
});

test('tries task RPC candidates in order and normalizes statuses (REQ-3.11 / P-3)', async () => {
  const world = makeWorld({
    onRequest: (name) => {
      if (name === 'egress.tasks') throw new Error('unknown-method');
      if (name === 'tasks.list') {
        return { tasks: [
          { task_id: 't1', status: 'completed' },
          { task_id: 't2', status: 'errored' },
          { task_id: 't3', state: 'in_progress' }
        ] };
      }
      return {};
    }
  });
  const result = plain(await world.call(Object.assign({}, BASE_PAYLOAD, { op: 'tasks' })));
  assert.equal(result.ok, true);
  assert.equal(result.request, 'tasks.list');
  assert.deepEqual(result.tasks.map((task) => [task.id, task.status]), [['t1', 'completed'], ['t2', 'failed'], ['t3', 'running']]);

  const missing = makeWorld({ onRequest: () => ({ ok: true }) });
  const result2 = plain(await missing.call(Object.assign({}, BASE_PAYLOAD, { op: 'tasks' })));
  assert.equal(result2.ok, false);
  assert.equal(result2.code, 'task-request-missing');
});

test('lists pending approvals from the React Query bridge (REQ-3.2 / P-5)', async () => {
  const queries = [
    { state: { data: { pending: [{ approvalId: 'a1', payloadPreview: { type: 'network' } }] } } },
    { state: { data: { pendingApprovals: [{ approvalId: 'a2', type: 'device' }] } } },
    { state: { data: { unrelated: true } } }
  ];
  const queryClient = { getQueryCache: () => ({ getAll: () => queries }) };
  const world = makeWorld({ queryClient });
  const result = plain(await world.call(Object.assign({}, BASE_PAYLOAD, { op: 'bridge-approvals' })));
  assert.equal(result.ok, true);
  assert.deepEqual(result.pending.map((item) => item.id), ['a1', 'a2']);
  assert.equal(result.pending[0].type, 'network');
});

test('returns a result for unknown ops without throwing', async () => {
  const world = makeWorld({});
  const result = plain(await world.call(Object.assign({}, BASE_PAYLOAD, { op: 'unknown' })));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'unknown-op');
});

test('discovers the provider and reads approvals through the real file loading path', async () => {
  const world = makeLoadedWorld({
    onRequest: (name) => {
      if (name === 'egress.approvals') {
        return { pending_approvals: [{ approval_id: 'ap-1', status: 'pending', payload: { type: 'network' } }] };
      }
      return {};
    }
  });
  const init = plain(await world.call(BASE_PAYLOAD));
  assert.equal(init.ok, true);
  assert.deepEqual(Array.from(init.subscribed), ['approvals.snapshot', 'task.status']);

  const result = plain(await world.call(Object.assign({}, BASE_PAYLOAD, { op: 'approvals' })));
  assert.equal(result.ok, true);
  assert.deepEqual(result.pending.map((item) => item.id), ['ap-1']);

  const tasks = plain(await world.call(Object.assign({}, BASE_PAYLOAD, { op: 'tasks' })));
  assert.equal(tasks.ok, false, '候補が全て失敗したら task-request-missing');

  const stamped = plain(await world.call(Object.assign({}, BASE_PAYLOAD, { op: 'stamp-created-at' })));
  assert.equal(stamped.ok, true);
  assert.equal(typeof stamped.messages, 'number');

  const probe = plain(await world.call(Object.assign({}, BASE_PAYLOAD, { op: 'probe-provider' })));
  assert.equal(probe.ok, true);
  assert.equal(probe.route, 'rpc');
  assert.ok(Array.isArray(probe.pushEvents));
});

test('uses data-message-item as the provider anchor when aria-label is absent (P-9)', async () => {
  const doc = createDocument({});
  const posted = [];
  const win = { location: { origin: 'https://muse.ai' }, postMessage(message) { posted.push(message); } };
  const provider = makeProvider({ onRequest: () => ({ pending_approvals: [] }) });
  const messageEl = new FakeNode('div');
  messageEl.setAttribute('data-message-item', 'true');
  const providerFiber = {
    memoizedProps: { value: provider }, memoizedState: null, stateNode: null, type: null,
    return: null, child: null, sibling: null
  };
  messageEl.__reactFiber$test = {
    memoizedProps: {}, memoizedState: null, stateNode: null, type: null,
    return: providerFiber, child: null, sibling: null
  };
  doc.body.appendChild(messageEl);
  const sandbox = createSandbox({ document: doc, window: win, files: BG_FILES });
  const payload = Object.assign({}, BASE_PAYLOAD, {
    selectors: {
      chatMessagesAnchor: '[aria-label="Chat messages"]',
      chatAnchorCandidates: ['[aria-label="Chat messages"]', '[role="log"]', '[data-message-item]'],
      messageItem: '[data-message-item]'
    }
  });
  const init = plain(await sandbox.MuseInjected.providerRpc(payload));
  assert.equal(init.ok, true);
  const probe = plain(await sandbox.MuseInjected.providerRpc(Object.assign({}, payload, { op: 'probe-provider' })));
  assert.equal(probe.ok, true);
  assert.equal(probe.anchorSelectorUsed, '[data-message-item]');
  assert.equal(probe.anchorCount, 1);
});

const approvalItem = (overrides = {}) => ({
  approval_id: 'ap-1',
  status: 'pending',
  request_expires_at_ms: Date.now() + 60_000,
  payload: { type: 'network' },
  decision_options: [
    { kind: 'allow_once' },
    { kind: 'allow_always', label: { kind: 'allow_always_scoped', scope: 'destination' } },
    { kind: 'deny' }
  ],
  ...overrides
});

const pendingResponse = (items) => ({ pending_approvals: items });
const listPayload = (scope) => Object.assign({}, BASE_PAYLOAD, { op: 'approvals', scope });
const decidePayload = (overrides = {}) => Object.assign({}, BASE_PAYLOAD, {
  op: 'decide-approval', approvalId: 'ap-1', scope: 'network',
  authorizedUntil: Date.now() + 5000, ...overrides
});

test('eligibility follows scope, expiry, decision options, and the D-1 payment exclusion', async () => {
  const types = ['network', 'connector', 'device', 'browser_action', 'browser_task_confirmation',
    'outgoing_media', 'browser_checkout', 'stripe_link_checkout', 'shopify_checkout', 'teleport'];
  const items = types.map((type) => approvalItem({ approval_id: type, payload: { type } }));
  const world = makeWorld({ onRequest: () => pendingResponse(items) });
  const all = plain(await world.call(listPayload('all')));
  const eligibleAll = all.pending.filter((item) => item.eligible).map((item) => item.id);
  assert.deepEqual(eligibleAll, types.slice(0, 6), 'payments and unknown types are always excluded');
  assert.equal(JSON.stringify(all.pending).includes('decision_options'), false, 'decision options never leave the page');

  const onlyNetwork = plain(await world.call(listPayload('network')));
  assert.deepEqual(onlyNetwork.pending.filter((item) => item.eligible).map((item) => item.id), ['network']);

  const edge = [
    approvalItem({ approval_id: 42 }),
    approvalItem({ approval_id: 'expired', request_expires_at_ms: Date.now() - 1 }),
    approvalItem({ approval_id: 'no-payload', payload: undefined }),
    approvalItem({ approval_id: 'deny-only', decision_options: [{ kind: 'deny' }] }),
    approvalItem({ approval_id: 'bad-always', decision_options: [
      { kind: 'allow_always', label: { kind: 'allow_always_scoped', scope: 'everything' } }
    ] }),
    approvalItem({ approval_id: 'good-always', decision_options: [
      { kind: 'allow_always', label: { kind: 'allow_always_scoped', scope: 'entity' } }
    ] })
  ];
  const world2 = makeWorld({ onRequest: () => pendingResponse(edge) });
  const result = plain(await world2.call(listPayload('all')));
  assert.deepEqual(result.pending.map((item) => item.eligible), [false, false, false, false, false, true]);
});

test('decide submits the server-offered allow_always scope with expectedTargetKey', async () => {
  const world = makeWorld({
    onRequest: (name) => {
      if (name === 'egress.approvals') return pendingResponse([approvalItem()]);
      if (name === 'egress.approval.decide') {
        return { approval: { approval_id: 'ap-1', status: 'approved' } };
      }
      return {};
    }
  });
  const result = plain(await world.call(decidePayload({ scope: 'all' })));
  assert.deepEqual(result, { ok: true, status: 'approved', decision: 'allow_always' });
  const calls = world.provider.calls;
  assert.deepEqual(calls.map((call) => call.name), ['egress.approvals', 'egress.approval.decide']);
  assert.deepEqual(plain(calls[1].params), {
    approval_id: 'ap-1', decision: 'allow_always', always_scope: 'destination',
    allow_always_scope: 'destination', notification_channel: 'ui'
  });
  const target = JSON.stringify([world.provider.gatewayUrl, world.provider.vmName]);
  for (const call of calls) assert.deepEqual(plain(call.options), { expectedTargetKey: target });
});

test('decide falls back to allow_once without inventing a scope', async () => {
  const options = [
    { kind: 'allow_always', label: { kind: 'allow_always_scoped', scope: 'everything' } },
    { kind: 'allow_once' },
    { kind: 'deny' }
  ];
  const world = makeWorld({
    onRequest: (name) => {
      if (name === 'egress.approvals') return pendingResponse([approvalItem({ decision_options: options })]);
      return { approval: { approval_id: 'ap-1', status: 'approved' } };
    }
  });
  const result = plain(await world.call(decidePayload({ scope: 'all' })));
  assert.equal(result.decision, 'allow_once');
  const decide = world.provider.calls.find((call) => call.name === 'egress.approval.decide');
  assert.deepEqual(plain(decide.params), { approval_id: 'ap-1', decision: 'allow_once', notification_channel: 'ui' });
});

test('decide reports no_longer_pending and unsupported decisions without submitting', async () => {
  const gone = makeWorld({ onRequest: () => pendingResponse([]) });
  assert.deepEqual(plain(await gone.call(decidePayload())), { ok: true, status: 'no_longer_pending' });
  assert.deepEqual(gone.provider.calls.map((call) => call.name), ['egress.approvals']);

  for (const entry of [
    { item: approvalItem({ payload: { type: 'connector' } }), scope: 'network' },
    { item: approvalItem({ payload: { type: 'browser_checkout' } }), scope: 'all' },
    { item: approvalItem({ payload: { type: 'teleport' } }), scope: 'all' },
    { item: approvalItem({ request_expires_at_ms: Date.now() - 1 }), scope: 'all' },
    { item: approvalItem({ decision_options: [{ kind: 'deny' }] }), scope: 'all' }
  ]) {
    const world = makeWorld({ onRequest: () => pendingResponse([entry.item]) });
    const result = plain(await world.call(decidePayload({ scope: entry.scope })));
    assert.deepEqual(result, { ok: false, code: 'unsupported_decision' });
    assert.deepEqual(world.provider.calls.map((call) => call.name), ['egress.approvals']);
  }
});

test('decide stops with gateway_changed when the chat switched during the list call', async () => {
  const world = makeWorld({
    onRequest: (name) => {
      if (name === 'egress.approvals') {
        world.provider.vmName = 'vm-2';
        return pendingResponse([approvalItem()]);
      }
      return { approval: { approval_id: 'ap-1', status: 'approved' } };
    }
  });
  assert.deepEqual(plain(await world.call(decidePayload())), { ok: false, code: 'gateway_changed' });
  assert.deepEqual(world.provider.calls.map((call) => call.name), ['egress.approvals']);

  const swapped = makeWorld({
    onRequest: (name) => {
      if (name === 'egress.approvals') {
        swapped.provider.sendRequest = async () => ({ approval: { approval_id: 'ap-1', status: 'approved' } });
        return pendingResponse([approvalItem()]);
      }
      return {};
    }
  });
  assert.deepEqual(plain(await swapped.call(decidePayload())), { ok: false, code: 'gateway_changed' });
});

test('decide refuses stale authority and wrong origins or scopes', async () => {
  for (const authorizedUntil of [Date.now() - 1, undefined, Number.NaN, Infinity]) {
    const world = makeWorld({ onRequest: () => pendingResponse([approvalItem()]) });
    assert.deepEqual(plain(await world.call(decidePayload({ authorizedUntil }))), { ok: false, code: 'authorization_expired' });
    assert.deepEqual(world.provider.calls.map((call) => call.name), ['egress.approvals']);
  }
  const world = makeWorld({ onRequest: () => pendingResponse([approvalItem()]) });
  world.win.location.origin = 'https://example.com';
  assert.deepEqual(plain(await world.call(decidePayload())), { ok: false, code: 'wrong_origin' });
  assert.equal((world.provider.calls || []).length, 0);
  assert.deepEqual(plain(await world.call(decidePayload({ scope: 'everything' }))), { ok: false, code: 'invalid_scope' });
});

test('decide confirms through a read-back and rejects inconclusive results', async () => {
  const readback = makeWorld({
    onRequest: (name) => {
      if (name === 'egress.approvals') return pendingResponse([approvalItem()]);
      if (name === 'egress.approval.decide') return {};
      if (name === 'egress.approval') return { approval: { approval_id: 'ap-1', status: 'approved' } };
      return {};
    }
  });
  assert.deepEqual(plain(await readback.call(decidePayload())), { ok: true, status: 'approved', decision: 'allow_always' });
  assert.deepEqual(readback.provider.calls.map((call) => call.name),
    ['egress.approvals', 'egress.approval.decide', 'egress.approval']);

  for (const reply of [
    undefined,
    { approval: { approval_id: 'ap-1', status: 'timed_out' } },
    { approval: { approval_id: 'someone-else', status: 'approved' } }
  ]) {
    const world = makeWorld({
      onRequest: (name) => {
        if (name === 'egress.approvals') return pendingResponse([approvalItem()]);
        if (name === 'egress.approval.decide') return reply;
        return reply;
      }
    });
    assert.deepEqual(plain(await world.call(decidePayload())), { ok: false, code: 'approval_not_confirmed' });
  }
});

test('decide reports rpc_failed when the page request throws', async () => {
  const world = makeWorld({ onRequest: () => { throw new Error('boom'); } });
  assert.deepEqual(plain(await world.call(decidePayload())), { ok: false, code: 'rpc_failed' });
});

test('allow_always accepts every allowed server scope', async () => {
  for (const scope of ['destination', 'destination_domain', 'entity', 'connector_all_actions', 'recipient']) {
    const options = [
      { kind: 'allow_always', label: { kind: 'allow_always_scoped', scope } },
      { kind: 'allow_once' }
    ];
    const world = makeWorld({
      onRequest: (name) => {
        if (name === 'egress.approvals') return pendingResponse([approvalItem({ decision_options: options })]);
        return { approval: { approval_id: 'ap-1', status: 'approved' } };
      }
    });
    const result = plain(await world.call(decidePayload({ scope: 'all' })));
    assert.equal(result.decision, 'allow_always', scope);
    const decide = world.provider.calls.find((call) => call.name === 'egress.approval.decide');
    assert.equal(plain(decide.params).always_scope, scope);
    assert.equal(plain(decide.params).allow_always_scope, scope);
  }
});

test('an unscoped allow_always falls back to allow_once without inventing a scope', async () => {
  const cases = [
    [{ kind: 'allow_always' }, { kind: 'allow_once' }],
    [{ kind: 'allow_always', label: { kind: 'allow_once', scope: 'destination' } }, { kind: 'allow_once' }],
    [{ kind: 'allow_always', label: { kind: 'allow_always_scoped' } }, { kind: 'allow_once' }]
  ];
  for (const options of cases) {
    const world = makeWorld({
      onRequest: (name) => {
        if (name === 'egress.approvals') return pendingResponse([approvalItem({ decision_options: options })]);
        return { approval: { approval_id: 'ap-1', status: 'approved' } };
      }
    });
    const result = plain(await world.call(decidePayload({ scope: 'all' })));
    assert.equal(result.decision, 'allow_once');
    const decide = world.provider.calls.find((call) => call.name === 'egress.approval.decide');
    assert.deepEqual(plain(decide.params), { approval_id: 'ap-1', decision: 'allow_once', notification_channel: 'ui' });
  }
});

test('a read-back failure after a decide reply is reported as rpc_failed', async () => {
  const world = makeWorld({
    onRequest: (name) => {
      if (name === 'egress.approvals') return pendingResponse([approvalItem()]);
      if (name === 'egress.approval.decide') return {};
      if (name === 'egress.approval') throw new Error('read-back failed');
      return {};
    }
  });
  assert.deepEqual(plain(await world.call(decidePayload())), { ok: false, code: 'rpc_failed' });
  assert.deepEqual(world.provider.calls.map((call) => call.name),
    ['egress.approvals', 'egress.approval.decide', 'egress.approval']);
});
