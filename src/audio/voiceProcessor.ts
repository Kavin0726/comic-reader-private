import { getEnvConfig } from '../config/env.ts';
import type {
  BubbleEmotion,
  CustomVoiceProfile,
  VoiceTerminologyData
} from '../types/domain.ts';

export interface AnalyzeSamplesInput {
  readonly samples: Float32Array;
  readonly sampleRateHz: number;
}

export interface BuildVoiceProfileInput {
  readonly file: File;
  readonly characterTag: string;
  readonly emotion: BubbleEmotion;
  readonly voiceName?: string;
  readonly comicId?: string;
}

export interface VoicedSlice {
  readonly startSec: number;
  readonly durationSec: number;
}

/**
 * Single-pass O(S) background noise removal:
 * 1) 80 Hz DC/rumble high-pass filter
 * 2) Adaptive noise floor estimation + soft noise gate
 */
export function removeBackgroundNoise(input: AnalyzeSamplesInput): {
  readonly cleaned: Float32Array;
  readonly noiseFloorDb: number;
  readonly snrGainDb: number;
} {
  const { samples, sampleRateHz } = input;
  const len = samples.length;
  if (len === 0) {
    return { cleaned: new Float32Array(0), noiseFloorDb: -60, snrGainDb: 0 };
  }

  const rc = 1 / (2 * Math.PI * 80);
  const dt = 1 / Math.max(8000, sampleRateHz);
  const alpha = rc / (rc + dt);

  const hp = new Float32Array(len);
  let prevX = samples[0] ?? 0;
  let prevY = 0;

  let quietSumSq = 0;
  let quietCount = 0;
  let totalSumSq = 0;

  for (let i = 0; i < len; i++) {
    const x = samples[i] ?? 0;
    const y = alpha * (prevY + x - prevX);
    prevX = x;
    prevY = y;
    hp[i] = y;

    const sq = y * y;
    totalSumSq += sq;
    if (Math.abs(y) < 0.03) {
      quietSumSq += sq;
      quietCount++;
    }
  }

  const noiseRms = quietCount > 0 ? Math.sqrt(quietSumSq / quietCount) : 0.002;
  const signalRms = Math.sqrt(totalSumSq / len);
  const gateThreshold = Math.min(0.08, Math.max(0.004, noiseRms * 1.8));

  const cleaned = new Float32Array(len);
  let postNoiseSq = 0;
  for (let i = 0; i < len; i++) {
    const v = hp[i] ?? 0;
    const mag = Math.abs(v);
    const out = mag < gateThreshold ? v * 0.12 : v;
    cleaned[i] = out;
    if (mag < gateThreshold) {
      postNoiseSq += out * out;
    }
  }

  const noiseFloorDb = Number(
    (20 * Math.log10(Math.max(1e-5, noiseRms))).toFixed(1)
  );
  const postNoiseRms =
    quietCount > 0 ? Math.sqrt(postNoiseSq / quietCount) : noiseRms * 0.12;
  const rawSnr = 20 * Math.log10(Math.max(1e-5, signalRms) / Math.max(1e-5, noiseRms));
  const cleanSnr =
    20 * Math.log10(Math.max(1e-5, signalRms) / Math.max(1e-5, postNoiseRms));
  const snrGainDb = Number(Math.max(0, cleanSnr - rawSnr).toFixed(1));

  return { cleaned, noiseFloorDb, snrGainDb };
}

/**
 * Slices a cleaned user audio buffer into voiced syllable/phrase regions in O(S)
 * so dialogue playback derives strictly from the user's real recorded audio.
 */
export function extractVoicedSlices(input: AnalyzeSamplesInput): VoicedSlice[] {
  const { samples, sampleRateHz } = input;
  const frameSize = Math.max(128, Math.floor(sampleRateHz * 0.02));
  const slices: VoicedSlice[] = [];
  let inVoice = false;
  let segStart = 0;

  for (let i = 0; i < samples.length; i += frameSize) {
    let sumSq = 0;
    const end = Math.min(samples.length, i + frameSize);
    for (let j = i; j < end; j++) {
      const s = samples[j] ?? 0;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - i));
    if (!inVoice && rms >= 0.022) {
      inVoice = true;
      segStart = i / sampleRateHz;
    } else if (inVoice && (rms < 0.014 || end === samples.length)) {
      const segEnd = end / sampleRateHz;
      if (segEnd - segStart >= 0.08) {
        slices.push({
          startSec: Number(segStart.toFixed(3)),
          durationSec: Number((segEnd - segStart).toFixed(3))
        });
      }
      inVoice = false;
    }
  }

  if (slices.length === 0 && samples.length > 0) {
    slices.push({
      startSec: 0,
      durationSec: Number((samples.length / Math.max(1, sampleRateHz)).toFixed(3))
    });
  }

  return slices;
}

/**
 * Extracts acoustic terminology features (pitch, spectral brightness, cadence, timbre tags)
 * in O(S) time from the user's sample.
 */
