import { useEffect, useState, type FormEvent } from 'react';
import { studioApi } from '../api/client.ts';
import type { StudioSettings } from '../types/studio.ts';

export function SettingsPage() {
  const [settings, setSettings] = useState<StudioSettings | null>(null);
  const [status, setStatus] = useState('');

  useEffect(() => {
    void studioApi
      .getSettings()
      .then(setSettings)
      .catch((err) => setStatus(String(err)));
  }, []);

  if (!settings) {
    return (
      <div className="text-xs text-[var(--text-muted)]">
        {status || 'Loading Studio settings...'}
      </div>
    );
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setStatus('Saving settings...');
    try {
      const saved = await studioApi.updateSettings(settings);
      setSettings(saved);
      setStatus('Settings saved and storage directories verified.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Failed to save settings.');
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="panel-surface max-w-2xl rounded p-5">
      <h2 className="text-sm font-bold">Studio Storage, Hardware &amp; Agent Configuration</h2>
      <p className="mt-1 text-xs text-[var(--text-muted)]">
        All metadata is stored locally in SQLite without cloud dependencies.
      </p>

      <div className="mt-4 flex flex-col gap-3 text-xs">
        <label className="flex flex-col gap-1">
          <span className="font-medium">Local Storage Root Directory</span>
          <input
            type="text"
            value={settings.storage_root}
            onChange={(e) => setSettings({ ...settings, storage_root: e.target.value })}
            className="elevated-surface mono rounded px-3 py-2"
          />
        </label>

        <div className="grid gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="font-medium">Execution Device</span>
            <select
              value={settings.default_device}
              onChange={(e) => setSettings({ ...settings, default_device: e.target.value })}
              className="elevated-surface rounded px-3 py-2"
            >
              <option value="auto">Auto (CUDA if available, else CPU)</option>
              <option value="cpu">CPU Only</option>
              <option value="cuda">CUDA GPU (when CUDA PyTorch installed)</option>
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-medium">Max Concurrent Training Jobs</span>
            <input
              type="number"
              min={1}
              max={4}
              value={settings.max_concurrent_jobs}
              onChange={(e) =>
                setSettings({ ...settings, max_concurrent_jobs: Number(e.target.value) || 1 })
              }
              className="elevated-surface rounded px-3 py-2"
            />
          </label>
        </div>

        <label className="flex flex-col gap-1">
          <span className="font-medium">AI Engineering Agent Operating Mode</span>
          <select
            value={settings.agent_mode}
            onChange={(e) =>
              setSettings({
                ...settings,
                agent_mode: e.target.value === 'autonomous' ? 'autonomous' : 'approval'
              })
            }
            className="elevated-surface rounded px-3 py-2"
          >
            <option value="approval">Mode A: Approval Mode (Recommend &amp; Request Diff Approval)</option>
            <option value="autonomous">Mode B: Autonomous Mode (Bounded Project Edits + Rollback)</option>
          </select>
        </label>

        <div className="grid gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="font-medium">Optional Local LLM Endpoint (e.g. Ollama)</span>
            <input
              type="text"
              placeholder="http://127.0.0.1:11434/v1/chat/completions"
              value={settings.local_llm_endpoint}
              onChange={(e) => setSettings({ ...settings, local_llm_endpoint: e.target.value })}
              className="elevated-surface mono rounded px-3 py-2"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-medium">Optional Local LLM Model Name</span>
            <input
              type="text"
              placeholder="qwen2.5-coder:7b"
              value={settings.local_llm_model}
              onChange={(e) => setSettings({ ...settings, local_llm_model: e.target.value })}
              className="elevated-surface mono rounded px-3 py-2"
            />
          </label>
        </div>
      </div>

      <div className="mt-5 flex items-center gap-3">
        <button
          type="submit"
          className="rounded bg-[var(--accent-primary)] px-4 py-2 text-xs font-semibold text-black hover:opacity-90"
        >
          Save Settings
        </button>
        {status ? <span className="mono text-xs text-[var(--text-muted)]">{status}</span> : null}
      </div>
    </form>
  );
}
