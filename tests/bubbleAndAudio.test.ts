import { afterEach, describe, expect, it, vi } from 'vitest';
import derivedEngineSource from '../src/audio/derivedVoiceEngine.ts?raw';
import {
  computeEmotionStyleTransform,
  inspectEmotionCoverage,
  playDerivedBubbleVoice,
  resolveCachedEmotionProfile
} from '../src/audio/derivedVoiceEngine.ts';
import {
  extractAudioTerminology,
  extractVoicedSlices,
  removeBackgroundNoise
} from '../src/audio/voiceProcessor.ts';
import {
  analyzeBubbleFontStyle,
  clusterOcrLinesIntoBubbles
} from '../src/engine/bubbleOcr.ts';
import {
  BubbleStreamController,
  type BubbleRenderSnapshot
} from '../src/engine/bubbleRenderer.ts';
import type {
  BubbleItem,
  ComicBook,
  CustomVoiceProfile
} from '../src/types/domain.ts';

const SAMPLE_BUBBLES: readonly BubbleItem[] = [
  {
    id: 'b1',
    panelId: 'p0',
    kind: 'emotional',
    emotion: 'intense',
    speaker: 'Jess',
    rect: { x: 0.1, y: 0.1, w: 0.3, h: 0.2 },
    translations: {
      en: "Hi! I'm Jess.",
      es: '¡Hola! Soy Jess.'
    }
  }
];

function createProfile(emotion: CustomVoiceProfile['emotion']): CustomVoiceProfile {
  return {
    id: `voice-${emotion}`,
    name: `User ${emotion}`,
    characterTag: 'Lead',
    emotion,
    sourceFileName: `${emotion}.wav`,
    cleanedPreviewUrl: 'blob:mock',
    terminology: {
      sampleDurationSec: 1.5,
      sampleRateHz: 16000,
      noiseFloorDb: -32,
      snrGainDb: 8,
      fundamentalPitchHz: 155,
      spectralCentroidHz: 1320,
      estimatedCadenceWpm: 145,
      timbreTags: ['alto-mid', 'balanced']
    },
    createdAtIso: '2026-12-05T00:00:00.000Z'
  };
}

