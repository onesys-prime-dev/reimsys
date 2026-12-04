import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { api, errMsg } from '../api';
import { Icon, Switch, useToast } from '../ui';

interface Loc { id: number; name: string; location: string; hospital: string; doctor: string; isActive: boolean; receiptCount?: number }
/** One hospital or company: all its entries, and the ones naming a doctor. */
interface Hospital { key: string; name: string; entries: Loc[]; doctors: Loc[] }
interface Place { key: string; name: string; hospitals: Hospital[] }
/** What is being renamed or moved. */
type Editing =
  | { kind: 'location'; key: string; name: string }
  | { kind: 'hospital'; key: string; name: string; to: string; fresh: string | null }
  | { kind: 'doctor'; id: number; name: string };

const NEW = '\u0000new';
const lower = (s: string) => s.toLowerCase();
const tidy = (s: string) => s.trim().replace(/\s+/g, ' ');
/** By name; whatever has no location comes last. */
const byName = (a: { name: string; key: string }, b: { name: string; key: string }) => Number(!a.key) - Number(!b.key) || a.name.localeCompare(b.name);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const receipts = (entries: Loc[]) => entries.reduce((n, l) => n + (l.receiptCount ?? 0), 0);

/** The entries as a tree: locations, their hospitals, their doctors. */
function tree(entries: Loc[]): Place[] {
  const places = new Map<string, { name: string; hospitals: Map<string, Hospital> }>();
  for (const l of entries) {
    const where = lower(l.location);
    if (!places.has(where)) places.set(where, { name: l.location || 'No location', hospitals: new Map() });
    const hospitals = places.get(where)!.hospitals;
    const key = lower(l.hospital);
    if (!hospitals.has(key)) hospitals.set(key, { key, name: l.hospital, entries: [], doctors: [] });
    const h = hospitals.get(key)!;
    h.entries.push(l);
    if (l.doctor) h.doctors.push(l);
  }
  return [...places].map(([key, p]) => ({
    key, name: p.name,
    hospitals: [...p.hospitals.values()].map((h) => ({ ...h, doctors: h.doctors.sort((a, b) => a.doctor.localeCompare(b.doctor)) })).sort(byName),
  })).sort(byName);
}

/**
 * The choices under "Where to charge" on the form, set up in the order the form asks for them:
 * pick a location to see its hospitals and companies, pick one of those to see its doctors, and add at each step.
 */
