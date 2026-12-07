// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  isSupportedImageEntry,
  resolveFormatSpec,
  SUPPORTED_FORMATS
} from '../src/ingestion/formatRegistry.ts';
import { indexTarEntries } from '../src/ingestion/tarReader.ts';
import { extractTextBlocksFromHtml, safeSetHTML } from '../src/utils/sanitize.ts';

function buildMinimalTar(input: { readonly name: string; readonly payload: Uint8Array }): ArrayBuffer {
  const payloadBlocks = Math.ceil(input.payload.byteLength / 512) * 512;
  const totalSize = 512 + payloadBlocks + 1024;
  const buf = new Uint8Array(totalSize);

  const enc = new TextEncoder();
  buf.set(enc.encode(input.name), 0);
  const octalSize = input.payload.byteLength.toString(8).padStart(11, '0');
  buf.set(enc.encode(octalSize), 124);
  buf[156] = 48; // '0' regular file
  buf.set(input.payload, 512);

  return buf.buffer;
}

describe('Format Registry, TAR Indexer & HTML Sanitization', () => {
  it('registers all 22 expected comic, ebook, markup, and image formats', () => {
    const required = [
      'cbz', 'cbr', 'cbt', 'cb7', 'pdf', 'epub', 'epub2', 'mobi', 'azw', 'azw3', 'kfx',
      'html', 'xhtml', 'webp', 'avif', 'gif', 'tiff', 'bmp', 'svg', 'jpg', 'jpeg', 'png'
    ];
    for (const ext of required) {
      expect(resolveFormatSpec(`issue.${ext}`)).not.toBeNull();
    }
    expect(SUPPORTED_FORMATS.length).toBe(required.length);
    expect(isSupportedImageEntry('chapter1/001.webp')).toBe(true);
    expect(isSupportedImageEntry('__MACOSX/._001.png')).toBe(false);
  });

  it('indexes CBT TAR entries with exact byte offsets', () => {
    const data = new Uint8Array([1, 2, 3, 4, 5]);
    const tar = buildMinimalTar({ name: 'page01.png', payload: data });
    const entries = indexTarEntries(tar);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ name: 'page01.png', offset: 512, size: 5 });
  });

  it('strips untrusted script and event handlers from HTML/XHTML', async () => {
    const host = document.createElement('div');
    await safeSetHTML({
      element: host,
      html: '<p>Chapter Start</p><script>window.__xss=true</script><img src="x" onerror="alert(1)">'
    });

    expect(host.querySelector('script')).toBeNull();
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toContain('Chapter Start');

    const blocks = await extractTextBlocksFromHtml(
      '<article><h1>Title</h1><p>Dialogue line one.</p><script>bad()</script></article>'
    );
    expect(blocks).toEqual(['Title', 'Dialogue line one.']);
  });
});
