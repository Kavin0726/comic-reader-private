import { Download, Mic, PackageCheck, ShieldCheck, Volume2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { studioApi } from '../api/client.ts';
import { ML_SYSTEM_META, type MlSystemId } from '../types/studio.ts';

export function RegistryPage({ activeSystem }: { readonly activeSystem: MlSystemId }) {
  const [models, setModels] = useState<Record<string, unknown>[]>([]);
  const [version, setVersion] = useState('v1.0.0');
  const [architecture, setArchitecture] = useState('DepthwiseSeparableFPNDetector');
  const [ckptPath, setCkptPath] = useState('ml/checkpoints/comic_detector.pt');
  const [statusMsg, setStatusMsg] = useState('');

  // Per-Comic Isolated Voice Vault state
  const [vaults, setVaults] = useState<Record<string, unknown>[]>([]);
  const [comicId, setComicId] = useState('comic-a');
  const [comicTitle, setComicTitle] = useState('Aegis Sentinel #01');
  const [charName, setCharName] = useState('Character 1');
  const [language, setLanguage] = useState('en');
  const [consent, setConsent] = useState(false);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [synthText, setSynthText] = useState('We must stabilize the core before it collapses!');
  const [synthEmotion, setSynthEmotion] = useState('intense');
  const [synthAudioUrl, setSynthAudioUrl] = useState('');
  const [synthInfo, setSynthInfo] = useState('');

  const refresh = () => {
    void studioApi.listRegistry(activeSystem).then((r) => setModels(r.models));
    void studioApi.listVoiceVaults().then((r) => setVaults(r.profiles));
  };

  useEffect(() => {
    setCkptPath(
      activeSystem === 'comic_understanding'
        ? 'ml/checkpoints/comic_detector.pt'
        : activeSystem === 'dialogue_attribution'
          ? 'ml/checkpoints/character_dialogue_model.pt'
          : 'ml/checkpoints/voice_emotion_converter.pt'
    );
    refresh();
  }, [activeSystem]);

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await studioApi.registerModel({
        ml_system: activeSystem,
        version,
        architecture,
        checkpoint_path: ckptPath
      });
      setStatusMsg(`Registered ${r.modelId} as Experimental.`);
      refresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Registration failed');
    }
  };

  const handleCreateVault = async (e: FormEvent) => {
    e.preventDefault();
    if (!audioFile) {
      setStatusMsg('Select a permitted WAV/FLAC/OGG voice sample.');
      return;
    }
    const form = new FormData();
    form.append('comic_id', comicId);
    form.append('comic_title', comicTitle);
    form.append('character_name', charName);
    form.append('language', language);
    form.append('consent_confirmed', String(consent));
    form.append('audio', audioFile);
    try {
      await studioApi.createVoiceProfile(form);
      setStatusMsg(`Registered isolated voice profile: ${comicId} / ${charName}.`);
      refresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Vault creation failed');
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {statusMsg ? (
        <div className="elevated-surface mono rounded px-3 py-2 text-xs text-sky-300">
          {statusMsg}
        </div>
      ) : null}

      <section className="panel-surface flex flex-col gap-3 rounded p-4 text-xs">
        <div className="flex items-center gap-2">
          <PackageCheck className="h-4 w-4 text-[var(--accent-primary)]" />
          <h2 className="text-sm font-bold">{ML_SYSTEM_META[activeSystem].title} — Model Registry</h2>
        </div>

        <form onSubmit={(e) => void handleRegister(e)} className="grid gap-2 md:grid-cols-4">
          <input
            type="text"
            value={version}
            onChange={(e) => setVersion(e.target.value)}
            placeholder="Version (e.g. v1.0.0)"
            className="elevated-surface rounded px-2.5 py-1.5"
          />
          <input
            type="text"
            value={architecture}
            onChange={(e) => setArchitecture(e.target.value)}
            placeholder="Architecture"
            className="elevated-surface rounded px-2.5 py-1.5"
          />
          <input
            type="text"
            value={ckptPath}
            onChange={(e) => setCkptPath(e.target.value)}
            placeholder="Checkpoint Path (.pt)"
            className="elevated-surface mono rounded px-2.5 py-1.5"
          />
          <button
            type="submit"
            className="rounded bg-[var(--accent-primary)] px-3 py-1.5 font-semibold text-black"
          >
            Register Checkpoint
          </button>
        </form>

        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                <th className="py-1.5">Version</th>
                <th>Architecture</th>
                <th>Status</th>
                <th>Checkpoint</th>
                <th className="text-right">Workflow Controls</th>
              </tr>
            </thead>
            <tbody>
              {models.map((m) => {
                const id = String(m.id);
                const st = String(m.status);
                return (
                  <tr key={id} className="border-b border-[var(--border-subtle)]/40">
                    <td className="mono py-2 font-semibold">{String(m.version)}</td>
                    <td>{String(m.architecture)}</td>
                    <td>
                      <span
                        className={`mono rounded px-1.5 py-0.5 text-[10px] ${
                          st === 'Deployed'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                        }`}
                      >
                        {st}
                      </span>
                    </td>
                    <td className="mono max-w-xs truncate">{String(m.checkpoint_path)}</td>
                    <td className="flex justify-end gap-1.5 py-2">
                      {(['Evaluated', 'Approved', 'Archived'] as const).map((nextSt) => (
                        <button
                          key={nextSt}
                          type="button"
                          onClick={() =>
                            void studioApi.promoteModel(id, nextSt, false).then(() => refresh())
                          }
                          className="elevated-surface rounded px-2 py-0.5 text-[11px]"
                        >
                          {nextSt}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          if (!window.confirm(`Approve deploying ${String(m.version)} to active PanelFlow inference?`)) {
                            return;
                          }
                          void studioApi
                            .promoteModel(id, 'Deployed', true)
                            .then(() => {
                              setStatusMsg(`Deployed ${String(m.version)} after explicit confirmation.`);
                              refresh();
                            });
                        }}
                        className="rounded bg-emerald-500 px-2 py-0.5 text-[11px] font-semibold text-black"
                      >
                        Deploy
                      </button>
                      <a
                        href={`/api/studio/registry/${id}/export`}
                        className="elevated-surface flex items-center gap-1 rounded px-2 py-0.5 text-[11px]"
                      >
                        <Download className="h-3 w-3" /> .pt
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel-surface flex flex-col gap-3 rounded p-4 text-xs">
        <div className="flex items-center gap-2">
          <Mic className="h-4 w-4 text-[var(--accent-info)]" />
          <h3 className="text-sm font-bold">
            Comic-Isolated Voice Vaults &amp; Expressive TTS Bench (Model 3)
          </h3>
        </div>
        <p className="text-[var(--text-muted)]">
          Profiles are isolated strictly by <code>comic_id</code> + <code>character_name</code>. Comic A&apos;s
          Character 1 never shares voice identity with Comic B&apos;s Character 1.
        </p>

        <form onSubmit={(e) => void handleCreateVault(e)} className="elevated-surface grid gap-2 rounded p-3 md:grid-cols-3">
          <input
            type="text"
            value={comicId}
            onChange={(e) => setComicId(e.target.value)}
            placeholder="Comic ID (e.g. comic-a)"
            className="panel-surface mono rounded px-2 py-1.5"
          />
          <input
            type="text"
            value={comicTitle}
            onChange={(e) => setComicTitle(e.target.value)}
            placeholder="Comic Title"
            className="panel-surface rounded px-2 py-1.5"
          />
          <input
            type="text"
            value={charName}
            onChange={(e) => setCharName(e.target.value)}
            placeholder="Character Name"
            className="panel-surface rounded px-2 py-1.5"
          />
          <input
            type="text"
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            placeholder="Language (en)"
            className="panel-surface rounded px-2 py-1.5"
          />
          <input
            type="file"
            accept=".wav,.flac,.ogg,.mp3,.webm"
            onChange={(e) => setAudioFile(e.target.files?.[0] ?? null)}
            className="panel-surface rounded px-2 py-1"
          />
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span><ShieldCheck className="inline h-3.5 w-3.5 text-emerald-400" /> Permitted voice consent</span>
          </label>
          <button
            type="submit"
            className="md:col-span-3 rounded bg-sky-500 px-3 py-1.5 font-semibold text-black"
          >
            Extract Speaker Embedding &amp; Create Isolated Vault Profile
          </button>
        </form>

        <div className="elevated-surface flex flex-col gap-2 rounded p-3">
          <div className="font-semibold">Synthesize Novel Dialogue Text (TTS Test)</div>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={synthText}
              onChange={(e) => setSynthText(e.target.value)}
              className="panel-surface flex-1 rounded px-2.5 py-1.5"
            />
            <select
              value={synthEmotion}
              onChange={(e) => setSynthEmotion(e.target.value)}
              className="panel-surface rounded px-2.5 py-1.5"
            >
              {['neutral', 'happy', 'sad', 'angry', 'excited', 'fearful', 'whispered', 'intense'].map((e) => (
                <option key={e} value={e}>{e}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                void studioApi
                  .synthesizeSpeech({ comic_id: comicId, character_name: charName, text: synthText, emotion: synthEmotion })
                  .then((r) => {
                    setSynthAudioUrl(r.audioUrl);
                    setSynthInfo(`Backend: ${r.synthesisBackend} · Latency: ${r.latencyMs}ms — ${r.warning}`);
                  })
                  .catch((err) => setSynthInfo(err instanceof Error ? err.message : 'Synth failed'))
              }
              className="flex items-center gap-1 rounded bg-[var(--accent-primary)] px-3 py-1.5 font-semibold text-black"
            >
              <Volume2 className="h-3.5 w-3.5" /> Generate Speech
            </button>
          </div>
          {synthInfo ? <div className="mono text-[11px] text-[var(--text-muted)]">{synthInfo}</div> : null}
          {synthAudioUrl ? <audio controls src={synthAudioUrl} className="w-full" /> : null}
        </div>

        <div className="grid gap-2 md:grid-cols-2">
          {vaults.map((v) => (
            <div key={String(v.id)} className="elevated-surface rounded p-2.5">
              <div className="font-semibold">
                {String(v.character_name)} <span className="mono text-[10px] text-[var(--accent-primary)]">[{String(v.comic_id)}]</span>
              </div>
              <div className="mono text-[10px] text-[var(--text-muted)]">
                SR: {String(v.sample_rate)}Hz · SNR: {String(v.snr_db)}dB · Consent: {Boolean(v.consent_confirmed) ? 'Verified' : 'Missing'}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
