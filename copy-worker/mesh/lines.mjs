// A file as lines, without ever holding it as one string (V8 caps a string at ~512 MiB).
// Matches OBJLoader's own preprocessing: CRLF -> LF, and a trailing backslash joins the next line.
import { openSync, readSync, closeSync } from 'node:fs';

export function* fileLines(path, chunk = 64 << 20) {
  const fd = openSync(path, 'r');
  const buf = Buffer.allocUnsafe(chunk);
  const dec = new TextDecoder('utf-8');
  let rest = '', pending = '', pos = 0;
  const emit = function* (line) {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (line.endsWith('\\')) { pending += line.slice(0, -1); return; }
    yield pending + line; pending = '';
  };
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, chunk, pos);
      if (!n) break;
      pos += n;
      const parts = (rest + dec.decode(buf.subarray(0, n), { stream: true })).split('\n');
      rest = parts.pop();
      for (const line of parts) yield* emit(line);
    }
    rest += dec.decode();
    if (rest || pending) yield* emit(rest);
  } finally { closeSync(fd); }
}
