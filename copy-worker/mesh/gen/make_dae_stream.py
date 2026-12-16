"""Generates copy-worker/mesh/ColladaLoaderStream.mjs from three's own ColladaLoader.js (r169), changing only
parseFloats / parseInts: when the element's text is a marker left by copy-worker/mesh/dae_stream.mjs, they
return the numbers that were streamed out of the file instead of splitting a giant string.
Everything else (effects, materials, geometry building, nodes, units, up axis) is three's code."""
import sys
src = open(sys.argv[1]).read()
def sub(old, new):
    global src
    assert src.count(old) == 1, (old[:60], src.count(old))
    src = src.replace(old, new)
hook = "\t\t\tconst pre = globalThis.__stikoArrays?.get( text.trim() );\n\t\t\tif ( pre !== undefined ) return pre;\n\n"
sub("\t\tfunction parseFloats( text ) {\n\n\t\t\tif ( text.length === 0 ) return [];", "\t\tfunction parseFloats( text ) {\n\n" + hook + "\t\t\tif ( text.length === 0 ) return [];")
sub("\t\tfunction parseInts( text ) {\n\n\t\t\tif ( text.length === 0 ) return [];", "\t\tfunction parseInts( text ) {\n\n" + hook + "\t\t\tif ( text.length === 0 ) return [];")
sub("from '../loaders/TGALoader.js';", "from 'three/examples/jsm/loaders/TGALoader.js';")
src = src.replace("class ColladaLoader extends Loader", "class ColladaLoaderStream extends Loader").replace("export { ColladaLoader };", "export { ColladaLoaderStream };")
assert 'export { ColladaLoaderStream }' in src
open(sys.argv[2], 'w').write(src)
print('ok')
