import { Pause, Play, RotateCcw, Square } from 'lucide-react';
import { useEffect, useState } from 'react';
import { studioApi } from '../api/client.ts';
import { PlotlyChart } from '../components/PlotlyChart.tsx';
import type { HardwareSnapshot } from '../types/studio.ts';

interface LiveMonitorPageProps {
  readonly initialRunId: string | null;
  readonly hardware: HardwareSnapshot | null;
}

export function LiveMonitorPage({ initialRunId, hardware }: LiveMonitorPageProps) {
  const [runs, setRuns] = useState<Record<string, unknown>[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>(initialRunId ?? '');
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof studioApi.getTrainingRun>> | null>(
    null
  );

  useEffect(() => {
    void studioApi.listTrainingRuns().then((res) => {
      setRuns(res.runs);
      if (!selectedRunId && res.runs[0]?.id) {
        setSelectedRunId(String(res.runs[0].id));
      }
    });
  }, []);

  useEffect(() => {
    if (initialRunId) setSelectedRunId(initialRunId);
  }, [initialRunId]);

  useEffect(() => {
    if (!selectedRunId) return;
    let active = true;
    const poll = () => {
      void studioApi.getTrainingRun(selectedRunId).then((res) => {
        if (active) setDetail(res);
      });
    };
    poll();
    const id = window.setInterval(poll, 1200);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [selectedRunId]);

  const metricsObj = detail?.run.metrics_json
    ? (JSON.parse(String(detail.run.metrics_json || '{}')) as {
        history?: { epoch: number; trainLoss: number; valLoss?: number; lr?: number }[];
      })
    : {};
  const history = metricsObj.history ?? [];

  const status = String(detail?.run.status ?? '');
  const notes = String(detail?.run.notes ?? '');

  return (
    <div className="flex flex-col gap-4">
      <div className="panel-surface flex flex-wrap items-center justify-between gap-3 rounded p-4">
        <div className="flex items-center gap-3 text-xs">
          <span className="font-bold">Tracked Run:</span>
          <select
            value={selectedRunId}
            onChange={(e) => setSelectedRunId(e.target.value)}
            className="elevated-surface mono rounded px-2.5 py-1.5"
          >
            <option value="">-- Select Run --</option>
            {runs.map((r) => (
              <option key={String(r.id)} value={String(r.id)}>
                {String(r.name)} [{String(r.status)}]
              </option>
            ))}
          </select>
          {status ? (
            <span
              className={`mono rounded px-2 py-0.5 text-[11px] font-semibold ${
                status === 'failed'
                  ? 'bg-red-500/15 text-red-400'
                  : status === 'completed'
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-sky-500/15 text-sky-300'
              }`}
            >
              {status.toUpperCase()}
            </span>
          ) : null}
        </div>

        {selectedRunId ? (
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => void studioApi.controlRun(selectedRunId, 'pause')}
              className="elevated-surface flex items-center gap-1 rounded px-2.5 py-1.5"
            >
              <Pause className="h-3.5 w-3.5" /> Pause
            </button>
            <button
              type="button"
              onClick={() => void studioApi.controlRun(selectedRunId, 'resume')}
              className="elevated-surface flex items-center gap-1 rounded px-2.5 py-1.5"
            >
              <Play className="h-3.5 w-3.5" /> Resume
            </button>
            <button
              type="button"
              onClick={() => void studioApi.controlRun(selectedRunId, 'stop')}
              className="elevated-surface flex items-center gap-1 rounded px-2.5 py-1.5 text-red-400"
            >
              <Square className="h-3.5 w-3.5" /> Stop
            </button>
            <button
              type="button"
              onClick={() =>
                void studioApi.controlRun(selectedRunId, 'restart').then((r) => {
                  if (r.runId) setSelectedRunId(String(r.runId));
                })
              }
              className="elevated-surface flex items-center gap-1 rounded px-2.5 py-1.5"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Restart
            </button>
          </div>
        ) : null}
      </div>

      {status === 'failed' && notes ? (
        <div className="rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300">
          <strong>Training Failure:</strong> {notes}
        </div>
      ) : null}

      <div className="grid gap-3 md:grid-cols-4">
        <div className="panel-surface rounded p-3 text-xs">
          <div className="text-[var(--text-muted)]">Epoch / Batch</div>
          <div className="mono mt-1 font-bold">
            {history.at(-1)?.epoch ?? detail?.progress.currentEpoch ?? 0} /{' '}
            {detail?.progress.totalEpochs ?? '-'} · Batch {detail?.progress.currentBatch ?? 0}
          </div>
        </div>
        <div className="panel-surface rounded p-3 text-xs">
          <div className="text-[var(--text-muted)]">Elapsed Duration</div>
          <div className="mono mt-1 font-bold">{String(detail?.run.duration_sec ?? 0)} s</div>
        </div>
        <div className="panel-surface rounded p-3 text-xs">
          <div className="text-[var(--text-muted)]">CPU / RAM Utilization</div>
          <div className="mono mt-1 font-bold">
            {hardware ? `${hardware.cpuPercent}% CPU · ${hardware.ramPercent}% RAM` : '-'}
          </div>
        </div>
        <div className="panel-surface rounded p-3 text-xs">
          <div className="text-[var(--text-muted)]">Checkpoint</div>
          <div className="mono mt-1 truncate font-bold">
            {String(detail?.run.checkpoint_path || 'Pending')}
          </div>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="panel-surface rounded p-3">
          <PlotlyChart
            title="Training vs Validation Loss"
            yLabel="Loss"
            traces={[
              {
                x: history.map((h) => h.epoch),
                y: history.map((h) => h.trainLoss),
                type: 'scatter',
                mode: 'lines+markers',
                name: 'Train Loss'
              },
              {
                x: history.map((h) => h.epoch),
                y: history.map((h) => h.valLoss ?? h.trainLoss),
                type: 'scatter',
                mode: 'lines+markers',
                name: 'Val Loss'
              }
            ]}
          />
        </div>

        <div className="panel-surface rounded p-3">
          <PlotlyChart
            title="Learning Rate Schedule"
            yLabel="LR"
            traces={[
              {
                x: history.map((h) => h.epoch),
                y: history.map((h) => h.lr ?? 0),
                type: 'scatter',
                mode: 'lines+markers',
                name: 'Learning Rate'
              }
            ]}
          />
        </div>
      </div>

      <section className="panel-surface rounded p-3">
        <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
          Real-Time Run Log
        </div>
        <pre className="elevated-surface mono max-h-52 overflow-y-auto rounded p-3 text-[11px]">
          {detail?.logs || 'Select or start a training run to stream logs.'}
        </pre>
      </section>
    </div>
  );
}
