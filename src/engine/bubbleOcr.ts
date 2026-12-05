import type {
  BubbleEmotion,
  BubbleItem,
  BubbleKind,
  DetectedBubbleRegion,
  DetectedFontStyle,
  DetectedPanel,
  NormalizedRect
} from '../types/domain.ts';

export interface OcrWordBox {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface OcrLineResult {
  readonly text: string;
  readonly words: readonly OcrWordBox[];
}

export interface OcrPageResponse {
  readonly width: number;
  readonly height: number;
  readonly lines: readonly OcrLineResult[];
}

export interface ExtractBubblesFromPageInput {
  readonly image: HTMLImageElement;
  readonly panels: readonly DetectedPanel[];
  readonly detectedBubbles: readonly DetectedBubbleRegion[];
  readonly signal?: AbortSignal;
}

interface LineWithRect {
  text: string;
  rect: NormalizedRect;
  medianWordH: number;
}

interface BubbleSheetSlot {
  readonly bubble: DetectedBubbleRegion;
  readonly sheetY0: number;
  readonly sheetY1: number;
  readonly drawW: number;
  readonly drawH: number;
}

function clamp01(val: number): number {
  return Math.max(0, Math.min(1, val));
}

function isBrightPaper(r: number, g: number, b: number): boolean {
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);
  return lum >= 175 && chroma <= 85;
}

function centerInside(inner: NormalizedRect, outer: NormalizedRect): boolean {
  const cx = inner.x + inner.w / 2;
  const cy = inner.y + inner.h / 2;
  return (
    cx >= outer.x - 0.01 &&
    cx <= outer.x + outer.w + 0.01 &&
    cy >= outer.y - 0.01 &&
    cy <= outer.y + outer.h + 0.01
  );
}

/**
 * Estimates visual typography (bold vs regular, italic slant, proportional font size,
 * comic sans/caption/SFX font family, background fill & ink color) directly from pixels in O(area).
 */
export function analyzeBubbleFontStyle(input: {
  readonly pixels: Uint8ClampedArray;
  readonly imgWidth: number;
  readonly imgHeight: number;
  readonly rect: NormalizedRect;
  readonly avgWordHeightNorm: number;
  readonly text: string;
  readonly lines?: readonly string[];
}): DetectedFontStyle {
  const { pixels, imgWidth, imgHeight, rect, avgWordHeightNorm, text, lines } = input;
  const x0 = Math.max(0, Math.floor(rect.x * imgWidth));
  const y0 = Math.max(0, Math.floor(rect.y * imgHeight));
  const x1 = Math.min(imgWidth, Math.ceil((rect.x + rect.w) * imgWidth));
  const y1 = Math.min(imgHeight, Math.ceil((rect.y + rect.h) * imgHeight));

  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let bgCount = 0;
  let inkR = 0;
  let inkG = 0;
  let inkB = 0;
  let inkCount = 0;

  let upperSumX = 0;
  let upperCount = 0;
  let lowerSumX = 0;
  let lowerCount = 0;
  let inkRuns = 0;
  let inkRunPixels = 0;

  const midY = (y0 + y1) / 2;
  for (let y = y0; y < y1; y++) {
    let inRun = false;
    for (let x = x0; x < x1; x++) {
      const idx = (y * imgWidth + x) * 4;
      const r = pixels[idx] ?? 255;
      const g = pixels[idx + 1] ?? 255;
      const b = pixels[idx + 2] ?? 255;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;

      if (lum > 185) {
        bgR += r;
        bgG += g;
        bgB += b;
        bgCount++;
        inRun = false;
      } else if (lum < 110) {
        inkR += r;
        inkG += g;
        inkB += b;
        inkCount++;
        inkRunPixels++;
        if (!inRun) {
          inkRuns++;
          inRun = true;
        }
        if (y < midY) {
          upperSumX += x;
          upperCount++;
        } else {
          lowerSumX += x;
          lowerCount++;
        }
      } else {
        inRun = false;
      }
    }
  }

  const fillColor =
    bgCount > 0
      ? `rgb(${Math.round(bgR / bgCount)}, ${Math.round(bgG / bgCount)}, ${Math.round(bgB / bgCount)})`
      : 'rgb(252, 250, 245)';
  const textColor =
    inkCount > 0
      ? `rgb(${Math.round(inkR / inkCount)}, ${Math.round(inkG / inkCount)}, ${Math.round(inkB / inkCount)})`
      : 'rgb(16, 16, 20)';

  const avgStrokePx = inkRunPixels / Math.max(1, inkRuns);
  const shear =
    upperCount > 4 && lowerCount > 4
      ? upperSumX / upperCount - lowerSumX / lowerCount
      : 0;

  const letters = text.replace(/[^a-zA-Z]/g, '');
  const upperChars = letters.replace(/[^A-Z]/g, '').length;
  const allCaps = letters.length > 0 && upperChars / letters.length > 0.85;
  const hasExclaim = text.includes('!');

  const fontWeight: '400' | '700' | '900' =
    avgStrokePx >= 3.2 || (allCaps && hasExclaim)
      ? '900'
      : avgStrokePx >= 2.05 || allCaps
        ? '700'
        : '400';

  const fontStyle: 'normal' | 'italic' =
    Math.abs(shear) > Math.max(1.2, (x1 - x0) * 0.025) || text.startsWith('...')
      ? 'italic'
      : 'normal';

  const fontFamily =
    fontWeight === '900' && text.length <= 16
      ? `'Impact', 'Arial Black', sans-serif`
      : `'Comic Sans MS', 'Trebuchet MS', sans-serif`;

  const textLines =
    lines && lines.length > 0
      ? lines
      : text.split('\n').map((s) => s.trim()).filter(Boolean);
  const lineCount = Math.max(1, textLines.length);
  const maxLineChars = Math.max(
    4,
    ...textLines.map((l) => l.length)
  );
  const estPx = Math.round(Math.max(10, Math.min(22, avgWordHeightNorm * 900)));

  return {
    fontFamily,
    fontWeight,
    fontStyle,
    fontSizePx: estPx,
    lineCount,
    maxLineChars,
    fillColor,
    textColor
  };
}

