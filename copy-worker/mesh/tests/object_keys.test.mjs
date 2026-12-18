import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isArrayIndex, objectKeyOrder } from '../object_keys.mjs';

/** The keys as a plain object lists them, set in this order: the order objectKeyOrder must give. */
const listed = (keys) => {
  const o = {};
  for (const key of keys) o[key] = true;
  return Object.keys(o);
};

test('isArrayIndex: canonical integers from 0 to 4294967294, nothing else', () => {
  for (const key of ['0', '1', '7', '10', '65536', '4294967294']) assert.equal(isArrayIndex(key), true, key);
  for (const key of ['4294967295', '9007199254740991', '-1', '-0', '01', '00', '+1', ' 1', '1 ', '1.5', '1.0', '1e3', '0x1', 'NaN', 'Infinity', '', 'default', 'a']) {
    assert.equal(isArrayIndex(key), false, JSON.stringify(key));
  }
});

test('objectKeyOrder lists keys as Object.keys does: array indices ascending, then the rest as first set', () => {
  const cases = [
    [],
    ['default'],
    ['7', '3', 'default'],
    ['default', '7', '3'],
    ['z', 'y', 'x'],
    ['b', '4294967295', '10', '4294967294', '2', '-1', '01', '1.5', 'NaN', '0', 'default', '9007199254740991', ' 3', 'a', '-0', '', '1e3', '+1', '0x1'],
  ];
  // And a long mixed list, the same every run: numbers, number-like strings and names in a scrambled order.
  const long = [];
  for (let i = 0; i < 500; i++) {
    const k = (i * 7919) % 1000;
    long.push(k % 3 === 0 ? `pid${k}` : k % 5 === 0 ? `0${k}` : String(k * 4099));
  }
  cases.push([...new Set(long)]);
  for (const keys of cases) assert.deepEqual(objectKeyOrder(keys), listed(keys), JSON.stringify(keys).slice(0, 80));
});
