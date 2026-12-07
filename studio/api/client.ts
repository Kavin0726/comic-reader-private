import type {
  DashboardPayload,
  HardwareSnapshot,
  StudioHealth,
  StudioSettings
} from '../types/studio.ts';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init);
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`API ${resp.status}: ${body || resp.statusText}`);
  }
  return (await resp.json()) as T;
}

export const studioApi = {
  getHealth: () => requestJson<StudioHealth>('/api/studio/health'),
  getHardware: () => requestJson<HardwareSnapshot>('/api/studio/hardware'),
  getDashboard: () => requestJson<DashboardPayload>('/api/studio/dashboard'),
  getSettings: () => requestJson<StudioSettings>('/api/studio/settings'),
  updateSettings: (payload: StudioSettings) =>
    requestJson<StudioSettings>('/api/studio/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),

  discoverDatasets: () =>
    requestJson<{
      candidates: {
        path: string;
        name: string;
        fileCount: number;
        extensions: Record<string, number>;
        sampleFiles: string[];
      }[];
    }>('/api/studio/datasets/discover'),

  listDatasets: (mlSystem?: string) =>
    requestJson<{ datasets: Record<string, unknown>[] }>(
      `/api/studio/datasets${mlSystem ? `?ml_system=${encodeURIComponent(mlSystem)}` : ''}`
    ),

  registerRepoDataset: (payload: {
    name: string;
    ml_system: string;
    directory_path: string;
  }) =>
    requestJson<{ datasetId: string; version: string; itemCount: number }>(
      '/api/studio/datasets/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    ),

  uploadDataset: (formData: FormData) =>
    requestJson<{
      datasetId: string;
      version: string;
      itemCount: number;
      rejected: { filename: string; reason: string }[];
    }>('/api/studio/datasets/upload', { method: 'POST', body: formData }),

  getDatasetDetail: (datasetId: string, version?: string) =>
    requestJson<{
      dataset: Record<string, unknown>;
      activeVersion: Record<string, unknown>;
      versions: Record<string, unknown>[];
      manifest: { items: DatasetItemRecord[] };
    }>(`/api/studio/datasets/${datasetId}${version ? `?version=${encodeURIComponent(version)}` : ''}`),

  renameDataset: (datasetId: string, name: string) =>
    requestJson(`/api/studio/datasets/${datasetId}/rename`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name })
    }),

  saveItemAnnotation: (datasetId: string, itemId: string, annotations: Record<string, unknown>) =>
    requestJson<{ datasetId: string; newVersion: string }>(
      `/api/studio/datasets/${datasetId}/items/${itemId}/annotate`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ annotations })
      }
    ),

  validateDataset: (datasetId: string, version?: string) =>
    requestJson<{
      totalItems: number;
      duplicateCount: number;
      duplicates: string[];
      issueCount: number;
      issues: { item: string; severity: string; message: string }[];
      classDistribution: Record<string, number>;
      imbalanceRatio: number;
    }>(
      `/api/studio/datasets/${datasetId}/validate${version ? `?version=${encodeURIComponent(version)}` : ''}`,
      { method: 'POST' }
    ),

  deduplicateDataset: (datasetId: string) =>
    requestJson<{ datasetId: string; removedDuplicates: number; newVersion: string }>(
      `/api/studio/datasets/${datasetId}/deduplicate`,
      { method: 'POST' }
    ),

  splitDataset: (
    datasetId: string,
    payload: { train_ratio: number; val_ratio: number; test_ratio: number; seed: number }
  ) =>
    requestJson<{ datasetId: string; newVersion: string; splits: Record<string, number> }>(
      `/api/studio/datasets/${datasetId}/split`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    ),

  augmentDataset: (
    datasetId: string,
    payload: { horizontal_flip: boolean; brightness_factor: number }
  ) =>
    requestJson<{ datasetId: string; augmentedAdded: number; newVersion: string }>(
      `/api/studio/datasets/${datasetId}/augment`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    ),

  getModelArchitecture: (mlSystem: string) =>
    requestJson<{
      mlSystem: string;
      totalParams: number;
      trainableParams: number;
      frozenParams: number;
      pipeline: { stage: number; name: string; kind: string; outputs: string }[];
      components: {
        componentName: string;
        className: string;
        inputShape: number[];
        outputShape: number[];
        totalParams: number;
        trainableParams: number;
        frozenParams: number;
        checkpointPath: string;
        checkpointExists: boolean;
        fileSizeBytes: number;
        deviceCompatibility: string[];
        layers: { name: string; type: string; params: number; trainable: number; frozen: number }[];
      }[];
      registeredVersions: Record<string, unknown>[];
    }>(`/api/studio/models/${encodeURIComponent(mlSystem)}`),

  compareCheckpoints: (mlSystem: string, pathA: string, pathB: string) =>
    requestJson<{
      mlSystem: string;
      left: Record<string, unknown>;
      right: Record<string, unknown>;
    }>(
      `/api/studio/models/${encodeURIComponent(mlSystem)}/compare?path_a=${encodeURIComponent(pathA)}&path_b=${encodeURIComponent(pathB)}`
    ),

  startTraining: (payload: Record<string, unknown>) =>
    requestJson<{ runId: string; status: string; logPath: string }>(
      '/api/studio/training/start',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    ),

  listTrainingRuns: (mlSystem?: string) =>
    requestJson<{ runs: Record<string, unknown>[] }>(
      `/api/studio/training/runs${mlSystem ? `?ml_system=${encodeURIComponent(mlSystem)}` : ''}`
    ),

  getTrainingRun: (runId: string) =>
    requestJson<{
      run: Record<string, unknown>;
      logs: string;
      progress: {
        currentEpoch: number;
        totalEpochs: number;
        currentBatch: number;
        totalBatches: number;
      };
    }>(`/api/studio/training/runs/${encodeURIComponent(runId)}`),

  controlRun: (runId: string, action: 'pause' | 'resume' | 'stop' | 'restart') =>
    requestJson<Record<string, unknown>>(
      `/api/studio/training/runs/${encodeURIComponent(runId)}/${action}`,
      { method: 'POST' }
    ),

  saveTrainingPreset: (payload: {
    name: string;
    ml_system: string;
    config: Record<string, unknown>;
  }) =>
    requestJson<{ savedPath: string }>('/api/studio/training/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),

  listTrainingPresets: (mlSystem: string) =>
    requestJson<{
      presets: { name: string; ml_system: string; config: Record<string, unknown> }[];
    }>(`/api/studio/training/presets/${encodeURIComponent(mlSystem)}`),

  runEvaluation: (payload: Record<string, unknown>) =>
    requestJson<{
      evaluationId: string;
      mlSystem: string;
      datasetId: string;
      version: string;
      metrics: Record<string, unknown>;
      samples: Record<string, unknown>[];
    }>('/api/studio/evaluations/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),

  listEvaluations: (mlSystem?: string) =>
    requestJson<{ evaluations: Record<string, unknown>[] }>(
      `/api/studio/evaluations${mlSystem ? `?ml_system=${encodeURIComponent(mlSystem)}` : ''}`
    ),

  listExperiments: (mlSystem?: string) =>
    requestJson<{ experiments: Record<string, unknown>[] }>(
      `/api/studio/experiments${mlSystem ? `?ml_system=${encodeURIComponent(mlSystem)}` : ''}`
    ),

  updateExperimentNotes: (expId: string, tags: string[], notes: string) =>
    requestJson(`/api/studio/experiments/${encodeURIComponent(expId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags, notes })
    }),

  compareExperiments: (expIds: string[]) =>
    requestJson<{ experiments: Record<string, unknown>[] }>('/api/studio/experiments/compare', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(expIds)
    }),

  listWorkspaceTree: (q = '') =>
    requestJson<{
      root: string;
      files: { path: string; name: string; ext: string; sizeBytes: number }[];
    }>(`/api/studio/code/tree${q ? `?q=${encodeURIComponent(q)}` : ''}`),

  readWorkspaceFile: (path: string) =>
    requestJson<{ path: string; content: string }>(
      `/api/studio/code/file?path=${encodeURIComponent(path)}`
    ),

  saveWorkspaceFile: (path: string, content: string) =>
    requestJson<{ path: string; savedBytes: number }>('/api/studio/code/file', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content })
    }),

  createWorkspaceFile: (path: string, content = '') =>
    requestJson<{ path: string; created: boolean }>('/api/studio/code/file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content })
    }),

  renameWorkspaceFile: (oldPath: string, newPath: string) =>
    requestJson<{ oldPath: string; newPath: string }>('/api/studio/code/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ old_path: oldPath, new_path: newPath })
    }),

  runTerminal: (command: string, approved = false) =>
    requestJson<{
      requiresApproval: boolean;
      command: string;
      exitCode: number;
      stdout: string;
      stderr: string;
      durationSec: number;
    }>('/api/studio/code/terminal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command, approved })
    }),

  analyzeWithAgent: (payload: { query: string; ml_system: string; dataset_id?: string }) =>
    requestJson<{
      mode: string;
      provider: string;
      findings: string[];
      recommendations: string[];
      leakageCheck: Record<string, unknown>;
      classImbalance: Record<string, unknown>;
      proposedDiffs: {
        targetPath: string;
        unifiedDiff: string;
        newContent: string;
        expectedImpact: string;
        risks: string;
      }[];
      llmNarrative: string | null;
    }>('/api/studio/agent/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),

  applyAgentDiff: (payload: {
    target_path: string;
    new_content: string;
    summary: string;
    approved: boolean;
  }) =>
    requestJson<{ auditId: string; applied: boolean; path: string }>(
      '/api/studio/agent/apply-diff',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    ),

  rollbackAgentAction: (auditId: string) =>
    requestJson<{ auditId: string; rolledBack: boolean; path: string }>(
      `/api/studio/agent/rollback/${encodeURIComponent(auditId)}`,
      { method: 'POST' }
    ),

  listAgentLogs: () =>
    requestJson<{ logs: Record<string, unknown>[] }>('/api/studio/agent/audit-logs'),

  listRegistry: (mlSystem?: string) =>
    requestJson<{ models: Record<string, unknown>[] }>(
      `/api/studio/registry${mlSystem ? `?ml_system=${encodeURIComponent(mlSystem)}` : ''}`
    ),

  registerModel: (payload: {
    ml_system: string;
    version: string;
    architecture: string;
    checkpoint_path: string;
    dataset_version?: string;
    experiment_id?: string;
  }) =>
    requestJson<{ modelId: string; status: string }>('/api/studio/registry/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),

  promoteModel: (modelId: string, status: string, approved = false) =>
    requestJson<{ modelId: string; status: string }>(
      `/api/studio/registry/${encodeURIComponent(modelId)}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, approved })
      }
    ),

  listVoiceVaults: (comicId?: string) =>
    requestJson<{ profiles: Record<string, unknown>[] }>(
      `/api/studio/voice-vaults${comicId ? `?comic_id=${encodeURIComponent(comicId)}` : ''}`
    ),

  createVoiceProfile: (formData: FormData) =>
    requestJson<Record<string, unknown>>('/api/studio/voice-vaults/profiles', {
      method: 'POST',
      body: formData
    }),

  synthesizeSpeech: (payload: {
    comic_id: string;
    character_name: string;
    text: string;
    emotion: string;
  }) =>
    requestJson<{
      audioUrl: string;
      synthesisBackend: string;
      latencyMs: number;
      warning: string;
    }>('/api/studio/voice-vaults/synthesize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
};

export interface DatasetItemRecord {
  id: string;
  filename: string;
  relativePath: string;
  absPath: string;
  sha256: string;
  sizeBytes: number;
  meta: Record<string, unknown>;
  split: string;
  annotations: Record<string, unknown>;
}

export function connectMonitorWebSocket(
  onMessage: (payload: {
    type: string;
    hardware: HardwareSnapshot;
    activeRuns: readonly Record<string, unknown>[];
  }) => void,
  onStatus?: (connected: boolean) => void
): () => void {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${window.location.host}/ws/monitor`);

  ws.onopen = () => onStatus?.(true);
  ws.onclose = () => onStatus?.(false);
  ws.onerror = () => onStatus?.(false);
  ws.onmessage = (ev) => {
    try {
      const parsed = JSON.parse(String(ev.data)) as {
        type: string;
        hardware: HardwareSnapshot;
        activeRuns: readonly Record<string, unknown>[];
      };
      onMessage(parsed);
    } catch {
      // Ignore malformed frame
    }
  };

  return () => {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  };
}
