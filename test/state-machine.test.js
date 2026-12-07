'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSandbox } = require('./harness');

function load() {
  const sandbox = createSandbox({});
  return sandbox.Muse;
}

const plain = (value) => JSON.parse(JSON.stringify(value));

function drive(Muse, conversationId, events) {
  let session = Muse.stateMachine.createSession(conversationId);
  let effects = [];
  for (const event of events) {
    const result = Muse.stateMachine.reduce(session, event, Muse.config);
    session = result.session;
    effects = effects.concat(result.effects);
  }
  return { session, effects };
}

test('does not notify completions without an observed start (REQ-2.1)', () => {
  const Muse = load();
  const { effects } = drive(Muse, 'c1', [
    { type: 'complete', at: 10_000, kind: 'reply', messageId: 'm1', dedupeKey: 'reply:c1:m1', minDurationMs: 0 }
  ]);
  assert.equal(effects.filter((effect) => effect.type === 'notify').length, 0);
  assert.equal(effects.some((effect) => effect.type === 'suppressed' && effect.reason === 'not-armed'), true);
});

test('notifies on start-to-complete and marks unread (REQ-2.6 / REQ-2.21)', () => {
  const Muse = load();
  const { session, effects } = drive(Muse, 'c1', [
    { type: 'run-start', at: 0, kind: 'reply' },
    { type: 'complete', at: 10_000, kind: 'reply', messageId: 'm1', dedupeKey: 'reply:c1:m1', minDurationMs: 5000, viewed: false }
  ]);
  const notify = effects.find((effect) => effect.type === 'notify');
  assert.ok(notify);
  assert.equal(notify.kind, 'reply');
  assert.equal(notify.thresholdMet, true);
  assert.equal(notify.durationMs, 10_000);
  assert.equal(session.unread, true);
  assert.equal(Muse.stateMachine.displayState(session), 'done-unread');
});

test('below the threshold only the suppression flag is set; unread still applies (REQ-2.6)', () => {
  const Muse = load();
  const { session, effects } = drive(Muse, 'c1', [
    { type: 'run-start', at: 0, kind: 'reply' },
    { type: 'complete', at: 2_000, kind: 'reply', messageId: 'm1', dedupeKey: 'k', minDurationMs: 5000, viewed: false }
  ]);
  const notify = effects.find((effect) => effect.type === 'notify');
  assert.equal(notify.thresholdMet, false);
  assert.equal(notify.durationMs, 2000);
  assert.equal(session.unread, true);
});

test('excludes approval wait time from the threshold window (U-2 park method)', () => {
  const Muse = load();
  const { session } = drive(Muse, 'c1', [
    { type: 'run-start', at: 0, kind: 'reply' },
    { type: 'approval-added', at: 1000, items: [{ id: 'a1', type: 'network' }] },
    { type: 'approval-removed', at: 6000, ids: ['a1'] },
    { type: 'complete', at: 10_000, kind: 'reply', messageId: 'm1', dedupeKey: 'k', minDurationMs: 5000, viewed: true }
  ]);
  assert.equal(session.pendingApprovals.length, 0);
  assert.equal(session.run, null);
});

test('waiting for approval takes precedence over running (REQ-2.20)', () => {
  const Muse = load();
  const { session } = drive(Muse, 'c1', [
    { type: 'run-start', at: 0, kind: 'reply' },
    { type: 'approval-added', at: 100, items: [{ id: 'a1', type: 'network' }, { id: 'a1', type: 'network' }] }
  ]);
  assert.equal(session.pendingApprovals.length, 1, '同じ approval_id は畳む（REQ-2.16）');
  assert.equal(Muse.stateMachine.displayState(session), 'waiting');
});

