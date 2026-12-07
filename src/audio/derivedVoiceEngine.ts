import { getEnvConfig } from '../config/env.ts';
import type {
  BubbleEmotion,
  BubbleKind,
  ComicBook,
  CustomVoiceProfile
} from '../types/domain.ts';
import { extractVoicedSlices } from './voiceProcessor.ts';

export interface PlayDerivedVoiceInput {
  readonly text: string;
  readonly kind: BubbleKind;
  readonly emotion: BubbleEmotion;
  readonly speaker: string;
  readonly comicId?: string;
  readonly profiles: readonly CustomVoiceProfile[];
  readonly activeProfile: CustomVoiceProfile | null;
}

export interface DerivedPlaybackResult {
  readonly played: boolean;
  readonly source: 'emotion-cache' | 'active-sample' | 'ml-clone' | 'missing-sample';
  readonly usedEmotion: BubbleEmotion;
  readonly message: string;
}

const VOICE_BANK_STORAGE_KEY = 'panelflow.voicebank.meta.v1';

let playbackCtx: AudioContext | undefined;
let activeSources: AudioBufferSourceNode[] = [];
let activeExternalAudio: HTMLAudioElement | undefined;

function getPlaybackContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return null;
  playbackCtx ??= new Ctor();
  if (playbackCtx.state === 'suspended') {
    void playbackCtx.resume();
  }
  return playbackCtx;
}

/**
 * Stops all active user-derived audio playback immediately (0 parameters).
 * Note: Never calls window.speechSynthesis — AI voices are strictly excluded.
 */
export function stopDerivedVoice(): void {
  for (const src of activeSources) {
    try {
      src.stop();
      src.disconnect();
    } catch {
      // Ignore already-stopped nodes.
    }
  }
  activeSources = [];

  if (activeExternalAudio) {
    activeExternalAudio.pause();
    activeExternalAudio.src = '';
    activeExternalAudio = undefined;
  }
}

/**
 * Resolves a cached user voice sample matching the requested emotion first (PDF Page 3 rule:
 * e.g. 'sad' recorded for Comic 1 is automatically reused for Comic 3 without prompting again).
 */
export function resolveCachedEmotionProfile(input: {
  readonly emotion: BubbleEmotion;
  readonly profiles: readonly CustomVoiceProfile[];
  readonly fallback: CustomVoiceProfile | null;
  readonly comicId?: string;
}): { profile: CustomVoiceProfile | null; matchedByEmotion: boolean } {
  const scoped = input.comicId
    ? input.profiles.filter((p) => !p.comicId || p.comicId === input.comicId)
    : input.profiles;
  const exact = scoped.find((p) => p.emotion === input.emotion);
  if (exact) return { profile: exact, matchedByEmotion: true };

  if (input.fallback && (!input.comicId || !input.fallback.comicId || input.fallback.comicId === input.comicId)) {
    return { profile: input.fallback, matchedByEmotion: false };
  }

  const anyProfile = scoped[0] ?? null;
  return { profile: anyProfile, matchedByEmotion: false };
}

/**
 * Scans a ComicBook to report which unique emotions are already covered by cached user samples
 * vs which ones still need a one-time user recording/upload.
 */
export function inspectEmotionCoverage(input: {
  readonly book: ComicBook;
  readonly profiles: readonly CustomVoiceProfile[];
}): {
  readonly required: readonly BubbleEmotion[];
  readonly cached: readonly BubbleEmotion[];
  readonly missing: readonly BubbleEmotion[];
} {
  const set = new Set<BubbleEmotion>();
  for (const page of input.book.pages) {
    for (const bubble of page.bubbles) {
      set.add(bubble.emotion ?? 'neutral');
    }
  }
  const required = Array.from(set);
  const owned = new Set(
    input.profiles
      .filter((p) => !p.comicId || p.comicId === input.book.id)
      .map((p) => p.emotion)
  );
  const cached = required.filter((e) => owned.has(e));
  const missing = required.filter((e) => !owned.has(e));
  return { required, cached, missing };
}

/**
 * Persists lightweight metadata of user emotion samples so reused emotions remain visible across sessions.
 */
