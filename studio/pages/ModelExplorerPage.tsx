import { ArrowRight, ChevronDown, ChevronRight, Cpu, GitCompare } from 'lucide-react';
import { useEffect, useState } from 'react';
import { studioApi } from '../api/client.ts';
import { ML_SYSTEM_META, type MlSystemId } from '../types/studio.ts';

interface ModelExplorerPageProps {
  readonly activeSystem: MlSystemId;
}

export function ModelExplorerPage({ activeSystem }: ModelExplorerPageProps) {
  const [arch, setArch] = useState<Awaited<ReturnType<typeof studioApi.getModelArchitecture>> | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [pathA, setPathA] = useState('');
  const [pathB, setPathB] = useState('');
  const [diff, setDiff] = useState<{ left: Record<string, unknown>; right: Record<string, unknown> } | null>(null);

  useEffect(() => {
    setDiff(null);
    void studioApi.getModelArchitecture(activeSystem).then((data) => {
      setArch(data);
      const existing = data.components.filter((c) => c.checkpointExists).map((c) => c.checkpointPath);
      setPathA(existing[0] ?? '');
      setPathB(existing[1] ?? existing[0] ?? '');
    });
  }, [activeSystem]);

  if (!arch) {
    return <div className="text-xs text-[var(--text-muted)]">Inspecting PyTorch modules...</div>;
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="panel-surface flex flex-wrap items-center justify-between gap-3 rounded p-4">
        <div>
          <h2 className="text-sm font-bold">{ML_SYSTEM_META[activeSystem].title} — Architecture Explorer</h2>
          <p className="text-xs text-[var(--text-muted)]">
            Programmatic PyTorch <code>nn.Module</code> hierarchy, parameter counts &amp; checkpoint diagnostics.
          </p>
        </div>

        <div className="mono flex gap-4 text-xs">
          <div>
            <span className="text-[var(--text-muted)]">Total: </span>
            <strong>{arch.totalParams.toLocaleString()}</strong>
          </div>
          <div>
            <span className="text-[var(--text-muted)]">Trainable: </span>
            <strong className="text-emerald-400">{arch.trainableParams.toLocaleString()}</strong>
          </div>
          <div>
            <span className="text-[var(--text-muted)]">Frozen: </span>
            <strong className="text-amber-400">{arch.frozenParams.toLocaleString()}</strong>
          </div>
        </div>
      </div>

      <section className="panel-surface rounded p-4">
        <div className="mb-3 text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
          Modular Execution Pipeline
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {arch.pipeline.map((step, idx) => (
            <div key={step.stage} className="flex items-center gap-2">
              <div className="elevated-surface rounded px-3 py-2 text-xs">
                <div className="mono text-[10px] text-[var(--accent-primary)]">
                  STAGE {step.stage} · {step.kind}
                </div>
                <div className="font-semibold">{step.name}</div>
                <div className="text-[11px] text-[var(--text-muted)]">{step.outputs}</div>
              </div>
              {idx < arch.pipeline.length - 1 ? (
                <ArrowRight className="h-4 w-4 text-[var(--text-muted)]" />
              ) : null}
            </div>
          ))}
        </div>
      </section>

      <div className="flex flex-col gap-3">
        {arch.components.map((comp) => {
          const isOpen = Boolean(expanded[comp.componentName]);
          return (
            <section key={comp.componentName} className="panel-surface rounded p-4">
              <button
                type="button"
                onClick={() =>
                  setExpanded((prev) => ({ ...prev, [comp.componentName]: !prev[comp.componentName] }))
                }
                className="flex w-full items-center justify-between text-left"
              >
                <div className="flex items-center gap-2">
                  {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                  <span className="text-sm font-bold">{comp.componentName}</span>
                  <span className="mono text-xs text-[var(--text-muted)]">({comp.className})</span>
                </div>
                <div className="mono flex items-center gap-3 text-[11px]">
                  <span>In: [{comp.inputShape.join('×')}]</span>
                  <span>Out: [{comp.outputShape.join('×')}]</span>
                  <span>{comp.totalParams.toLocaleString()} params</span>
                  <span className={comp.checkpointExists ? 'text-emerald-400' : 'text-amber-400'}>
                    {comp.checkpointExists
                      ? `${(comp.fileSizeBytes / 1024).toFixed(1)} KB .pt`
                      : 'No checkpoint'}
                  </span>
                </div>
              </button>

              <div className="mt-2 flex items-center gap-3 text-[11px] text-[var(--text-muted)]">
                <span className="flex items-center gap-1">
                  <Cpu className="h-3.5 w-3.5" /> Devices: {comp.deviceCompatibility.join(', ')}
                </span>
                <span className="mono truncate">Path: {comp.checkpointPath || 'N/A'}</span>
              </div>

              {isOpen ? (
                <div className="mt-3 max-h-64 overflow-y-auto border-t border-[var(--border-subtle)] pt-2">
                  <table className="mono w-full text-left text-[11px]">
                    <thead>
                      <tr className="text-[var(--text-muted)]">
                        <th className="py-1">Layer</th>
                        <th>Module Type</th>
                        <th className="text-right">Params</th>
                        <th className="text-right">Trainable</th>
                        <th className="text-right">Frozen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comp.layers.map((l) => (
                        <tr key={l.name} className="border-t border-[var(--border-subtle)]/40">
                          <td className="py-1">{l.name}</td>
                          <td>{l.type}</td>
                          <td className="text-right">{l.params.toLocaleString()}</td>
                          <td className="text-right text-emerald-400">{l.trainable.toLocaleString()}</td>
                          <td className="text-right text-amber-400">{l.frozen.toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </section>
          );
        })}
      </div>

      <section className="panel-surface rounded p-4 text-xs">
        <div className="mb-2 flex items-center gap-2 font-bold uppercase tracking-wider text-[var(--text-muted)]">
          <GitCompare className="h-4 w-4" />
          <span>Checkpoint / Version Inspector</span>
        </div>
        <div className="grid gap-2 md:grid-cols-[1fr_1fr_auto]">
          <input
            type="text"
            value={pathA}
            onChange={(e) => setPathA(e.target.value)}
            placeholder="Checkpoint Path A (.pt)"
            className="elevated-surface mono rounded px-2.5 py-1.5"
          />
          <input
            type="text"
            value={pathB}
            onChange={(e) => setPathB(e.target.value)}
            placeholder="Checkpoint Path B (.pt)"
            className="elevated-surface mono rounded px-2.5 py-1.5"
          />
          <button
            type="button"
            onClick={() => void studioApi.compareCheckpoints(activeSystem, pathA, pathB).then(setDiff)}
            className="rounded bg-[var(--accent-primary)] px-3 py-1.5 font-semibold text-black"
          >
            Compare Checkpoints
          </button>
        </div>
        {diff ? (
          <pre className="elevated-surface mono mt-3 overflow-x-auto rounded p-3 text-[11px]">
            {JSON.stringify(diff, null, 2)}
          </pre>
        ) : null}
      </section>
    </div>
  );
}
