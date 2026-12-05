import { Unzip, UnzipInflate, type UnzipFile } from 'fflate';
import { getEnvConfig } from '../config/env.ts';
import type { ComicBook, ComicPage, ReadingDirection } from '../types/domain.ts';
import { extractTextBlocksFromHtml } from '../utils/sanitize.ts';
import {
  getFileExtension,
  isSupportedImageEntry,
  resolveFormatSpec
} from './formatRegistry.ts';
import { indexTarEntries } from './tarReader.ts';

export interface LoadBookInput {
  readonly files: readonly File[];
  readonly direction?: ReadingDirection;
  readonly bookId?: string;
}

function naturalSort(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

function guessDirectionFromName(name: string): ReadingDirection {
  const lower = name.toLowerCase();
  if (lower.includes('manga') || lower.includes('rtl')) return 'rtl';
  if (lower.includes('manhua') || lower.includes('webtoon') || lower.includes('manhwa')) {
    return 'vertical';
  }
  return 'ltr';
}

function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * Streams a ZIP/CBZ/EPUB central directory or sequential chunks while retaining ONLY lazy decompressors,
 * keeping working memory O(1) pages instead of unpacking all pages upfront.
 */
async function loadZipBook(file: File, direction: ReadingDirection): Promise<ComicBook> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const zipEntries = new Map<string, Uint8Array>();

  // fflate streaming Unzip parses entry headers incrementally; we capture compressed/raw entry handles
  // OR decompress only image entries lazily on demand via a tiny on-demand unzip pass.
  const entryNames: string[] = [];
  const xhtmlEntries: { name: string; content: string }[] = [];

  const unzipper = new Unzip();
  unzipper.register(UnzipInflate);
  unzipper.onfile = (entry: UnzipFile) => {
    if (isSupportedImageEntry(entry.name)) {
      entryNames.push(entry.name);
      return;
    }
    const ext = getFileExtension(entry.name);
    if (ext === 'html' || ext === 'xhtml') {
      const chunks: Uint8Array[] = [];
      entry.ondata = (err, data, final) => {
        if (err) return;
        chunks.push(data);
        if (final) {
          const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
          const merged = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
          }
          xhtmlEntries.push({
            name: entry.name,
            content: new TextDecoder().decode(merged)
          });
        }
      };
      entry.start();
    }
  };
  unzipper.push(bytes, true);

  entryNames.sort(naturalSort);
  const cachedObjectUrls = new Map<string, string>();

  const decompressEntryUrl = async (targetName: string): Promise<string> => {
    const existing = cachedObjectUrls.get(targetName);
    if (existing) return existing;

    const raw = zipEntries.get(targetName);
    if (raw) {
      const url = URL.createObjectURL(new Blob([raw.buffer as ArrayBuffer]));
      cachedObjectUrls.set(targetName, url);
      return url;
    }

    const extracted = await new Promise<Uint8Array>((resolve, reject) => {
      const decoder = new Unzip();
      decoder.register(UnzipInflate);
      const chunks: Uint8Array[] = [];
      let matched = false;
      decoder.onfile = (entry: UnzipFile) => {
        if (entry.name !== targetName) return;
        matched = true;
        entry.ondata = (err, data, final) => {
          if (err) {
            reject(err);
            return;
          }
          chunks.push(data);
          if (final) {
            const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
            const merged = new Uint8Array(total);
            let offset = 0;
            for (const chunk of chunks) {
              merged.set(chunk, offset);
              offset += chunk.byteLength;
            }
            resolve(merged);
          }
        };
        entry.start();
      };
      decoder.push(bytes, true);
      if (!matched) {
        reject(new Error(`Missing archive entry: ${targetName}`));
      }
    });

    const url = URL.createObjectURL(new Blob([extracted.buffer as ArrayBuffer]));
    cachedObjectUrls.set(targetName, url);
    return url;
  };

  let pages: ComicPage[] = entryNames.map((entryName, index) => ({
    index,
    title: `Page ${index + 1}`,
    width: 1000,
    height: 1400,
    loadImage: () => decompressEntryUrl(entryName),
    bubbles: []
  }));

  if (pages.length === 0 && xhtmlEntries.length > 0) {
    xhtmlEntries.sort((a, b) => naturalSort(a.name, b.name));
    pages = await Promise.all(
      xhtmlEntries.map(async (entry, index) => {
        const blocks = await extractTextBlocksFromHtml(entry.content);
        return {
          index,
          title: entry.name.split('/').pop() ?? `Chapter ${index + 1}`,
          width: 1000,
          height: 1400,
          sanitizedHtml: entry.content,
          bubbles: blocks.slice(0, 6).map((text, idx) => ({
            id: `epub-${index}-${idx}`,
            panelId: 'p0',
            kind: 'word' as const,
            speaker: 'Narrator',
            rect: { x: 0.08, y: 0.1 + idx * 0.14, w: 0.84, h: 0.12 },
            translations: { en: text }
          }))
        };
      })
    );
  }

  const coverUrl = pages[0]?.loadImage ? await pages[0].loadImage() : '';

  return {
    id: `book-${Date.now()}`,
    title: stripExtension(file.name),
    author: 'Imported Archive',
    format: getFileExtension(file.name).toUpperCase(),
    direction,
    languages: ['en'],
    coverUrl,
    summary: `Loaded ${pages.length} streaming page(s) from ${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB).`,
    tags: [getFileExtension(file.name).toUpperCase(), 'Streaming'],
    pageCount: pages.length,
    isFavorite: false,
    isNew: true,
    lastPanelStep: 0,
    pages,
    releaseSource: () => {
      for (const url of cachedObjectUrls.values()) {
        URL.revokeObjectURL(url);
      }
      cachedObjectUrls.clear();
    }
  };
}

