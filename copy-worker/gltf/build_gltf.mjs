// The copy worker's GLB and glTF route (copy_core.py runs it):
//   node --max-old-space-size=24576 build_gltf.mjs <in.glb|in.gltf> <out.glb> [--parts-line N]
// What the copy is: gltf_copy.mjs. --parts-line is for tests only; copy_core.py never passes it.
// exit 0: copy written, one JSON line of counts on stdout; 2: refused or unreadable; 3: nothing to draw;
// 64: usage. Any other exit (a crash, out of memory, a RangeError while reading) is transient for the worker.
// The output never holds a name, a path or file content: console output is silenced (glTF Transform logs
// through it), and errors are reported by class or by a fixed word only, including an error nothing here
// catches (below).
import { writeFileSync } from 'node:fs';

for (const key of ['log', 'info', 'warn', 'error', 'debug']) console[key] = () => {};
// As in mesh/build_mesh.mjs: an error that escapes every try block would make Node print its message and
// stack, which can quote the file. Only a fixed line with the class goes out, and the exit is 1: a crash.
const errorClass = (error) => (typeof error?.name === 'string' && /^\w{1,64}$/.test(error.name) ? error.name : 'Error');
process.on('uncaughtException', (error) => {
  process.stderr.write(`uncaught exception: ${errorClass(error)}\n`);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  process.stderr.write(`unhandled rejection: ${errorClass(reason)}\n`);
  process.exit(1);
});
const [src, dst, flag, value] = process.argv.slice(2);
// --parts-line is a whole number, 1 or more: optimizeGlb throws a TypeError on 0, which would exit 1, a crash.
if (!src || !dst || !/\.(glb|gltf)$/i.test(src) || (flag !== undefined && (flag !== '--parts-line' || !/^[1-9]\d*$/.test(value ?? '')))) {
  process.stderr.write('usage: build_gltf.mjs <in.glb|in.gltf> <out.glb> [--parts-line N]\n');
  process.exit(64);
}

const { Refused, copyOf, plainGlb } = await import('./gltf_copy.mjs');
const started = Date.now();
let input;
try {
  input = await plainGlb(src);
} catch (error) {
  // Not a verdict: a RangeError is how an allocation fails (reading the file, or dequantize making its
  // attributes float32), and running out of memory is retried. A file whose offsets run past its buffer
  // throws one too and is retried until the worker gives up: a cost, never a wrong verdict.
  if (error instanceof RangeError) {
    process.stderr.write(`reader failed: ${errorClass(error)}\n`);
    process.exit(1);
  }
  // A verdict on the file: a refusal names its fixed reason; a file glTF Transform cannot read, its class.
  process.stderr.write(error instanceof Refused ? `refused: ${error.reason}\n` : `unreadable: ${errorClass(error)}\n`);
  process.exit(2);
}
let copy;
try {
  copy = await copyOf(input, flag ? { partsLine: Number(value) } : {});
  if (copy.glb) writeFileSync(dst, copy.glb);
} catch (error) {
  // Not a verdict: running out of memory ends here too, and the worker retries a crash.
  process.stderr.write(`writer failed: ${errorClass(error)}\n`);
  process.exit(1);
}
if (!copy.glb) {
  process.stderr.write('no displayable geometry\n');
  process.exit(3);
}
process.stdout.write(`${JSON.stringify({
  ...copy.counts,
  glbBytes: copy.glb.byteLength,
  seconds: (Date.now() - started) / 1000,
  peakRssGiB: +(process.resourceUsage().maxRSS / 2 ** 20).toFixed(2),
})}\n`);
