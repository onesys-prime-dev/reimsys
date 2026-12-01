import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { searchTerms } from '@reimsys/shared';

export interface BatchOption { value: string; label: string; sub?: string; disabled?: boolean }

/**
 * The batch dropdown, with a search box: every word typed must be found in the batch's code, name or cutoff.
 * The list opens below the box and pushes the page down, so a dialog or a phone screen never cuts it off.
 */
export function BatchSelect({ value, options, onChange, disabled, placeholder = 'Choose a batch' }: { value: string; options: BatchOption[]; onChange: (v: string) => void; disabled?: boolean; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0); // the row the arrow keys are on
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const current = options.find((o) => o.value === value);
  const words = searchTerms(q).map((w) => w.toLowerCase());
  const shown = options.filter((o) => { const text = `${o.label} ${o.sub ?? ''}`.toLowerCase(); return words.every((w) => text.includes(w)); });
  const on = Math.min(at, shown.length - 1);

  const show = () => { setQ(''); setAt(Math.max(0, options.findIndex((o) => o.value === value))); setOpen(true); };
  const close = (back = true) => { setOpen(false); if (back) button.current?.focus(); };
  const choose = (o: BatchOption) => { if (o.disabled) return; onChange(o.value); close(); };

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  useEffect(() => { if (open) list.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }, [open, on, q]);

  const keys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(0, Math.min(shown.length - 1, on + (e.key === 'ArrowDown' ? 1 : -1)))); }
    // Enter picks the row; it must not send the form the box sits in.
    else if (e.key === 'Enter') { e.preventDefault(); const o = shown[on]; if (o) choose(o); }
    // Escape shuts only the list, not a dialog around it.
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') close();
  };

  return (
    <div className="bs" ref={box}>
      <button type="button" ref={button} className="bs-btn" data-testid="batch-select" data-value={value} disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-label={`Batch: ${current?.label ?? placeholder}`} onClick={() => (open ? close() : show())}>
        <span>{current ? <>{current.label}{current.sub && <small>{current.sub}</small>}</> : placeholder}</span>
        <i aria-hidden="true" />
      </button>
      {open && !disabled && (
        <div className="bs-pop">
          <input type="search" autoFocus value={q} placeholder="Search by code or name" role="combobox" aria-label="Search batches" aria-expanded="true" aria-controls={listId} aria-autocomplete="list" aria-activedescendant={on >= 0 ? `${listId}-${on}` : undefined} onChange={(e) => { setQ(e.target.value); setAt(0); }} onKeyDown={keys} />
          <ul id={listId} ref={list} role="listbox" aria-label="Batches">
            {shown.map((o, i) => (
              <li key={o.value} id={`${listId}-${i}`} role="option" data-value={o.value} aria-selected={o.value === value} aria-disabled={o.disabled || undefined} className={i === on ? 'on' : undefined} onMouseMove={() => setAt(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(o)}>
                {o.label}{o.sub && <small>{o.sub}</small>}
              </li>
            ))}
          </ul>
          {!shown.length && <div className="bs-none" role="status">No open batch matches your search.</div>}
        </div>
      )}
    </div>
  );
}