test('a new run while unread-held shows running; a viewed completion clears unread (REQ-2.22)', () => {
  const Muse = load();
  let session = Muse.stateMachine.createSession('c1');
  let result = Muse.stateMachine.reduce(session, {
    type: 'run-start', at: 0, kind: 'reply'
  }, Muse.config);
  result = Muse.stateMachine.reduce(result.session, {
    type: 'complete', at: 5000, kind: 'reply', messageId: 'm1', dedupeKey: 'k1', minDurationMs: 0, viewed: false
  }, Muse.config);
  assert.equal(result.session.unread, true);
  assert.equal(Muse.stateMachine.displayState(result.session), 'done-unread');

  result = Muse.stateMachine.reduce(result.session, { type: 'run-start', at: 6000, kind: 'reply' }, Muse.config);
  assert.equal(result.session.unread, true, '未読フラグは保持される');
  assert.equal(Muse.stateMachine.displayState(result.session), 'running');

  result = Muse.stateMachine.reduce(result.session, {
    type: 'complete', at: 7000, kind: 'reply', messageId: 'm2', dedupeKey: 'k2', minDurationMs: 0, viewed: true
  }, Muse.config);
  assert.equal(result.session.unread, false, '開いた状態の完了は未読にしない');
});

test('a user Stop neither rings nor changes unread (REQ-2.3 / REQ-2.22)', () => {
  const Muse = load();
  let session = Muse.stateMachine.createSession('c1');
  let result = Muse.stateMachine.reduce(session, { type: 'run-start', at: 0, kind: 'reply', userStopSeq: 0 }, Muse.config);
  session = result.session;
  result = Muse.stateMachine.reduce(session, {
    type: 'complete', at: 5000, kind: 'reply', messageId: 'm1', dedupeKey: 'k', userStopSeq: 1, minDurationMs: 0, viewed: false
  }, Muse.config);
  assert.equal(result.effects.filter((effect) => effect.type === 'notify').length, 0);
  assert.equal(result.effects.some((effect) => effect.reason === 'stopped-by-user'), true);
  assert.equal(result.session.run, null);
  assert.equal(result.session.unread, false);
});

test('failures skip unread and collapse to idle in the sidebar (U-6)', () => {
  const Muse = load();
  const { session, effects } = drive(Muse, 'c1', [
    { type: 'run-start', at: 0, kind: 'reply' },
    { type: 'failure', at: 3000, code: 'quota', eventId: 'm1', dedupeKey: 'failure:c1:quota:m1' }
  ]);
  const notify = effects.find((effect) => effect.type === 'notify');
  assert.equal(notify.kind, 'failure');
  assert.equal(notify.failureCode, 'quota');
  assert.equal(session.unread, false);
  assert.equal(session.failure.code, 'quota');
  assert.equal(Muse.stateMachine.displayState(session), 'idle');
});

test('busy-limit overruns become the stalled failure kind (REQ-2.8)', () => {
  const Muse = load();
  const { session, effects } = drive(Muse, 'c1', [
    { type: 'run-start', at: 0, kind: 'reply' },
    { type: 'busy-tick', at: 31 * 60 * 1000, limitMs: 30 * 60 * 1000 }
  ]);
  assert.equal(session.failure.code, 'stalled');
  assert.equal(effects.filter((effect) => effect.type === 'notify' && effect.kind === 'failure').length, 1);
});

test('viewing a session clears unread (REQ-2.21)', () => {
  const Muse = load();
  const { session, effects } = drive(Muse, 'c1', [
    { type: 'run-start', at: 0, kind: 'reply' },
    { type: 'complete', at: 4000, kind: 'reply', messageId: 'm1', dedupeKey: 'k', minDurationMs: 0, viewed: false },
    { type: 'view', at: 5000 }
  ]);
  assert.equal(session.unread, false);
  assert.equal(effects.some((effect) => effect.type === 'unread-cleared'), true);
  assert.equal(Muse.stateMachine.displayState(session), 'idle');
});

test('concurrent background and reply runs complete per kind', () => {
  const Muse = load();
  const { session, effects } = drive(Muse, 'c1', [
    { type: 'run-start', at: 0, kind: 'reply' },
    { type: 'run-start', at: 100, kind: 'background' },
    { type: 'complete', at: 2000, kind: 'background', taskId: 't1', dedupeKey: 'background:t1', minDurationMs: 0, viewed: true }
  ]);
  assert.equal(effects.filter((effect) => effect.type === 'notify').length, 1);
  assert.equal(session.run !== null, true, 'reply の run は残る');
  assert.deepEqual(plain(session.run.kinds), ['reply']);
});

