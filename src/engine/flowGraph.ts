import type {
  CameraTransform,
  DetectedPanel,
  NormalizedRect,
  ReadingDirection
} from '../types/domain.ts';

export interface FlowOrderInput {
  readonly panels: readonly DetectedPanel[];
  readonly direction: ReadingDirection;
}

export interface CameraTransformInput {
  readonly rect: NormalizedRect;
  readonly maxScale?: number;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly canvasWidth?: number;
  readonly canvasHeight?: number;
}

function verticalOverlapRatio(a: NormalizedRect, b: NormalizedRect): number {
  const overlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (overlap <= 0) return 0;
  return overlap / Math.max(0.01, Math.min(a.h, b.h));
}

/**
 * Orders panels into sequential reading flow in O(N log N) using 1 parameter.
 * Handles asymmetrical/staggered cuts via vertical overlap clustering:
 * - ltr (Comics): top-to-bottom bands, left-to-right within overlapping bands
 * - rtl (Manga): top-to-bottom bands, right-to-left within overlapping bands
 * - vertical (Manhua/Webtoon): strict top-to-bottom flow
 */
export function orderPanelsForReadingFlow(
  input: FlowOrderInput
): DetectedPanel[] {
  const copy = [...input.panels];
  copy.sort((a, b) => {
    if (input.direction === 'vertical') {
      const yDiff = a.rect.y - b.rect.y;
      return Math.abs(yDiff) > 0.04 ? yDiff : a.rect.x - b.rect.x;
    }

    const overlap = verticalOverlapRatio(a.rect, b.rect);
    if (overlap < 0.35 && Math.abs(a.rect.y - b.rect.y) > 0.03) {
      return a.rect.y - b.rect.y;
    }

    return input.direction === 'rtl'
      ? b.rect.x - a.rect.x
      : a.rect.x - b.rect.x;
  });

  return copy.map((panel, index) => ({
    ...panel,
    orderIndex: index
  }));
}

/**
 * Computes a non-cropping GPU-compositor transform (`scale` + `translate%`)
 * guaranteeing the entire active panel fits cleanly inside the viewport without clipping.
 */
export function computePanelCameraTransform(
  input: CameraTransformInput
): CameraTransform {
  const maxScale = input.maxScale ?? 2.1;
  const paddingRatio = 0.9;

  let fitScale: number;
  if (
    input.viewportWidth &&
    input.viewportHeight &&
    input.canvasWidth &&
    input.canvasHeight
  ) {
    const panelPxW = Math.max(16, input.rect.w * input.canvasWidth);
    const panelPxH = Math.max(16, input.rect.h * input.canvasHeight);
    fitScale = Math.min(
      (input.viewportWidth * paddingRatio) / panelPxW,
      (input.viewportHeight * paddingRatio) / panelPxH
    );
  } else {
    fitScale = Math.min(
      paddingRatio / Math.max(0.14, input.rect.w),
      paddingRatio / Math.max(0.14, input.rect.h)
    );
  }

  const scale = Math.max(1, Math.min(maxScale, Number(fitScale.toFixed(3))));
  if (scale <= 1.01) {
    return { scale: 1, translateXPct: 0, translateYPct: 0 };
  }

  const centerX = input.rect.x + input.rect.w / 2;
  const centerY = input.rect.y + input.rect.h / 2;
  const translateXPct = Number(((0.5 - centerX) * 100).toFixed(2));
  const translateYPct = Number(((0.5 - centerY) * 100).toFixed(2));

  return {
    scale,
    translateXPct,
    translateYPct
  };
}
