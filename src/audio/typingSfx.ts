import type { BubbleKind } from '../types/domain.ts';

let sharedAudioCtx: AudioContext | undefined;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return null;
  sharedAudioCtx ??= new Ctor();
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume();
  }
  return sharedAudioCtx;
}

/**
 * Synthesizes a subtle, zero-asset typing / bubble-pop tick using Web Audio API.
 * Uses 1 optional parameter for bubble kind differentiation.
 */
export function playBubbleTickSfx(kind: BubbleKind = 'word'): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = kind === 'sfx' ? 'triangle' : kind === 'thought' ? 'sine' : 'square';
  const baseFreq = kind === 'sfx' ? 220 : kind === 'thought' ? 520 : 680;
  osc.frequency.setValueAtTime(baseFreq, now);
  osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.55, now + 0.028);

  gain.gain.setValueAtTime(0.028, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.035);
}
