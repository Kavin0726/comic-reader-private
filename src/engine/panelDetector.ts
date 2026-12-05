import { getEnvConfig } from '../config/env.ts';
import type {
  BubbleKind,
  DetectedBubbleRegion,
  DetectedCharacter,
  DetectedPanel,
  NormalizedRect,
  PanelAnalysisResult,
  ReadingDirection
} from '../types/domain.ts';

export interface PixelAnalysisInput {
  readonly pixels: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly direction?: ReadingDirection;
}

interface BoxPixels {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const MAX_ANALYSIS_DIM = 720;
const GUTTER_COLOR_TOLERANCE = 26;
const GUTTER_GRADIENT_TOLERANCE = 20;

function lumAt(pixels: Uint8ClampedArray, idx: number): number {
  const r = pixels[idx] ?? 255;
  const g = pixels[idx + 1] ?? 255;
  const b = pixels[idx + 2] ?? 255;
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function chromaAt(pixels: Uint8ClampedArray, idx: number): number {
  const r = pixels[idx] ?? 0;
  const g = pixels[idx + 1] ?? 0;
  const b = pixels[idx + 2] ?? 0;
  return Math.max(r, g, b) - Math.min(r, g, b);
}

function sampleBorderMedianLuminance(input: PixelAnalysisInput): number {
  const { pixels, width, height } = input;
  const samples: number[] = [];

  for (let x = 0; x < width; x++) {
    samples.push(lumAt(pixels, x * 4));
    samples.push(lumAt(pixels, ((height - 1) * width + x) * 4));
  }
  for (let y = 0; y < height; y++) {
    samples.push(lumAt(pixels, y * width * 4));
    samples.push(lumAt(pixels, (y * width + (width - 1)) * 4));
  }

  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)] ?? 255;
}

/**
 * Builds the foreground panel mask in O(W * H) using two complementary cues:
 * 1) Pixels differing from page background luminance/gradient are foreground artwork/borders.
 * 2) Flood-fills exterior gutters starting from page boundaries so enclosed white speech bubbles
 *    and interior caption boxes remain sealed inside their parent panel.
 */
