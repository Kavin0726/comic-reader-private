export type MlSystemId =
  | 'comic_understanding'
  | 'dialogue_attribution'
  | 'voice_tts';

export type StudioRouteId =
  | 'dashboard'
  | 'datasets'
  | 'models'
  | 'training'
  | 'monitor'
  | 'evaluation'
  | 'experiments'
  | 'code'
  | 'agent'
  | 'registry'
  | 'settings';

export interface HardwareGpuInfo {
  readonly cudaAvailable: boolean;
  readonly deviceCount: number;
  readonly activeDeviceName: string;
  readonly utilizationPct: number | null;
  readonly memoryUsedMb: number;
  readonly memoryTotalMb: number;
  readonly systemAdapters: readonly string[];
  readonly torchBuild: string;
}

export interface HardwareSnapshot {
  readonly os: string;
  readonly cpuCount: number;
  readonly cpuPercent: number;
  readonly ramTotalGb: number;
  readonly ramUsedGb: number;
  readonly ramPercent: number;
  readonly diskTotalGb: number;
  readonly diskUsedGb: number;
  readonly diskPercent: number;
  readonly gpu: HardwareGpuInfo;
}

export interface StudioSettings {
  storage_root: string;
  max_concurrent_jobs: number;
  default_device: string;
  local_llm_endpoint: string;
  local_llm_model: string;
  agent_mode: 'approval' | 'autonomous';
}

export interface SystemOverviewSummary {
  readonly datasetCount: number;
  readonly experimentCount: number;
  readonly latestVersion: string | null;
  readonly deployedVersion: string | null;
  readonly lastActivity: string | null;
  readonly latestEvaluation: Record<string, unknown> | null;
}

export interface DashboardPayload {
  readonly totals: {
    readonly datasets: number;
    readonly experiments: number;
    readonly activeRuns: number;
    readonly registeredModels: number;
    readonly evaluations: number;
  };
  readonly latestVersions: readonly Record<string, unknown>[];
  readonly lastTrainingActivity: Record<string, unknown> | null;
  readonly recentEvaluations: readonly Record<string, unknown>[];
  readonly recentErrors: readonly Record<string, unknown>[];
  readonly hardware: HardwareSnapshot;
  readonly systems: Readonly<Record<MlSystemId, SystemOverviewSummary>>;
}

export interface StudioHealth {
  readonly status: string;
  readonly service: string;
  readonly systems: readonly MlSystemId[];
  readonly readerServerHealthy: boolean;
}

export const ML_SYSTEM_META: Record<
  MlSystemId,
  { readonly title: string; readonly subtitle: string; readonly badge: string }
> = {
  comic_understanding: {
    title: 'Model 1: Comic Understanding',
    subtitle: 'Panels, characters, Re-ID embeddings, speech/thought/narration/SFX',
    badge: 'VISION'
  },
  dialogue_attribution: {
    title: 'Model 2: Dialogue Attribution',
    subtitle: 'OCR, reading order, character speaker binding, dialogue & visual emotion',
    badge: 'OCR+NLP'
  },
  voice_tts: {
    title: 'Model 3: Voice Cloning & Expressive TTS',
    subtitle: 'Comic-isolated Voice Vaults, speaker embeddings & expressive synthesis',
    badge: 'AUDIO+TTS'
  }
};
