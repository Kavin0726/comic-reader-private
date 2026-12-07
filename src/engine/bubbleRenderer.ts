import { playBubbleTickSfx } from '../audio/typingSfx.ts';
import type {
  BubbleEmotion,
  BubbleItem,
  BubbleLoadingMode,
  DetectedFontStyle,
  NormalizedRect
} from '../types/domain.ts';

export type BubbleStreamUnit = 'word' | 'letter';

export interface BubbleStreamOptions {
  readonly bubbles: readonly BubbleItem[];
  readonly language: string;
  readonly mode: BubbleLoadingMode;
  readonly wordDelayMs: number;
  readonly typingSfxEnabled: boolean;
  readonly unit?: BubbleStreamUnit;
  readonly onUpdate: (snapshot: BubbleRenderSnapshot) => void;
}

export interface RenderedBubbleLine {
  readonly id: string;
  readonly kind: BubbleItem['kind'];
  readonly emotion: BubbleEmotion;
  readonly speaker: string;
  readonly rect: NormalizedRect;
  readonly fontStyle?: DetectedFontStyle;
  readonly visibleText: string;
  readonly fullText: string;
  readonly isActive: boolean;
  readonly isComplete: boolean;
}

export interface BubbleRenderSnapshot {
  readonly lines: readonly RenderedBubbleLine[];
  readonly activeBubbleId: string | null;
  readonly isPaused: boolean;
  readonly isComplete: boolean;
}

function clampWordDelay(delayMs: number): number {
  return Math.max(20, Math.min(50, Math.round(delayMs)));
}

function resolveTranslation(input: {
  readonly bubble: BubbleItem;
  readonly language: string;
}): string {
  const { bubble, language } = input;
  return (
    bubble.translations[language] ??
    bubble.translations['en'] ??
    Object.values(bubble.translations)[0] ??
    ''
  );
}

/**
 * Stateful, deterministic controller for Static vs Dynamic (20-50 ms per word) bubble loading.
 * Tracks the currently active bubble so both on-page highlighted overlays and the dialogue dock
 * stay synchronized word-for-word.
 */
export class BubbleStreamController {
  private timerId: ReturnType<typeof setTimeout> | undefined;
  private paused = false;
  private bubbleCursor = 0;
  private wordCursor = 0;
  private lines: RenderedBubbleLine[] = [];
  private tokenized: string[][] = [];
  private currentOptions: BubbleStreamOptions | undefined;

  public start(options: BubbleStreamOptions): void {
    this.stop();
    this.paused = false;
    this.bubbleCursor = 0;
    this.wordCursor = 0;
    this.currentOptions = options;

    const fullTexts = options.bubbles.map((bubble) =>
      resolveTranslation({ bubble, language: options.language })
    );
    const unit: BubbleStreamUnit = options.unit ?? 'word';
    this.tokenized = fullTexts.map((t) => {
      const trimmed = t.trim();
      if (!trimmed) return [];
      return unit === 'letter' ? Array.from(trimmed) : trimmed.split(/\s+/);
    });

    if (options.mode === 'static' || options.bubbles.length === 0) {
      this.lines = options.bubbles.map((bubble, i) => ({
        id: bubble.id,
        kind: bubble.kind,
        emotion: bubble.emotion ?? 'neutral',
        speaker: bubble.speaker,
        rect: bubble.rect,
        fontStyle: bubble.fontStyle,
        visibleText: fullTexts[i] ?? '',
        fullText: fullTexts[i] ?? '',
        isActive: i === 0,
        isComplete: true
      }));
      this.emit();
      return;
    }

    this.lines = options.bubbles.map((bubble, i) => ({
      id: bubble.id,
      kind: bubble.kind,
      emotion: bubble.emotion ?? 'neutral',
      speaker: bubble.speaker,
      rect: bubble.rect,
      fontStyle: bubble.fontStyle,
      visibleText: '',
      fullText: fullTexts[i] ?? '',
      isActive: i === 0,
      isComplete: (this.tokenized[i]?.length ?? 0) === 0
    }));
    this.emit();
    this.scheduleNextTick();
  }

  public togglePause(): boolean {
    if (!this.currentOptions || this.isAllComplete()) {
      return this.paused;
    }
    this.paused = !this.paused;
    if (this.paused) {
      this.clearTimer();
    } else {
      this.scheduleNextTick();
    }
    this.emit();
    return this.paused;
  }

  public revealAll(): void {
    this.clearTimer();
    this.paused = false;
    this.lines = this.lines.map((line, i) => ({
      ...line,
      visibleText: line.fullText,
      isActive: i === this.lines.length - 1,
      isComplete: true
    }));
    this.bubbleCursor = this.lines.length;
    this.emit();
  }

  public stop(): void {
    this.clearTimer();
    this.paused = false;
  }

  private clearTimer(): void {
    if (this.timerId !== undefined) {
      globalThis.clearTimeout(this.timerId);
      this.timerId = undefined;
    }
  }

  private isAllComplete(): boolean {
    return this.lines.every((line) => line.isComplete);
  }

  private scheduleNextTick(): void {
    const opts = this.currentOptions;
    if (!opts || this.paused || this.isAllComplete()) return;

    const delay = clampWordDelay(opts.wordDelayMs);
    this.timerId = globalThis.setTimeout(() => {
      this.stepWord();
    }, delay);
  }

  private stepWord(): void {
    const opts = this.currentOptions;
    if (!opts || this.paused) return;

    while (
      this.bubbleCursor < this.tokenized.length &&
      this.wordCursor >= (this.tokenized[this.bubbleCursor]?.length ?? 0)
    ) {
      this.markBubbleComplete(this.bubbleCursor);
      this.bubbleCursor++;
      this.wordCursor = 0;
    }

    if (this.bubbleCursor >= this.tokenized.length) {
      this.emit();
      return;
    }

    const words = this.tokenized[this.bubbleCursor] ?? [];
    this.wordCursor++;
    const activeIdx = this.bubbleCursor;
    const currentLine = this.lines[activeIdx];

    if (currentLine) {
      const done = this.wordCursor >= words.length;
      const unit: BubbleStreamUnit = opts.unit ?? 'word';
      const joined =
        unit === 'letter'
          ? words.slice(0, this.wordCursor).join('')
          : words.slice(0, this.wordCursor).join(' ');
      this.lines = this.lines.map((line, i) => {
        if (i !== activeIdx) return { ...line, isActive: false };
        return {
          ...line,
          visibleText: joined,
          isActive: true,
          isComplete: done
        };
      });

      if (opts.typingSfxEnabled) {
        playBubbleTickSfx(currentLine.kind);
      }
      if (done) {
        this.bubbleCursor++;
        this.wordCursor = 0;
      }
    }

    this.emit();
    this.scheduleNextTick();
  }

  private markBubbleComplete(index: number): void {
    const line = this.lines[index];
    if (!line || line.isComplete) return;
    this.lines[index] = {
      ...line,
      visibleText: line.fullText,
      isComplete: true
    };
  }

  private emit(): void {
    const active =
      this.lines.find((l) => l.isActive) ?? this.lines[this.lines.length - 1] ?? null;
    this.currentOptions?.onUpdate({
      lines: [...this.lines],
      activeBubbleId: active?.id ?? null,
      isPaused: this.paused,
      isComplete: this.isAllComplete()
    });
  }
}
