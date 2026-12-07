import { Bookmark, Play, Sliders } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { studioApi } from '../api/client.ts';
import { ML_SYSTEM_META, type HardwareSnapshot, type MlSystemId } from '../types/studio.ts';

interface TrainingStudioPageProps {
  readonly activeSystem: MlSystemId;
  readonly hardware: HardwareSnapshot | null;
  readonly onRunStarted: (runId: string) => void;
}

export function TrainingStudioPage({
  activeSystem,
  hardware,
  onRunStarted
}: TrainingStudioPageProps) {
  const [datasets, setDatasets] = useState<Record<string, unknown>[]>([]);
  const [presets, setPresets] = useState<
    { name: string; config: Record<string, unknown> }[]
  >([]);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [datasetId, setDatasetId] = useState('');
  const [runName, setRunName] = useState('');
  const [architecture, setArchitecture] = useState('depthwise_fpn');
  const [device, setDevice] = useState('cpu');
  const [epochs, setEpochs] = useState(5);
  const [batchSize, setBatchSize] = useState(4);
  const [lr, setLr] = useState(0.003);
  const [inputResolution, setInputResolution] = useState(256);
  const [optimizer, setOptimizer] = useState('AdamW');
  const [weightDecay, setWeightDecay] = useState(0.0001);
  const [scheduler, setScheduler] = useState('cosine');
  const [confThreshold, setConfThreshold] = useState(0.45);
  const [iouThreshold, setIouThreshold] = useState(0.5);
  const [ckptFreq, setCkptFreq] = useState(2);
  const [earlyStop, setEarlyStop] = useState(5);
  const [seed, setSeed] = useState(42);
  const [startingCkpt, setStartingCkpt] = useState('');
  const [presetName, setPresetName] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    void studioApi.listDatasets(activeSystem).then((res) => {
      setDatasets(res.datasets);
      setDatasetId(String(res.datasets[0]?.id ?? ''));
    });
    void studioApi.listTrainingPresets(activeSystem).then((res) => setPresets(res.presets));

    setArchitecture(
      activeSystem === 'comic_understanding'
        ? 'DepthwiseSeparableFPNDetector'
        : activeSystem === 'dialogue_attribution'
          ? 'CharacterDialogueMatcher+EmotionAdapter'
          : 'ParagraphEmotionAdapter+SpeakerEncoder'
    );
  }, [activeSystem]);

  const memoryRiskWarning =
    inputResolution >= 512 && batchSize >= 8 && (!hardware?.gpu.cudaAvailable || device === 'cpu');

  const buildPayload = () => ({
    ml_system: activeSystem,
    name: runName,
    dataset_id: datasetId,
    architecture,
    starting_checkpoint: startingCkpt,
    device,
    input_resolution: inputResolution,
    batch_size: batchSize,
    learning_rate: lr,
    optimizer,
    weight_decay: weightDecay,
    epochs,
    scheduler,
    conf_threshold: confThreshold,
    iou_threshold: iouThreshold,
    checkpoint_frequency: ckptFreq,
    early_stopping_patience: earlyStop,
    seed
  });

  const handleStart = async (e: FormEvent) => {
    e.preventDefault();
    if (!datasetId) {
      setStatus('Select or upload an annotated dataset in Dataset Manager first.');
      return;
    }
    setStatus('Launching training job...');
    try {
      const res = await studioApi.startTraining(buildPayload());
      setStatus(`Started ${res.runId}`);
      onRunStarted(res.runId);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Failed to start run');
    }
  };

  const applyPreset = (cfg: Record<string, unknown>) => {
    if (typeof cfg.epochs === 'number') setEpochs(cfg.epochs);
    if (typeof cfg.batch_size === 'number') setBatchSize(cfg.batch_size);
    if (typeof cfg.learning_rate === 'number') setLr(cfg.learning_rate);
    if (typeof cfg.input_resolution === 'number') setInputResolution(cfg.input_resolution);
    if (typeof cfg.optimizer === 'string') setOptimizer(cfg.optimizer);
    if (typeof cfg.seed === 'number') setSeed(cfg.seed);
  };

  return (
    <form onSubmit={(e) => void handleStart(e)} className="flex flex-col gap-4">
      <div className="panel-surface flex flex-wrap items-center justify-between gap-3 rounded p-4">
        <div>
          <h2 className="text-sm font-bold">{ML_SYSTEM_META[activeSystem].title} — Training Studio</h2>
          <p className="text-xs text-[var(--text-muted)]">
            Configure model-specific training on versioned local datasets and launch monitored runs.
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs">
          {presets.length > 0 ? (
            <select
              defaultValue=""
              onChange={(e) => {
                const found = presets.find((p) => p.name === e.target.value);
                if (found) applyPreset(found.config);
              }}
              className="elevated-surface rounded px-2.5 py-1.5"
            >
              <option value="" disabled>
                Load Config Preset...
              </option>
              {presets.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
          ) : null}

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="elevated-surface flex items-center gap-1.5 rounded px-3 py-1.5"
          >
            <Sliders className="h-3.5 w-3.5" />
            <span>{showAdvanced ? 'Hide Advanced' : 'Advanced Params'}</span>
          </button>
          <button
            type="submit"
            className="flex items-center gap-1.5 rounded bg-[var(--accent-primary)] px-4 py-1.5 font-semibold text-black"
          >
            <Play className="h-3.5 w-3.5" />
            <span>Start Training Run</span>
          </button>
        </div>
      </div>

      {memoryRiskWarning ? (
        <div className="rounded border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs text-amber-300">
          Warning: High resolution ({inputResolution}px) + batch size {batchSize} on CPU may exceed
          memory or run slowly. Consider lowering batch size.
        </div>
      ) : null}

      {status ? (
        <div className="elevated-surface mono rounded px-3 py-2 text-xs text-sky-300">{status}</div>
      ) : null}

      <div className="panel-surface grid gap-4 rounded p-4 text-xs md:grid-cols-3">
        <label className="flex flex-col gap-1">
          <span className="font-medium">Dataset</span>
          <select
            value={datasetId}
            onChange={(e) => setDatasetId(e.target.value)}
            className="elevated-surface rounded px-2.5 py-1.5"
          >
            <option value="">-- Select dataset --</option>
            {datasets.map((d) => (
              <option key={String(d.id)} value={String(d.id)}>
                {String(d.name)} ({String(d.item_count)} items)
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="font-medium">Experiment Name</span>
          <input
            type="text"
            placeholder="e.g. baseline_fpn_v1"
            value={runName}
            onChange={(e) => setRunName(e.target.value)}
            className="elevated-surface rounded px-2.5 py-1.5"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="font-medium">Device</span>
          <select
            value={device}
            onChange={(e) => setDevice(e.target.value)}
            className="elevated-surface rounded px-2.5 py-1.5"
          >
            <option value="cpu">CPU ({hardware?.cpuCount ?? 1} threads)</option>
            <option value="cuda" disabled={!hardware?.gpu.cudaAvailable}>
              CUDA GPU ({hardware?.gpu.cudaAvailable ? hardware.gpu.activeDeviceName : 'Unavailable'})
            </option>
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="font-medium">Epochs</span>
          <input
            type="number"
            min={1}
            max={200}
            value={epochs}
            onChange={(e) => setEpochs(Number(e.target.value) || 1)}
            className="elevated-surface rounded px-2.5 py-1.5"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="font-medium">Learning Rate</span>
          <input
            type="number"
            step="0.0001"
            value={lr}
            onChange={(e) => setLr(Number(e.target.value) || 0.001)}
            className="elevated-surface rounded px-2.5 py-1.5"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="font-medium">Random Seed</span>
          <input
            type="number"
            value={seed}
            onChange={(e) => setSeed(Number(e.target.value) || 42)}
            className="elevated-surface rounded px-2.5 py-1.5"
          />
        </label>
      </div>

      {showAdvanced ? (
        <div className="panel-surface grid gap-3 rounded p-4 text-xs md:grid-cols-4">
          <label className="flex flex-col gap-1">
            <span>Architecture</span>
            <input
              type="text"
              value={architecture}
              onChange={(e) => setArchitecture(e.target.value)}
              className="elevated-surface rounded px-2 py-1"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span>Input Resolution</span>
            <input
              type="number"
              step={32}
              value={inputResolution}
              onChange={(e) => setInputResolution(Number(e.target.value) || 256)}
              className="elevated-surface rounded px-2 py-1"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span>Batch Size</span>
            <input
              type="number"
              min={1}
              value={batchSize}
              onChange={(e) => setBatchSize(Number(e.target.value) || 1)}
              className="elevated-surface rounded px-2 py-1"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span>Optimizer</span>
            <select
              value={optimizer}
              onChange={(e) => setOptimizer(e.target.value)}
              className="elevated-surface rounded px-2 py-1"
            >
              <option value="AdamW">AdamW</option>
              <option value="SGD">SGD</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span>Weight Decay</span>
            <input
              type="number"
              step="0.0001"
              value={weightDecay}
              onChange={(e) => setWeightDecay(Number(e.target.value) || 0)}
              className="elevated-surface rounded px-2 py-1"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span>LR Scheduler</span>
            <select
              value={scheduler}
              onChange={(e) => setScheduler(e.target.value)}
              className="elevated-surface rounded px-2 py-1"
            >
              <option value="cosine">Cosine Annealing</option>
              <option value="none">Constant</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span>Conf / IoU Thresholds</span>
            <div className="flex gap-1">
              <input
                type="number"
                step="0.05"
                value={confThreshold}
                onChange={(e) => setConfThreshold(Number(e.target.value))}
                className="elevated-surface w-1/2 rounded px-2 py-1"
              />
              <input
                type="number"
                step="0.05"
                value={iouThreshold}
                onChange={(e) => setIouThreshold(Number(e.target.value))}
                className="elevated-surface w-1/2 rounded px-2 py-1"
              />
            </div>
          </label>
          <label className="flex flex-col gap-1">
            <span>Ckpt Freq / Early Stop</span>
            <div className="flex gap-1">
              <input
                type="number"
                value={ckptFreq}
                onChange={(e) => setCkptFreq(Number(e.target.value) || 1)}
                className="elevated-surface w-1/2 rounded px-2 py-1"
              />
              <input
                type="number"
                value={earlyStop}
                onChange={(e) => setEarlyStop(Number(e.target.value) || 0)}
                className="elevated-surface w-1/2 rounded px-2 py-1"
              />
            </div>
          </label>
          <label className="col-span-2 flex flex-col gap-1">
            <span>Starting Checkpoint Path (optional)</span>
            <input
              type="text"
              value={startingCkpt}
              onChange={(e) => setStartingCkpt(e.target.value)}
              placeholder="ml/checkpoints/comic_detector.pt"
              className="elevated-surface mono rounded px-2 py-1"
            />
          </label>
          <div className="col-span-2 flex items-end gap-2">
            <input
              type="text"
              placeholder="Preset name"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              className="elevated-surface flex-1 rounded px-2 py-1"
            />
            <button
              type="button"
              onClick={() =>
                void studioApi
                  .saveTrainingPreset({
                    name: presetName || 'default',
                    ml_system: activeSystem,
                    config: buildPayload()
                  })
                  .then(() => {
                    setStatus('Saved training configuration preset.');
                    return studioApi.listTrainingPresets(activeSystem).then((r) => setPresets(r.presets));
                  })
              }
              className="elevated-surface flex items-center gap-1 rounded px-3 py-1"
            >
              <Bookmark className="h-3.5 w-3.5" />
              <span>Save Config</span>
            </button>
          </div>
        </div>
      ) : null}
    </form>
  );
}
