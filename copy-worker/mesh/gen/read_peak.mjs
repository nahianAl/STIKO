// The streaming 3MF reader alone on one file, for its time and memory:
//   node copy-worker/mesh/gen/read_peak.mjs <file.3mf>
// One JSON line: whether it read the file (else why not: unsupported), its meshes and triangles (each drawn
// one: a component's clones count again), seconds, and the process's peak RSS. Never a name or a path.
// exit 0: the line printed; 1: an error (a missing file, a file the reader throws on), only its class on
// stderr; 64: usage.
import { read3mf } from '../threemf_stream.mjs';

// The loaders' console output can quote file text (a colour's value, a texture's name): silence it, as
// build_mesh.mjs does, so the one JSON line below is all that is printed.
for (const key of ['log', 'info', 'warn', 'error', 'debug']) console[key] = () => {};
// As in build_mesh.mjs: an error nothing here catches would make Node print its message and stack, and a
// message holds the file's path (a missing file) or text from it. Only a fixed line with the class goes out
// (anything that is not a plain identifier counts as Error), and the exit is 1.
const errorClass = (error) => (typeof error?.name === 'string' && /^\w{1,64}$/.test(error.name) ? error.name : 'Error');
process.on('uncaughtException', (error) => {
  process.stderr.write(`uncaught exception: ${errorClass(error)}\n`);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  process.stderr.write(`unhandled rejection: ${errorClass(reason)}\n`);
  process.exit(1);
});
if (!process.argv[2]) {
  process.stderr.write('usage: read_peak.mjs <file.3mf>\n');
  process.exit(64);
}

const started = Date.now();
const { root, unsupported } = read3mf(process.argv[2]);
let meshes = 0;
let triangles = 0;
root?.traverse((o) => {
  if (!o.isMesh) return;
  meshes++;
  triangles += (o.geometry.index ?? o.geometry.attributes.position).count / 3;
});
process.stdout.write(`${JSON.stringify({
  read: !!root,
  unsupported,
  meshes,
  triangles,
  seconds: (Date.now() - started) / 1000,
  peakRssGiB: +(process.resourceUsage().maxRSS / 2 ** 20).toFixed(2),
})}\n`);
