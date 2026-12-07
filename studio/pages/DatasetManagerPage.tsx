import { CheckCircle2, Download, FolderSearch, Layers, Scissors, Sparkles, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { studioApi, type DatasetItemRecord } from '../api/client.ts';
import { DatasetAnnotator } from '../components/Annotator.tsx';
import { ML_SYSTEM_META, type MlSystemId } from '../types/studio.ts';

interface DatasetManagerPageProps {
  readonly activeSystem: MlSystemId;
}

export function DatasetManagerPage({ activeSystem }: DatasetManagerPageProps) {
  const [datasets, setDatasets] = useState<Record<string, unknown>[]>([]);
  const [candidates, setCandidates] = useState<
    { path: string; name: string; fileCount: number; extensions: Record<string, number>; sampleFiles: string[] }[]
  >([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedVer, setSelectedVer] = useState<string | undefined>(undefined);
  const [detail, setDetail] = useState<{
    dataset: Record<string, unknown>;
    activeVersion: Record<string, unknown>;
    versions: Record<string, unknown>[];
    manifest: { items: DatasetItemRecord[] };
  } | null>(null);
  const [activeItemIdx, setActiveItemIdx] = useState(0);
  const [validation, setValidation] = useState<{
    totalItems: number;
    duplicateCount: number;
    issueCount: number;
    issues: { item: string; severity: string; message: string }[];
    classDistribution: Record<string, number>;
    imbalanceRatio: number;
  } | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [splitSeed, setSplitSeed] = useState(42);
  const [statusMsg, setStatusMsg] = useState('');

  const refreshList = async () => {
    const res = await studioApi.listDatasets(activeSystem);
    setDatasets(res.datasets);
  };

  useEffect(() => {
    setSelectedId(null);
    setDetail(null);
    setValidation(null);
    void refreshList();
  }, [activeSystem]);

  const loadDetail = async (id: string, version?: string) => {
    setSelectedId(id);
    setSelectedVer(version);
    const d = await studioApi.getDatasetDetail(id, version);
    setDetail(d);
    setActiveItemIdx(0);
  };

  const handleScanRepo = async () => {
    const res = await studioApi.discoverDatasets();
    setCandidates(res.candidates);
    setStatusMsg(`Discovered ${res.candidates.length} workspace folder candidate(s).`);
  };

  const handleUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const form = new FormData();
    form.append('name', uploadName.trim() || `${activeSystem}_dataset`);
    form.append('ml_system', activeSystem);
    for (const f of Array.from(files)) {
      form.append('files', f);
    }
    setStatusMsg('Uploading and indexing SHA256 hashes...');
    try {
      const res = await studioApi.uploadDataset(form);
      setUploadName('');
      setStatusMsg(
        `Uploaded ${res.itemCount} file(s) (${res.version}). Rejected: ${res.rejected.length}.`
      );
      await refreshList();
      await loadDetail(res.datasetId, res.version);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Upload failed');
    }
  };

  const activeItem = detail?.manifest.items[activeItemIdx];

  return (
    <div className="flex flex-col gap-4">
      <div className="panel-surface flex flex-wrap items-center justify-between gap-3 rounded p-4">
        <div>
          <h2 className="text-sm font-bold">{ML_SYSTEM_META[activeSystem].title} — Datasets</h2>
          <p className="text-xs text-[var(--text-muted)]">
            Upload, discover without duplicating, annotate, validate, split &amp; version datasets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <input
            type="text"
            placeholder="Dataset Name"
            value={uploadName}
            onChange={(e) => setUploadName(e.target.value)}
            className="elevated-surface rounded px-2.5 py-1.5"
          />
          <label className="flex cursor-pointer items-center gap-1.5 rounded bg-[var(--accent-primary)] px-3 py-1.5 font-semibold text-black">
            <Upload className="h-3.5 w-3.5" />
            <span>Upload Files / ZIP / CBZ</span>
            <input
              type="file"
              multiple
              accept=".jpg,.jpeg,.png,.webp,.jp2,.wav,.flac,.txt,.json,.csv,.zip,.cbz"
              onChange={(e) => void handleUpload(e.target.files)}
              hidden
            />
          </label>
          <button
            type="button"
            onClick={() => void handleScanRepo()}
            className="elevated-surface flex items-center gap-1.5 rounded px-3 py-1.5 font-medium hover:border-[var(--accent-info)]"
          >
            <FolderSearch className="h-3.5 w-3.5" />
            <span>Discover Existing Repo Data</span>
          </button>
        </div>
      </div>

      {statusMsg ? (
        <div className="elevated-surface mono rounded px-3 py-2 text-xs text-sky-300">
          {statusMsg}
        </div>
      ) : null}

      {candidates.length > 0 ? (
        <div className="panel-surface rounded p-3 text-xs">
          <div className="mb-2 font-semibold">Discovered Workspace Folders (No File Duplication)</div>
          <div className="grid gap-2 md:grid-cols-2">
            {candidates.map((c) => (
              <div
                key={c.path}
                className="elevated-surface flex items-center justify-between rounded p-2.5"
              >
                <div>
                  <div className="font-semibold">{c.name} ({c.fileCount} files)</div>
                  <div className="mono text-[10px] text-[var(--text-muted)]">{c.path}</div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void studioApi
                      .registerRepoDataset({
                        name: `Repo: ${c.name}`,
                        ml_system: activeSystem,
                        directory_path: c.path
                      })
                      .then(async (res) => {
                        setStatusMsg(`Registered "${c.name}" (${res.itemCount} items)`);
                        await refreshList();
                        await loadDetail(res.datasetId, res.version);
                      })
                  }
                  className="rounded bg-sky-500 px-2.5 py-1 font-medium text-black"
                >
                  Register
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[270px_1fr]">
        <aside className="panel-surface flex flex-col gap-2 rounded p-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Workspace Datasets ({datasets.length})
          </div>
          {datasets.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">No datasets registered for this ML system yet.</p>
          ) : (
            datasets.map((ds) => {
              const id = String(ds.id);
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => void loadDetail(id)}
                  className={`rounded p-2.5 text-left text-xs ${
                    selectedId === id
                      ? 'bg-[var(--accent-primary)]/15 text-[var(--accent-primary)] ring-1 ring-[var(--accent-primary)]/40'
                      : 'elevated-surface hover:border-[var(--accent-info)]'
                  }`}
                >
                  <div className="font-semibold">{String(ds.name)}</div>
                  <div className="mono text-[10px] text-[var(--text-muted)]">
                    {String(ds.item_count)} items · {String(ds.source_type)}
                  </div>
                </button>
              );
            })
          )}
        </aside>

        {detail ? (
          <div className="panel-surface flex flex-col gap-4 rounded p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 text-xs">
              <div>
                <h3 className="text-sm font-bold">{String(detail.dataset.name)}</h3>
                <div className="mono text-[11px] text-[var(--text-muted)]">
                  Active Version: {String(detail.activeVersion.version)} ({String(detail.activeVersion.stage)})
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={selectedVer ?? String(detail.activeVersion.version)}
                  onChange={(e) => void loadDetail(String(detail.dataset.id), e.target.value)}
                  className="elevated-surface rounded px-2 py-1"
                >
                  {detail.versions.map((v) => (
                    <option key={String(v.id)} value={String(v.version)}>
                      {String(v.version)} ({String(v.stage)})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    void studioApi
                      .validateDataset(String(detail.dataset.id), selectedVer)
                      .then(setValidation)
                  }
                  className="elevated-surface flex items-center gap-1 rounded px-2.5 py-1"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Validate</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void studioApi
                      .deduplicateDataset(String(detail.dataset.id))
                      .then(async (res) => {
                        setStatusMsg(`Removed ${res.removedDuplicates} duplicates → ${res.newVersion}`);
                        await loadDetail(res.datasetId, res.newVersion);
                      })
                  }
                  className="elevated-surface flex items-center gap-1 rounded px-2.5 py-1"
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span>Dedupe</span>
                </button>
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    value={splitSeed}
                    onChange={(e) => setSplitSeed(Number(e.target.value) || 42)}
                    className="elevated-surface w-14 rounded px-1.5 py-1"
                    title="Random Seed"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      void studioApi
                        .splitDataset(String(detail.dataset.id), {
                          train_ratio: 0.7,
                          val_ratio: 0.2,
                          test_ratio: 0.1,
                          seed: splitSeed
                        })
                        .then(async (res) => {
                          setStatusMsg(`Split (${JSON.stringify(res.splits)}) → ${res.newVersion}`);
                          await loadDetail(res.datasetId, res.newVersion);
                        })
                    }
                    className="elevated-surface flex items-center gap-1 rounded px-2.5 py-1"
                  >
                    <Scissors className="h-3.5 w-3.5" />
                    <span>70/20/10 Split</span>
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void studioApi
                      .augmentDataset(String(detail.dataset.id), {
                        horizontal_flip: true,
                        brightness_factor: 1.12
                      })
                      .then(async (res) => {
                        setStatusMsg(`Augmented +${res.augmentedAdded} items → ${res.newVersion}`);
                        await loadDetail(res.datasetId, res.newVersion);
                      })
                  }
                  className="elevated-surface flex items-center gap-1 rounded px-2.5 py-1"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Augment</span>
                </button>
                <a
                  href={`/api/studio/datasets/${String(detail.dataset.id)}/export`}
                  className="elevated-surface flex items-center gap-1 rounded px-2.5 py-1"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Export ZIP</span>
                </a>
              </div>
            </div>

            {validation ? (
              <div className="elevated-surface rounded p-3 text-xs">
                <div className="font-semibold">
                  Validation Report: {validation.totalItems} items · Duplicates:{' '}
                  {validation.duplicateCount} · Issues: {validation.issueCount} · Imbalance Ratio:{' '}
                  {validation.imbalanceRatio}x
                </div>
                <div className="mono mt-1 text-[11px] text-[var(--text-muted)]">
                  Classes: {JSON.stringify(validation.classDistribution)}
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap gap-1.5">
              {detail.manifest.items.map((it, idx) => (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => setActiveItemIdx(idx)}
                  className={`mono rounded px-2 py-1 text-[11px] ${
                    idx === activeItemIdx
                      ? 'bg-[var(--accent-primary)] text-black font-semibold'
                      : 'elevated-surface text-[var(--text-muted)]'
                  }`}
                >
                  {it.filename} [{it.split}]
                </button>
              ))}
            </div>

            {activeItem ? (
              <DatasetAnnotator
                key={`${activeItem.id}-${String(detail.activeVersion.version)}`}
                mlSystem={activeSystem}
                datasetId={String(detail.dataset.id)}
                version={String(detail.activeVersion.version)}
                item={activeItem}
                onSave={async (annotations) => {
                  const res = await studioApi.saveItemAnnotation(
                    String(detail.dataset.id),
                    activeItem.id,
                    annotations
                  );
                  setStatusMsg(`Saved annotation → created version ${res.newVersion}`);
                  await loadDetail(res.datasetId, res.newVersion);
                }}
              />
            ) : null}
          </div>
        ) : (
          <div className="panel-surface flex items-center justify-center rounded p-10 text-xs text-[var(--text-muted)]">
            Select or upload a dataset on the left to inspect samples and launch annotations.
          </div>
        )}
      </div>
    </div>
  );
}