export function extractAudioTerminology(
  input: AnalyzeSamplesInput
): VoiceTerminologyData {
  const { samples, sampleRateHz } = input;
  const durationSec = Number((samples.length / Math.max(1, sampleRateHz)).toFixed(2));
  const { cleaned, noiseFloorDb, snrGainDb } = removeBackgroundNoise(input);

  const windowLen = Math.min(cleaned.length, sampleRateHz * 2);
  let zeroCrossings = 0;
  let activeBursts = 0;
  let inSyllable = false;

  for (let i = 1; i < windowLen; i++) {
    const prev = cleaned[i - 1] ?? 0;
    const curr = cleaned[i] ?? 0;
    if ((prev >= 0 && curr < 0) || (prev < 0 && curr >= 0)) {
      zeroCrossings++;
    }
    const mag = Math.abs(curr);
    if (!inSyllable && mag > 0.055) {
      inSyllable = true;
      activeBursts++;
    } else if (inSyllable && mag < 0.018) {
      inSyllable = false;
    }
  }

  const windowSec = Math.max(0.1, windowLen / Math.max(1, sampleRateHz));
  const zcrHz = zeroCrossings / (2 * windowSec);
  const spectralCentroidHz = Math.round(Math.max(350, Math.min(4800, zcrHz * 1.45)));

  const sliceSize = Math.min(2048, cleaned.length);
  const minLag = Math.max(20, Math.floor(sampleRateHz / 340));
  const maxLag = Math.min(sliceSize - 1, Math.floor(sampleRateHz / 75));
  let bestLag = Math.floor(sampleRateHz / 150);
  let bestCorr = -Infinity;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    for (let i = 0; i < sliceSize - lag; i++) {
      corr += (cleaned[i] ?? 0) * (cleaned[i + lag] ?? 0);
    }
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }

  const fundamentalPitchHz = Math.round(sampleRateHz / Math.max(1, bestLag));
  const syllablesPerSec = activeBursts / windowSec;
  const estimatedCadenceWpm = Math.round(
    Math.max(95, Math.min(210, (syllablesPerSec / 2.2) * 60))
  );

  const timbreTags: string[] = [];
  if (fundamentalPitchHz < 135) timbreTags.push('baritone');
  else if (fundamentalPitchHz < 200) timbreTags.push('alto-mid');
  else timbreTags.push('soprano-high');

  if (spectralCentroidHz > 2100) timbreTags.push('bright');
  else if (spectralCentroidHz > 1100) timbreTags.push('balanced');
  else timbreTags.push('warm');

  if (estimatedCadenceWpm >= 160) timbreTags.push('energetic');
  else timbreTags.push('measured');

  return {
    sampleDurationSec: durationSec,
    sampleRateHz,
    noiseFloorDb,
    snrGainDb,
    fundamentalPitchHz,
    spectralCentroidHz,
    estimatedCadenceWpm,
    timbreTags
  };
}

