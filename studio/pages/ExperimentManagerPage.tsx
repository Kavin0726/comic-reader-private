import { useEffect, useState } from 'react';
import { studioApi } from '../api/client.ts';
import { PlotlyChart } from '../components/PlotlyChart.tsx';
import { ML_SYSTEM_META, type MlSystemId } from '../types/studio.ts';

interface ExperimentManagerPageProps {
  readonly activeSystem: MlSystemId;
}

export function ExperimentManagerPage({ activeSystem }: ExperimentManagerPageProps) {
  const [experiments, setExperiments] = useState<Record<string, unknown>[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingNotes, setEditingNotes] = useState<Record<string, string>>({});

  const refresh = () => {
    void studioApi.listExperiments(activeSystem).then((res) => {
      setExperiments(res.experiments);
      setSelectedIds(res.experiments.slice(0, 2).map((e) => String(e.id)));
    });
  };

  useEffect(() => {
    refresh();
  }, [activeSystem]);

  const compared = experiments.filter((e) => selectedIds.includes(String(e.id)));
  const traces = compared.map((exp) => {
    const m = JSON.parse(String(exp.metrics_json || '{}')) as {
      history?: { epoch: number; trainLoss: number }[];
    };
    const hist = m.history ?? [];
    return {
      x: hist.map((h) => h.epoch),
      y: hist.map((h) => h.trainLoss),
      type: 'scatter',
      mode: 'lines+markers',
      name: String(exp.name)
    };
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="panel-surface rounded p-4">
        <h2 className="text-sm font-bold">
          {ML_SYSTEM_META[activeSystem].title} — Experiment Manager
        </h2>
        <p className="text-xs text-[var(--text-muted)]">
          Compare training runs side-by-side, inspect hyperparameters/datasets/checkpoints, and add notes.
        </p>
      </div>

      {compared.length > 0 ? (
        <div className="panel-surface rounded p-3">
          <PlotlyChart title="Experiment Loss Curve Comparison" yLabel="Train Loss" traces={traces} />
        </div>
      ) : null}

      <div className="panel-surface overflow-x-auto rounded p-4 text-xs">
        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
              <th className="py-2">Compare</th>
              <th>Experiment</th>
              <th>Status</th>
              <th>Dataset Ver</th>
              <th>Device / Dur</th>
              <th>Latest Metrics</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {experiments.map((exp) => {
              const id = String(exp.id);
              const checked = selectedIds.includes(id);
              return (
                <tr key={id} className="border-b border-[var(--border-subtle)]/40">
                  <td className="py-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedIds((prev) =>
                          prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                        )
                      }
                    />
                  </td>
                  <td className="mono font-semibold">{String(exp.name)}</td>
                  <td>{String(exp.status)}</td>
                  <td className="mono">{String(exp.dataset_version ?? '-')}</td>
                  <td className="mono">
                    {String(exp.device)} · {String(exp.duration_sec)}s
                  </td>
                  <td className="mono max-w-xs truncate">{String(exp.metrics_json)}</td>
                  <td className="flex items-center gap-1 py-2">
                    <input
                      type="text"
                      value={editingNotes[id] ?? String(exp.notes ?? '')}
                      onChange={(e) => setEditingNotes({ ...editingNotes, [id]: e.target.value })}
                      className="elevated-surface rounded px-2 py-1"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        void studioApi
                          .updateExperimentNotes(id, [], editingNotes[id] ?? '')
                          .then(refresh)
                      }
                      className="rounded bg-sky-500 px-2 py-1 font-medium text-black"
                    >
                      Save
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