test('undetermined stays an internal state without changing display (REQ-3.17 / U-8)', () => {
  const Muse = load();
  const { session, effects } = drive(Muse, 'c1', [
    { type: 'run-start', at: 0, kind: 'reply' },
    { type: 'undetermined', at: 3000, reason: 'multiple-media' }
  ]);
  assert.equal(session.undetermined.reason, 'multiple-media');
  assert.equal(effects.some((effect) => effect.type === 'undetermined'), true);
  assert.equal(Muse.stateMachine.displayState(session), 'running');
});

test('dedupe keys follow the per-kind definitions (REQ-2.16)', () => {
  const Muse = load();
  assert.equal(Muse.dedupe.reply('c1', 'm1'), 'reply:c1:m1');
  assert.equal(Muse.dedupe.approval('ap-1'), 'approval:ap-1');
  assert.equal(Muse.dedupe.background('task-1'), 'background:task-1');
  assert.equal(Muse.dedupe.failure('c1', 'quota', 'm1'), 'failure:c1:quota:m1');
  assert.equal(Muse.dedupe.domApproval('card', 'abc'), 'approval-dom:card:abc');
  assert.notEqual(Muse.dedupe.reply('a:b', 'c'), Muse.dedupe.reply('a', 'b:c'));

  const seen = {};
  assert.equal(Muse.dedupe.remember(seen, 'k', 100), true);
  assert.equal(Muse.dedupe.remember(seen, 'k', 200), false);
  assert.equal(seen.k, 200, 'a repeated key is refreshed instead of staying at the oldest timestamp');
});

test('failure codes do not carry into a new generation (REQ-2.9)', () => {
  const Muse = load();
  let session = Muse.stateMachine.createSession('c1');
  let result = Muse.stateMachine.reduce(session, { type: 'run-start', at: 0, kind: 'reply' }, Muse.config);
  result = Muse.stateMachine.reduce(result.session, {
    type: 'failure', at: 1000, code: 'quota', eventId: 'm1', dedupeKey: 'failure:c1:quota:m1'
  }, Muse.config);
  assert.equal(result.session.failure.code, 'quota');
  assert.equal(Muse.stateMachine.displayState(result.session), 'idle');

  result = Muse.stateMachine.reduce(result.session, { type: 'run-start', at: 2000, kind: 'reply' }, Muse.config);
  assert.equal(result.session.failure, null);
  assert.equal(Muse.stateMachine.displayState(result.session), 'running');
});

test('expire-run silently clears a run past the busy limit (no failure, no notification)', () => {
  const Muse = load();
  const limit = 30 * 60 * 1000;
  let result = Muse.stateMachine.reduce(Muse.stateMachine.createSession('c1'), {
    type: 'run-start', at: 1_000_000, kind: 'reply'
  }, Muse.config);
  result = Muse.stateMachine.reduce(result.session, {
    type: 'undetermined', at: 1_000_500, reason: 'multiple-media'
  }, Muse.config);
  result = Muse.stateMachine.reduce(result.session, {
    type: 'expire-run', at: 1_000_000 + limit + 1, limitMs: limit
  }, Muse.config);
  assert.equal(result.session.run, null);
  assert.equal(result.session.armed, false);
  assert.equal(result.session.undetermined, null);
  assert.equal(result.session.failure, null, 'silent expiry does not create a stalled failure');
  assert.equal(result.effects.some((effect) => effect.type === 'notify'), false);
  assert.equal(Muse.stateMachine.displayState(result.session), 'idle');
});

test('expire-run leaves a run within the busy limit untouched', () => {
  const Muse = load();
  const limit = 30 * 60 * 1000;
  let result = Muse.stateMachine.reduce(Muse.stateMachine.createSession('c1'), {
    type: 'run-start', at: 1_000_000, kind: 'reply'
  }, Muse.config);
  result = Muse.stateMachine.reduce(result.session, {
    type: 'expire-run', at: 1_000_000 + limit, limitMs: limit
  }, Muse.config);
  assert.notEqual(result.session.run, null);
  assert.equal(result.session.armed, true);
  assert.equal(Muse.stateMachine.displayState(result.session), 'running');
  assert.equal(result.effects.length, 0);
});

