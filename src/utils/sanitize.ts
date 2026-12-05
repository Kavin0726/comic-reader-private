export interface SafeHtmlInput {
  readonly element: HTMLElement;
  readonly html: string;
}

const ALLOWED_ELEMENTS = [
  'article',
  'section',
  'header',
  'h1',
  'h2',
  'h3',
  'p',
  'b',
  'i',
  'strong',
  'em',
  'br',
  'ul',
  'ol',
  'li',
  'blockquote',
  'span'
];

const ALLOWED_ATTRS = ['class', 'lang', 'dir'];

let domPurifyLoader: Promise<typeof import('dompurify')> | undefined;

function loadDomPurify(): Promise<typeof import('dompurify')> {
  domPurifyLoader ??= import('dompurify');
  return domPurifyLoader;
}

/**
 * Safely sanitizes and inserts untrusted HTML/XHTML content into an element.
 * Uses native Sanitizer API `setHTML()` when available, lazily loading DOMPurify only as fallback.
 */
export async function safeSetHTML(input: SafeHtmlInput): Promise<void> {
  const target = input.element as HTMLElement & {
    setHTML?: (markup: string, options?: unknown) => void;
  };

  if ('setHTML' in Element.prototype && typeof target.setHTML === 'function') {
    target.setHTML(input.html, {
      sanitizer: {
        elements: ALLOWED_ELEMENTS,
        attributes: ALLOWED_ATTRS
      }
    });
    return;
  }

  const mod = await loadDomPurify();
  const DOMPurify = mod.default;
  input.element.innerHTML = DOMPurify.sanitize(input.html, {
    ALLOWED_TAGS: [...ALLOWED_ELEMENTS, '#text'],
    ALLOWED_ATTR: ALLOWED_ATTRS,
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
    KEEP_CONTENT: false
  });
}

/**
 * Extracts plain reading paragraphs from untrusted HTML/XHTML using a detached sanitized node.
 */
export async function extractTextBlocksFromHtml(html: string): Promise<string[]> {
  const host = document.createElement('div');
  await safeSetHTML({ element: host, html });

  const blocks: string[] = [];
  for (const node of host.querySelectorAll('h1, h2, h3, p, blockquote, li')) {
    const text = node.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    if (text.length > 0) {
      blocks.push(text);
    }
  }

  if (blocks.length === 0) {
    const fallback = host.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    if (fallback.length > 0) {
      blocks.push(fallback);
    }
  }
  return blocks;
}
