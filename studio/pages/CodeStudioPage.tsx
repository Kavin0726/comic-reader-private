import Editor from '@monaco-editor/react';
import { FilePlus, FolderEdit, RotateCcw, Save, Terminal, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { studioApi } from '../api/client.ts';

interface OpenTab {
  path: string;
  content: string;
  savedContent: string;
}

function detectLanguage(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'typescript';
  if (lower.endsWith('.js') || lower.endsWith('.jsx')) return 'javascript';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.css')) return 'css';
  if (lower.endsWith('.html')) return 'html';
  return 'plaintext';
}

export function CodeStudioPage({ theme }: { readonly theme: 'dark' | 'light' }) {
  const [files, setFiles] = useState<{ path: string; name: string; ext: string }[]>([]);
  const [search, setSearch] = useState('');
  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activePath, setActivePath] = useState<string>('');
  const [newFilePath, setNewFilePath] = useState('');
  const [renameTarget, setRenameTarget] = useState('');
  const [editorStatus, setEditorStatus] = useState('');

  const [cmdInput, setCmdInput] = useState('pytest -q');
  const [terminalLogs, setTerminalLogs] = useState<
    { cmd: string; exitCode: number; stdout: string; stderr: string; needsApproval?: boolean }[]
  >([]);

  const refreshTree = (q = search) => {
    void studioApi.listWorkspaceTree(q).then((r) => setFiles(r.files));
  };

  useEffect(() => {
    refreshTree('');
  }, []);

  const openFile = async (path: string) => {
    const existing = tabs.find((t) => t.path === path);
    if (existing) {
      setActivePath(path);
      return;
    }
    const res = await studioApi.readWorkspaceFile(path);
    setTabs((prev) => [...prev, { path: res.path, content: res.content, savedContent: res.content }]);
    setActivePath(res.path);
  };

  const activeTab = tabs.find((t) => t.path === activePath);

  const saveActive = async () => {
    if (!activeTab) return;
    const res = await studioApi.saveWorkspaceFile(activeTab.path, activeTab.content);
    setTabs((prev) =>
      prev.map((t) => (t.path === activeTab.path ? { ...t, savedContent: t.content } : t))
    );
    setEditorStatus(`Saved ${res.path} (${res.savedBytes} B)`);
  };

  const revertActive = () => {
    if (!activeTab) return;
    setTabs((prev) =>
      prev.map((t) => (t.path === activeTab.path ? { ...t, content: t.savedContent } : t))
    );
    setEditorStatus(`Reverted ${activeTab.path}`);
  };

  const runCommand = async (cmd: string, approved = false) => {
    const res = await studioApi.runTerminal(cmd, approved);
    setTerminalLogs((prev) => [
      {
        cmd: res.command,
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        needsApproval: res.requiresApproval
      },
      ...prev
    ]);
  };

  const handleTerminalSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runCommand(cmdInput, false);
  };

  return (
    <div className="grid h-[calc(100vh-110px)] gap-3 lg:grid-cols-[260px_1fr]">
      <aside className="panel-surface flex flex-col gap-2 overflow-hidden rounded p-3 text-xs">
        <div className="font-bold uppercase tracking-wider text-[var(--text-muted)]">
          File Explorer ({files.length})
        </div>
        <input
          type="text"
          placeholder="Search workspace..."
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            refreshTree(e.target.value);
          }}
          className="elevated-surface rounded px-2 py-1"
        />

        <div className="flex gap-1">
          <input
            type="text"
            placeholder="new/file.py"
            value={newFilePath}
            onChange={(e) => setNewFilePath(e.target.value)}
            className="elevated-surface min-w-0 flex-1 rounded px-2 py-1 text-[11px]"
          />
          <button
            type="button"
            title="Create file"
            onClick={() => {
              if (!newFilePath.trim()) return;
              void studioApi.createWorkspaceFile(newFilePath.trim(), '').then((r) => {
                setNewFilePath('');
                refreshTree();
                void openFile(r.path);
              });
            }}
            className="elevated-surface rounded p-1.5"
          >
            <FilePlus className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {files.map((f) => (
            <button
              key={f.path}
              type="button"
              onClick={() => void openFile(f.path)}
              className={`mono block w-full truncate rounded px-2 py-1 text-left text-[11px] ${
                f.path === activePath
                  ? 'bg-[var(--accent-primary)]/20 font-semibold text-[var(--accent-primary)]'
                  : 'hover:bg-[var(--bg-elevated)] text-[var(--text-main)]'
              }`}
            >
              {f.path}
            </button>
          ))}
        </div>
      </aside>

      <div className="flex min-w-0 flex-col gap-3">
        <div className="panel-surface flex flex-1 flex-col overflow-hidden rounded">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-2 py-1.5 text-xs">
            <div className="flex flex-1 gap-1 overflow-x-auto">
              {tabs.map((tab) => {
                const dirty = tab.content !== tab.savedContent;
                return (
                  <div
                    key={tab.path}
                    className={`mono flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] ${
                      tab.path === activePath
                        ? 'bg-[var(--bg-elevated)] font-semibold text-[var(--accent-primary)]'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    <button type="button" onClick={() => setActivePath(tab.path)}>
                      {tab.path.split('/').pop()}
                      {dirty ? ' *' : ''}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTabs((prev) => prev.filter((x) => x.path !== tab.path));
                        if (activePath === tab.path) setActivePath('');
                      }}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>

            {activeTab ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  placeholder="Rename to..."
                  value={renameTarget}
                  onChange={(e) => setRenameTarget(e.target.value)}
                  className="elevated-surface mono w-28 rounded px-1.5 py-1 text-[10px]"
                />
                <button
                  type="button"
                  title="Rename file"
                  onClick={() => {
                    if (!renameTarget.trim()) return;
                    void studioApi.renameWorkspaceFile(activeTab.path, renameTarget.trim()).then((r) => {
                      setTabs((prev) =>
                        prev.map((t) => (t.path === r.oldPath ? { ...t, path: r.newPath } : t))
                      );
                      setActivePath(r.newPath);
                      setRenameTarget('');
                      refreshTree();
                    });
                  }}
                  className="elevated-surface rounded p-1"
                >
                  <FolderEdit className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={revertActive}
                  className="elevated-surface flex items-center gap-1 rounded px-2 py-1 text-[11px]"
                >
                  <RotateCcw className="h-3 w-3" /> Revert
                </button>
                <button
                  type="button"
                  onClick={() => void saveActive()}
                  className="flex items-center gap-1 rounded bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-semibold text-black"
                >
                  <Save className="h-3 w-3" /> Save
                </button>
              </div>
            ) : null}
          </div>

          {editorStatus ? (
            <div className="mono border-b border-[var(--border-subtle)] bg-emerald-500/10 px-3 py-1 text-[10px] text-emerald-300">
              {editorStatus}
            </div>
          ) : null}

          <div className="min-h-0 flex-1">
            {activeTab ? (
              <Editor
                height="100%"
                language={detectLanguage(activeTab.path)}
                theme={theme === 'dark' ? 'vs-dark' : 'light'}
                value={activeTab.content}
                onChange={(val) =>
                  setTabs((prev) =>
                    prev.map((t) => (t.path === activeTab.path ? { ...t, content: val ?? '' } : t))
                  )
                }
                options={{ minimap: { enabled: false }, fontSize: 12, wordWrap: 'on' }}
              />
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-[var(--text-muted)]">
                Select a workspace file from the File Explorer to open in Monaco Editor.
              </div>
            )}
          </div>
        </div>

        <section className="panel-surface flex h-48 flex-col rounded p-3 text-xs">
          <form onSubmit={handleTerminalSubmit} className="mb-2 flex items-center gap-2">
            <Terminal className="h-4 w-4 text-[var(--accent-info)]" />
            <input
              type="text"
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              placeholder="Run project command (e.g. pytest, npm test, python -m ml.train)"
              className="elevated-surface mono flex-1 rounded px-2.5 py-1"
            />
            <button
              type="submit"
              className="rounded bg-sky-500 px-3 py-1 font-semibold text-black"
            >
              Execute
            </button>
          </form>

          <div className="mono flex-1 overflow-y-auto text-[11px]">
            {terminalLogs.map((entry, idx) => (
              <div key={idx} className="mb-2 border-b border-[var(--border-subtle)]/40 pb-2">
                <div className="flex items-center justify-between text-[var(--accent-primary)]">
                  <span>$ {entry.cmd}</span>
                  <span>exit {entry.exitCode}</span>
                </div>
                {entry.needsApproval ? (
                  <div className="mt-1 flex items-center gap-2 text-amber-300">
                    <span>{entry.stderr}</span>
                    <button
                      type="button"
                      onClick={() => void runCommand(entry.cmd, true)}
                      className="rounded bg-amber-400 px-2 py-0.5 text-[10px] font-bold text-black"
                    >
                      Approve &amp; Run
                    </button>
                  </div>
                ) : null}
                {entry.stdout ? <pre className="whitespace-pre-wrap">{entry.stdout}</pre> : null}
                {!entry.needsApproval && entry.stderr ? (
                  <pre className="whitespace-pre-wrap text-red-400">{entry.stderr}</pre>
                ) : null}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
