import { describe, expect, it } from 'vitest';
import {
  computePanelCameraTransform,
  orderPanelsForReadingFlow
} from '../src/engine/flowGraph.ts';
import { detectPanelsFromPixels } from '../src/engine/panelDetector.ts';

function createSyntheticComicBuffer(input: {
  readonly width: number;
  readonly height: number;
  readonly boxes: readonly { x: number; y: number; w: number; h: number }[];
  readonly includeInnerBubble?: boolean;
}): Uint8ClampedArray {
  const { width, height, boxes, includeInnerBubble = false } = input;
  const pixels = new Uint8ClampedArray(width * height * 4);
  pixels.fill(255);

  for (const box of boxes) {
    const x0 = Math.floor(box.x * width);
    const y0 = Math.floor(box.y * height);
    const x1 = Math.floor((box.x + box.w) * width);
    const y1 = Math.floor((box.y + box.h) * height);

    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = (y * width + x) * 4;
        const dark = (x + y) % 3 === 0 ? 20 : 110;
        pixels[idx] = dark;
        pixels[idx + 1] = dark;
        pixels[idx + 2] = Math.min(255, dark + 45);
        pixels[idx + 3] = 255;
      }
    }

    if (includeInnerBubble) {
      const bx0 = x0 + Math.floor((x1 - x0) * 0.12);
      const bx1 = x0 + Math.floor((x1 - x0) * 0.72);
      const by0 = y0 + Math.floor((y1 - y0) * 0.12);
      const by1 = y0 + Math.floor((y1 - y0) * 0.44);
      for (let y = by0; y < by1; y++) {
        for (let x = bx0; x < bx1; x++) {
          const idx = (y * width + x) * 4;
          const isText = y === Math.floor((by0 + by1) / 2) && x % 2 === 0;
          const lum = isText ? 15 : 250;
          pixels[idx] = lum;
          pixels[idx + 1] = lum;
          pixels[idx + 2] = lum;
          pixels[idx + 3] = 255;
        }
      }
    }
  }

  return pixels;
}

describe('2D Panel, Character & Bubble Detector + Flow Graph', () => {
  it('detects 4 panels across 2 tiers in LTR order along with characters and bubbles', () => {
    const width = 120;
    const height = 140;
    const pixels = createSyntheticComicBuffer({
      width,
      height,
      includeInnerBubble: true,
      boxes: [
        { x: 0.05, y: 0.05, w: 0.4, h: 0.4 },
        { x: 0.55, y: 0.05, w: 0.4, h: 0.4 },
        { x: 0.05, y: 0.55, w: 0.4, h: 0.4 },
        { x: 0.55, y: 0.55, w: 0.4, h: 0.4 }
      ]
    });

    const result = detectPanelsFromPixels({
      pixels,
      width,
      height,
      direction: 'ltr'
    });

    expect(result.isSplashPage).toBe(false);
    expect(result.gutters.tierCount).toBe(2);
    expect(result.panels).toHaveLength(4);
    expect(result.panels[0]!.rect.x).toBeLessThan(result.panels[1]!.rect.x);
    expect(result.detectedBubbles.length).toBeGreaterThanOrEqual(1);
    expect(result.characters.length).toBeGreaterThanOrEqual(1);
  });

  it('orders staggered / asymmetrical manga panels accurately in RTL order', () => {
    const width = 120;
    const height = 120;
    const pixels = createSyntheticComicBuffer({
      width,
      height,
      boxes: [
        { x: 0.05, y: 0.05, w: 0.36, h: 0.4 },
        { x: 0.54, y: 0.05, w: 0.41, h: 0.88 },
        { x: 0.05, y: 0.52, w: 0.36, h: 0.41 }
      ]
    });

    const result = detectPanelsFromPixels({
      pixels,
      width,
      height,
      direction: 'rtl'
    });

    expect(result.panels).toHaveLength(3);
    const ordered = orderPanelsForReadingFlow({
      panels: result.panels,
      direction: 'rtl'
    });
    expect(ordered).toHaveLength(3);
    expect(ordered[0]!.rect.x).toBeGreaterThan(ordered[1]!.rect.x);
  });

  it('flags full-page splash art cleanly', () => {
    const width = 100;
    const height = 100;
    const pixels = createSyntheticComicBuffer({
      width,
      height,
      boxes: [{ x: 0.04, y: 0.04, w: 0.92, h: 0.92 }]
    });

    const result = detectPanelsFromPixels({ pixels, width, height });
    expect(result.isSplashPage).toBe(true);
    expect(result.panels).toHaveLength(1);
    expect(result.panels[0]!.isSplash).toBe(true);
  });

  it('computes bounded non-cropping camera transform with viewport constraints', () => {
    const tx = computePanelCameraTransform({
      rect: { x: 0.5, y: 0.5, w: 0.4, h: 0.4 }
    });
    expect(tx.scale).toBeGreaterThan(1);
    expect(tx.scale).toBeLessThanOrEqual(2.1);
    expect(tx.translateXPct).toBeLessThan(0);
    expect(tx.translateYPct).toBeLessThan(0);

    // Tall panel near viewport height must not over-zoom and crop vertically
    const safeTx = computePanelCameraTransform({
      rect: { x: 0.05, y: 0.05, w: 0.3, h: 0.85 },
      viewportWidth: 900,
      viewportHeight: 620,
      canvasWidth: 440,
      canvasHeight: 600
    });
    expect(safeTx.scale).toBeLessThanOrEqual(1.1);
  });
});
