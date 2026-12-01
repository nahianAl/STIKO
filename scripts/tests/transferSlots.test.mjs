import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTransferSlots } from '../../lib/transferSlots.ts';

const gate = () => {
  let open;
  const p = new Promise((r) => (open = r));
  return { p, open };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

test('never more than the limit at once, and first come first served', async () => {
  const slots = createTransferSlots(2);
  const gates = [gate(), gate(), gate(), gate()];
  const started = [];
  const all = gates.map((g, i) => slots.run(async () => { started.push(i); await g.p; }));
  await tick();
  assert.deepEqual(started, [0, 1]);
  gates[1].open();
  await tick();
  assert.deepEqual(started, [0, 1, 2]);
  gates.forEach((g) => g.open());
  await Promise.all(all);
  assert.deepEqual(started, [0, 1, 2, 3]);
});

test('work that throws still gives its slot back', async () => {
  const slots = createTransferSlots(1);
  await assert.rejects(slots.run(async () => { throw new Error('boom'); }));
  assert.equal(await slots.run(async () => 'ok'), 'ok');
});

test('aborting a waiter removes it without taking a slot', async () => {
  const slots = createTransferSlots(1);
  const g = gate();
  const first = slots.run(() => g.p);
  const ac = new AbortController();
  let ran = false;
  const second = slots.run(async () => { ran = true; }, ac.signal);
  ac.abort();
  await assert.rejects(second);
  g.open();
  await first;
  assert.equal(await slots.run(async () => 'free'), 'free');
  assert.equal(ran, false);
});