export function encodeWavBlob(input: AnalyzeSamplesInput): Blob {
  const { samples, sampleRateHz } = input;
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRateHz, true);
  view.setUint32(28, sampleRateHz * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

const ALL_EMOTION_ORDER: readonly BubbleEmotion[] = [
  'happy',
  'sad',
  'angry',
  'intense',
  'naughty',
  'whisper',
  'neutral'
];

function classifySliceEmotion(input: {
  readonly sliceSamples: Float32Array;
  readonly sampleRateHz: number;
}): BubbleEmotion {
  const { sliceSamples, sampleRateHz } = input;
  const len = sliceSamples.length;
  if (len === 0) return 'neutral';

  let sumSq = 0;
  let peak = 0;
  let zeroCross = 0;
  for (let i = 0; i < len; i++) {
    const v = sliceSamples[i] ?? 0;
    const abs = Math.abs(v);
    sumSq += v * v;
    if (abs > peak) peak = abs;
    if (i > 0 && ((sliceSamples[i - 1]! >= 0 && v < 0) || (sliceSamples[i - 1]! < 0 && v >= 0))) {
      zeroCross++;
    }
  }
  const rms = Math.sqrt(sumSq / len);
  const zcrHz = zeroCross / (2 * Math.max(0.05, len / Math.max(1, sampleRateHz)));
  const durSec = len / Math.max(1, sampleRateHz);

  if (rms < 0.055 && zcrHz > 1100) return 'whisper';
  if (rms >= 0.16 && peak >= 0.45 && zcrHz >= 700) return 'angry';
  if (rms >= 0.13) return 'intense';
  if (durSec >= 0.55 && rms < 0.1) return 'sad';
  if (zcrHz >= 600 && rms >= 0.08) return 'happy';
  return 'neutral';
}

/**
 * Processes a SINGLE user recording (word, sentence, or multi-emotion embedded paragraph)
 * and extracts per-emotion sub-samples so multiple comic emotions are populated from one take.
 */
export async function processParagraphMultiEmotionFile(input: {
  readonly file: File;
  readonly characterTag: string;
  readonly comicId?: string;
  readonly requiredEmotions?: readonly BubbleEmotion[];
}): Promise<CustomVoiceProfile[]> {
  const arrayBuffer = await input.file.arrayBuffer();
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  const ctx = new Ctor();

  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const channelData = decoded.getChannelData(0);
    const { cleaned } = removeBackgroundNoise({
      samples: channelData,
      sampleRateHz: decoded.sampleRate
    });
    const baseTerminology = extractAudioTerminology({
      samples: channelData,
      sampleRateHz: decoded.sampleRate
    });
    const slices = extractVoicedSlices({
      samples: cleaned,
      sampleRateHz: decoded.sampleRate
    });

    const targetList =
      input.requiredEmotions && input.requiredEmotions.length > 0
        ? input.requiredEmotions
        : ALL_EMOTION_ORDER;

    // Group adjacent slices into balanced emotion buckets across the paragraph timeline
    const bucketSamples = new Map<BubbleEmotion, Float32Array>();
    const assignedCount = new Set<BubbleEmotion>();

    for (let i = 0; i < slices.length; i++) {
      const sl = slices[i]!;
      const sIdx = Math.floor(sl.startSec * decoded.sampleRate);
      const eIdx = Math.min(cleaned.length, Math.ceil((sl.startSec + sl.durationSec) * decoded.sampleRate));
      const chunk = cleaned.subarray(sIdx, eIdx);
      let emo = classifySliceEmotion({ sliceSamples: chunk, sampleRateHz: decoded.sampleRate });

      // If this emotion bucket already has audio and another target emotion needs one, distribute
      if (bucketSamples.has(emo) && assignedCount.size < targetList.length) {
        const nextNeeded = targetList.find((e) => !assignedCount.has(e));
        if (nextNeeded) emo = nextNeeded;
      }

      const prev = bucketSamples.get(emo);
      if (!prev) {
        bucketSamples.set(emo, new Float32Array(chunk));
      } else {
        const merged = new Float32Array(prev.length + chunk.length);
        merged.set(prev, 0);
        merged.set(chunk, prev.length);
        bucketSamples.set(emo, merged);
      }
      assignedCount.add(emo);
    }

    // Fallback: if audio was a single short word/sentence, seed it cleanly so convert-voice can shift it
    if (bucketSamples.size === 0) {
      bucketSamples.set('neutral', cleaned);
    }

    const baseName = input.file.name.replace(/\.[^.]+$/, '');
    const out: CustomVoiceProfile[] = [];
    for (const [emo, emoAudio] of bucketSamples.entries()) {
      const wav = encodeWavBlob({ samples: emoAudio, sampleRateHz: decoded.sampleRate });
      const url = URL.createObjectURL(wav);
      const emoTerms = extractAudioTerminology({
        samples: emoAudio,
        sampleRateHz: decoded.sampleRate
      });
      out.push({
        id: `voice-${emo}-${Date.now()}-${out.length}`,
        name: `${baseName} [para:${emo}]`,
        characterTag: input.characterTag.trim() || 'Protagonist',
        emotion: emo,
        sourceFileName: input.file.name,
        ...(input.comicId ? { comicId: input.comicId } : {}),
        cleanedPreviewUrl: url,
        terminology: emoAudio.length >= decoded.sampleRate * 0.25 ? emoTerms : baseTerminology,
        createdAtIso: new Date().toISOString()
      });
    }

    return out;
  } finally {
    await ctx.close();
  }
}

/**
 * Loads any browser-supported audio file, removes background noise, extracts terminology data,
 * and produces a clean WAV preview derived exclusively from the user's audio.
 */
export async function processVoiceSampleFile(
  input: BuildVoiceProfileInput
): Promise<CustomVoiceProfile> {
  const arrayBuffer = await input.file.arrayBuffer();
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  const ctx = new Ctor();

  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const channelData = decoded.getChannelData(0);
    const { cleaned } = removeBackgroundNoise({
      samples: channelData,
      sampleRateHz: decoded.sampleRate
    });
    const terminology = extractAudioTerminology({
      samples: channelData,
      sampleRateHz: decoded.sampleRate
    });

    const cleanedBlob = encodeWavBlob({
      samples: cleaned,
      sampleRateHz: decoded.sampleRate
    });
    const cleanedPreviewUrl = URL.createObjectURL(cleanedBlob);

    const cfg = getEnvConfig();
    if (cfg.mlVoiceAnalyzeEndpoint) {
      void fetch(cfg.mlVoiceAnalyzeEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          characterTag: input.characterTag,
          emotion: input.emotion,
          terminology
        })
      }).catch(() => undefined);
    }

    const baseName = input.file.name.replace(/\.[^.]+$/, '');
    return {
      id: `voice-${input.emotion}-${Date.now()}`,
      name: input.voiceName?.trim() || baseName,
      characterTag: input.characterTag.trim() || 'Protagonist',
      emotion: input.emotion,
      sourceFileName: input.file.name,
      ...(input.comicId ? { comicId: input.comicId } : {}),
      cleanedPreviewUrl,
      terminology,
      createdAtIso: new Date().toISOString()
    };
  } finally {
    await ctx.close();
  }
}
