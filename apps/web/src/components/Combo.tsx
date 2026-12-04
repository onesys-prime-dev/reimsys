import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

export interface ComboOption { value: string; label: string; sub?: string }

/** How many choices are drawn at once. A longer list is narrowed by typing. */
const SHOWN = 100;

/** A drop-down that can be typed into: the list shows what matches every word typed, in any order. Only a listed choice can be picked. */
export function Combo({ label, value, options, onPick, placeholder = 'Type to search', error }: {
  label: string; value: string | null; options: ComboOption[]; onPick: (value: string | null) => void; placeholder?: string; error?: string;
}) {
  const id = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const picked = options.find((o) => o.value === value) ?? null;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length ? options.filter((o) => { const text = `${o.label} ${o.sub ?? ''}`.toLowerCase(); return words.every((w) => text.includes(w)); }) : options;
  const list = found.slice(0, SHOWN);
  const active = Math.min(at, Math.max(list.length - 1, 0));

  // Near the bottom of the screen the list would be out of sight: the field is brought up first, and where the page
  // cannot scroll that far the list opens upwards.
  const [up, setUp] = useState(false);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!open || !el) return setUp(false);
    // The bar of buttons along the bottom of a phone, and the title bar along the top.
    const EDGE = 70;
    const room = () => { const r = el.getBoundingClientRect(); const height = window.visualViewport?.height ?? window.innerHeight; return { above: r.top - EDGE, below: height - r.bottom - EDGE }; };
    if (room().below < 270) el.scrollIntoView({ block: 'start' });
    const { above, below } = room();
    setUp(below < 220 && above > below);
  }, [open]);

  const show = () => { if (!open) { setOpen(true); setQuery(''); setAt(Math.max(0, options.slice(0, SHOWN).findIndex((o) => o.value === value))); } };
  const hide = () => { setOpen(false); setQuery(''); };
  const pick = (o: ComboOption) => { onPick(o.value); hide(); };
  const move = (to: number) => { setAt(to); document.getElementById(`${id}-${to}`)?.scrollIntoView({ block: 'nearest' }); };
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (open) move(Math.min(active + 1, list.length - 1)); else show(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (open) move(Math.max(active - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (open && list[active]) pick(list[active]); else show(); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); hide(); }
  };

  return (
    <div className="f combo" ref={wrap}>
      <label htmlFor={id}>{label}</label>
      <div className="combo-box">
        <input
          id={id} type="text" role="combobox" autoComplete="off" spellCheck={false} aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list"
          aria-activedescendant={open && list.length ? `${id}-${active}` : undefined} aria-invalid={!!error}
          value={open ? query : picked?.label ?? ''} placeholder={open && picked ? picked.label : placeholder}
          onFocus={show} onClick={show} onBlur={hide} onChange={(e) => { setOpen(true); setQuery(e.target.value); setAt(0); }} onKeyDown={keys}
        />
        {value !== null && <button type="button" className="combo-x" aria-label={`Clear ${label.toLowerCase()}`} onMouseDown={(e) => e.preventDefault()} onClick={() => { onPick(null); hide(); }}>×</button>}
        {open && (
          // Pressing inside the list must not move the focus away, or it would close before the choice lands.
          <ul className={`combo-list ${up ? 'up' : ''}`} id={`${id}-list`} role="listbox" aria-label={label} onMouseDown={(e) => e.preventDefault()}>
            {list.map((o, i) => (
              <li key={o.value} id={`${id}-${i}`} role="option" aria-selected={o.value === value} className={i === active ? 'on' : ''} onMouseMove={() => setAt(i)} onClick={() => pick(o)}>
                <span>{o.label}</span>{o.sub && <small>{o.sub}</small>}
              </li>
            ))}
            {!list.length && <li className="combo-none" role="presentation">Nothing matches. Ask an administrator to add it.</li>}
            {found.length > list.length && <li className="combo-none" role="presentation">{found.length - list.length} more. Type to narrow the list.</li>}
          </ul>
        )}
      </div>
      {error && <span className="err">{error}</span>}
    </div>
  );
}