function buildContentMask(input: PixelAnalysisInput, bgLum: number): Uint8Array {
  const { pixels, width, height } = input;
  const rawGutterCandidate = new Uint8Array(width * height);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const lum = lumAt(pixels, idx);
      const rightLum = x + 1 < width ? lumAt(pixels, idx + 4) : lum;
      const downLum = y + 1 < height ? lumAt(pixels, idx + width * 4) : lum;
      const grad = Math.abs(lum - rightLum) + Math.abs(lum - downLum);

      const isBg =
        Math.abs(lum - bgLum) <= GUTTER_COLOR_TOLERANCE &&
        grad <= GUTTER_GRADIENT_TOLERANCE;
      rawGutterCandidate[y * width + x] = isBg ? 1 : 0;
    }
  }

  // BFS flood-fill exterior gutters from image edges + strong full-span horizontal/vertical gutter tracks
  const trueExteriorGutter = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const enqueue = (idx: number) => {
    if (rawGutterCandidate[idx] === 1 && trueExteriorGutter[idx] === 0) {
      trueExteriorGutter[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    enqueue(x);
    enqueue((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    enqueue(y * width);
    enqueue(y * width + (width - 1));
  }

  // Also seed continuous gutter highways >= 94% bg across any full row or column
  for (let y = 0; y < height; y++) {
    let bgCount = 0;
    for (let x = 0; x < width; x++) {
      bgCount += rawGutterCandidate[y * width + x] ?? 0;
    }
    if (bgCount / Math.max(1, width) >= 0.94) {
      for (let x = 0; x < width; x++) enqueue(y * width + x);
    }
  }

  while (head < tail) {
    const curr = queue[head++]!;
    const cx = curr % width;
    const cy = (curr - cx) / width;
    if (cx > 0) enqueue(curr - 1);
    if (cx + 1 < width) enqueue(curr + 1);
    if (cy > 0) enqueue(curr - width);
    if (cy + 1 < height) enqueue(curr + width);
  }

  const fg = new Uint8Array(width * height);
  for (let i = 0; i < fg.length; i++) {
    fg[i] = trueExteriorGutter[i] === 1 ? 0 : 1;
  }
  return fg;
}

function extractConnectedBoxes(
  mask: Uint8Array,
  width: number,
  height: number
): BoxPixels[] {
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  const boxes: BoxPixels[] = [];
  const minArea = Math.max(24, Math.floor(width * height * 0.018));

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const start = y * width + x;
      if (mask[start] === 0 || visited[start] === 1) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let count = 0;

      while (head < tail) {
        const curr = queue[head++]!;
        const cx = curr % width;
        const cy = (curr - cx) / width;
        count++;

        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        const neighbors = [
          cx > 0 ? curr - 1 : -1,
          cx + 1 < width ? curr + 1 : -1,
          cy > 0 ? curr - width : -1,
          cy + 1 < height ? curr + width : -1
        ];

        for (const n of neighbors) {
          if (n >= 0 && mask[n] === 1 && visited[n] === 0) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (
        count >= minArea &&
        bw >= Math.max(10, width * 0.1) &&
        bh >= Math.max(10, height * 0.08)
      ) {
        boxes.push({ x0: minX, y0: minY, x1: maxX + 1, y1: maxY + 1 });
      }
    }
  }

  return boxes;
}

function refineBoxWithXYCut(
  box: BoxPixels,
  mask: Uint8Array,
  width: number,
  height: number,
  input?: PixelAnalysisInput,
  bgLum?: number,
  depth = 0
): BoxPixels[] {
  const bw = box.x1 - box.x0;
  const bh = box.y1 - box.y0;
  if (depth >= 4 || bw < width * 0.16 || bh < height * 0.12) {
    return [box];
  }

  const minCutSpan = Math.max(2, Math.floor(Math.min(width, height) * 0.006));
  const minPartH = Math.max(10, Math.floor(height * 0.08));
  const minPartW = Math.max(10, Math.floor(width * 0.1));

  const isRowGutter = (y: number): boolean => {
    let active = 0;
    let bgMatches = 0;
    for (let x = box.x0; x < box.x1; x++) {
      active += mask[y * width + x] ?? 0;
      if (input && bgLum !== undefined) {
        const lum = lumAt(input.pixels, (y * width + x) * 4);
        if (Math.abs(lum - bgLum) <= 32) bgMatches++;
      }
    }
    return active / bw <= 0.06 || (input !== undefined && bgMatches / bw >= 0.88);
  };

  const isColGutter = (x: number): boolean => {
    let active = 0;
    let bgMatches = 0;
    for (let y = box.y0; y < box.y1; y++) {
      active += mask[y * width + x] ?? 0;
      if (input && bgLum !== undefined) {
        const lum = lumAt(input.pixels, (y * width + x) * 4);
        if (Math.abs(lum - bgLum) <= 32) bgMatches++;
      }
    }
    return active / bh <= 0.06 || (input !== undefined && bgMatches / bh >= 0.88);
  };

  let runStart = -1;
  for (let y = box.y0 + minPartH; y < box.y1 - minPartH; y++) {
    const gutter = isRowGutter(y);
    if (gutter && runStart < 0) runStart = y;
    if (!gutter && runStart >= 0) {
      if (y - runStart >= minCutSpan) {
        const splitY = Math.floor((runStart + y) / 2);
        return [
          ...refineBoxWithXYCut({ ...box, y1: splitY }, mask, width, height, input, bgLum, depth + 1),
          ...refineBoxWithXYCut({ ...box, y0: splitY }, mask, width, height, input, bgLum, depth + 1)
        ];
      }
      runStart = -1;
    }
  }

  runStart = -1;
  for (let x = box.x0 + minPartW; x < box.x1 - minPartW; x++) {
    const gutter = isColGutter(x);
    if (gutter && runStart < 0) runStart = x;
    if (!gutter && runStart >= 0) {
      if (x - runStart >= minCutSpan) {
        const splitX = Math.floor((runStart + x) / 2);
        return [
          ...refineBoxWithXYCut({ ...box, x1: splitX }, mask, width, height, input, bgLum, depth + 1),
          ...refineBoxWithXYCut({ ...box, x0: splitX }, mask, width, height, input, bgLum, depth + 1)
        ];
      }
      runStart = -1;
    }
  }

  return [box];
}

function mergeOverlappingInsetBoxes(boxes: BoxPixels[]): BoxPixels[] {
  const sorted = [...boxes].sort(
    (a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0)
  );
  const kept: BoxPixels[] = [];

  for (const box of sorted) {
    const area = (box.x1 - box.x0) * (box.y1 - box.y0);
    const heavilyContained = kept.some((outer) => {
      const ix0 = Math.max(outer.x0, box.x0);
      const iy0 = Math.max(outer.y0, box.y0);
      const ix1 = Math.min(outer.x1, box.x1);
      const iy1 = Math.min(outer.y1, box.y1);
      if (ix1 <= ix0 || iy1 <= iy0) return false;
      const interArea = (ix1 - ix0) * (iy1 - iy0);
      return interArea / Math.max(1, area) > 0.8;
    });
    if (!heavilyContained) {
      kept.push(box);
    }
  }

  return kept;
}

/**
 * Detects bright or lightly-tinted enclosed speech/caption/thought bubbles inside a panel in O(area).
 * Seals small dark letter strokes inside the bubble so captions like red-bordered Marvel boxes stay whole.
 */
function detectBubblesInPanel(
  input: PixelAnalysisInput,
  panel: DetectedPanel
): DetectedBubbleRegion[] {
  const { pixels, width, height } = input;
  const x0 = Math.max(0, Math.floor(panel.rect.x * width));
  const y0 = Math.max(0, Math.floor(panel.rect.y * height));
  const x1 = Math.min(width, Math.ceil((panel.rect.x + panel.rect.w) * width));
  const y1 = Math.min(height, Math.ceil((panel.rect.y + panel.rect.h) * height));
  const pw = Math.max(1, x1 - x0);
  const ph = Math.max(1, y1 - y0);

  const paperMask = new Uint8Array(pw * ph);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      const lum = lumAt(pixels, idx);
      const chroma = chromaAt(pixels, idx);
      if (lum >= 185 && chroma <= 78) {
        paperMask[(y - y0) * pw + (x - x0)] = 1;
      }
    }
  }

  // Seal thin 1-3px ink lettering holes inside bright bubble fills so multi-line balloons don't split
  const closedMask = new Uint8Array(pw * ph);
  for (let ly = 0; ly < ph; ly++) {
    for (let lx = 0; lx < pw; lx++) {
      const i = ly * pw + lx;
      if (paperMask[i] === 1) {
        closedMask[i] = 1;
        continue;
      }
      let brightNeighbors = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const ny = ly + dy;
        if (ny < 0 || ny >= ph) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const nx = lx + dx;
          if (nx < 0 || nx >= pw) continue;
          if (paperMask[ny * pw + nx] === 1) brightNeighbors++;
        }
      }
      if (brightNeighbors >= 9) {
        closedMask[i] = 1;
      }
    }
  }

  const visited = new Uint8Array(pw * ph);
  const queue = new Int32Array(pw * ph);
  const found: DetectedBubbleRegion[] = [];
  const minBubblePx = Math.max(24, Math.floor(pw * ph * 0.012));
  const maxBubblePx = Math.floor(pw * ph * 0.55);

  for (let ly = 0; ly < ph; ly++) {
    for (let lx = 0; lx < pw; lx++) {
      const start = ly * pw + lx;
      if (closedMask[start] === 0 || visited[start] === 1) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      let minX = lx;
      let maxX = lx;
      let minY = ly;
      let maxY = ly;
      let area = 0;

      while (head < tail) {
        const curr = queue[head++]!;
        const cx = curr % pw;
        const cy = (curr - cx) / pw;
        area++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        const ns = [
          cx > 0 ? curr - 1 : -1,
          cx + 1 < pw ? curr + 1 : -1,
          cy > 0 ? curr - pw : -1,
          cy + 1 < ph ? curr + pw : -1
        ];
        for (const n of ns) {
          if (n >= 0 && closedMask[n] === 1 && visited[n] === 0) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const fillRatio = area / Math.max(1, bw * bh);

      const spansPanelEdge =
        (minX === 0 && maxX >= pw - 1) || (minY === 0 && maxY >= ph - 1);
      if (
        spansPanelEdge ||
        area < minBubblePx ||
        area > maxBubblePx ||
        fillRatio < 0.45
      ) {
        continue;
      }

      let darkInkCount = 0;
      for (let py = y0 + minY; py <= y0 + maxY; py++) {
        for (let px = x0 + minX; px <= x0 + maxX; px++) {
          if (lumAt(pixels, (py * width + px) * 4) < 135) {
            darkInkCount++;
          }
        }
      }
      const inkRatio = darkInkCount / Math.max(1, bw * bh);
      if (inkRatio < 0.015 || inkRatio > 0.6) continue;

      const kind: BubbleKind =
        fillRatio < 0.66 ? 'thought' : inkRatio > 0.28 ? 'emotional' : 'word';

      found.push({
        id: `${panel.id}-b${found.length}`,
        panelId: panel.id,
        kind,
        rect: {
          x: (x0 + minX) / width,
          y: (y0 + minY) / height,
          w: bw / width,
          h: bh / height
        },
        confidence: Number(Math.min(0.96, 0.58 + fillRatio * 0.36).toFixed(2))
      });
    }
  }

  return found;
}

function rectsOverlap(a: NormalizedRect, b: NormalizedRect): boolean {
  return (
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y
  );
}

/**
 * Estimates figure/character salience excluding detected bubbles and monochrome text blocks.
 */
function detectCharactersInPanel(
  input: PixelAnalysisInput,
  panel: DetectedPanel,
  bubbles: readonly DetectedBubbleRegion[]
): DetectedCharacter[] {
  const { pixels, width, height } = input;
  const x0 = Math.max(1, Math.floor(panel.rect.x * width));
  const y0 = Math.max(1, Math.floor(panel.rect.y * height));
  const x1 = Math.min(width - 1, Math.ceil((panel.rect.x + panel.rect.w) * width));
  const y1 = Math.min(height - 1, Math.ceil((panel.rect.y + panel.rect.h) * height));

  const gridCols = 4;
  const gridRows = 4;
  const cellW = (x1 - x0) / gridCols;
  const cellH = (y1 - y0) / gridRows;
  if (cellW < 2 || cellH < 2) return [];

  let bestScore = 0;
  let bestRect: NormalizedRect | null = null;

  for (let gr = 0; gr < gridRows; gr++) {
    for (let gc = 0; gc < gridCols; gc++) {
      const cx0 = Math.floor(x0 + gc * cellW);
      const cy0 = Math.floor(y0 + gr * cellH);
      const cx1 = Math.min(width - 1, Math.ceil(cx0 + cellW * 1.35));
      const cy1 = Math.min(height - 1, Math.ceil(cy0 + cellH * 1.7));

      const candidateRect: NormalizedRect = {
        x: cx0 / width,
        y: cy0 / height,
        w: (cx1 - cx0) / width,
        h: (cy1 - cy0) / height
      };

      if (bubbles.some((b) => rectsOverlap(candidateRect, b.rect))) {
        continue;
      }

      let chromaEnergy = 0;
      let warmSkinPx = 0;
      let monoTextPx = 0;
      let count = 0;
      for (let py = cy0; py < cy1; py++) {
        for (let px = cx0; px < cx1; px++) {
          const idx = (py * width + px) * 4;
          const r = pixels[idx] ?? 0;
          const g = pixels[idx + 1] ?? 0;
          const b = pixels[idx + 2] ?? 0;
          const ch = Math.max(r, g, b) - Math.min(r, g, b);
          chromaEnergy += ch;
          if (r > g + 12 && g > b && r > 90) warmSkinPx++;
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          if (ch < 16 && (lum < 35 || lum > 225)) monoTextPx++;
          count++;
        }
      }

      const avgChroma = chromaEnergy / Math.max(1, count);
      const monoTextRatio = monoTextPx / Math.max(1, count);
      // Penalize black-and-white typography / credit columns strongly
      const score = avgChroma + (warmSkinPx / Math.max(1, count)) * 120 - monoTextRatio * 80;
      if (score > bestScore) {
        bestScore = score;
        bestRect = candidateRect;
      }
    }
  }

  if (!bestRect || bestScore < 14) return [];

  return [
    {
      id: `${panel.id}-char0`,
      panelId: panel.id,
      label: 'Figure',
      rect: bestRect,
      confidence: Number(Math.min(0.95, 0.5 + bestScore / 160).toFixed(2))
    }
  ];
}

function buildPanelHierarchyAndMetrics(
  boxes: readonly BoxPixels[],
  width: number,
  height: number,
  direction: ReadingDirection
): { panels: DetectedPanel[]; tiers: BoxPixels[][] } {
  const sortedY = [...boxes].sort((a, b) => a.y0 - b.y0);
  const tiers: BoxPixels[][] = [];

  for (const box of sortedY) {
    const bh = box.y1 - box.y0;
    const match = tiers.find((tier) => {
      const ref = tier[0]!;
      const overlap = Math.min(ref.y1, box.y1) - Math.max(ref.y0, box.y0);
      return overlap > Math.min(ref.y1 - ref.y0, bh) * 0.42;
    });
    if (match) match.push(box);
    else tiers.push([box]);
  }

  const panels: DetectedPanel[] = [];
  tiers.forEach((tier, tierIdx) => {
    const ordered = [...tier].sort((a, b) =>
      direction === 'rtl' ? b.x0 - a.x0 : a.x0 - b.x0
    );
    for (const box of ordered) {
      const paddingX = boxes.length > 1 ? 0.005 : 0;
      const paddingY = boxes.length > 1 ? 0.005 : 0;
      const rx = Math.max(0, box.x0 / width - paddingX);
      const ry = Math.max(0, box.y0 / height - paddingY);
      const rw = Math.min(1 - rx, (box.x1 - box.x0) / width + paddingX * 2);
      const rh = Math.min(1 - ry, (box.y1 - box.y0) / height + paddingY * 2);
      const normRect: NormalizedRect = { x: rx, y: ry, w: rw, h: rh };
      panels.push({
        id: `p${panels.length}`,
        tierIndex: tierIdx,
        orderIndex: panels.length,
        rect: normRect,
        isSplash: boxes.length === 1 && normRect.w * normRect.h >= 0.62
      });
    }
  });

  return { panels, tiers };
}

export function detectPanelsFromPixels(
  input: PixelAnalysisInput
): PanelAnalysisResult {
  const { width, height, direction = 'ltr' } = input;
  const bgLum = sampleBorderMedianLuminance(input);
  const fgMask = buildContentMask(input, bgLum);

  const rawBoxes = extractConnectedBoxes(fgMask, width, height);
  const cutBoxes: BoxPixels[] = [];
  for (const box of rawBoxes) {
    cutBoxes.push(...refineBoxWithXYCut(box, fgMask, width, height, input, bgLum));
  }

  const merged = mergeOverlappingInsetBoxes(cutBoxes);
  // Absorb tiny edge caption slivers (< 4.5% area) into adjacent larger panels
  const pageArea = width * height;
  const majors = merged.filter((b) => (b.x1 - b.x0) * (b.y1 - b.y0) >= pageArea * 0.045);
  const minors = merged.filter((b) => (b.x1 - b.x0) * (b.y1 - b.y0) < pageArea * 0.045);
  if (majors.length > 0 && minors.length > 0) {
    const tolX = Math.max(4, Math.floor(width * 0.03));
    const tolY = Math.max(4, Math.floor(height * 0.03));
    for (const m of minors) {
      const mcx = (m.x0 + m.x1) / 2;
      const mcy = (m.y0 + m.y1) / 2;
      const host = majors.find(
        (maj) =>
          mcx >= maj.x0 - tolX &&
          mcx <= maj.x1 + tolX &&
          mcy >= maj.y0 - tolY &&
          mcy <= maj.y1 + tolY
      );
      if (host) {
        host.x0 = Math.min(host.x0, m.x0);
        host.y0 = Math.min(host.y0, m.y0);
        host.x1 = Math.max(host.x1, m.x1);
        host.y1 = Math.max(host.y1, m.y1);
      } else {
        majors.push(m);
      }
    }
  }
  const finalBoxes = majors.length > 0 ? majors : merged;
  const effectiveBoxes =
    finalBoxes.length > 0 ? finalBoxes : [{ x0: 0, y0: 0, x1: width, y1: height }];

  const { panels, tiers } = buildPanelHierarchyAndMetrics(
    effectiveBoxes,
    width,
    height,
    direction
  );

  const detectedBubbles: DetectedBubbleRegion[] = [];
  const characters: DetectedCharacter[] = [];
  for (const panel of panels) {
    const panelBubbles = detectBubblesInPanel(input, panel);
    detectedBubbles.push(...panelBubbles);
    characters.push(...detectCharactersInPanel(input, panel, panelBubbles));
  }

  const horizontalGutters = tiers
    .slice(1)
    .map((tier) => (tier[0]?.y0 ?? 0) / height);

  return {
    panels,
    characters,
    detectedBubbles,
    gutters: {
      horizontalGutters,
      verticalGutters: [],
      tierCount: tiers.length
    },
    isSplashPage: panels.length === 1 && (panels[0]?.isSplash ?? false),
    sourceWidth: width,
    sourceHeight: height
  };
}

let sharedCanvas: HTMLCanvasElement | undefined;

export async function analyzeImagePanels(input: {
  readonly image: HTMLImageElement;
  readonly direction?: ReadingDirection;
}): Promise<PanelAnalysisResult> {
  const naturalW = input.image.naturalWidth || input.image.width || 1;
  const naturalH = input.image.naturalHeight || input.image.height || 1;
  const scale = Math.min(1, MAX_ANALYSIS_DIM / Math.max(naturalW, naturalH));
  const w = Math.max(16, Math.round(naturalW * scale));
  const h = Math.max(16, Math.round(naturalH * scale));

  sharedCanvas ??= document.createElement('canvas');
  sharedCanvas.width = w;
  sharedCanvas.height = h;
  const ctx = sharedCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return {
      panels: [
        {
          id: 'p0',
          tierIndex: 0,
          orderIndex: 0,
          rect: { x: 0, y: 0, w: 1, h: 1 },
          isSplash: true
        }
      ],
      characters: [],
      detectedBubbles: [],
      gutters: { horizontalGutters: [], verticalGutters: [], tierCount: 1 },
      isSplashPage: true,
      sourceWidth: naturalW,
      sourceHeight: naturalH
    };
  }

  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(input.image, 0, 0, w, h);
  const imageData = ctx.getImageData(0, 0, w, h);
  const localResult = detectPanelsFromPixels({
    pixels: imageData.data,
    width: w,
    height: h,
    direction: input.direction
  });

  const cfg = getEnvConfig();
  if (!cfg.mlVisionEndpoint) {
    return localResult;
  }

  try {
    const blob = await new Promise<Blob | null>((resolve) =>
      sharedCanvas?.toBlob((b) => resolve(b), 'image/png')
    );
    if (!blob) return localResult;

    const form = new FormData();
    form.append('file', blob, 'page.png');
    const resp = await fetch(cfg.mlVisionEndpoint, { method: 'POST', body: form });
    if (!resp.ok) return localResult;

    const ml = (await resp.json()) as {
      panels?: NormalizedRect[];
      characters?: { rect: NormalizedRect; confidence: number; label?: string }[];
      bubbles?: {
        rect: NormalizedRect;
        kind: BubbleKind;
        confidence: number;
        text?: string;
      }[];
    };

    const mlPanels: DetectedPanel[] =
      ml.panels && ml.panels.length > 0
        ? ml.panels.map((rect, idx) => ({
            id: `p${idx}`,
            tierIndex: idx,
            orderIndex: idx,
            rect,
            isSplash: ml.panels!.length === 1 && rect.w * rect.h >= 0.62
          }))
        : [...localResult.panels];

    const mlCharacters: DetectedCharacter[] =
      ml.characters && ml.characters.length > 0
        ? ml.characters.map((c, idx) => ({
            id: `ml-char-${idx}`,
            panelId: mlPanels[0]?.id ?? 'p0',
            label: c.label ?? 'Figure',
            rect: c.rect,
            confidence: c.confidence
          }))
        : [...localResult.characters];

    const mlBubbles: DetectedBubbleRegion[] =
      ml.bubbles && ml.bubbles.length > 0
        ? ml.bubbles.map((b, idx) => ({
            id: `ml-b-${idx}`,
            panelId: mlPanels[0]?.id ?? 'p0',
            kind: b.kind,
            rect: b.rect,
            confidence: b.confidence,
            extractedText: b.text
          }))
        : [...localResult.detectedBubbles];

    return {
      ...localResult,
      panels: mlPanels,
      characters: mlCharacters,
      detectedBubbles: mlBubbles
    };
  } catch {
    return localResult;
  }
}
