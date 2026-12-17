"""Generates copy-worker/mesh/OBJLoaderStream.mjs from three's own OBJLoader.js (r169), changing only:
  - input: parseLines(iterable of lines) instead of parse(text), so no 512 MiB string is needed;
  - storage: typed growable arrays instead of JS arrays (Float64 for the shared pools, exactly the
    doubles OBJLoader keeps; Float32 for each object's output, exactly what Float32BufferAttribute
    would have converted them to). Colour placeholders are NaN instead of undefined, and so is every
    slot past the end of a pool, as a JS array's undefined becomes NaN in a Float32BufferAttribute.
    Each object's attributes are trimmed copies, so memory follows the file, not its object count.
Every parsing rule (objects, groups, usemtl, smoothing, n-gon fans, negative indices) is three's.
Each edit is asserted, so a three upgrade that moves the code fails loudly here."""
import re, sys
src = open(sys.argv[1]).read()
def sub(old, new, count=1):
    global src
    n = src.count(old)
    assert n == count, (old, n)
    src = src.replace(old, new)

sub("from 'three';", "from 'three';\nimport { BufferAttribute } from 'three';\n" + '''
// A growable float array. Its spare capacity holds NaN: an index past the values reads NaN, as OBJLoader's
// undefined from a JS array becomes NaN in its Float32BufferAttribute.
class Grow {
	constructor( T ) { this.T = T; this.a = new T( 0 ); this.n = 0; }
	get length() { return this.n; }
	push() {
		const k = arguments.length;
		if ( this.n + k > this.a.length ) {
			const b = new this.T( Math.max( this.a.length * 2, this.n + k, 64 ) );
			b.set( this.a.subarray( 0, this.n ) ); b.fill( NaN, this.n ); this.a = b;
		}
		for ( let i = 0; i < k; i ++ ) this.a[ this.n ++ ] = arguments[ i ];
		return this.n;
	}
	view() { return this.a.subarray( 0, this.n ); }
	// The values alone, for an attribute to keep: the spare capacity goes, and with it any growth's slack.
	trimmed() {
		if ( this.a.length !== this.n ) this.a = this.a.slice( 0, this.n );
		return this.a;
	}
}
''')
# shared pools: doubles, as OBJLoader's JS arrays hold
sub("""		vertices: [],
		normals: [],
		colors: [],
		uvs: [],

		materials: {},""", """		vertices: new Grow( Float64Array ),
		normals: new Grow( Float64Array ),
		colors: new Grow( Float64Array ),
		uvs: new Grow( Float64Array ),

		materials: {},""")
# per-object output: float32, as Float32BufferAttribute converts them
sub("""				geometry: {
					vertices: [],
					normals: [],
					colors: [],
					uvs: [],""", """				geometry: {
					vertices: new Grow( Float32Array ),
					normals: new Grow( Float32Array ),
					colors: new Grow( Float32Array ),
					uvs: new Grow( Float32Array ),""")
src, n = re.subn(r"src\[ ([a-c]) \+ ([0-2]) \]", r"src.a[ \1 + \2 ]", src); assert n == 41, n
# addColor: `src[ x ] !== undefined` is false for a placeholder AND for an index outside the pool. The
# second matters: addPointGeometry calls addColor( index ) with b and c undefined, and src.a[ undefined ]
# is undefined, which Number.isNaN alone would let through as six NaN colours per point.
sub("src[ a ] !== undefined", "a >= 0 && a < src.n && ! Number.isNaN( src.a[ a ] )")
sub("src[ b ] !== undefined", "b >= 0 && b < src.n && ! Number.isNaN( src.a[ b ] )")
sub("src[ c ] !== undefined", "c >= 0 && c < src.n && ! Number.isNaN( src.a[ c ] )")
for v in ('A', 'B', 'C'):
    sub(f"_v{v}.fromArray( src, ", f"_v{v}.fromArray( src.a, ")
sub("state.colors.push( undefined, undefined, undefined );", "state.colors.push( NaN, NaN, NaN );")
src, n = re.subn(r"new Float32BufferAttribute\( geometry\.(\w+), (\d) \)", r"new BufferAttribute( geometry.\1.trimmed(), \2 )", src); assert n == 4, n
src, n = re.subn(r"new Float32BufferAttribute\( state\.(\w+), (\d) \)", r"new BufferAttribute( new Float32Array( state.\1.view() ), \2 )", src); assert n == 2, n
sub("state.colors.length > 0 && state.colors[ 0 ] !== undefined", "state.colors.length > 0 && ! Number.isNaN( state.colors.a[ 0 ] )")
# input: an iterable of lines
sub("""	parse( text ) {

		const state = new ParserState();

		if ( text.indexOf( '\\r\\n' ) !== - 1 ) {

			// This is faster than String.split with regex that splits on both
			text = text.replace( /\\r\\n/g, '\\n' );

		}

		if ( text.indexOf( '\\\\\\n' ) !== - 1 ) {

			// join lines separated by a line continuation character (\\)
			text = text.replace( /\\\\\\n/g, '' );

		}

		const lines = text.split( '\\n' );
		let result = [];

		for ( let i = 0, l = lines.length; i < l; i ++ ) {

			const line = lines[ i ].trimStart();""", """	parseLines( lines ) {

		const state = new ParserState();
		let result = [];

		for ( const rawLine of lines ) {

			const line = rawLine.trimStart();""")
sub("class OBJLoader extends Loader", "class OBJLoaderStream extends Loader")
sub("export { OBJLoader };", "export { OBJLoaderStream };")
open(sys.argv[2], 'w').write(src)
print('ok')