function classifyBubbleEmotionAndKind(input: {
  readonly text: string;
  readonly regionKind?: BubbleKind;
}): { kind: BubbleKind; emotion: BubbleEmotion } {
  const { text, regionKind } = input;
  const clean = text.trim();
  const hasBang = clean.includes('!');
  const hasEllipsis = clean.includes('...');
  const hasQuestion = clean.includes('?');
  const shortSfx = clean.length <= 14 && (clean.includes('!') || /^[A-Z-]+$/.test(clean));

  if (regionKind === 'sfx' || (shortSfx && !clean.includes(' '))) {
    return { kind: 'sfx', emotion: hasBang ? 'intense' : 'neutral' };
  }
  if (clean.includes('!!') || /\b(NO!|STOP|GET BACK|ANGRY|HATE)\b/i.test(clean)) {
    return { kind: 'emotional', emotion: 'angry' };
  }
  if (hasBang && !hasQuestion) {
    return { kind: regionKind ?? 'emotional', emotion: 'intense' };
  }
  if (hasEllipsis && /\b(lost|grief|sorry|died|pain|wounds|alone)\b/i.test(clean)) {
    return { kind: regionKind ?? 'thought', emotion: 'sad' };
  }
  if (/\b(love|loved|happy|thank|laugh|smile)\b/i.test(clean)) {
    return { kind: regionKind ?? 'word', emotion: 'happy' };
  }
  if (hasEllipsis) {
    return { kind: regionKind ?? 'thought', emotion: 'sad' };
  }
  return { kind: regionKind ?? 'word', emotion: 'neutral' };
}

