import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { ZipFormatError, zipEntrySizes } from '../zip_directory.mjs';
import * as fixtures from './fixtures.mjs';

const dir = mkdtempSync(join(tmpdir(), 'zip-dir-'));

test('zipEntrySizes: every entry’s uncompressed size, deflated or stored, in the directory’s order', () => {
  const model = strToU8(`<model>${'<vertex x="1" y="2" z="3"/>'.repeat(5000)}</model>`);
  const path = join(dir, 'sizes.3mf');
  writeFileSync(path, zipSync({
    '_rels/.rels': strToU8('<Relationships/>'),
    '3D/3dmodel.model': model,
    '3D/Texture/a.png': [new Uint8Array(fixtures.pngBytes()), { level: 0 }],
    'Métadonnées/ñ.txt': strToU8('é'),
  }));
  assert.deepEqual(zipEntrySizes(path), [
    { name: '_rels/.rels', size: 16 },
    { name: '3D/3dmodel.model', size: model.length },
    { name: '3D/Texture/a.png', size: fixtures.pngBytes().length },
    { name: 'Métadonnées/ñ.txt', size: 2 },
  ]);
});

test('zipEntrySizes: a file that is not a zip throws a ZipFormatError; a file that cannot be read throws what the read threw', () => {
  const path = join(dir, 'not.3mf');
  writeFileSync(path, 'not a zip at all');
  assert.throws(() => zipEntrySizes(path), ZipFormatError);
  const empty = join(dir, 'empty.3mf');
  writeFileSync(empty, '');
  assert.throws(() => zipEntrySizes(empty), ZipFormatError);
  // a directory entry that is no entry (the end record promises more than the directory holds)
  const zip = Buffer.from(zipSync({ 'a.txt': strToU8('a') }));
  zip.writeUInt16LE(2, zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) + 10);
  const short = join(dir, 'short-directory.3mf');
  writeFileSync(short, zip);
  assert.throws(() => zipEntrySizes(short), ZipFormatError);
  // not a format problem: it must not look like one, or a caller could not tell a bad file from a bad read
  assert.throws(() => zipEntrySizes(join(dir, 'missing.3mf')), (error) => !(error instanceof ZipFormatError) && error.code === 'ENOENT');
});

test('zipEntrySizes: a size the directory leaves to a ZIP64 field is null; a ZIP64 directory throws', () => {
  const zip = Buffer.from(zipSync({ 'a.txt': strToU8('a'), '3D/3dmodel.model': strToU8('<model/>') }));
  const path = join(dir, 'zip64-size.3mf');
  writeFileSync(path, fixtures.withZip64Size(zip, '3D/3dmodel.model'));
  assert.deepEqual(zipEntrySizes(path), [{ name: 'a.txt', size: 1 }, { name: '3D/3dmodel.model', size: null }]);
  // the end record's directory offset left to a ZIP64 end record
  const zip64 = Buffer.from(zip);
  zip64.writeUInt32LE(0xffffffff, zip64.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) + 16);
  const directory64 = join(dir, 'zip64-directory.3mf');
  writeFileSync(directory64, zip64);
  assert.throws(() => zipEntrySizes(directory64), (error) => error instanceof ZipFormatError && /ZIP64/.test(error.message));
});