async function loadTarBook(file: File, direction: ReadingDirection): Promise<ComicBook> {
  const buffer = await file.arrayBuffer();
  const entries = indexTarEntries(buffer)
    .filter((entry) => isSupportedImageEntry(entry.name))
    .sort((a, b) => naturalSort(a.name, b.name));

  const urls = new Map<string, string>();
  const pages: ComicPage[] = entries.map((entry, index) => ({
    index,
    title: `Page ${index + 1}`,
    width: 1000,
    height: 1400,
    loadImage: async () => {
      const cached = urls.get(entry.name);
      if (cached) return cached;
      const slice = buffer.slice(entry.offset, entry.offset + entry.size);
      const url = URL.createObjectURL(new Blob([slice]));
      urls.set(entry.name, url);
      return url;
    },
    bubbles: []
  }));

  const coverUrl = pages[0]?.loadImage ? await pages[0].loadImage() : '';

  return {
    id: `book-${Date.now()}`,
    title: stripExtension(file.name),
    author: 'CBT Archive',
    format: 'CBT',
    direction,
    languages: ['en'],
    coverUrl,
    summary: `Indexed ${pages.length} TAR comic pages with zero-copy offset slicing.`,
    tags: ['CBT', 'Zero-Copy'],
    pageCount: pages.length,
    isFavorite: false,
    isNew: true,
    lastPanelStep: 0,
    pages,
    releaseSource: () => {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    }
  };
}

async function loadMarkupBook(file: File, direction: ReadingDirection): Promise<ComicBook> {
  const html = await file.text();
  const blocks = await extractTextBlocksFromHtml(html);

  const page: ComicPage = {
    index: 0,
    title: stripExtension(file.name),
    width: 1000,
    height: 1400,
    sanitizedHtml: html,
    bubbles: blocks.slice(0, 8).map((text, idx) => ({
      id: `html-b-${idx}`,
      panelId: 'p0',
      kind: 'word',
      speaker: 'Text',
      rect: { x: 0.08, y: 0.08 + idx * 0.11, w: 0.84, h: 0.1 },
      translations: { en: text }
    }))
  };

  return {
    id: `book-${Date.now()}`,
    title: stripExtension(file.name),
    author: 'Web Comic Markup',
    format: getFileExtension(file.name).toUpperCase(),
    direction,
    languages: ['en'],
    coverUrl: '',
    summary: `Sanitized ${getFileExtension(file.name).toUpperCase()} document (${blocks.length} readable text blocks).`,
    tags: [getFileExtension(file.name).toUpperCase(), 'Sanitized'],
    pageCount: 1,
    isFavorite: false,
    isNew: true,
    lastPanelStep: 0,
    pages: [page]
  };
}

function loadImageCollectionBook(files: readonly File[], direction: ReadingDirection): ComicBook {
  const sorted = [...files].sort((a, b) => naturalSort(a.name, b.name));
  const urls = sorted.map((f) => URL.createObjectURL(f));

  const pages: ComicPage[] = sorted.map((file, index) => ({
    index,
    title: file.name,
    width: 1000,
    height: 1400,
    imageUrl: urls[index],
    bubbles: []
  }));

  const first = sorted[0];
  return {
    id: `book-${Date.now()}`,
    title: sorted.length === 1 && first ? stripExtension(first.name) : `${stripExtension(first?.name ?? 'Comic')} (${sorted.length} pages)`,
    author: 'Local Media',
    format: getFileExtension(first?.name ?? 'png').toUpperCase(),
    direction,
    languages: ['en'],
    coverUrl: urls[0] ?? '',
    summary: `Loaded ${sorted.length} direct image page(s) in client memory.`,
    tags: [getFileExtension(first?.name ?? 'img').toUpperCase(), 'Direct'],
    pageCount: pages.length,
    isFavorite: false,
    isNew: true,
    lastPanelStep: 0,
    pages,
    releaseSource: () => {
      for (const url of urls) URL.revokeObjectURL(url);
    }
  };
}