export function clusterOcrLinesIntoBubbles(input: {
  readonly ocr: OcrPageResponse;
  readonly panels: readonly DetectedPanel[];
  readonly detectedBubbles: readonly DetectedBubbleRegion[];
  readonly pixels: Uint8ClampedArray;
  readonly imgWidth: number;
  readonly imgHeight: number;
}): BubbleItem[] {
  const { ocr, panels, detectedBubbles, pixels, imgWidth, imgHeight } = input;
  if (!ocr.lines.length || ocr.width <= 0 || ocr.height <= 0) return [];

  const lineRects: LineWithRect[] = [];
  for (const line of ocr.lines) {
    if (!line.words.length) continue;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let totalH = 0;

    for (const w of line.words) {
      x0 = Math.min(x0, w.x / ocr.width);
      y0 = Math.min(y0, w.y / ocr.height);
      x1 = Math.max(x1, (w.x + w.w) / ocr.width);
      y1 = Math.max(y1, (w.y + w.h) / ocr.height);
      totalH += w.h / ocr.height;
    }

    const rect: NormalizedRect = {
      x: clamp01(x0 - 0.008),
      y: clamp01(y0 - 0.006),
      w: Math.max(0.02, clamp01(x1 - x0 + 0.016)),
      h: Math.max(0.02, clamp01(y1 - y0 + 0.012))
    };

    const cx = Math.min(imgWidth - 1, Math.floor((rect.x + rect.w / 2) * imgWidth));
    const cy = Math.min(imgHeight - 1, Math.floor((rect.y + rect.h / 2) * imgHeight));
    const idx = (cy * imgWidth + cx) * 4;
    const sampleBright = isBrightPaper(
      pixels[idx] ?? 255,
      pixels[idx + 1] ?? 255,
      pixels[idx + 2] ?? 255
    );
    const pIdx = (Math.max(0, Math.floor(rect.y * imgHeight)) * imgWidth + cx) * 4;
    const edgeBright = isBrightPaper(
      pixels[pIdx] ?? 255,
      pixels[pIdx + 1] ?? 255,
      pixels[pIdx + 2] ?? 255
    );

    if (!sampleBright && !edgeBright) continue;

    lineRects.push({
      text: line.text.trim(),
      rect,
      medianWordH: totalH / Math.max(1, line.words.length)
    });
  }

  const clusters: { lines: LineWithRect[]; rect: NormalizedRect; panelId: string }[] = [];

  for (const lr of lineRects) {
    const ownerPanel =
      panels.find((p) => centerInside(lr.rect, p.rect)) ?? panels[0];
    const panelId = ownerPanel?.id ?? 'p0';

    const existing = clusters.find((c) => {
      if (c.panelId !== panelId) return false;
      const horizOverlap =
        Math.min(c.rect.x + c.rect.w, lr.rect.x + lr.rect.w) -
        Math.max(c.rect.x, lr.rect.x);
      const horizClose =
        horizOverlap > -0.025 &&
        Math.abs(
          c.rect.x + c.rect.w / 2 - (lr.rect.x + lr.rect.w / 2)
        ) < 0.14;
      const vertDist = lr.rect.y - (c.rect.y + c.rect.h);
      const sameVertBlock =
        vertDist >= -0.02 && vertDist <= Math.max(0.028, lr.medianWordH * 1.6);
      return horizClose && sameVertBlock;
    });

    if (existing) {
      existing.lines.push(lr);
      const nx0 = Math.min(existing.rect.x, lr.rect.x);
      const ny0 = Math.min(existing.rect.y, lr.rect.y);
      const nx1 = Math.max(existing.rect.x + existing.rect.w, lr.rect.x + lr.rect.w);
      const ny1 = Math.max(existing.rect.y + existing.rect.h, lr.rect.y + lr.rect.h);
      existing.rect = {
        x: nx0,
        y: ny0,
        w: nx1 - nx0,
        h: ny1 - ny0
      };
    } else {
      clusters.push({ lines: [lr], rect: lr.rect, panelId });
    }
  }

  return clusters.map((cluster, idx) => {
    const matchedRegion = detectedBubbles.find((b) =>
      centerInside(cluster.rect, b.rect)
    );
    const linesText = cluster.lines.map((l) => l.text);
    const fullText = linesText.join('\n');
    const avgWordH =
      cluster.lines.reduce((acc, l) => acc + l.medianWordH, 0) /
      Math.max(1, cluster.lines.length);
    const targetRect = matchedRegion?.rect ?? cluster.rect;

    const fontStyle = analyzeBubbleFontStyle({
      pixels,
      imgWidth,
      imgHeight,
      rect: targetRect,
      avgWordHeightNorm: avgWordH,
      text: fullText,
      lines: linesText
    });

    const { kind, emotion } = classifyBubbleEmotionAndKind({
      text: fullText,
      regionKind: matchedRegion?.kind
    });

    return {
      id: `ocr-b-${idx}`,
      panelId: cluster.panelId,
      kind,
      emotion,
      speaker: kind === 'sfx' ? 'SFX' : kind === 'thought' ? 'Caption / Thought' : 'Dialogue',
      rect: targetRect,
      translations: { en: fullText },
      fontStyle
    };
  });
}

let ocrCanvas: HTMLCanvasElement | undefined;
let sheetCanvas: HTMLCanvasElement | undefined;

async function postPngToOcr(
  blob: Blob,
  signal?: AbortSignal
): Promise<OcrPageResponse | null> {
  try {
    const resp = await fetch('/api/ocr-page', {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: blob,
      signal
    });
    if (!resp.ok) return null;
    return (await resp.json()) as OcrPageResponse;
  } catch {
    return null;
  }
}

/**
 * Extracts text and visual font styles from all detected comic bubbles/captions:
 * Builds a white-padded 2x upscaled contact sheet of detected bubble crops so WinRT OCR
 * achieves near-perfect recognition without dark panel illustrations interfering.
 */