test('a run ended by stall or silent expiry inherits its start only for the same run', () => {
  const Muse = load();
  const limit = 30 * 60 * 1000;
  const start = 1_000_000;
  const nextStart = start + limit + 30_000;

  for (const endType of ['busy-tick', 'expire-run']) {
    let result = Muse.stateMachine.reduce(Muse.stateMachine.createSession('c1'), {
      type: 'run-start', at: start, kind: 'reply'
    }, Muse.config);
    result = Muse.stateMachine.reduce(result.session, {
      type: endType, at: start + limit + 1, limitMs: limit
    }, Muse.config);
    assert.equal(result.session.run, null);
    assert.equal(result.session.lastRunStartedAt, start, endType);

    // A re-signal for the same run carries the same start and keeps it.
    result = Muse.stateMachine.reduce(result.session, {
      type: 'run-start', at: start, kind: 'reply'
    }, Muse.config);
    assert.equal(result.session.run.startedAt, start, endType + ' inherits the same run start');
    result = Muse.stateMachine.reduce(result.session, {
      type: 'busy-tick', at: start + limit + 2, limitMs: limit
    }, Muse.config);
    assert.equal(result.session.run, null);

    // A new run carries a new start; it must not inherit the old one.
    result = Muse.stateMachine.reduce(result.session, {
      type: 'run-start', at: nextStart, kind: 'reply'
    }, Muse.config);
    assert.equal(result.session.run.startedAt, nextStart, endType + ' starts the new run at its own time');
    const beforeLimit = Muse.stateMachine.reduce(result.session, {
      type: 'busy-tick', at: nextStart + 1, limitMs: limit
    }, Muse.config);
    assert.equal(beforeLimit.effects.some((effect) => effect.kind === 'failure'), false);
    assert.notEqual(beforeLimit.session.run, null);
  }
});

test('a completed run clears inherited start and the next turn starts fresh', () => {
  const Muse = load();
  const limit = 30 * 60 * 1000;
  const start = 1_000_000;
  let result = Muse.stateMachine.reduce(Muse.stateMachine.createSession('c1'), {
    type: 'run-start', at: start, kind: 'reply'
  }, Muse.config);
  result = Muse.stateMachine.reduce(result.session, {
    type: 'busy-tick', at: start + limit + 1, limitMs: limit
  }, Muse.config);
  result = Muse.stateMachine.reduce(result.session, {
    type: 'complete', at: start + limit + 2_000, kind: 'reply', minDurationMs: 0
  }, Muse.config);
  assert.equal(result.session.lastRunStartedAt, null);

  result = Muse.stateMachine.reduce(result.session, {
    type: 'run-start', at: start + limit + 10_000, kind: 'reply'
  }, Muse.config);
  assert.equal(result.session.run.startedAt, start + limit + 10_000);
});

test('stalled inheritance keeps the same event id for dedupe', () => {
  const Muse = load();
  const limit = 30 * 60 * 1000;
  const start = 1_000_000;
  let result = Muse.stateMachine.reduce(Muse.stateMachine.createSession('c1'), {
    type: 'run-start', at: start, kind: 'reply'
  }, Muse.config);
  result = Muse.stateMachine.reduce(result.session, {
    type: 'busy-tick', at: start + limit + 1, limitMs: limit
  }, Muse.config);
  const first = result.effects.find((effect) => effect.type === 'notify' && effect.kind === 'failure');
  result = Muse.stateMachine.reduce(result.session, {
    type: 'run-start', at: start, kind: 'reply'
  }, Muse.config);
  result = Muse.stateMachine.reduce(result.session, {
    type: 'busy-tick', at: start + limit + 2, limitMs: limit
  }, Muse.config);
  const second = result.effects.find((effect) => effect.type === 'notify' && effect.kind === 'failure');
  assert.ok(first && second);
  assert.equal(second.eventId, first.eventId);
});
