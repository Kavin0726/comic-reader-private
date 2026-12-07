import { AlertTriangle, Cpu, Database, FlaskConical, HardDrive, Layers, PlayCircle } from 'lucide-react';
import {
  ML_SYSTEM_META,
  type DashboardPayload,
  type MlSystemId,
  type StudioRouteId
} from '../types/studio.ts';

interface DashboardPageProps {
  readonly data: DashboardPayload | null;
  readonly error: string | null;
  readonly onSelectSystem: (sys: MlSystemId, nextRoute?: StudioRouteId) => void;
}

export function DashboardPage({ data, error, onSelectSystem }: DashboardPageProps) {
  if (error) {
    return (
      <div className="panel-surface rounded p-5 text-sm text-red-400">
        Backend telemetry unavailable: {error}. Start the Python Studio server via{' '}
        <code className="mono">uvicorn ml_studio.app:app --port 8000</code>.
      </div>
    );
  }

  if (!data) {
    return <div className="text-xs text-[var(--text-muted)]">Loading Studio metrics...</div>;
  }

  const { totals, hardware, systems, recentErrors, latestVersions, recentEvaluations } = data;

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatTile icon={Database} label="Registered Datasets" value={String(totals.datasets)} />
        <StatTile icon={FlaskConical} label="Experiments" value={String(totals.experiments)} />
        <StatTile icon={PlayCircle} label="Active Runs" value={String(totals.activeRuns)} />
        <StatTile icon={Layers} label="Model Versions" value={String(totals.registeredModels)} />
        <StatTile
          icon={HardDrive}
          label="Storage Used"
          value={`${hardware.diskUsedGb} / ${hardware.diskTotalGb} GB`}
        />
      </div>

      <section className="panel-surface rounded p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Three PanelFlow ML Systems
          </h2>
          <span className="mono text-[11px] text-[var(--text-muted)]">
            Isolated workspaces · Real SQLite metadata
          </span>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          {(Object.keys(ML_SYSTEM_META) as MlSystemId[]).map((sysId) => {
            const meta = ML_SYSTEM_META[sysId];
            const info = systems[sysId];
            return (
              <div
                key={sysId}
                className="elevated-surface flex flex-col justify-between gap-3 rounded p-3.5"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold">{meta.title}</span>
                    <span className="mono rounded bg-[var(--accent-primary)]/15 px-1.5 py-0.5 text-[10px] text-[var(--accent-primary)]">
                      {meta.badge}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-[var(--text-muted)]">{meta.subtitle}</p>
                </div>

                <dl className="mono grid grid-cols-2 gap-y-1 text-[11px]">
                  <dt className="text-[var(--text-muted)]">Datasets</dt>
                  <dd className="text-right">{info.datasetCount}</dd>
                  <dt className="text-[var(--text-muted)]">Experiments</dt>
                  <dd className="text-right">{info.experimentCount}</dd>
                  <dt className="text-[var(--text-muted)]">Latest Version</dt>
                  <dd className="text-right">{info.latestVersion ?? 'None'}</dd>
                  <dt className="text-[var(--text-muted)]">Deployed</dt>
                  <dd className="text-right text-emerald-400">
                    {info.deployedVersion ?? 'Not deployed'}
                  </dd>
                </dl>

                <button
                  type="button"
                  onClick={() => onSelectSystem(sysId, 'datasets')}
                  className="panel-surface rounded px-3 py-1.5 text-xs font-medium hover:border-[var(--accent-primary)]"
                >
                  Open {meta.badge} Workspace
                </button>
              </div>
            );
          })}
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="panel-surface rounded p-4">
          <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            <Cpu className="h-4 w-4 text-[var(--accent-info)]" />
            <span>Hardware &amp; Runtime Status</span>
          </div>
          <dl className="mono grid grid-cols-2 gap-y-1.5 text-xs">
            <dt className="text-[var(--text-muted)]">OS</dt>
            <dd className="truncate text-right">{hardware.os}</dd>
            <dt className="text-[var(--text-muted)]">CPU Utilization</dt>
            <dd className="text-right">
              {hardware.cpuPercent.toFixed(1)}% ({hardware.cpuCount} threads)
            </dd>
            <dt className="text-[var(--text-muted)]">RAM Utilization</dt>
            <dd className="text-right">
              {hardware.ramUsedGb} / {hardware.ramTotalGb} GB ({hardware.ramPercent}%)
            </dd>
            <dt className="text-[var(--text-muted)]">PyTorch Runtime</dt>
            <dd className="text-right">{hardware.gpu.torchBuild}</dd>
            <dt className="text-[var(--text-muted)]">CUDA Acceleration</dt>
            <dd className="text-right">
              {hardware.gpu.cudaAvailable
                ? `Enabled (${hardware.gpu.activeDeviceName})`
                : 'Unavailable (CPU wheel)'}
            </dd>
            <dt className="text-[var(--text-muted)]">Detected Display/GPU Adapters</dt>
            <dd className="truncate text-right">
              {hardware.gpu.systemAdapters.join(', ') || 'None'}
            </dd>
          </dl>
        </section>

        <section className="panel-surface rounded p-4">
          <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            <AlertTriangle className="h-4 w-4 text-[var(--accent-warn)]" />
            <span>Recent Activity &amp; Errors</span>
          </div>

          {recentErrors.length === 0 && latestVersions.length === 0 && recentEvaluations.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">
              No training runs, evaluations, or registered checkpoints recorded yet in SQLite. Use
              Dataset Manager and Training Studio (upcoming phases) to register real datasets and
              launch experiments.
            </p>
          ) : (
            <div className="flex flex-col gap-2 text-xs">
              {recentErrors.map((errItem) => (
                <div
                  key={String(errItem.id)}
                  className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-300"
                >
                  Run {String(errItem.name)} ({String(errItem.ml_system)}) failed.
                </div>
              ))}
              {latestVersions.slice(0, 3).map((ver) => (
                <div
                  key={String(ver.id)}
                  className="elevated-surface flex items-center justify-between rounded px-3 py-1.5"
                >
                  <span className="mono">
                    {String(ver.ml_system)} · {String(ver.version)}
                  </span>
                  <span className="text-[var(--text-muted)]">{String(ver.status)}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function StatTile({
  icon: Icon,
  label,
  value
}: {
  readonly icon: typeof Database;
  readonly label: string;
  readonly value: string;
}) {
  return (
    <div className="panel-surface rounded p-3.5">
      <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
        <span>{label}</span>
        <Icon className="h-3.5 w-3.5" />
      </div>
      <div className="mono mt-1.5 text-lg font-bold">{value}</div>
    </div>
  );
}