export async function extractDetectedBubblesWithOcr(
  input: ExtractBubblesFromPageInput
): Promise<BubbleItem[]> {
  const naturalW = input.image.naturalWidth || input.image.width || 1;
  const naturalH = input.image.naturalHeight || input.image.height || 1;
  const scale = Math.min(1, 1400 / Math.max(naturalW, naturalH));
  const w = Math.max(32, Math.round(naturalW * scale));
  const h = Math.max(32, Math.round(naturalH * scale));

  ocrCanvas ??= document.createElement('canvas');
  ocrCanvas.width = w;
  ocrCanvas.height = h;
  const ctx = ocrCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(input.image, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);

  if (input.detectedBubbles.length > 0) {
    const pad = 28;
    const zoom = 2;
    const slots: BubbleSheetSlot[] = [];
    let maxDrawW = 64;
    let totalH = pad;

    for (const bubble of input.detectedBubbles) {
      const drawW = Math.max(32, Math.round(bubble.rect.w * w * zoom));
      const drawH = Math.max(24, Math.round(bubble.rect.h * h * zoom));
      slots.push({
        bubble,
        sheetY0: totalH,
        sheetY1: totalH + drawH,
        drawW,
        drawH
      });
      maxDrawW = Math.max(maxDrawW, drawW);
      totalH += drawH + pad;
    }

    sheetCanvas ??= document.createElement('canvas');
    sheetCanvas.width = maxDrawW + pad * 2;
    sheetCanvas.height = totalH;
    const sCtx = sheetCanvas.getContext('2d');

    if (sCtx) {
      sCtx.fillStyle = '#ffffff';
      sCtx.fillRect(0, 0, sheetCanvas.width, sheetCanvas.height);

      for (const slot of slots) {
        const sx = Math.max(0, Math.floor(slot.bubble.rect.x * w) + 2);
        const sy = Math.max(0, Math.floor(slot.bubble.rect.y * h) + 2);
        const sw = Math.max(12, Math.floor(slot.bubble.rect.w * w) - 4);
        const sh = Math.max(12, Math.floor(slot.bubble.rect.h * h) - 4);
        sCtx.drawImage(ocrCanvas, sx, sy, sw, sh, pad, slot.sheetY0, slot.drawW, slot.drawH);
      }

      const sheetBlob = await new Promise<Blob | null>((resolve) =>
        sheetCanvas?.toBlob((b) => resolve(b), 'image/png')
      );
      if (sheetBlob) {
        const sheetOcr = await postPngToOcr(sheetBlob, input.signal);
        if (sheetOcr && sheetOcr.lines.length > 0) {
          const mapped: BubbleItem[] = [];
          for (const slot of slots) {
            const slotLines = sheetOcr.lines.filter((line) => {
              const words = line.words;
              if (!words.length) return false;
              const avgY =
                words.reduce((acc, wd) => acc + wd.y + wd.h / 2, 0) / words.length;
              return avgY >= slot.sheetY0 - 6 && avgY <= slot.sheetY1 + 6;
            });

            if (slotLines.length === 0) continue;
            const linesText = slotLines.map((l) => l.text.trim()).filter(Boolean);
            const fullText = linesText.join('\n');
            if (!fullText) continue;

            const wordHeights = slotLines.flatMap((l) => l.words.map((wd) => wd.h));
            const avgSheetWordH =
              wordHeights.reduce((a, b) => a + b, 0) / Math.max(1, wordHeights.length);
            const avgWordHNorm = avgSheetWordH / zoom / h;

            const fontStyle = analyzeBubbleFontStyle({
              pixels: imgData.data,
              imgWidth: w,
              imgHeight: h,
              rect: slot.bubble.rect,
              avgWordHeightNorm: avgWordHNorm,
              text: fullText,
              lines: linesText
            });
            const { kind, emotion } = classifyBubbleEmotionAndKind({
              text: fullText,
              regionKind: slot.bubble.kind
            });

            mapped.push({
              id: slot.bubble.id,
              panelId: slot.bubble.panelId,
              kind,
              emotion,
              speaker:
                kind === 'sfx' ? 'SFX' : kind === 'thought' ? 'Caption / Thought' : 'Dialogue',
              rect: slot.bubble.rect,
              translations: { en: fullText },
              fontStyle
            });
          }

          if (mapped.length > 0) {
            return mapped;
          }
        }
      }
    }
  }

  const pageBlob = await new Promise<Blob | null>((resolve) =>
    ocrCanvas?.toBlob((b) => resolve(b), 'image/png')
  );
  if (!pageBlob) return [];

  const ocr = await postPngToOcr(pageBlob, input.signal);
  if (!ocr) return [];

  return clusterOcrLinesIntoBubbles({
    ocr,
    panels: input.panels,
    detectedBubbles: input.detectedBubbles,
    pixels: imgData.data,
    imgWidth: w,
    imgHeight: h
  });
}
