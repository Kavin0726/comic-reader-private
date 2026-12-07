import type { FormatSpec } from '../types/domain.ts';

/**
 * Complete catalog of comic, manga, ebook, markup, and media formats from architecture Page 1.
 */
export const SUPPORTED_FORMATS: readonly FormatSpec[] = [
  { ext: 'cbz', label: 'CBZ (ZIP Comic)', category: 'archive', support: 'streaming-archive', mimeHints: ['application/vnd.comicbook+zip', 'application/zip'] },
  { ext: 'cbt', label: 'CBT (TAR Comic)', category: 'archive', support: 'streaming-archive', mimeHints: ['application/x-tar'] },
  { ext: 'cbr', label: 'CBR (RAR Comic)', category: 'archive', support: 'adapter-endpoint', mimeHints: ['application/vnd.comicbook-rar'] },
  { ext: 'cb7', label: 'CB7 (7z Comic)', category: 'archive', support: 'adapter-endpoint', mimeHints: ['application/x-7z-compressed'] },
  { ext: 'pdf', label: 'PDF Document', category: 'ebook', support: 'adapter-endpoint', mimeHints: ['application/pdf'] },
  { ext: 'epub', label: 'EPUB 3', category: 'ebook', support: 'streaming-archive', mimeHints: ['application/epub+zip'] },
  { ext: 'epub2', label: 'EPUB 2', category: 'ebook', support: 'streaming-archive', mimeHints: ['application/epub+zip'] },
  { ext: 'mobi', label: 'MOBI', category: 'ebook', support: 'adapter-endpoint', mimeHints: ['application/x-mobipocket-ebook'] },
  { ext: 'azw', label: 'AZW', category: 'ebook', support: 'adapter-endpoint', mimeHints: ['application/vnd.amazon.ebook'] },
  { ext: 'azw3', label: 'AZW3 (KF8)', category: 'ebook', support: 'adapter-endpoint', mimeHints: ['application/x-mobi8-ebook'] },
  { ext: 'kfx', label: 'KFX', category: 'ebook', support: 'adapter-endpoint', mimeHints: ['application/octet-stream'] },
  { ext: 'html', label: 'HTML', category: 'markup', support: 'native-client', mimeHints: ['text/html'] },
  { ext: 'xhtml', label: 'XHTML', category: 'markup', support: 'native-client', mimeHints: ['application/xhtml+xml'] },
  { ext: 'webp', label: 'WebP', category: 'image', support: 'native-client', mimeHints: ['image/webp'] },
  { ext: 'avif', label: 'AVIF', category: 'image', support: 'native-client', mimeHints: ['image/avif'] },
  { ext: 'gif', label: 'GIF', category: 'image', support: 'native-client', mimeHints: ['image/gif'] },
  { ext: 'tiff', label: 'TIFF', category: 'image', support: 'native-client', mimeHints: ['image/tiff'] },
  { ext: 'bmp', label: 'BMP', category: 'image', support: 'native-client', mimeHints: ['image/bmp'] },
  { ext: 'svg', label: 'SVG', category: 'image', support: 'native-client', mimeHints: ['image/svg+xml'] },
  { ext: 'jpg', label: 'JPG', category: 'image', support: 'native-client', mimeHints: ['image/jpeg'] },
  { ext: 'jpeg', label: 'JPEG', category: 'image', support: 'native-client', mimeHints: ['image/jpeg'] },
  { ext: 'png', label: 'PNG', category: 'image', support: 'native-client', mimeHints: ['image/png'] }
];

const FORMAT_MAP = new Map<string, FormatSpec>(
  SUPPORTED_FORMATS.map((spec) => [spec.ext, spec])
);

const IMAGE_EXTENSIONS = new Set([
  'webp',
  'avif',
  'gif',
  'tiff',
  'tif',
  'bmp',
  'svg',
  'jpg',
  'jpeg',
  'png'
]);

/**
 * Extracts lowercase extension from a file name using 1 parameter.
 */
export function getFileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return '';
  return fileName.slice(dot + 1).toLowerCase();
}

/**
 * Resolves a FormatSpec by file name or extension using 1 parameter.
 */
export function resolveFormatSpec(fileNameOrExt: string): FormatSpec | null {
  const normalized = fileNameOrExt.includes('.')
    ? getFileExtension(fileNameOrExt)
    : fileNameOrExt.toLowerCase();
  return FORMAT_MAP.get(normalized) ?? null;
}

/**
 * Checks whether an archive entry path is a supported embedded image element.
 */
export function isSupportedImageEntry(entryPath: string): boolean {
  const lower = entryPath.toLowerCase();
  if (lower.startsWith('__macosx/') || lower.split('/').some((seg) => seg.startsWith('.'))) {
    return false;
  }
  return IMAGE_EXTENSIONS.has(getFileExtension(lower));
}

/**
 * Builds the `accept` attribute string covering all supported comic and image formats.
 */
export function getSupportedAcceptString(): string {
  return SUPPORTED_FORMATS.map((spec) => `.${spec.ext}`).join(',');
}
