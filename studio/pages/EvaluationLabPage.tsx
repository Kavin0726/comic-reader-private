import { Download, Gauge } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { studioApi } from '../api/client.ts';
import { ML_SYSTEM_META, type MlSystemId } from '../types/studio.ts';

interface EvaluationLabPageProps {
  readonly activeSystem: MlSystemId;
}

export function EvaluationLabPage({ activeSystem }: EvaluationLabPageProps) {
  const [datasets, setDatasets] = useState<Record<string, unknown>[]>([]);
  const [datasetId, setDatasetId] = useState('');
  const [splitFilter, setSplitFilter] = useState('all');
  const [checkpointPath, setCheckpointPath] = useState('');
  const [iouThreshold, setIouThreshold] = useState(0.5);
  const [confThreshold, setConfThreshold] = useState(0.35);
  const [targetScore, setTargetScore] = useState(0.7);
  const [result, setResult] = useState<{
    evaluationId: string;
    metrics: Record<string, unknown>;
    samples: Record<string, unknown>[];
  } | null>(null);
  const [history, setHistory] = useState<Record<string, unknown>[]>([]);
  const [status, setStatus] = useState('');

  useEffect(() => {
    void studioApi.listDatasets(activeSystem).then((r) => {
      setDatasets(r.datasets);
      setDatasetId(String(r.datasets[0]?.id ?? ''));
    });
    void studioApi.listEvaluations(activeSystem).then((r) => setHistory(r.evaluations));
    setResult(null);
  }, [activeSystem]);

  const handleEvaluate = async (e: FormEvent) => {
    e.preventDefault();
    if (!datasetId) {
      setStatus('Select a dataset first.');
      return;
    }
    setStatus('Running held-out evaluation...');
    try {
      const targetKey =
        activeSystem === 'comic_understanding'
          ? 'min_f1'
          : activeSystem === 'dialogue_attribution'
            ? 'min_emotion_acc'
            : 'min_emotion_align';

      const res = await studioApi.runEvaluation({
        ml_system: activeSystem,
        dataset_id: datasetId,
        split_filter: splitFilter,
        checkpoint_path: checkpointPath,
        thresholds: {
          iou_threshold: iouThreshold,
          conf_threshold: confThreshold,
          [targetKey]: targetScore
        }
      });
      setResult(res);
      setStatus(`Completed evaluation ${res.evaluationId}.`);
      const hist = await studioApi.listEvaluations(activeSystem);
      setHistory(hist.evaluations);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Evaluation failed');
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <form
        onSubmit={(e) => void handleEvaluate(e)}
        className="panel-surface flex flex-wrap items-end gap-3 rounded p-4 text-xs"
      >
        <div className="min-w-48 flex-1">
          <div className="mb-1 text-sm font-bold">{ML_SYSTEM_META[activeSystem].title} — Evaluation Lab</div>
          <select
            value={datasetId}
            onChange={(e) => setDatasetId(e.target.value)}
            className="elevated-surface w-full rounded px-2.5 py-1.5"
          >
            <option value="">-- Select Dataset --</option>
            {datasets.map((d) => (
              <option key={String(d.id)} value={String(d.id)}>
                {String(d.name)} ({String(d.item_count)} items)
              </option>
            ))}
          </select>
        </div>

        <label className="flex flex-col gap-1">
          <span>Split</span>
          <select
            value={splitFilter}
            onChange={(e) => setSplitFilter(e.target.value)}
            className="elevated-surface rounded px-2.5 py-1.5"
          >
            <option value="all">All</option>
            <option value="val">Validation</option>
            <option value="test">Held-Out Test</option>
          </select>
        </label>

        {activeSystem === 'comic_understanding' ? (
          <>
            <label className="flex flex-col gap-1">
              <span>IoU Threshold</span>
              <input
                type="number"
                step="0.05"
                value={iouThreshold}
                onChange={(e) => setIouThreshold(Number(e.target.value))}
                className="elevated-surface w-20 rounded px-2 py-1.5"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>Conf Threshold</span>
              <input
                type="number"
                step="0.05"
                value={confThreshold}
                onChange={(e) => setConfThreshold(Number(e.target.value))}
                className="elevated-surface w-20 rounded px-2 py-1.5"
              />
            </label>
          </>
        ) : null}

        <label className="flex flex-col gap-1">
          <span>Target Metric Goal</span>
          <input
            type="number"
            step="0.05"
            value={targetScore}
            onChange={(e) => setTargetScore(Number(e.target.value))}
            className="elevated-surface w-24 rounded px-2 py-1.5"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span>Checkpoint (optional)</span>
          <input
            type="text"
            value={checkpointPath}
            onChange={(e) => setCheckpointPath(e.target.value)}
            placeholder="Default / run ckpt"
            className="elevated-surface mono rounded px-2.5 py-1.5"
          />
        </label>

        <button
          type="submit"
          className="flex items-center gap-1.5 rounded bg-[var(--accent-primary)] px-4 py-1.5 font-semibold text-black"
        >
          <Gauge className="h-3.5 w-3.5" />
          <span>Run Evaluation</span>
        </button>
      </form>

      {status ? <div className="elevated-surface mono rounded px-3 py-2 text-xs text-sky-300">{status}</div> : null}

      {result ? (
        <div className="flex flex-col gap-4">
          <section className="panel-surface rounded p-4">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold">Evaluation Report: {result.evaluationId}</h3>
                <span className="text-xs text-[var(--text-muted)]">
                  Target Achieved:{' '}
                  <strong className={result.metrics.targetAchieved ? 'text-emerald-400' : 'text-amber-400'}>
                    {String(result.metrics.targetAchieved)}
                  </strong>{' '}
                  (Note: A single threshold alone never implies production readiness.)
                </span>
              </div>
              <div className="flex gap-2 text-xs">
                <a
                  href={`/api/studio/evaluations/${result.evaluationId}/export?fmt=json`}
                  className="elevated-surface flex items-center gap-1 rounded px-2.5 py-1"
                >
                  <Download className="h-3.5 w-3.5" /> JSON
                </a>
                <a
                  href={`/api/studio/evaluations/${result.evaluationId}/export?fmt=csv`}
                  className="elevated-surface flex items-center gap-1 rounded px-2.5 py-1"
                >
                  <Download className="h-3.5 w-3.5" /> CSV
                </a>
              </div>
            </div>

            <div className="mono grid gap-2 text-xs md:grid-cols-4">
              {Object.entries(result.metrics).map(([k, v]) => (
                <div key={k} className="elevated-surface rounded p-2.5">
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">{k}</div>
                  <div className="mt-0.5 font-bold">
                    {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="panel-surface rounded p-4">
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Error &amp; Sample Inspection ({result.samples.length})
            </h4>
            <div className="flex flex-col gap-2 text-xs">
              {result.samples.map((s, idx) => (
                <div key={idx} className="elevated-surface rounded p-2.5">
                  <pre className="mono overflow-x-auto text-[11px]">{JSON.stringify(s, null, 2)}</pre>
                </div>
              ))}
            </div>
          </section>
        </div>
      ) : null}

      {history.length > 0 ? (
        <section className="panel-surface rounded p-4 text-xs">
          <h4 className="mb-2 font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Historical Evaluations ({history.length})
          </h4>
          <div className="flex flex-col gap-1.5">
            {history.slice(0, 6).map((h) => (
              <div key={String(h.id)} className="elevated-surface mono flex justify-between rounded px-3 py-1.5">
                <span>{String(h.id)} · dataset {String(h.dataset_id)}</span>
                <span className="truncate text-[var(--text-muted)]">{String(h.metrics_json)}</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
