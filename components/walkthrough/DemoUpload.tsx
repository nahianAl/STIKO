'use client';

import { useState } from 'react';
import { getFileChip } from '@/lib/fileChips';
import { DEMO_COUNT, DEMO_FILES, type DemoKind } from '@/lib/walkthrough/demoFiles';

/** A private drag type, so only the tray's cards can be dropped (a file from the desktop cannot). */
const DRAG_TYPE = 'application/x-stiko-demo';

/**
 * Step 3's drop box and demo tray (walkthrough spec §5). Only the four demo files go in: they are
 * already in storage, and the server copies them. Click a card, drag it, or use Add all.
 */
export default function DemoUpload({
  added,
  onChange,
}: {
  added: DemoKind[];
  onChange: (next: DemoKind[]) => void;
}) {
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState(false);

  const add = (id: DemoKind) => {
    setRefused(false);
    if (!added.includes(id)) onChange([...added, id]);
  };
  const remove = (id: DemoKind) => onChange(added.filter((k) => k !== id));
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
    <div data-walkthrough="demo-drop" className="grid grid-cols-[minmax(0,1fr)_220px] gap-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={`flex min-h-[220px] flex-col rounded-panel border-2 border-dashed p-3 transition duration-150 ${
          over ? 'border-stiko-primary bg-stiko-tint' : 'border-stiko-dashed bg-stiko-app'
        }`}
      >
        {inBox.length > 0 && (
          <ul className="flex flex-col gap-[6px]">
            {inBox.map((f) => {
              const chip = getFileChip(f.name, f.contentType);
              return (
                <li key={f.id} className="flex items-center gap-[10px] rounded-[10px] bg-white px-3 py-2 shadow-stiko-panel">
                  <span
                    className="rounded-chip px-[6px] py-[3px] text-[10px] font-extrabold"
                    style={{ background: chip.bg, color: chip.text }}
                  >
                    {chip.label}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-stiko-ink">{f.name}</span>
                  <button
                    type="button"
                    onClick={() => remove(f.id)}
                    aria-label={`Remove ${f.name}`}
                    className="flex h-6 w-6 items-center justify-center rounded-[7px] text-stiko-muted transition hover:bg-stiko-app hover:text-stiko-ink"
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" aria-hidden>
                      <path d="M6 6l12 12M18 6L6 18" />
                    </svg>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex flex-1 flex-col items-center justify-center py-4 text-center">
          <p className="text-[14px] font-bold text-stiko-ink">{all ? 'All four demo files added' : 'Drop demo files here'}</p>
          {!all && <p className="mt-[3px] text-[12.5px] text-stiko-muted">Drag them from the right, or click one.</p>}
          {refused && (
            <p role="alert" className="mt-2 text-[12px] font-semibold text-[#B23A52]">
              In the walkthrough, use the demo files.
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2 rounded-panel bg-stiko-app p-3">
        <div>
          <p className="text-[12.5px] font-extrabold text-stiko-ink">Demo files</p>
          <p className="text-[11.5px] text-stiko-muted">Practice files for the walkthrough</p>
        </div>
        {DEMO_FILES.map((f) => {
          const chip = getFileChip(f.name, f.contentType);
          const isIn = added.includes(f.id);
          return (
            <button
              key={f.id}
              type="button"
              draggable={!isIn}
              disabled={isIn}
              onDragStart={(e) => {
                e.dataTransfer.setData(DRAG_TYPE, f.id);
                e.dataTransfer.effectAllowed = 'copy';
              }}
              onClick={() => add(f.id)}
              className={`flex items-center gap-2 rounded-[10px] bg-white px-[10px] py-2 text-left shadow-stiko-panel transition ${
                isIn ? 'cursor-default opacity-50' : 'cursor-grab hover:-translate-y-px active:cursor-grabbing'
              }`}
            >
              <span
                className="rounded-chip px-[6px] py-[3px] text-[10px] font-extrabold"
                style={{ background: chip.bg, color: chip.text }}
              >
                {chip.label}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-bold text-stiko-ink">{f.label}</span>
                <span className="block truncate text-[11px] text-stiko-muted">{isIn ? 'Added' : f.name}</span>
              </span>
            </button>
          );
        })}
        {!all && (
          <button
            type="button"
            onClick={addAll}
            className="mt-1 h-8 rounded-[9px] text-[12px] font-bold text-stiko-primary transition hover:bg-white"
          >
            Add all
          </button>
        )}
      </div>
    </div>
  );
}