export function ChargeLocationsCard() {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['charge-locations', 'all'], queryFn: () => api<{ locations: Loc[] }>('/charge-locations?all=true') });
  const [pickedPlace, setPickedPlace] = useState<string | null>(null);
  const [pickedHospital, setPickedHospital] = useState<string | null>(null);
  /** A location typed in but with no hospital yet: it is saved together with its first one. */
  const [pending, setPending] = useState('');
  const [typed, setTyped] = useState({ location: '', hospital: '', doctor: '' });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [showOff, setShowOff] = useState(false);
  const [search, setSearch] = useState('');
  const hospitalColumn = useRef<HTMLDivElement>(null);
  const doctorColumn = useRef<HTMLDivElement>(null);
  const hospitalBox = useRef<HTMLInputElement>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ['charge-locations'] });
  const send = useMutation({
    mutationFn: (v: { path?: string; method: 'POST' | 'PATCH'; body: object; done: string; then?: () => void }) => api(`/charge-locations${v.path ?? ''}`, { method: v.method, body: v.body }),
    // The list is read again before the picked line moves, so the screen does not jump to another one in between.
    onSuccess: async (_d, v) => { await refresh(); v.then?.(); toast(v.done); },
    onError: (e) => toast(errMsg(e), 'bad'),
  });

  const all = q.data?.locations ?? [];
  const everything = tree(all);
  const off = all.filter((l) => !l.isActive).length;
  const places = tree(showOff ? all : all.filter((l) => l.isActive));
  if (pending && !places.some((p) => p.key === lower(pending))) places.unshift({ key: lower(pending), name: pending, hospitals: [] });
  const place = places.find((p) => p.key === pickedPlace) ?? places[0] ?? null;
  const hospital = place?.hospitals.find((h) => h.key === pickedHospital) ?? place?.hospitals[0] ?? null;
  /** The location's name as stored: empty for "No location". */
  const locationName = place && place.key ? place.name : '';

  /** On a narrow screen the columns sit under each other, so the next one is brought into view. */
  const reveal = (el: HTMLDivElement | null) => { if (window.matchMedia('(max-width: 900px)').matches) requestAnimationFrame(() => el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })); };
  const pickPlace = (key: string) => { setPickedPlace(key); setPickedHospital(null); setEditing(null); reveal(hospitalColumn.current); };
  const pickHospital = (key: string) => { setPickedHospital(key); setEditing(null); reveal(doctorColumn.current); };

  const addPlace = (e: FormEvent) => {
    e.preventDefault();
    const name = tidy(typed.location);
    if (!name) return;
    const known = everything.find((p) => p.key === lower(name));
    if (known && !places.some((p) => p.key === known.key)) setShowOff(true);
    if (!known) setPending(name);
    setPickedPlace(lower(name)); setPickedHospital(null); setEditing(null);
    setTyped((t) => ({ ...t, location: '' }));
    if (!known) requestAnimationFrame(() => hospitalBox.current?.focus());
  };

  const addHospital = (e: FormEvent) => {
    e.preventDefault();
    const name = tidy(typed.hospital);
    if (!place || name.length < 2 || send.isPending) return;
    const known = everything.find((p) => p.key === place.key)?.hospitals.find((h) => h.key === lower(name));
    if (known) {
      if (!place.hospitals.some((h) => h.key === known.key)) setShowOff(true);
      setPickedHospital(known.key); setTyped((t) => ({ ...t, hospital: '' }));
      toast('It is already listed here.');
      return;
    }
    send.mutate({
      method: 'POST', body: { location: locationName, hospital: name, doctor: '' }, done: `Added ${name}.`,
      then: () => { setPickedPlace(place.key); setPickedHospital(lower(name)); setPending((p) => (lower(p) === place.key ? '' : p)); setTyped((t) => ({ ...t, hospital: '' })); },
    });
  };

  const addDoctor = (e: FormEvent) => {
    e.preventDefault();
    const name = tidy(typed.doctor);
    if (!place || !hospital || !name || send.isPending) return;
    const known = all.find((l) => lower(l.location) === place.key && lower(l.hospital) === hospital.key && lower(l.doctor) === lower(name));
    if (known) {
      if (!known.isActive) setShowOff(true);
      toast(known.isActive ? 'That doctor is already listed here.' : 'That doctor is listed here but switched off. Use the switch to bring them back.', 'bad');
      return;
    }
    send.mutate({ method: 'POST', body: { location: locationName, hospital: hospital.name, doctor: name }, done: `Added ${name}.`, then: () => { setPickedHospital(hospital.key); setTyped((t) => ({ ...t, doctor: '' })); } });
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!editing || send.isPending) return;
    const done = () => setEditing(null);
    if (editing.kind === 'doctor') {
      const name = tidy(editing.name);
      if (name) send.mutate({ path: `/${editing.id}`, method: 'PATCH', body: { doctor: name }, done: 'Saved.', then: done });
      return;
    }
    if (editing.kind === 'location') {
      const name = tidy(editing.name);
      if (!name) return;
      // A location with nothing under it is only on this screen so far.
      if (!everything.some((p) => p.key === editing.key)) { setPending(name); setPickedPlace(lower(name)); done(); return; }
      send.mutate({ path: '/group', method: 'PATCH', body: { location: editing.key, toLocation: name }, done: 'Saved.', then: () => { setPickedPlace(lower(name)); done(); } });
      return;
    }
    const name = tidy(editing.name);
    const toLocation = editing.fresh === null ? editing.to : tidy(editing.fresh);
    if (!place || name.length < 2 || (editing.fresh !== null && !toLocation)) return;
    send.mutate({
      path: '/group', method: 'PATCH', body: { location: locationName, hospital: editing.key, toLocation, toHospital: name }, done: lower(toLocation) === place.key ? 'Saved.' : `Moved to ${toLocation || 'No location'}.`,
      then: () => { setPickedPlace(lower(toLocation)); setPickedHospital(lower(name)); setPending((p) => (lower(p) === lower(toLocation) ? '' : p)); done(); },
    });
  };

  const words = lower(search).split(/\s+/).filter(Boolean);
  const found = words.length ? all.filter((l) => (showOff || l.isActive) && words.every((w) => lower(l.name).includes(w))).sort((a, b) => a.name.localeCompare(b.name)) : [];
  const goTo = (l: Loc) => { setPickedPlace(lower(l.location)); setPickedHospital(lower(l.hospital)); setSearch(''); setEditing(null); };

  const column = (title: string, of: string, ref: RefObject<HTMLDivElement> | undefined, add: ReactNode, children: ReactNode) => (
    <div className="cl-col" role="group" aria-label={title} ref={ref}>
      <div className="cl-col-h"><b>{title}</b>{of && <small>{of}</small>}</div>
      {add}
      <div className="cl-list">{children}</div>
    </div>
  );
  const addForm = (key: keyof typeof typed, label: string, placeholder: string, max: number, onSubmit: (e: FormEvent) => void, min: number, disabled = false) => (
    <form className="cl-addrow" onSubmit={onSubmit}>
      <input type="text" ref={key === 'hospital' ? hospitalBox : undefined} value={typed[key]} maxLength={max} placeholder={placeholder} aria-label={label} disabled={disabled} autoComplete="off" onChange={(e) => setTyped((t) => ({ ...t, [key]: e.target.value }))} />
      <button className="btn pri" type="submit" disabled={disabled || tidy(typed[key]).length < min || send.isPending} aria-label={`Add ${key}`}><Icon name="plus" size={16} />Add</button>
    </form>
  );
  const pencil = (name: string, onClick: () => void) => (
    <button className="cl-icon" type="button" aria-label={`Change ${name}`} title="Rename or move" onClick={onClick}><Icon name="edit" size={16} /></button>
  );
  const editButtons = (
    <div className="cl-act">
      <button className="btn sm" type="button" onClick={() => setEditing(null)}>Cancel</button>
      <button className="btn sm pri" type="submit" disabled={send.isPending}>Save</button>
    </div>
  );

  return (
    <section className="card" style={{ marginTop: 16 }} aria-labelledby="cl-h">
      <div className="card-h"><h3 id="cl-h">Where to charge</h3><small>Location, then hospital or company, then doctor, as the form asks for them</small></div>
      <div className="card-b cl">
        <div className="cl-bar">
          <div className="search">
            <Icon name="search" />
            <input type="search" value={search} placeholder="Find a hospital or doctor" aria-label="Search the places to charge" onChange={(e) => setSearch(e.target.value)} />
          </div>
          {off > 0 && <label className="cl-check"><input type="checkbox" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} />Show switched off ({off})</label>}
        </div>

        {words.length > 0 ? (
          <div className="cl-found">
            {found.slice(0, 50).map((l) => (
              <button key={l.id} type="button" data-testid="charge-found" onClick={() => goTo(l)}>
                <span>{[l.location || 'No location', l.hospital, l.doctor].filter(Boolean).join(' › ')}</span>
                {!l.isActive && <small>switched off</small>}
              </button>
            ))}
            {!found.length && <span className="muted">Nothing matches{!showOff && off > 0 ? '. Switched-off entries are not searched.' : '.'}</span>}
            {found.length > 50 && <small className="muted">{found.length - 50} more. Type more to narrow it down.</small>}
          </div>
        ) : (
          <div className="cl-cols">
            {column('1. Location', '', undefined, addForm('location', 'New location', 'New location', 60, addPlace, 1), (
              <>
                {places.map((p) => (editing?.kind === 'location' && editing.key === p.key ? (
                  <form key={p.key} className="cl-edit" onSubmit={save}>
                    <input type="text" value={editing.name} maxLength={60} aria-label="Location name" autoFocus onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                    {editButtons}
                  </form>
                ) : (
                  <div key={p.key} data-testid="charge-location" className={`cl-item${place?.key === p.key ? ' on' : ''}`}>
                    <button className="cl-pick" type="button" aria-pressed={place?.key === p.key} onClick={() => pickPlace(p.key)}>
                      <span>{p.name}</span>
                      <small>{p.hospitals.length ? count(p.hospitals.length, 'hospital or company', 'hospitals and companies') : 'Not saved until it has a hospital'}</small>
                    </button>
                    {!!p.key && pencil(p.name, () => setEditing({ kind: 'location', key: p.key, name: p.name }))}
                  </div>
                )))}
                {q.data && !places.length && <p className="cl-none">Start by adding a location, such as Makati.</p>}
              </>
            ))}

            {column('2. Hospital or company', place ? `in ${place.name}` : '', hospitalColumn, addForm('hospital', 'New hospital or company', 'Add a hospital or company', 120, addHospital, 2, !place), (
              <>
                {place && !place.key && place.hospitals.length > 0 && <p className="cl-none">These have no location yet. Press the pencil on one to put it under a location.</p>}
                {place?.hospitals.map((h) => (editing?.kind === 'hospital' && editing.key === h.key ? (
                  <form key={h.key} className="cl-edit" onSubmit={save}>
                    <label className="f"><span>Name</span><input type="text" value={editing.name} maxLength={120} aria-label="Hospital name" onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
                    <label className="f"><span>Under which location</span>
                      <select value={editing.fresh === null ? editing.to : NEW} aria-label="Under which location" onChange={(e) => setEditing(e.target.value === NEW ? { ...editing, fresh: '' } : { ...editing, to: e.target.value, fresh: null })}>
                        {[...everything.filter((p) => p.key).map((p) => p.name), ...(pending && !everything.some((p) => p.key === lower(pending)) ? [pending] : [])].map((n) => <option key={n} value={n}>{n}</option>)}
                        <option value="">No location</option>
                        <option value={NEW}>New location…</option>
                      </select>
                    </label>
                    {editing.fresh !== null && <input type="text" value={editing.fresh} maxLength={60} placeholder="Name of the new location" aria-label="Name of the new location" autoFocus onChange={(e) => setEditing({ ...editing, fresh: e.target.value })} />}
                    {h.doctors.length > 0 && <small className="muted">{count(h.doctors.length, 'doctor goes', 'doctors go')} with it.</small>}
                    {editButtons}
                  </form>
                ) : (
                  <div key={h.key} data-testid="charge-hospital" className={`cl-item${hospital?.key === h.key ? ' on' : ''}${h.entries.some((l) => l.isActive) ? '' : ' off'}`}>
                    <button className="cl-pick" type="button" aria-pressed={hospital?.key === h.key} onClick={() => pickHospital(h.key)}>
                      <span>{h.name}</span>
                      <small>{[h.doctors.length ? count(h.doctors.length, 'doctor') : 'No doctors', receipts(h.entries) ? count(receipts(h.entries), 'receipt') : ''].filter(Boolean).join(' · ')}</small>
                    </button>
                    {pencil(h.name, () => setEditing({ kind: 'hospital', key: h.key, name: h.name, to: locationName, fresh: null }))}
                    <Switch checked={h.entries.some((l) => l.isActive)} label={`${h.name} is offered on the form`}
                      onChange={(v) => send.mutate({ path: '/group', method: 'PATCH', body: { location: locationName, hospital: h.name, isActive: v }, done: v ? `Switched on${h.doctors.length ? ', with its doctors' : ''}.` : 'Switched off. Tick "Show switched off" to see it again.' })} />
                  </div>
                )))}
                {place && !place.hospitals.length && <p className="cl-none">Add the first hospital or company in {place.name}.</p>}
              </>
            ))}

            {column('3. Doctor', hospital ? `at ${hospital.name}` : '', doctorColumn, addForm('doctor', 'New doctor', 'Add a doctor', 80, addDoctor, 1, !hospital), (
              <>
                {hospital?.doctors.map((d) => (editing?.kind === 'doctor' && editing.id === d.id ? (
                  <form key={d.id} className="cl-edit" onSubmit={save}>
                    <input type="text" value={editing.name} maxLength={80} aria-label="Doctor name" autoFocus onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                    {editButtons}
                  </form>
                ) : (
                  <div key={d.id} data-testid="charge-doctor" className={`cl-item${d.isActive ? '' : ' off'}`}>
                    <div className="cl-pick">
                      <span>{d.doctor}</span>
                      {!!d.receiptCount && <small>{count(d.receiptCount, 'receipt')}</small>}
                    </div>
                    {pencil(d.doctor, () => setEditing({ kind: 'doctor', id: d.id, name: d.doctor }))}
                    <Switch checked={d.isActive} label={`${d.name} is offered on the form`}
                      onChange={(v) => send.mutate({ path: `/${d.id}`, method: 'PATCH', body: { isActive: v }, done: v ? 'Switched on.' : 'Switched off. Tick "Show switched off" to see them again.' })} />
                  </div>
                )))}
                {hospital && !hospital.doctors.length && <p className="cl-none">No doctors here, so the Med Ref picks the hospital or company alone. Add one only if a doctor must be chosen.</p>}
                {hospital && hospital.doctors.some((d) => d.isActive) && <p className="cl-none">The Med Ref must pick one of these doctors.</p>}
                {!hospital && <p className="cl-none">Pick a hospital or company first.</p>}
              </>
            ))}
          </div>
        )}
        <small className="muted">Switching an entry off hides it from new receipts. Receipts already charged to it keep it.</small>
        {q.data && !all.length && <span className="muted">The list is empty, so nobody can submit a receipt. Add a place.</span>}
      </div>
    </section>
  );
}
