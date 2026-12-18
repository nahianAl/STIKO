// The streaming 3MF reader alone on one file, for its time and memory:
//   node copy-worker/mesh/gen/read_peak.mjs <file.3mf>
// One JSON line: whether it read the file (else why not: unsupported), its meshes and triangles (each drawn
// one: a component's clones count again), seconds, and the process's peak RSS. Never a name or a path.
import { read3mf } from '../threemf_stream.mjs';

// The loaders' console output can quote file text (a colour's value, a texture's name): silence it, as
// build_mesh.mjs does, so the one JSON line below is all that is printed.
for (const key of ['log', 'info', 'warn', 'error', 'debug']) console[key] = () => {};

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
