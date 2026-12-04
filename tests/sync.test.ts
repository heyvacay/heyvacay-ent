/**
 * Multi-device sync core: diff / merge / ordering. Run: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, diffUnits, mergeUnits, stable } from '../src/lib/sync/units';
import { WORKSPACE_SCHEMA, fromUnits, sortKeysFor, toUnits } from '../src/lib/sync/schemas';

const doc = (o: Record<string, unknown>) => o as Record<string, unknown>;

test('stable stringify ignores key order', () => {
  assert.equal(stable({ a: 1, b: { c: 2, d: 3 } }), stable({ b: { d: 3, c: 2 }, a: 1 }));
});

test('diff sends only what changed, field by field', () => {
  const base = { 'c:bookings:b1': { id: 'b1', status: 'pending', price: 100 }, 'f:company': { name: 'A', approvalMode: 'open' } };
  const local = { 'c:bookings:b1': { id: 'b1', status: 'approved', price: 100 }, 'f:company': { name: 'A', approvalMode: 'open' }, 'c:bookings:b2': { id: 'b2' } };
  const ops = diffUnits(base, local);
  assert.deepEqual(ops, [
    { k: 'c:bookings:b1', t: 'patch', set: { status: 'approved' } },
    { k: 'c:bookings:b2', t: 'put', v: { id: 'b2' } },
  ]);
  assert.deepEqual(applyOps(base, ops), local);
});

test('two devices editing different records both survive', () => {
  const base = { 'c:bookings:b1': { id: 'b1', s: 'x' }, 'c:bookings:b2': { id: 'b2', s: 'x' } };
  const local = { ...base, 'c:bookings:b1': { id: 'b1', s: 'mine' } };
  const remote = { ...base, 'c:bookings:b2': { id: 'b2', s: 'theirs' } };
  const m = mergeUnits(base, local, remote);
  assert.equal((m['c:bookings:b1'] as { s: string }).s, 'mine');
  assert.equal((m['c:bookings:b2'] as { s: string }).s, 'theirs');
});

test('two devices editing different fields of one record both survive', () => {
  const base = { 'f:company': { name: 'Acme', approvalMode: 'open', setup: { required: true } } };
  const local = { 'f:company': { name: 'Acme', approvalMode: 'required', setup: { required: true } } };
  const remote = { 'f:company': { name: 'Acme Inc', approvalMode: 'open', setup: { required: true, completedAt: 'x' } } };
  const m = mergeUnits(base, local, remote)['f:company'] as Record<string, unknown>;
  assert.equal(m.approvalMode, 'required');
  assert.equal(m.name, 'Acme Inc');
  assert.deepEqual(m.setup, { required: true, completedAt: 'x' });
});

test('a record created on another device appears; one deleted there disappears', () => {
  const base = { 'c:users:u1': { id: 'u1' }, 'c:users:u2': { id: 'u2' } };
  const local = { ...base };
  const remote = { 'c:users:u1': { id: 'u1' }, 'c:users:u3': { id: 'u3' } };
  assert.deepEqual(Object.keys(mergeUnits(base, local, remote)).sort(), ['c:users:u1', 'c:users:u3']);
});

test('an unsent local record is kept when the server copy lacks it', () => {
  const base = { 'c:bookings:b1': { id: 'b1' } };
  const local = { ...base, 'c:bookings:new': { id: 'new' } };
  const remote = { ...base };
  assert.ok('c:bookings:new' in mergeUnits(base, local, remote));
  assert.deepEqual(diffUnits(remote, mergeUnits(base, local, remote)), [{ k: 'c:bookings:new', t: 'put', v: { id: 'new' } }]);
});

test('a stale device never reverts records it did not touch', () => {
  // Device A loaded long ago (base = old). Server moved on. A changed nothing.
  const base = { 'c:bookings:b1': { id: 'b1', status: 'pending' } };
  const local = { ...base };
  const remote = { 'c:bookings:b1': { id: 'b1', status: 'approved' } };
  const merged = mergeUnits(base, local, remote);
  assert.equal((merged['c:bookings:b1'] as { status: string }).status, 'approved');
  // …and after merging, A has nothing to push.
  assert.deepEqual(diffUnits(remote, merged), []);
});

test('workspace round-trip keeps device-only fields and list order', () => {
  const state = doc({
    activeUserId: 'u2',
    company: { id: 'c1', name: 'A' },
    users: [{ id: 'u1' }, { id: 'u2' }],
    bookings: [{ id: 'b3' }, { id: 'b1' }],
    budgets: [], policies: [], expenses: [], points: [],
  });
  const units = toUnits(WORKSPACE_SCHEMA, state);
  assert.ok(!('f:activeUserId' in units));
  const remote = { ...units, 'c:bookings:b9': { id: 'b9' }, 'c:users:u7': { id: 'u7' } };
  const out = fromUnits(WORKSPACE_SCHEMA, remote, state);
  assert.equal(out.activeUserId, 'u2');
  assert.deepEqual((out.bookings as { id: string }[]).map((b) => b.id), ['b9', 'b3', 'b1']); // new first
  assert.deepEqual((out.users as { id: string }[]).map((u) => u.id), ['u1', 'u2', 'u7']); // new last
});

test('sort keys give a fresh device the same order', () => {
  const state = doc({ bookings: [{ id: 'n' }, { id: 'a' }, { id: 'b' }] });
  const ord = { 'c:bookings:a': 10, 'c:bookings:b': 20 };
  const keys = sortKeysFor(WORKSPACE_SCHEMA, state, ord, new Set(['c:bookings:n']));
  assert.ok(keys['c:bookings:n'] < 10);
  const fresh = fromUnits(
    WORKSPACE_SCHEMA,
    { 'c:bookings:a': { id: 'a' }, 'c:bookings:b': { id: 'b' }, 'c:bookings:n': { id: 'n' } },
    doc({}),
    { ...ord, ...keys },
  );
  assert.deepEqual((fresh.bookings as { id: string }[]).map((b) => b.id), ['n', 'a', 'b']);
});
