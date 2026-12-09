'use client';

import { useState } from 'react';
import { getFileChip } from '@/lib/fileChips';
import { DEMO_COUNT, DEMO_CREDITS, DEMO_FILES } from '@/lib/walkthrough/demoFiles';
import { DEMO_THUMBS } from './demoThumbs';

/** A private drag type, so only the library's cards can be dropped (a file from the desktop cannot). */
const DRAG_TYPE = 'application/x-stiko-demo';

/** A demo file's thumbnail, or a plain tile if it has none. */
function Thumb({ id, className }: { id: string; className: string }) {
  const thumb = DEMO_THUMBS[id];
  if (!thumb) return <span aria-hidden className={`block bg-stiko-idle ${className}`} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={thumb.src} alt="" width={240} height={180} draggable={false} className={`block bg-[#f0f0f0] object-cover ${className}`} />
  );
}

/**
 * Step 3's drop box and demo library (walkthrough spec §5). Only the demo files go in: they are
 * already in storage, and the server copies the ones added (at least two). Click a card, drag it,
 * or use Add all.
 */
export default function DemoUpload({
  added,
  onChange,
}: {
  added: string[];
  onChange: (next: string[]) => void;
}) {
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState(false);

  const add = (id: string) => {
    setRefused(false);
    if (!added.includes(id)) onChange([...added, id]);
  };
  const remove = (id: string) => onChange(added.filter((k) => k !== id));
  const addAll = () => {
    setRefused(false);
    onChange(DEMO_FILES.map((f) => f.id));
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setOver(false);
    const demo = DEMO_FILES.find((f) => f.id === e.dataTransfer.getData(DRAG_TYPE));
    if (demo) add(demo.id);
    else if (e.dataTransfer.files.length > 0) setRefused(true);
  };

  const inBox = DEMO_FILES.filter((f) => added.includes(f.id));
  const all = inBox.length === DEMO_COUNT;

  return (
    <div data-walkthrough="demo-drop" className="flex flex-col gap-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={`flex min-h-[124px] flex-col rounded-panel border-2 border-dashed p-3 transition duration-150 ${
          over ? 'border-stiko-primary bg-stiko-tint' : 'border-stiko-dashed bg-stiko-app'
        }`}
      >
        {inBox.length > 0 && (
          <ul className="grid grid-cols-3 gap-[6px]">
            {inBox.map((f) => (
              <li key={f.id} className="flex items-center gap-2 rounded-[10px] bg-white py-[5px] pl-[5px] pr-1 shadow-stiko-panel">
                <Thumb id={f.id} className="h-[27px] w-9 shrink-0 rounded-[6px]" />
                {/* A long name gives way in the middle, never at the extension: that is what tells the formats apart. */}
                <span title={f.name} className="flex min-w-0 flex-1 text-[12.5px] font-semibold text-stiko-ink">
                  <span className="truncate">{f.name.slice(0, f.name.lastIndexOf('.'))}</span>
                  <span className="shrink-0">{f.name.slice(f.name.lastIndexOf('.'))}</span>
                </span>
                <button
                  type="button"
                  onClick={() => remove(f.id)}
                  aria-label={`Remove ${f.name}`}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] text-stiko-muted transition hover:bg-stiko-app hover:text-stiko-ink"
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" aria-hidden>
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-1 flex-col items-center justify-center py-3 text-center">
          <p className="text-[14px] font-bold text-stiko-ink">{all ? 'All demo files added' : 'Drop demo files here'}</p>
          {!all && <p className="mt-[3px] text-[12.5px] text-stiko-muted">Drag at least two from the library below, or click one.</p>}
          {refused && (
            <p role="alert" className="mt-2 text-[12px] font-semibold text-[#B23A52]">
              In the walkthrough, use the demo files.
            </p>
          )}
        </div>
      </div>

      <div className="rounded-panel bg-stiko-app p-3">
        <div className="mb-[10px] flex items-center justify-between gap-3">
          <div>
            <p className="text-[12.5px] font-extrabold text-stiko-ink">Demo library</p>
            <p className="text-[11.5px] text-stiko-muted">Practice files for the walkthrough</p>
          </div>
          {!all && (
            <button
              type="button"
              onClick={addAll}
              className="h-8 shrink-0 rounded-[9px] px-3 text-[12px] font-bold text-stiko-primary transition hover:bg-white"
            >
              Add all
            </button>
          )}
        </div>
        <div className="grid grid-cols-3 gap-2">
          {DEMO_FILES.map((f) => {
            const chip = getFileChip(f.name, f.contentType);
            const isIn = added.includes(f.id);
            return (
              <button
                key={f.id}
                type="button"
                draggable={!isIn}
                disabled={isIn}
                aria-label={isIn ? `${f.name}, added` : `Add ${f.name}`}
                onDragStart={(e) => {
                  e.dataTransfer.setData(DRAG_TYPE, f.id);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onClick={() => add(f.id)}
                className={`flex items-center gap-[10px] rounded-[10px] bg-white p-[6px] text-left shadow-stiko-panel transition ${
                  isIn ? 'cursor-default opacity-50' : 'cursor-grab hover:-translate-y-px active:cursor-grabbing'
                }`}
              >
                <Thumb id={f.id} className="h-12 w-16 shrink-0 rounded-[7px]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-bold text-stiko-ink">{f.label}</span>
                  <span className="mt-[3px] flex items-center gap-[6px]">
                    <span
                      className="rounded-chip px-[5px] py-[2px] text-[9.5px] font-extrabold"
                      style={{ background: chip.bg, color: chip.text }}
                    >
                      {chip.label}
                    </span>
                    {isIn && <span className="text-[11px] text-stiko-muted">Added</span>}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
        <details className="mt-[10px] text-[11.5px] text-stiko-muted">
          <summary className="w-fit cursor-pointer select-none font-semibold transition hover:text-stiko-ink">Credits</summary>
          <ul className="mt-[6px] flex flex-col gap-[3px]">
            {DEMO_CREDITS.map((c) => (
              <li key={c.text}>
                <a href={c.href} target="_blank" rel="noopener noreferrer" className="transition hover:text-stiko-ink hover:underline">
                  {c.text}
                </a>
              </li>
            ))}
          </ul>
        </details>
      </div>
    </div>
  );
}
