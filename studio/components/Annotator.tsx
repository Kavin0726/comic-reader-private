import { useRef, useState, type MouseEvent } from 'react';
import type { DatasetItemRecord } from '../api/client.ts';
import type { MlSystemId } from '../types/studio.ts';

interface BoxAnn {
  label: string;
  identity: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PolygonAnn {
  label: string;
  points: { x: number; y: number }[];
}

interface DialogueBubbleAnn {
  id: string;
  ocrText: string;
  correctedText: string;
  readingOrder: number;
  speaker: string;
  bubbleType: string;
  visualEmotion: string;
  textEmotion: string;
}

interface AnnotatorProps {
  readonly mlSystem: MlSystemId;
  readonly datasetId: string;
  readonly version: string;
  readonly item: DatasetItemRecord;
  readonly onSave: (annotations: Record<string, unknown>) => Promise<void>;
}

const VISION_LABELS = [
  'panel',
  'character',
  'speech_bubble',
  'thought_bubble',
  'narration_box',
  'sfx'
];
const EMOTIONS = ['neutral', 'happy', 'sad', 'angry', 'excited', 'fearful', 'whispered', 'intense'];

export function DatasetAnnotator({ mlSystem, datasetId, version, item, onSave }: AnnotatorProps) {
  const fileUrl = `/api/studio/datasets/${datasetId}/items/${item.id}/file?version=${encodeURIComponent(version)}`;

  if (mlSystem === 'comic_understanding') {
    return <VisionAnnotator item={item} imageUrl={fileUrl} onSave={onSave} />;
  }
  if (mlSystem === 'dialogue_attribution') {
    return <DialogueAnnotator item={item} imageUrl={fileUrl} onSave={onSave} />;
  }
  return <VoiceAnnotator item={item} audioUrl={fileUrl} onSave={onSave} />;
}

function VisionAnnotator({
  item,
  imageUrl,
  onSave
}: {
  item: DatasetItemRecord;
  imageUrl: string;
  onSave: (a: Record<string, unknown>) => Promise<void>;
}) {
  const initialBoxes = (item.annotations.boxes as BoxAnn[] | undefined) ?? [];
  const initialPolys = (item.annotations.polygons as PolygonAnn[] | undefined) ?? [];

  const [boxes, setBoxes] = useState<BoxAnn[]>(initialBoxes);
  const [polygons, setPolygons] = useState<PolygonAnn[]>(initialPolys);
  const [mode, setMode] = useState<'bbox' | 'polygon'>('bbox');
  const [label, setLabel] = useState('panel');
  const [identity, setIdentity] = useState('');
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [draftPoly, setDraftPoly] = useState<{ x: number; y: number }[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);

  const normCoords = (e: MouseEvent) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, Number(((e.clientX - rect.left) / rect.width).toFixed(4)))),
      y: Math.max(0, Math.min(1, Number(((e.clientY - rect.top) / rect.height).toFixed(4))))
    };
  };

  const handleMouseDown = (e: MouseEvent) => {
    const pt = normCoords(e);
    if (mode === 'bbox') {
      setDragStart(pt);
    } else {
      setDraftPoly((prev) => [...prev, pt]);
    }
  };

  const handleMouseUp = (e: MouseEvent) => {
    if (mode !== 'bbox' || !dragStart) return;
    const end = normCoords(e);
    const x = Math.min(dragStart.x, end.x);
    const y = Math.min(dragStart.y, end.y);
    const w = Math.abs(end.x - dragStart.x);
    const h = Math.abs(end.y - dragStart.y);
    setDragStart(null);
    if (w >= 0.015 && h >= 0.015) {
      setBoxes((prev) => [...prev, { label, identity: identity.trim(), x, y, w, h }]);
    }
  };

  const commitPolygon = () => {
    if (draftPoly.length < 3) return;
    setPolygons((prev) => [...prev, { label, points: draftPoly }]);
    setDraftPoly([]);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <select
          value={mode}
          onChange={(e) => setMode(e.target.value as 'bbox' | 'polygon')}
          className="elevated-surface rounded px-2 py-1"
        >
          <option value="bbox">Draw Bounding Box</option>
          <option value="polygon">Draw Polygon</option>
        </select>
        <select
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          className="elevated-surface rounded px-2 py-1"
        >
          {VISION_LABELS.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
        <input
          type="text"
          placeholder="Character identity (optional)"
          value={identity}
          onChange={(e) => setIdentity(e.target.value)}
          className="elevated-surface rounded px-2 py-1"
        />
        {mode === 'polygon' && draftPoly.length >= 3 ? (
          <button
            type="button"
            onClick={commitPolygon}
            className="rounded bg-sky-500 px-2.5 py-1 font-medium text-black"
          >
            Finish Polygon ({draftPoly.length} pts)
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => void onSave({ boxes, polygons })}
          className="ml-auto rounded bg-[var(--accent-primary)] px-3 py-1 font-semibold text-black"
        >
          Save Versioned Annotation ({boxes.length} boxes, {polygons.length} polys)
        </button>
      </div>

      {item.meta.mediaType === 'image' ? (
        <div
          ref={containerRef}
          onMouseDown={handleMouseDown}
          onMouseUp={handleMouseUp}
          className="relative inline-block max-w-md cursor-crosshair select-none border border-[var(--border-subtle)]"
        >
          <img src={imageUrl} alt={item.filename} className="block w-full" draggable={false} />
          <svg
            viewBox="0 0 1 1"
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-0 h-full w-full"
          >
            {boxes.map((b, i) => (
              <rect
                key={i}
                x={b.x}
                y={b.y}
                width={b.w}
                height={b.h}
                fill="rgba(249, 115, 22, 0.14)"
                stroke="#f97316"
                strokeWidth="0.005"
              />
            ))}
            {polygons.map((poly, i) => (
              <polygon
                key={i}
                points={poly.points.map((p) => `${p.x},${p.y}`).join(' ')}
                fill="rgba(56, 189, 248, 0.14)"
                stroke="#38bdf8"
                strokeWidth="0.005"
              />
            ))}
          </svg>
        </div>
      ) : (
        <div className="text-xs text-[var(--text-muted)]">Preview unavailable for non-image file.</div>
      )}

      {boxes.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {boxes.map((b, idx) => (
            <span key={idx} className="elevated-surface mono flex items-center gap-1.5 rounded px-2 py-0.5">
              {b.label}
              {b.identity ? `(${b.identity})` : ''}
              <button
                type="button"
                onClick={() => setBoxes((prev) => prev.filter((_, j) => j !== idx))}
                className="text-red-400"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function DialogueAnnotator({
  item,
  imageUrl,
  onSave
}: {
  item: DatasetItemRecord;
  imageUrl: string;
  onSave: (a: Record<string, unknown>) => Promise<void>;
}) {
  const [bubbles, setBubbles] = useState<DialogueBubbleAnn[]>(
    (item.annotations.bubbles as DialogueBubbleAnn[] | undefined) ?? []
  );

  const addBubble = () => {
    setBubbles((prev) => [
      ...prev,
      {
        id: `b-${prev.length + 1}`,
        ocrText: '',
        correctedText: '',
        readingOrder: prev.length + 1,
        speaker: '',
        bubbleType: 'speech',
        visualEmotion: 'neutral',
        textEmotion: 'neutral'
      }
    ]);
  };

  const updateBubble = (idx: number, patch: Partial<DialogueBubbleAnn>) => {
    setBubbles((prev) => prev.map((b, i) => (i === idx ? { ...b, ...patch } : b)));
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
      {item.meta.mediaType === 'image' ? (
        <img
          src={imageUrl}
          alt={item.filename}
          className="w-full rounded border border-[var(--border-subtle)]"
        />
      ) : null}
      <div className="flex flex-col gap-2 text-xs">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={addBubble}
            className="elevated-surface rounded px-3 py-1.5 font-medium"
          >
            + Add Dialogue / Bubble Entry
          </button>
          <button
            type="button"
            onClick={() =>
              void onSave({
                bubbles,
                readingOrder: bubbles.map((b) => ({ id: b.id, order: b.readingOrder }))
              })
            }
            className="rounded bg-[var(--accent-primary)] px-3 py-1.5 font-semibold text-black"
          >
            Save Dialogue Corrections
          </button>
        </div>

        {bubbles.map((b, idx) => (
          <div key={b.id} className="elevated-surface grid gap-2 rounded p-2.5 md:grid-cols-2">
            <input
              type="text"
              placeholder="OCR Extracted Text"
              value={b.ocrText}
              onChange={(e) => updateBubble(idx, { ocrText: e.target.value })}
              className="panel-surface rounded px-2 py-1"
            />
            <input
              type="text"
              placeholder="Corrected Ground Truth Text"
              value={b.correctedText}
              onChange={(e) => updateBubble(idx, { correctedText: e.target.value })}
              className="panel-surface rounded px-2 py-1"
            />
            <input
              type="text"
              placeholder="Character Speaker"
              value={b.speaker}
              onChange={(e) => updateBubble(idx, { speaker: e.target.value })}
              className="panel-surface rounded px-2 py-1"
            />
            <div className="flex gap-1.5">
              <input
                type="number"
                min={1}
                value={b.readingOrder}
                onChange={(e) => updateBubble(idx, { readingOrder: Number(e.target.value) || 1 })}
                className="panel-surface w-16 rounded px-2 py-1"
                title="Reading Order"
              />
              <select
                value={b.bubbleType}
                onChange={(e) => updateBubble(idx, { bubbleType: e.target.value })}
                className="panel-surface flex-1 rounded px-2 py-1"
              >
                <option value="speech">speech</option>
                <option value="thought">thought</option>
                <option value="narration">narration</option>
                <option value="sfx">sfx</option>
              </select>
              <select
                value={b.textEmotion}
                onChange={(e) => updateBubble(idx, { textEmotion: e.target.value })}
                className="panel-surface flex-1 rounded px-2 py-1"
              >
                {EMOTIONS.map((em) => (
                  <option key={em} value={em}>
                    Text: {em}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function VoiceAnnotator({
  item,
  audioUrl,
  onSave
}: {
  item: DatasetItemRecord;
  audioUrl: string;
  onSave: (a: Record<string, unknown>) => Promise<void>;
}) {
  const [speaker, setSpeaker] = useState(String(item.annotations.speaker ?? ''));
  const [transcript, setTranscript] = useState(String(item.annotations.transcript ?? ''));
  const [language, setLanguage] = useState(String(item.annotations.language ?? 'en'));
  const [emotion, setEmotion] = useState(String(item.annotations.emotion ?? 'neutral'));
  const [consentConfirmed, setConsentConfirmed] = useState(
    Boolean(item.annotations.consentConfirmed)
  );

  return (
    <div className="flex flex-col gap-3 text-xs">
      {item.meta.mediaType === 'audio' ? (
        <div className="elevated-surface flex flex-col gap-2 rounded p-3">
          <audio controls src={audioUrl} className="w-full" />
          <div className="mono text-[11px] text-[var(--text-muted)]">
            Sample Rate: {String(item.meta.sampleRate ?? '?')} Hz · Duration:{' '}
            {String(item.meta.durationSec ?? '?')} s · SNR: {String(item.meta.snrDb ?? '?')} dB
          </div>
        </div>
      ) : null}

      <div className="grid gap-2 md:grid-cols-3">
        <input
          type="text"
          placeholder="Speaker Identity"
          value={speaker}
          onChange={(e) => setSpeaker(e.target.value)}
          className="elevated-surface rounded px-2.5 py-1.5"
        />
        <input
          type="text"
          placeholder="Language (e.g. en, ja)"
          value={language}
          onChange={(e) => setLanguage(e.target.value)}
          className="elevated-surface rounded px-2.5 py-1.5"
        />
        <select
          value={emotion}
          onChange={(e) => setEmotion(e.target.value)}
          className="elevated-surface rounded px-2.5 py-1.5"
        >
          {EMOTIONS.map((em) => (
            <option key={em} value={em}>
              {em}
            </option>
          ))}
        </select>
      </div>

      <textarea
        rows={3}
        placeholder="Transcript of recorded sample"
        value={transcript}
        onChange={(e) => setTranscript(e.target.value)}
        className="elevated-surface rounded p-2.5"
      />

      <div className="flex items-center justify-between">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={consentConfirmed}
            onChange={(e) => setConsentConfirmed(e.target.checked)}
          />
          <span>Speaker permission &amp; consent verified (non-deceptive usage)</span>
        </label>
        <button
          type="button"
          onClick={() =>
            void onSave({ speaker, transcript, language, emotion, consentConfirmed })
          }
          className="rounded bg-[var(--accent-primary)] px-3 py-1.5 font-semibold text-black"
        >
          Save Voice Annotation
        </button>
      </div>
    </div>
  );
}