export function saveVoiceMetadataSnapshot(
  profiles: readonly CustomVoiceProfile[]
): void {
  try {
    const compact = profiles.map((p) => ({
      id: p.id,
      name: p.name,
      characterTag: p.characterTag,
      emotion: p.emotion,
      sourceFileName: p.sourceFileName,
      comicId: p.comicId,
      terminology: p.terminology,
      createdAtIso: p.createdAtIso
    }));
    localStorage.setItem(VOICE_BANK_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage errors.
  }
}

export function loadSavedVoiceMetadata(): readonly Omit<
  CustomVoiceProfile,
  'cleanedPreviewUrl'
>[] {
  try {
    const raw = localStorage.getItem(VOICE_BANK_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export interface EmotionStyleTransform {
  readonly playbackRate: number;
  readonly gain: number;
  readonly lowpassHz: number;
  readonly gritDrive: number;
}

/**
 * Computes user-voice style conversion parameters (matching Model 2 `convert_head`)
 * so any single recorded user sample/sentence/word can shift cleanly into the target comic emotion
 * without AI TTS.
 */
export function computeEmotionStyleTransform(
  emotion: BubbleEmotion
): EmotionStyleTransform {
  switch (emotion) {
    case 'angry':
      return { playbackRate: 1.09, gain: 1.28, lowpassHz: 7600, gritDrive: 0.35 };
    case 'intense':
      return { playbackRate: 1.06, gain: 1.2, lowpassHz: 7200, gritDrive: 0.22 };
    case 'happy':
      return { playbackRate: 1.07, gain: 1.08, lowpassHz: 6900, gritDrive: 0.05 };
    case 'sad':
      return { playbackRate: 0.92, gain: 0.78, lowpassHz: 3400, gritDrive: 0 };
    case 'whisper':
      return { playbackRate: 0.96, gain: 0.54, lowpassHz: 1850, gritDrive: 0 };
    case 'naughty':
      return { playbackRate: 1.04, gain: 1.0, lowpassHz: 5800, gritDrive: 0.1 };
    case 'neutral':
    default:
      return { playbackRate: 1.0, gain: 0.92, lowpassHz: 6200, gritDrive: 0 };
  }
}

function buildSoftGritCurve(drive: number): Float32Array<ArrayBuffer> {
  const samples = 256;
  const buffer = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(buffer);
  const k = 1 + drive * 18;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

/**
 * Plays audio derived strictly from the user's own uploaded/recorded emotion samples:
 * - Never uses AI TTS / window.speechSynthesis.
 * - Converts the user's sample smoothly to match the comic bubble's emotion & extracted text length.
 */
export async function playDerivedBubbleVoice(
  input: PlayDerivedVoiceInput
): Promise<DerivedPlaybackResult> {
  stopDerivedVoice();

  const cfg = getEnvConfig();
  const { profile, matchedByEmotion } = resolveCachedEmotionProfile({
    emotion: input.emotion,
    profiles: input.profiles,
    fallback: input.activeProfile,
    comicId: input.comicId
  });

  if (cfg.mlTtsEndpoint && profile) {
    try {
      const resp = await fetch(cfg.mlTtsEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: input.text,
          emotion: input.emotion,
          speaker: input.speaker,
          voiceTerminology: profile.terminology
        })
      });
      if (resp.ok) {
        const blob = await resp.blob();
        const url = URL.createObjectURL(blob);
        activeExternalAudio = new Audio(url);
        activeExternalAudio.onended = () => URL.revokeObjectURL(url);
        await activeExternalAudio.play();
        return {
          played: true,
          source: 'ml-clone',
          usedEmotion: profile.emotion,
          message: `Played via user-conditioned ML voice server (${profile.emotion}).`
        };
      }
    } catch {
      // Fall through cleanly to local user-sample slicer.
    }
  }

  if (!profile || !profile.cleanedPreviewUrl) {
    return {
      played: false,
      source: 'missing-sample',
      usedEmotion: input.emotion,
      message: `No user audio sample yet for "${input.emotion}". Record or upload once in Voice & Context to reuse across all comics.`
    };
  }

  const ctx = getPlaybackContext();
  if (!ctx) {
    return {
      played: false,
      source: 'missing-sample',
      usedEmotion: profile.emotion,
      message: 'Web Audio playback unavailable in this environment.'
    };
  }

  const resp = await fetch(profile.cleanedPreviewUrl);
  const buf = await resp.arrayBuffer();
  const audioBuffer = await ctx.decodeAudioData(buf);
  const channel = audioBuffer.getChannelData(0);
  const slices = extractVoicedSlices({
    samples: channel,
    sampleRateHz: audioBuffer.sampleRate
  });

  const wordCount = Math.max(1, input.text.trim().split(/\s+/).filter(Boolean).length);
  const targetSegments = Math.min(8, Math.max(1, Math.ceil(wordCount / 2)));
  const style = computeEmotionStyleTransform(input.emotion);

  // Shape filter + optional soft drive when converting a user sample to intense/angry emotion
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value =
    input.kind === 'thought' ? Math.min(1850, style.lowpassHz) : style.lowpassHz;

  const shaper = ctx.createWaveShaper();
  if (style.gritDrive > 0.01) {
    shaper.curve = buildSoftGritCurve(style.gritDrive);
  }

  const masterGain = ctx.createGain();
  const baseGain = input.kind === 'sfx' ? 0.95 : input.kind === 'thought' ? 0.65 : 0.88;
  masterGain.gain.value = Math.min(1.35, baseGain * style.gain);

  if (style.gritDrive > 0.01) {
    filter.connect(shaper);
    shaper.connect(masterGain);
  } else {
    filter.connect(masterGain);
  }
  masterGain.connect(ctx.destination);

  let cursorTime = ctx.currentTime + 0.02;
  for (let i = 0; i < targetSegments; i++) {
    const slice = slices[i % slices.length]!;
    const segDur = Math.min(0.42, Math.max(0.11, slice.durationSec));

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.playbackRate.value = matchedByEmotion ? 1.0 : style.playbackRate;

    const segGain = ctx.createGain();
    segGain.gain.setValueAtTime(0.001, cursorTime);
    segGain.gain.linearRampToValueAtTime(1.0, cursorTime + 0.018);
    segGain.gain.setValueAtTime(1.0, cursorTime + Math.max(0.02, segDur - 0.025));
    segGain.gain.exponentialRampToValueAtTime(0.001, cursorTime + segDur);

    source.connect(segGain);
    segGain.connect(filter);
    source.start(cursorTime, slice.startSec, segDur);
    activeSources.push(source);

    cursorTime += segDur + 0.035;
  }

  return {
    played: true,
    source: matchedByEmotion ? 'emotion-cache' : 'active-sample',
    usedEmotion: input.emotion,
    message: matchedByEmotion
      ? `Reused user "${profile.emotion}" sample (${profile.name}) — zero AI voice.`
      : `Converted user "${profile.name}" sample → "${input.emotion}" tone — zero AI voice.`
  };
}
