"""Generates copy-worker/mesh/PLYLoaderStream.mjs from three's own PLYLoader.js, changing only storage:
growable typed arrays instead of JS arrays, because a 1 GB scan has ~163M indices and V8 refuses
a JS array that long ("RangeError: Invalid array length" from buffer.indices.push). Float32 for
vertex data (what Float32BufferAttribute would have converted to), Uint32 for indices.
Every parsing rule (header, ascii/binary, quads, face colours, uv) is three's.
Each edit is asserted, so a three upgrade that moves the code fails loudly here."""
import sys
src = open(sys.argv[1]).read()
def sub(old, new, count=1):
    global src
    n = src.count(old)
    assert n == count, (old, n)
    src = src.replace(old, new)

sub("} from 'three';", "} from 'three';\nimport { BufferAttribute as _BA } from 'three';\n" + '''
class Grow {
	constructor( T ) { this.T = T; this.a = new T( 4096 ); this.n = 0; }
	get length() { return this.n; }
	push() {
		const k = arguments.length;
		if ( this.n + k > this.a.length ) {
			const b = new this.T( Math.max( this.a.length * 2, this.n + k ) );
			b.set( this.a.subarray( 0, this.n ) ); this.a = b;
		}
		for ( let i = 0; i < k; i ++ ) this.a[ this.n ++ ] = arguments[ i ];
		return this.n;
	}
	view() { return this.a.subarray( 0, this.n ); }
}
''')
sub("""			  indices: [],
			  vertices: [],
			  normals: [],
			  uvs: [],
			  faceVertexUvs: [],
			  colors: [],
			  faceVertexColors: []""", """			  indices: new Grow( Uint32Array ),
			  vertices: new Grow( Float32Array ),
			  normals: new Grow( Float32Array ),
			  uvs: new Grow( Float32Array ),
			  faceVertexUvs: new Grow( Float32Array ),
			  colors: new Grow( Float32Array ),
			  faceVertexColors: new Grow( Float32Array )""")
sub("geometry.setIndex( buffer.indices );", "geometry.setIndex( new _BA( buffer.indices.view(), 1 ) );")
for name, size in [('vertices', 3), ('normals', 3), ('uvs', 2), ('colors', 3), ('faceVertexUvs', 2), ('faceVertexColors', 3)]:
    sub(f"new Float32BufferAttribute( buffer.{name}, {size} )", f"new _BA( buffer.{name}.view(), {size} )")
sub("export { PLYLoader };", "export { PLYLoader as PLYLoaderStream };")
open(sys.argv[2], 'w').write(src)
print('ok')
