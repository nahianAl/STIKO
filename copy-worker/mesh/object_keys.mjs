// The order in which a plain JS object lists its own keys (Object.keys, for...in), for keys given in the
// order they were first set: every array index ("0" to "4294967294", written canonically: no sign, no
// leading zero, no exponent) first, in ascending numeric order, then every other key in the order it was
// first set. ThreeMFLoader groups an object's triangles in plain objects keyed by pid, and makes its meshes
// in this order; the streaming reader (threemf_build.mjs) keeps its groups in typed arrays and orders them
// with this.

/** Is key an array index, "0" to "4294967294" written canonically, which a plain object lists first? */
export function isArrayIndex(key) {
  const n = Number(key);
  return n >>> 0 === n && n !== 4294967295 && String(n) === key;
}

/** keys (distinct strings, in the order they were first set) in the order Object.keys would list them. */
export function objectKeyOrder(keys) {
  const indices = [];
  const others = [];
  for (const key of keys) (isArrayIndex(key) ? indices : others).push(key);
  indices.sort((a, b) => Number(a) - Number(b));
  return indices.concat(others);
}
