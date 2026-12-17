#!/bin/sh
# Rebuilds the streaming loaders from the installed three.js. Run it after any three upgrade, then run
# the worker's tests: each generator asserts every edit it makes, and read_mesh.test.mjs checks that the
# streaming loaders still build what three's own loaders build.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
LOADERS=$(cd "$HERE/../../.." && pwd)/node_modules/three/examples/jsm/loaders
python3 "$HERE/make_obj_stream.py" "$LOADERS/OBJLoader.js" "$HERE/../OBJLoaderStream.mjs"
python3 "$HERE/make_ply_stream.py" "$LOADERS/PLYLoader.js" "$HERE/../PLYLoaderStream.mjs"
python3 "$HERE/make_dae_stream.py" "$LOADERS/ColladaLoader.js" "$HERE/../ColladaLoaderStream.mjs"
