// COLLADA without the giant string: stream the file, pull the content of every <float_array>,
// <p> and <vcount> out into typed arrays (parsed with parseFloat / parseInt, as ColladaLoader's
// parseFloats / parseInts do), and leave a marker in their place. What remains is a small
// "skeleton" document that three's own ColladaLoader (made marker-aware by make_dae_stream.py)
// parses as usual.
import { openSync, readSync, closeSync } from 'node:fs';

const BIG = { float_array: 'f', p: 'i', vcount: 'i' };

class Grow {
  constructor(T) { this.T = T; this.a = new T(1 << 12); this.n = 0; }
  push(x) { if (this.n === this.a.length) { const b = new this.T(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = x; }
  done() { return this.a.slice(0, this.n); }
}

export function streamDae(path, chunk = 32 << 20) {
  const fd = openSync(path, 'r');
  const buf = Buffer.allocUnsafe(chunk);
  const dec = new TextDecoder('utf-8');
  const skeleton = [];
  const arrays = new Map();
  let pos = 0, text = '', capture = null; // { tag, grow, partial }
  const flushTokens = (s, final) => {
    // whitespace-separated numbers; the last token may continue in the next chunk
    const parts = (capture.partial + s).split(/\s+/);
    capture.partial = final ? '' : parts.pop();
    const isF = capture.kind === 'f';
    for (const t of parts) if (t.length) capture.grow.push(isF ? parseFloat(t) : parseInt(t));
    if (final && capture.partial) capture.grow.push(isF ? parseFloat(capture.partial) : parseInt(capture.partial));
  };
  for (;;) {
    const n = readSync(fd, buf, 0, chunk, pos);
    pos += n;
    text += dec.decode(buf.subarray(0, n), { stream: n > 0 });
    let i = 0;
    for (;;) {
      if (capture) {
        const lt = text.indexOf('<', i);
        if (lt < 0) { flushTokens(text.slice(i), false); i = text.length; break; }
        flushTokens(text.slice(i, lt), true);
        const marker = `§${arrays.size}§`;
        arrays.set(marker, capture.grow.done());
        skeleton.push(marker);
        capture = null; i = lt; // the closing tag goes to the skeleton
        continue;
      }
      const lt = text.indexOf('<', i);
      if (lt < 0) { skeleton.push(text.slice(i)); i = text.length; break; }
      const gt = text.indexOf('>', lt);
      if (gt < 0) { skeleton.push(text.slice(i, lt)); i = lt; break; } // tag continues next chunk
      skeleton.push(text.slice(i, gt + 1));
      i = gt + 1;
      const m = /^<(float_array|p|vcount)(\s|>|$)/.exec(text.slice(lt, Math.min(gt + 1, lt + 16)));
      if (m && text.charCodeAt(gt - 1) !== 47 /* not self-closing */) {
        capture = { kind: BIG[m[1]], grow: new Grow(BIG[m[1]] === 'f' ? Float64Array : Int32Array), partial: '' };
      }
    }
    text = text.slice(i);
    if (!n) break;
  }
  closeSync(fd);
  return { skeleton: skeleton.join(''), arrays };
}
