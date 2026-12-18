// What a zip's central directory says of its entries, read without inflating anything. The fidelity gate
// (compare_copy.mjs) needs a 3MF's model XML size before three's loader runs: past what that loader can hold,
// it ends in a fatal V8 error, which nothing can catch.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

/**
 * A file the central directory cannot describe: not a zip, or a ZIP64 directory (which is not read). The only
 * errors zipEntrySizes raises about a file's format; any other (no such file, no permission, an I/O error) is
 * the read's own, so a caller can tell a bad file from a failed read.
 */
export class ZipFormatError extends Error {}

const END = 0x06054b50; // end of central directory record
const ENTRY = 0x02014b50; // central directory file header

function readAt(fd, position, length) {
  const bytes = Buffer.alloc(length);
  return bytes.subarray(0, readSync(fd, bytes, 0, length, position));
}

/**
 * [{ name, size }] for each entry, in the directory's order; size is the uncompressed size, or null where the
 * directory leaves it to a ZIP64 field (0xFFFFFFFF: an entry of 4 GiB or more, or a writer that always uses
 * one). ZIP64 is not read: a ZIP64 directory throws a ZipFormatError, as does a file that is not a zip.
 */
export function zipEntrySizes(path) {
  const fd = openSync(path, 'r');
  try {
    const fileSize = fstatSync(fd).size;
    const tailLength = Math.min(fileSize, 22 + 0xffff); // the end record, and the longest comment after it
    const tail = readAt(fd, fileSize - tailLength, tailLength);
    let end = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === END) {
        end = i;
        break;
      }
    }
    if (end < 0) throw new ZipFormatError('not a zip');
    const count = tail.readUInt16LE(end + 10);
    const size = tail.readUInt32LE(end + 12);
    const offset = tail.readUInt32LE(end + 16);
    if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw new ZipFormatError('a ZIP64 directory');
    const dir = readAt(fd, offset, size);
    const entries = [];
    for (let p = 0, k = 0; k < count; k++) {
      if (p + 46 > dir.length || dir.readUInt32LE(p) !== ENTRY) throw new ZipFormatError('not a zip');
      const flags = dir.readUInt16LE(p + 8);
      const nameLength = dir.readUInt16LE(p + 28);
      const name = dir.subarray(p + 46, p + 46 + nameLength);
      // fflate's reading of a name: UTF-8 when flag bit 11 says so, else one byte per character
      const size = dir.readUInt32LE(p + 24);
      entries.push({ name: flags & 0x800 ? new TextDecoder().decode(name) : name.toString('latin1'), size: size === 0xffffffff ? null : size });
      p += 46 + nameLength + dir.readUInt16LE(p + 30) + dir.readUInt16LE(p + 32);
    }
    return entries;
  } finally {
    closeSync(fd);
  }
}
