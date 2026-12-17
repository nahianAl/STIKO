// The copy worker's mesh route (copy_core.py runs it):
//   node --max-old-space-size=24576 build_mesh.mjs <obj|fbx|3mf|stl|ply|dae|3ds> <in> <out.glb>
// exit 0: copy written, one JSON line of counts on stdout; 2: the loader rejected the file; 3: nothing to
// draw; 64: usage. Any other exit (a crash, out of memory) is transient for the worker.
// The output never holds a name, a path or file content: the loaders' own console output is silenced,
// and errors are reported by class only, including an error nothing here catches (below).
import { writeFileSync } from 'node:fs';

for (const key of ['log', 'info', 'warn', 'error', 'debug']) console[key] = () => {};
// An error that escapes every try block (a callback, a timer, a promise nobody awaits) would make Node print
// its message and stack, and a message can hold a texture name from the file. Only a fixed line with the
// class goes out (anything that is not a plain identifier counts as Error), and the exit is 1: a crash,
// transient for the worker.
const errorClass = (error) => (typeof error?.name === 'string' && /^\w{1,64}$/.test(error.name) ? error.name : 'Error');
process.on('uncaughtException', (error) => {
  process.stderr.write(`uncaught exception: ${errorClass(error)}\n`);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  process.stderr.write(`unhandled rejection: ${errorClass(reason)}\n`);
  process.exit(1);
});
const FORMATS = new Set(['obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds']);
const [format, src, dst] = process.argv.slice(2);
if (!FORMATS.has(format) || !src || !dst) {
  process.stderr.write('usage: build_mesh.mjs <obj|fbx|3mf|stl|ply|dae|3ds> <in> <out.glb>\n');
  process.exit(64);
}

const { readMesh } = await import('./read_mesh.mjs');
const { drawableCount, sceneToCopy } = await import('./scene_to_glb.mjs');
const started = Date.now();
let read;
try {
  read = await readMesh(src, format);
} catch (error) {
  process.stderr.write(`unreadable: ${error?.name ?? 'Error'}\n`);
  process.exit(2);
}
if (!drawableCount(read.root)) {
  process.stderr.write('no displayable geometry\n');
  process.exit(3);
}
try {
  const copy = await sceneToCopy(read.root, { of: format, zUp: read.zUp, defaultMaterial: read.defaultMaterial });
  writeFileSync(dst, copy.glb);
  const { glb, ...counts } = copy;
  process.stdout.write(`${JSON.stringify({
    ...counts,
    glbBytes: glb.byteLength,
    seconds: (Date.now() - started) / 1000,
    peakRssGiB: +(process.resourceUsage().maxRSS / 2 ** 20).toFixed(2),
  })}\n`);
} catch (error) {
  process.stderr.write(`writer failed: ${error?.name ?? 'Error'}\n`);
  process.exit(1);
}