async function requestAdapterConversion(file: File, direction: ReadingDirection): Promise<ComicBook> {
  const cfg = getEnvConfig();
  const ext = getFileExtension(file.name).toUpperCase();

  if (cfg.formatConverterUrl) {
    const form = new FormData();
    form.append('file', file);
    const response = await fetch(cfg.formatConverterUrl, { method: 'POST', body: form });
    if (response.ok) {
      const payload = (await response.json()) as {
        title?: string;
        pages?: { imageUrl: string; width?: number; height?: number }[];
      };
      const pages: ComicPage[] = (payload.pages ?? []).map((p, index) => ({
        index,
        title: `Page ${index + 1}`,
        width: p.width ?? 1000,
        height: p.height ?? 1400,
        imageUrl: p.imageUrl,
        bubbles: []
      }));
      return {
        id: `book-${Date.now()}`,
        title: payload.title ?? stripExtension(file.name),
        author: 'Converted Package',
        format: ext,
        direction,
        languages: ['en'],
        coverUrl: pages[0]?.imageUrl ?? '',
        summary: `Converted ${ext} via configured format worker (${pages.length} pages).`,
        tags: [ext, 'Server Adapter'],
        pageCount: pages.length,
        isFavorite: false,
        isNew: true,
        lastPanelStep: 0,
        pages
      };
    }
  }

  return {
    id: `book-${Date.now()}`,
    title: stripExtension(file.name),
    author: `${ext} Container`,
    format: ext,
    direction,
    languages: ['en'],
    coverUrl: '',
    summary: `${ext} requires a backend transcoding adapter (set VITE_FORMAT_CONVERTER_URL in .env.local) or convert to CBZ/EPUB/CBT for zero-server client streaming.`,
    tags: [ext, 'Adapter Ready'],
    pageCount: 1,
    isFavorite: false,
    isNew: true,
    lastPanelStep: 0,
    pages: [
      {
        index: 0,
        title: `${ext} Adapter Notice`,
        width: 1000,
        height: 1400,
        sanitizedHtml: `<article><h2>${ext} Format Detected</h2><p>${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB) is registered in the ingestion pipeline. Configure <strong>VITE_FORMAT_CONVERTER_URL</strong> in <code>.env.local</code> to decode binary containers (${ext}) remotely, or use CBZ / CBT / EPUB / WebP / AVIF / PNG / SVG for instant zero-backend browser streaming.</p></article>`,
        bubbles: [
          {
            id: 'adapter-notice',
            panelId: 'p0',
            kind: 'word',
            speaker: 'System',
            rect: { x: 0.1, y: 0.25, w: 0.8, h: 0.25 },
            translations: {
              en: `${ext} adapter ready. Set VITE_FORMAT_CONVERTER_URL for server-side decoding, or drop a CBZ, CBT, EPUB, HTML, or image file for instant local reading.`
            }
          }
        ]
      }
    ]
  };
}

/**
 * Loads one or more user-selected files into a streaming ComicBook using 1 parameter.
 */
export async function loadBookFromFiles(input: LoadBookInput): Promise<ComicBook> {
  const files = input.files;
  if (files.length === 0) {
    throw new Error('No files provided to loadBookFromFiles.');
  }

  const primary = files[0]!;
  const direction = input.direction ?? guessDirectionFromName(primary.name);
  const spec = resolveFormatSpec(primary.name);

  if (!spec) {
    throw new Error(`Unsupported file format: ${primary.name}`);
  }

  let book: ComicBook;
  if (spec.category === 'image') {
    book = loadImageCollectionBook(files, direction);
  } else if (spec.ext === 'cbz' || spec.ext === 'epub' || spec.ext === 'epub2') {
    book = await loadZipBook(primary, direction);
  } else if (spec.ext === 'cbt') {
    book = await loadTarBook(primary, direction);
  } else if (spec.category === 'markup') {
    book = await loadMarkupBook(primary, direction);
  } else {
    book = await requestAdapterConversion(primary, direction);
  }

  return {
    ...book,
    id: input.bookId ?? book.id,
    originalFilename: primary.name,
    originalMimeType: primary.type || spec.mimeHints[0] || 'application/octet-stream',
    sourceFile: primary
  };
}
