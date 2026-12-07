import { Bot, Check, RotateCcw, Send } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { studioApi } from '../api/client.ts';
import { ML_SYSTEM_META, type MlSystemId } from '../types/studio.ts';

export function AgentPage({ activeSystem }: { readonly activeSystem: MlSystemId }) {
  const [datasets, setDatasets] = useState<Record<string, unknown>[]>([]);
  const [datasetId, setDatasetId] = useState('');
  const [query, setQuery] = useState('Model 1 has poor recall for thought bubbles.');
  const [analysis, setAnalysis] = useState<Awaited<ReturnType<typeof studioApi.analyzeWithAgent>> | null>(
    null
  );
  const [auditLogs, setAuditLogs] = useState<Record<string, unknown>[]>([]);
  const [status, setStatus] = useState('');

  const refreshLogs = () => {
    void studioApi.listAgentLogs().then((r) => setAuditLogs(r.logs));
  };

  useEffect(() => {
    void studioApi.listDatasets(activeSystem).then((r) => {
      setDatasets(r.datasets);
      setDatasetId(String(r.datasets[0]?.id ?? ''));
    });
    refreshLogs();
  }, [activeSystem]);

  const handleAnalyze = async (e: FormEvent) => {
    e.preventDefault();
    setStatus('Inspecting project telemetry, logs & source code...');
    try {
      const res = await studioApi.analyzeWithAgent({ query, ml_system: activeSystem, dataset_id: datasetId });
      setAnalysis(res);
      setStatus(`Analysis complete (${res.provider}).`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Analysis failed');
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={(e) => void handleAnalyze(e)} className="panel-surface flex flex-col gap-3 rounded p-4 text-xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-[var(--accent-primary)]" />
            <h2 className="text-sm font-bold">
              AI Engineering Agent — {ML_SYSTEM_META[activeSystem].title}
            </h2>
          </div>
          {analysis ? (
            <span className="mono text-[11px] text-[var(--text-muted)]">{analysis.provider}</span>
          ) : null}
        </div>

        <div className="flex flex-wrap gap-2">
          <select
            value={datasetId}
            onChange={(e) => setDatasetId(e.target.value)}
            className="elevated-surface rounded px-2.5 py-1.5"
          >
            <option value="">(Optional) Target Dataset</option>
            {datasets.map((d) => (
              <option key={String(d.id)} value={String(d.id)}>
                {String(d.name)}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="elevated-surface flex-1 rounded px-3 py-1.5"
            placeholder="Describe a weak metric, failure, or architecture question..."
          />
          <button
            type="submit"
            className="flex items-center gap-1.5 rounded bg-[var(--accent-primary)] px-4 py-1.5 font-semibold text-black"
          >
            <Send className="h-3.5 w-3.5" /> Inspect &amp; Diagnose
          </button>
        </div>
      </form>

      {status ? <div className="elevated-surface mono rounded px-3 py-2 text-xs text-sky-300">{status}</div> : null}

      {analysis ? (
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="panel-surface rounded p-4 text-xs">
              <div className="mb-2 font-bold uppercase tracking-wider text-[var(--text-muted)]">
                Findings (Code, Logs &amp; Splits)
              </div>
              <ul className="flex list-disc flex-col gap-1.5 pl-4">
                {analysis.findings.map((f, i) => (
                  <li key={i}>{f}</li>
                ))}
              </ul>
            </section>

            <section className="panel-surface rounded p-4 text-xs">
              <div className="mb-2 font-bold uppercase tracking-wider text-[var(--text-muted)]">
                Recommended Engineering Next Steps
              </div>
              <ul className="flex list-disc flex-col gap-1.5 pl-4">
                {analysis.recommendations.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </section>
          </div>

          {analysis.llmNarrative ? (
            <section className="panel-surface rounded p-4 text-xs">
              <div className="mb-1 font-bold text-[var(--accent-info)]">Local LLM Narrative</div>
              <pre className="whitespace-pre-wrap">{analysis.llmNarrative}</pre>
            </section>
          ) : null}

          {analysis.proposedDiffs.map((d) => (
            <section key={d.targetPath} className="panel-surface rounded p-4 text-xs">
              <div className="mb-2 flex items-center justify-between">
                <div>
                  <strong className="mono">{d.targetPath}</strong>
                  <p className="text-[var(--text-muted)]">
                    Impact: {d.expectedImpact} | Risks: {d.risks}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void studioApi
                      .applyAgentDiff({
                        target_path: d.targetPath,
                        new_content: d.newContent,
                        summary: `Agent applied diff to ${d.targetPath}`,
                        approved: true
                      })
                      .then((r) => {
                        setStatus(`Applied diff to ${r.path} (audit ${r.auditId}, rollback recorded).`);
                        refreshLogs();
                      })
                  }
                  className="flex items-center gap-1 rounded bg-emerald-500 px-3 py-1.5 font-semibold text-black"
                >
                  <Check className="h-3.5 w-3.5" /> Approve &amp; Apply Diff
                </button>
              </div>
              <pre className="elevated-surface mono overflow-x-auto rounded p-3 text-[11px] text-amber-200">
                {d.unifiedDiff}
              </pre>
            </section>
          ))}
        </div>
      ) : null}

      <section className="panel-surface rounded p-4 text-xs">
        <div className="mb-2 font-bold uppercase tracking-wider text-[var(--text-muted)]">
          Agent Change Audit Trail &amp; Rollbacks ({auditLogs.length})
        </div>
        {auditLogs.length === 0 ? (
          <div className="text-[var(--text-muted)]">No file edits applied by the agent yet.</div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {auditLogs.map((log) => (
              <div
                key={String(log.id)}
                className="elevated-surface flex items-center justify-between rounded px-3 py-1.5"
              >
                <span className="mono">
                  {String(log.id)} · [{String(log.mode)}] {String(log.summary)}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void studioApi.rollbackAgentAction(String(log.id)).then((r) => {
                      setStatus(`Rolled back ${r.path} cleanly.`);
                    })
                  }
                  className="flex items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 text-amber-300"
                >
                  <RotateCcw className="h-3 w-3" /> Rollback
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