describe('Highlighted Bubble Stream & User-Derived Audio Engine (No AI Voice)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders highlighted localized bubbles immediately in static mode', () => {
    const ctrl = new BubbleStreamController();
    let latest: BubbleRenderSnapshot | undefined;

    ctrl.start({
      bubbles: SAMPLE_BUBBLES,
      language: 'es',
      mode: 'static',
      wordDelayMs: 30,
      typingSfxEnabled: false,
      onUpdate: (snap) => {
        latest = snap;
      }
    });

    expect(latest?.isComplete).toBe(true);
    expect(latest?.activeBubbleId).toBe('b1');
    expect(latest?.lines[0]?.isActive).toBe(true);
    expect(latest?.lines[0]?.emotion).toBe('intense');
    expect(latest?.lines[0]?.visibleText).toBe('¡Hola! Soy Jess.');
  });

  it('streams dynamic bubbles word-by-word with 20-50 ms gaps and pause/resume', () => {
    vi.useFakeTimers();
    const ctrl = new BubbleStreamController();
    const snapshots: BubbleRenderSnapshot[] = [];

    ctrl.start({
      bubbles: SAMPLE_BUBBLES,
      language: 'en',
      mode: 'dynamic',
      wordDelayMs: 25,
      typingSfxEnabled: false,
      onUpdate: (snap) => snapshots.push(snap)
    });

    expect(snapshots.at(-1)?.lines[0]?.visibleText).toBe('');

    vi.advanceTimersByTime(25);
    expect(snapshots.at(-1)?.lines[0]?.visibleText).toBe('Hi!');
    expect(snapshots.at(-1)?.activeBubbleId).toBe('b1');

    vi.advanceTimersByTime(25);
    expect(snapshots.at(-1)?.lines[0]?.visibleText).toBe("Hi! I'm");

    expect(ctrl.togglePause()).toBe(true);
    vi.advanceTimersByTime(100);
    expect(snapshots.at(-1)?.lines[0]?.visibleText).toBe("Hi! I'm");

    expect(ctrl.togglePause()).toBe(false);
    vi.advanceTimersByTime(50);
    expect(snapshots.at(-1)?.lines[0]?.visibleText).toBe("Hi! I'm Jess.");
    expect(snapshots.at(-1)?.isComplete).toBe(true);
  });

  it('streams dynamic bubbles letter-by-letter and detects bubble font/emotion from OCR lines', () => {
    vi.useFakeTimers();
    const ctrl = new BubbleStreamController();
    const snapshots: BubbleRenderSnapshot[] = [];

    ctrl.start({
      bubbles: SAMPLE_BUBBLES,
      language: 'en',
      mode: 'dynamic',
      wordDelayMs: 30,
      typingSfxEnabled: false,
      unit: 'letter',
      onUpdate: (snap) => snapshots.push(snap)
    });

    vi.advanceTimersByTime(30);
    expect(snapshots.at(-1)?.lines[0]?.visibleText).toBe('H');
    vi.advanceTimersByTime(60);
    expect(snapshots.at(-1)?.lines[0]?.visibleText).toBe('Hi!');

    // Test pixel font style estimation + OCR clustering
    const w = 100;
    const h = 100;
    const pixels = new Uint8ClampedArray(w * h * 4).fill(248);
    // Paint dark ink glyph strokes in middle
    for (let y = 20; y < 35; y++) {
      for (let x = 20; x < 60; x++) {
        const idx = (y * w + x) * 4;
        pixels[idx] = 15;
        pixels[idx + 1] = 15;
        pixels[idx + 2] = 15;
      }
    }

    const fontStyle = analyzeBubbleFontStyle({
      pixels,
      imgWidth: w,
      imgHeight: h,
      rect: { x: 0.1, y: 0.1, w: 0.7, h: 0.4 },
      avgWordHeightNorm: 0.016,
      text: "HELLO BRO!"
    });
    expect(fontStyle.fontWeight).toBe('900');
    expect(fontStyle.fontSizePx).toBeGreaterThanOrEqual(12);

    const clustered = clusterOcrLinesIntoBubbles({
      ocr: {
        width: 100,
        height: 100,
        lines: [
          { text: 'HELLO', words: [{ text: 'HELLO', x: 20, y: 20, w: 20, h: 8 }] },
          { text: 'BRO!', words: [{ text: 'BRO!', x: 22, y: 31, w: 18, h: 8 }] }
        ]
      },
      panels: [{ id: 'p0', tierIndex: 0, orderIndex: 0, rect: { x: 0, y: 0, w: 1, h: 1 }, isSplash: true }],
      detectedBubbles: [],
      pixels,
      imgWidth: w,
      imgHeight: h
    });
    expect(clustered).toHaveLength(1);
    expect(clustered[0]?.translations.en).toBe('HELLO\nBRO!');
    expect(clustered[0]?.fontStyle?.lineCount).toBe(2);
    expect(clustered[0]?.fontStyle?.maxLineChars).toBe(5);

    // Test Model-2 style transform parameters for turning samples into target emotions
    const angryStyle = computeEmotionStyleTransform('angry');
    const sadStyle = computeEmotionStyleTransform('sad');
    expect(angryStyle.gain).toBeGreaterThan(1.1);
    expect(angryStyle.gritDrive).toBeGreaterThan(0.2);
    expect(sadStyle.playbackRate).toBeLessThan(1.0);
    expect(sadStyle.lowpassHz).toBeLessThan(4000);
  });

  it('removes noise, extracts terminology and voiced slices in O(S)', () => {
    const sampleRateHz = 16000;
    const samples = new Float32Array(sampleRateHz);
    for (let i = 0; i < samples.length; i++) {
      const t = i / sampleRateHz;
      const voiced = i % 4000 < 2800 ? 0.4 * Math.sin(2 * Math.PI * 160 * t) : 0;
      const noise = 0.006 * Math.sin(2 * Math.PI * 50 * t);
      samples[i] = voiced + noise;
    }

    const noisePass = removeBackgroundNoise({ samples, sampleRateHz });
    expect(noisePass.cleaned.length).toBe(samples.length);
    expect(noisePass.snrGainDb).toBeGreaterThanOrEqual(0);

    const terms = extractAudioTerminology({ samples, sampleRateHz });
    expect(terms.fundamentalPitchHz).toBeGreaterThan(120);
    expect(terms.fundamentalPitchHz).toBeLessThan(210);

    const slices = extractVoicedSlices({ samples: noisePass.cleaned, sampleRateHz });
    expect(slices.length).toBeGreaterThanOrEqual(2);
  });

  it('reuses cached emotion samples across comics without re-prompting or using AI voice', async () => {
    const profiles = [createProfile('sad'), createProfile('happy')];
    const resolved = resolveCachedEmotionProfile({
      emotion: 'sad',
      profiles,
      fallback: createProfile('neutral')
    });
    expect(resolved.matchedByEmotion).toBe(true);
    expect(resolved.profile?.emotion).toBe('sad');

    const comic3: ComicBook = {
      id: 'comic-3',
      title: 'Comic 3',
      author: 'Author',
      format: 'CBZ',
      direction: 'ltr',
      languages: ['en'],
      coverUrl: '',
      summary: 'Test',
      tags: [],
      pageCount: 1,
      isFavorite: false,
      isNew: false,
      lastPanelStep: 0,
      pages: [
        {
          index: 0,
          title: 'Page 1',
          width: 800,
          height: 1120,
          bubbles: [
            { ...SAMPLE_BUBBLES[0]!, emotion: 'sad' },
            { ...SAMPLE_BUBBLES[0]!, id: 'b2', emotion: 'naughty' },
            { ...SAMPLE_BUBBLES[0]!, id: 'b3', emotion: 'angry' }
          ]
        }
      ]
    };

    const coverage = inspectEmotionCoverage({ book: comic3, profiles });
    expect(coverage.cached).toEqual(['sad']);
    expect(coverage.missing).toEqual(['naughty', 'angry']);

    const speakSpy = vi.fn();
    vi.stubGlobal('speechSynthesis', { speak: speakSpy, cancel: vi.fn() });
    const missingPlay = await playDerivedBubbleVoice({
      text: "Hi! I'm Jess.",
      kind: 'word',
      emotion: 'sad',
      speaker: 'Jess',
      profiles: [],
      activeProfile: null
    });
    expect(missingPlay.played).toBe(false);
    expect(missingPlay.source).toBe('missing-sample');
    expect(speakSpy).not.toHaveBeenCalled();

    const executableSource = derivedEngineSource.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(executableSource).not.toContain('speechSynthesis');
    expect(executableSource).not.toContain('SpeechSynthesisUtterance');
    vi.unstubAllGlobals();
  });

  it('isolates Voice Vault profiles per comicId across comics', () => {
    const alphaVoice: CustomVoiceProfile = {
      ...createProfile('angry'),
      id: 'voice-alpha',
      comicId: 'comic-alpha'
    };
    const betaVoice: CustomVoiceProfile = {
      ...createProfile('sad'),
      id: 'voice-beta',
      comicId: 'comic-beta'
    };

    const forAlpha = resolveCachedEmotionProfile({
      emotion: 'angry',
      profiles: [alphaVoice, betaVoice],
      fallback: null,
      comicId: 'comic-alpha'
    });
    expect(forAlpha.matchedByEmotion).toBe(true);
    expect(forAlpha.profile?.id).toBe('voice-alpha');

    const crossLeak = resolveCachedEmotionProfile({
      emotion: 'angry',
      profiles: [alphaVoice],
      fallback: null,
      comicId: 'comic-beta'
    });
    expect(crossLeak.matchedByEmotion).toBe(false);
    expect(crossLeak.profile).toBeNull();
  });
});
