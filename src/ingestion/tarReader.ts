export interface TarEntryIndex {
  readonly name: string;
  readonly offset: number;
  readonly size: number;
}

const TAR_BLOCK_SIZE = 512;

function readAsciiString(bytes: Uint8Array): string {
  const zeroIdx = bytes.indexOf(0);
  const slice = zeroIdx >= 0 ? bytes.subarray(0, zeroIdx) : bytes;
  return new TextDecoder().decode(slice).trim();
}

function parseOctalSize(bytes: Uint8Array): number {
  const text = readAsciiString(bytes);
  const parsed = Number.parseInt(text, 8);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * Indexes POSIX/USTAR TAR entries in O(N_headers) without copying payload bytes.
 * Each page can later be sliced in O(1) memory on demand.
 */
export function indexTarEntries(buffer: ArrayBuffer): TarEntryIndex[] {
  const view = new Uint8Array(buffer);
  const entries: TarEntryIndex[] = [];
  let cursor = 0;

  while (cursor + TAR_BLOCK_SIZE <= view.byteLength) {
    const header = view.subarray(cursor, cursor + TAR_BLOCK_SIZE);
    const isEmptyBlock = header.every((b) => b === 0);
    if (isEmptyBlock) break;

    const name = readAsciiString(header.subarray(0, 100));
    const prefix = readAsciiString(header.subarray(345, 500));
    const fullName = prefix ? `${prefix}/${name}` : name;
    const size = parseOctalSize(header.subarray(124, 136));
    const typeFlag = header[156];
    const dataOffset = cursor + TAR_BLOCK_SIZE;

    // Type '0' (48) or '\0' (0) represents a regular file.
    if ((typeFlag === 48 || typeFlag === 0) && size > 0 && dataOffset + size <= view.byteLength) {
      entries.push({
        name: fullName,
        offset: dataOffset,
        size
      });
    }

    const paddedSize = Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
    cursor = dataOffset + paddedSize;
  }

  return entries;
}
