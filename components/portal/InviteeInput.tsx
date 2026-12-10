'use client';

import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getInitials } from '@/lib/initials';
import { mentionLabel } from '@/lib/mentions';
import { MIN_SUGGEST_QUERY, currentAddress, pickIntoAddresses } from '@/lib/peopleSuggest';

interface Suggestion {
  name: string | null;
  email: string;
  company: string | null;
}

/**
 * The invite field: type a name or an email, pick someone suggested — a person
 * you already work with, someone you have invited before, or a colleague on
 * your work domain (see app/api/people/suggest) — or just type a new address.
 *
 * A pick only fills the field in. It stays editable afterwards — a suggestion
 * is a default, never a lock. With no matches, or if the lookup fails, this is
 * a plain text box and inviting works exactly as it did.
 *
 * `multiple` is for the boxes that take several comma-separated addresses: only
 * the address being typed is searched, a pick replaces just that one, and
 * addresses already in the box are not suggested again.
 */
export default function InviteeInput({
  portalId,
  value,
  onChange,
  className,
  multiple = false,
  placeholder,
  autoFocus,
}: {
  /** The package being shared, when there is exactly one. Leaves out people who can already
   *  open it. Absent where there is no single package (several ticked, or not created yet). */
  portalId?: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  multiple?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const listId = useId();
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [highlight, setHighlight] = useState(0);
  const [focused, setFocused] = useState(false);
  // The address a pick just wrote into the field. Without it that address is
  // searched in turn, matches the same person, and reopens the list on the row
  // that was just chosen.
  const pickedRef = useRef<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // What is searched: the whole field, or in a several-addresses box only the address being typed.
  const query = (multiple ? currentAddress(value).typing : value).trim();
  // Addresses already in a several-addresses box, which are not offered again.
  const listedKey = multiple
    ? value.split(/[,\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean).join(',')
    : '';

  useEffect(() => {
    const q = query;
    if (q.length < MIN_SUGGEST_QUERY || q === pickedRef.current) {
      setSuggestions([]);
      return;
    }
    pickedRef.current = null;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q });
      if (portalId) params.set('portalId', portalId);
      const listed = new Set(listedKey ? listedKey.split(',') : []);
      fetch(`/api/people/suggest?${params}`, { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : []))
        .then((data) => {
          const found: Suggestion[] = Array.isArray(data) ? data : [];
          setSuggestions(found.filter((s) => !listed.has(s.email.toLowerCase())));
          setHighlight(0);
        })
        .catch(() => {
          // An aborted request was simply outrun by the next keystroke.
          if (!controller.signal.aborted) setSuggestions([]);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, listedKey, portalId]);

  const open = focused && suggestions.length > 0;
  const current = Math.min(highlight, suggestions.length - 1);

  // The list is portalled to <body> and pinned to the input, because the
  // modals this sits in scroll (overflow-y: auto) and would clip it or grow a
  // scrollbar for it. Being fixed, it cannot be scrolled to, so it opens upward
  // when there is more room above, and is never taller than the room it has.
  // It follows the input through any scroll or resize while open.
  const [anchor, setAnchor] = useState<React.CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = inputRef.current?.getBoundingClientRect();
      if (!r) return;
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      // ~5 rows fit in 240px; below that, take whichever side has more room.
      setAnchor(
        below < 240 && above > below
          ? { left: r.left, width: r.width, bottom: window.innerHeight - r.top + 4, maxHeight: above }
          : { left: r.left, width: r.width, top: r.bottom + 4, maxHeight: below }
      );
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  // Keyboard moves through a list that may now scroll: keep the active row visible.
  useEffect(() => {
    if (!open) return;
    document.getElementById(`${listId}-${current}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, current, listId]);

  const pick = (s: Suggestion) => {
    if (multiple) {
      // The address being typed is now empty, so nothing is searched until the next one starts.
      onChange(pickIntoAddresses(value, s.email));
    } else {
      pickedRef.current = s.email;
      onChange(s.email);
    }
    setSuggestions([]);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // An input method uses Enter (and arrows) to choose and commit its own
    // candidates. Leave those keys alone until the composition has ended.
    // keyCode 229 is how Safari reports a key that belongs to a composition.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (!open) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((current + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((current - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(suggestions[current]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      // The modal closes on a document-level Escape listener, and React is
      // hydrated onto `document` too, so stopPropagation() would not stop it.
      // The first Escape closes the list; the next one closes the modal.
      e.nativeEvent.stopImmediatePropagation();
      setSuggestions([]);
    }
  };

  return (
    <div className="relative min-w-0 flex-1">
      <input
        ref={inputRef}
        type="text"
        inputMode="email"
        autoComplete="off"
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder ?? 'Name or email'}
        aria-label={multiple ? 'Names or emails' : 'Name or email'}
        className={className}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${current}` : undefined}
      />
      {open && anchor && createPortal(
        <ul
          id={listId}
          role="listbox"
          aria-label="Suggested people"
          // Above the modal (z-60/61) this usually sits in.
          className="fixed z-[70] overflow-y-auto rounded-xl border border-stiko-divider bg-white py-1 shadow-stiko-popover"
          style={anchor}
        >
          {suggestions.map((s, i) => {
            const label = mentionLabel(s.name, s.email);
            return (
              <li
                key={s.email}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === current}
                // mousedown, not click, and prevented: a click would blur the
                // input first, which closes the list before the click lands.
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(s);
                }}
                onMouseEnter={() => setHighlight(i)}
                className={`flex cursor-pointer items-center gap-2.5 px-3 py-2 ${
                  i === current ? 'bg-stiko-tint' : ''
                }`}
              >
                <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-stiko-idle text-[10px] font-extrabold text-stiko-secondary">
                  {getInitials(label)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-bold text-stiko-ink">
                    {label}
                  </span>
                  <span className="block truncate text-[11.5px] text-stiko-muted">
                    {s.company ? `${s.email} · ${s.company}` : s.email}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>,
        document.body
      )}
    </div>
  );
}
