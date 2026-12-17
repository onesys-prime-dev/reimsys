import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import {
  DEFAULT_SETTINGS, OTHER, CHOICE_LABEL_MAX, CHOICE_MAX, checkChoices, checkHidden, checkQuestions, checkWording, choiceChanges, mealList, questionChanges, wordingChanges, FIELDS,
  type AppSettings, type Choice, type FieldKey, type FormNow, type Wording,
} from '@reimsys/shared';
import { api, errMsg, fmtDateTime } from '../api';
import { Icon, Modal, useToast } from '../ui';
import { OwnTab, QuestionsTab } from './FormQuestions';
import type { Flags, QRow } from './formEditorTypes';
import { TaxTab } from './FormTax';

/** A choice line in the editor. A new one has no code until it is saved. */
interface Row { key: string; code?: string; label: string; active: boolean }
/** The person's unsaved edits: only the parts they touched, and the version they started from. */
export interface Draft { base: number; choices?: Row[]; wording?: Wording; hidden?: FieldKey[]; questions?: QRow[]; flags?: Partial<Flags> }
interface Version { version: number; at: string; by: string | null; summary: string; restorable: boolean }

type Tab = 'questions' | 'choices' | 'own' | 'tax' | 'versions';
const TABS: [Tab, string][] = [['questions', 'Questions'], ['choices', 'Classification choices'], ['own', 'Your own questions'], ['tax', 'Tax rules'], ['versions', 'Earlier versions']];

const flagsOf = (s: AppSettings): Flags => ({ requireInvoiceNo: s.requireInvoiceNo, requireVendorAddress: s.requireVendorAddress, requireVendorTin: s.requireVendorTin, showDescription: s.showDescription });

/** Access → Form: what the receipt form asks and how. Saving applies to everyone straight away and is written to the audit log. */
export function FormEditorTab() {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['form'], queryFn: () => api<FormNow>('/form') });
  const versions = useQuery({ queryKey: ['form-versions'], queryFn: () => api<{ versions: Version[] }>('/form/versions') });
  const appSet = useQuery({ queryKey: ['app-settings'], queryFn: () => api<{ settings: AppSettings }>('/app-settings') });
  const [tab, setTab] = useState<Tab>('questions');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [restoring, setRestoring] = useState<{ version: number; name: string } | null>(null);

  const refresh = () => { void qc.invalidateQueries({ queryKey: ['form-versions'] }); void qc.invalidateQueries({ queryKey: ['app-settings'] }); };
  const save = useMutation({
    mutationFn: async (job: { draft: Draft; flags: boolean; form: boolean; settings: AppSettings }) => {
      const d = job.draft;
      // The question switches that are also in Settings go there first.
      if (job.flags) await api('/app-settings', { method: 'PUT', body: { ...job.settings, ...d.flags } });
      const body: Record<string, unknown> = { version: d.base };
      if (d.choices) body.choices = d.choices.map(({ code, label, active }) => ({ code, label, active }));
      if (d.wording) body.wording = d.wording;
      if (d.hidden) body.hidden = d.hidden;
      if (d.questions) body.questions = d.questions.map(({ key: _key, ...rest }) => rest);
      return job.form ? api<FormNow>('/form', { method: 'PUT', body }) : null;
    },
    onSuccess: (d) => { if (d) qc.setQueryData(['form'], d); refresh(); setDraft(null); toast('Saved. The form shows it now.'); },
    onError: (e) => { toast(errMsg(e), 'bad'); void q.refetch(); refresh(); },
  });
  const restore = useMutation({
    mutationFn: (version: number) => api<FormNow>(`/form/versions/${version}/restore`, { method: 'POST', body: { version: q.data!.version } }),
    onSuccess: (d) => { setRestoring(null); qc.setQueryData(['form'], d); refresh(); setDraft(null); toast('Restored. The form shows it now.'); },
    onError: (e) => { setRestoring(null); toast(errMsg(e), 'bad'); void q.refetch(); },
  });

  if (!q.data || !appSet.data) return <div className="empty">{q.isError ? 'The form could not be read. Reload the page.' : 'Loading…'}</div>;
  const saved = q.data;
  const settings = appSet.data.settings ?? DEFAULT_SETTINGS;
  const meals = mealList(settings.mealClassifications);
  const savedFlags = flagsOf(settings);
  const asChoices = (list: readonly Choice[]): Row[] => list.map((c) => ({ ...c, key: c.code }));
  const asQuestions = (): QRow[] => saved.questions.map((x) => ({ ...x, key: x.id }));

  /** What the person sees: their edits on top of what is saved. */
  const choices = draft?.choices ?? asChoices(saved.choices);
  const wording = draft?.wording ?? saved.wording;
  const hidden = draft?.hidden ?? saved.hidden;
  const questions = draft?.questions ?? asQuestions();
  const flags = { ...savedFlags, ...draft?.flags };
  /** Someone else saved while this person was editing. */
  const stale = !!draft && draft.base !== saved.version;
  const edit = (p: Partial<Draft>) => setDraft((d) => ({ ...(d ?? { base: saved.version }), ...p }));

  // What changed, in words, and what stops it being saved.
  const said: string[] = [];
  let problem: string | undefined;
  let choicesTouched = false, wordingTouched = false, hiddenTouched = false, questionsTouched = false;
  if (draft && !stale) {
    if (draft.choices) { const r = checkChoices(saved.choices, draft.choices, meals); if (!r.choices) problem ||= r.error; else { const c = choiceChanges(saved.choices, r.choices); choicesTouched = c.length > 0; said.push(...c); } }
    if (draft.wording) { const r = checkWording(draft.wording); if (!r.wording) problem ||= r.error; else { const c = wordingChanges(saved.wording, r.wording); wordingTouched = c.length > 0; said.push(...c); } }
    if (draft.hidden) { const r = checkHidden(draft.hidden); if (!r.hidden) problem ||= r.error; else { const c = [...r.hidden.filter((k) => !saved.hidden.includes(k)).map((k) => `hid "${FIELDS[k].label.slice(0, 40)}"`), ...saved.hidden.filter((k) => !r.hidden.includes(k)).map((k) => `showed "${FIELDS[k].label.slice(0, 40)}" again`)]; hiddenTouched = c.length > 0; said.push(...c); } }
    if (draft.questions) { const r = checkQuestions(saved.questions, draft.questions); if (!r.questions) problem ||= r.error; else { const c = questionChanges(saved.questions, r.questions); questionsTouched = c.length > 0; said.push(...c); } }
  }
  const flagsTouched = !!draft?.flags && (Object.keys(draft.flags) as (keyof Flags)[]).some((k) => draft.flags![k] !== savedFlags[k]);
  if (flagsTouched) {
    const label: Record<keyof Flags, string> = { requireInvoiceNo: 'the invoice number', requireVendorAddress: 'the vendor address', requireVendorTin: 'the vendor TIN', showDescription: 'the description box' };
    for (const k of Object.keys(draft!.flags!) as (keyof Flags)[]) if (draft!.flags![k] !== savedFlags[k]) said.push(k === 'showDescription' ? `${draft!.flags![k] ? 'showed' : 'hid'} ${label[k]}` : `made ${label[k]} ${draft!.flags![k] ? 'required' : 'optional'}`);
  }
  const formTouched = choicesTouched || wordingTouched || hiddenTouched || questionsTouched;
  const sendable = !!draft && !stale && !problem && (formTouched || flagsTouched);
  const withBar = tab === 'questions' || tab === 'choices' || tab === 'own';

  return (
    <>
      <p className="fe-help">Changes reach everyone as soon as you save. Receipts already saved keep their answers, and nothing here is needed for daily use.</p>
      {stale && (
        <div className="callout warn" role="alert"><Icon name="info" /><div><b>Someone else just changed the form</b><span>Your edits are based on the older one.</span><button type="button" className="btn sm" style={{ marginTop: 8 }} onClick={() => setDraft(null)}>Show the new one</button></div></div>
      )}
      <div className="seg" role="tablist" aria-label="Form editor">
        {TABS.map(([k, name]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)} data-testid={`ftab-${k}`}>{name}</button>)}
      </div>

      {tab === 'questions' && (
        <QuestionsTab wording={wording} hidden={hidden} flags={flags}
          onWording={(k, p) => edit({ wording: { ...wording, [k]: { ...(wording[k] ?? {}), ...p } } })}
          onReset={(k) => { const w = { ...wording }; delete w[k]; edit({ wording: w }); }}
          onHide={(k, hide) => edit({ hidden: hide ? [...hidden.filter((x) => x !== k), k] : hidden.filter((x) => x !== k) })}
          onFlag={(k, v) => edit({ flags: { ...(draft?.flags ?? {}), [k]: v } })} />
      )}
      {tab === 'choices' && <ChoicesTab rows={choices} saved={saved.choices} meals={meals} problem={problem} onChange={(rows) => edit({ choices: rows })} />}
      {tab === 'own' && <OwnTab rows={questions} choices={saved.choices} savedQuestions={saved.questions} onChange={(rows) => edit({ questions: rows })} />}
      {tab === 'tax' && <TaxTab saved={saved} settings={settings} />}
      {tab === 'versions' && <VersionsTab versions={versions.data?.versions} current={saved.version} onRestore={(v, name) => setRestoring({ version: v, name })} />}

      {withBar && (
        <div className={`fe-bar ${draft ? 'dirty' : ''}`}>
          {said.length === 0 && !problem && <span className="muted" style={{ marginRight: 'auto' }}>No changes to save.</span>}
          {said.length > 0 && <span className="muted" style={{ marginRight: 'auto' }} data-testid="form-changes">You {said.join(', ')}.</span>}
          {problem && tab !== 'choices' && <span className="err" role="alert" style={{ marginRight: 'auto' }} data-testid="form-problem">{problem}</span>}
          <button className="btn" type="button" disabled={!draft} onClick={() => setDraft(null)}>Undo my edits</button>
          <button className="btn pri" type="button" disabled={!sendable || save.isPending} onClick={() => save.mutate({ draft: draft!, flags: flagsTouched, form: formTouched, settings })}>Save changes</button>
        </div>
      )}

      {restoring && (
        <Modal title={`Go back to ${restoring.name}?`} onClose={() => setRestoring(null)}>
          <p>The classification choices, the wording and the hidden questions go back to how they were then. Choices added since are kept as retired. Your own questions and the tax changes are not changed, and receipts are not changed.</p>
          <div className="btns"><button className="btn" onClick={() => setRestoring(null)}>Cancel</button><button className="btn pri" disabled={restore.isPending} onClick={() => restore.mutate(restoring.version)}>Restore</button></div>
        </Modal>
      )}
    </>
  );
}

/** The classification choices: add, rename, retire, bring back. */
function ChoicesTab({ rows, saved, meals, problem, onChange }: { rows: Row[]; saved: readonly Choice[]; meals: string[]; problem?: string; onChange: (rows: Row[]) => void }) {
  const [adding, setAdding] = useState('');
  const made = useRef(0);
  const patch = (key: string, p: Partial<Row>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const renamed = rows.some((r) => r.code && saved.some((c) => c.code === r.code && c.label !== r.label.trim()));
  const add = () => {
    const label = adding.trim();
    if (!label) return;
    // New ones go at the end, before "Other".
    const at = rows.findIndex((r) => r.code === OTHER);
    const row = { key: `new-${++made.current}`, label, active: true };
    onChange(at < 0 ? [...rows, row] : [...rows.slice(0, at), row, ...rows.slice(at)]);
    setAdding('');
  };
  return (
    <>
      <section className="card fe-card choices-card" data-testid="choice-editor">
        <div className="card-h"><h3>Classification choices</h3><small>What Med Refs pick from under "Choose the general classification of your reason".</small></div>
        <div className="card-b" style={{ display: 'grid', gap: 10 }}>
          {rows.map((r) => {
            const isOther = r.code === OTHER;
            const isMeal = !!r.code && meals.includes(r.code);
            const isNew = !r.code;
            return (
              <div key={r.key} className="choicerow" data-testid="choice-row">
                <input type="text" value={r.label} maxLength={CHOICE_LABEL_MAX} disabled={isOther} aria-label={`Name of ${r.label || 'the new choice'}`} onChange={(e) => patch(r.key, { label: e.target.value })} style={r.active ? undefined : { opacity: 0.6 }} />
                <span className="choicetags">
                  {isOther && <small className="muted">Always offered</small>}
                  {isNew && <span className="pill s-app">New</span>}
                  {!r.active && <span className="pill s-draft">Retired</span>}
                  {isMeal && r.active && <small className="muted">Counts as a meal</small>}
                </span>
                {isOther ? <span /> : isNew ? (
                  <button type="button" className="btn sm ghost" onClick={() => onChange(rows.filter((x) => x.key !== r.key))}>Remove</button>
                ) : r.active ? (
                  <button type="button" className="btn sm" disabled={isMeal} title={isMeal ? 'Untick it under Settings → Meal receipts first' : undefined} onClick={() => patch(r.key, { active: false })}>Retire</button>
                ) : (
                  <button type="button" className="btn sm" onClick={() => patch(r.key, { active: true })}>Bring back</button>
                )}
              </div>
            );
          })}
          <div className="choicerow add">
            <input type="text" value={adding} maxLength={CHOICE_LABEL_MAX} placeholder="Name of a new choice, for example Toll Fee" aria-label="Name of a new choice" onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
            <span />
            <button type="button" className="btn sm" disabled={!adding.trim() || rows.length >= CHOICE_MAX} onClick={add}><Icon name="plus" size={16} />Add</button>
          </div>
          <small className="muted">A retired choice is no longer offered, but receipts that have it keep it. A choice that counts as a meal has to be unticked under Settings before it can be retired.</small>
          {renamed && <div className="callout warn" style={{ margin: 0 }} role="status" data-testid="rename-note"><Icon name="info" /><div><b>Old receipts will show the new name too</b><span>Rename to fix or improve a name. For something different, retire this one and add a new one.</span></div></div>}
          {problem && <span className="err" role="alert" data-testid="choice-problem">{problem}</span>}
        </div>
      </section>

      <details className="card fe-more" data-testid="choice-preview">
        <summary>See how a Med Ref sees them</summary>
        <div className="card-b">
          <div className="q" style={{ marginBottom: 8 }}>Choose the general classification of your reason <i>*</i></div>
          <div className="choices" aria-hidden="true">
            {rows.filter((r) => r.active && r.label.trim()).map((r) => <div key={r.key} className="choice" style={{ cursor: 'default' }}><span className="dot" /><span><b>{r.code === OTHER ? 'Other:' : r.label}</b></span></div>)}
          </div>
        </div>
      </details>
    </>
  );
}

function VersionsTab({ versions, current, onRestore }: { versions?: Version[]; current: number; onRestore: (version: number, name: string) => void }) {
  return (
    <section className="card" data-testid="form-versions">
      <div className="card-h"><h3>Earlier versions</h3><small>Newest first.</small></div>
      <div className="card-b" style={{ display: 'grid', gap: 12 }}>
        {!versions?.length ? <span className="muted">No changes yet. This is the original form.</span> : (
          <>
            {versions.map((v) => (
              <div key={v.version} className="versionrow">
                <div><b>Version {v.version}{v.version === current ? ' (in use)' : ''}</b><div>{v.summary}</div><small className="muted">{v.by ? `${v.by} · ` : ''}{fmtDateTime(v.at)}</small></div>
                {v.version !== current && v.restorable && <button type="button" className="btn sm" onClick={() => onRestore(v.version, `version ${v.version}`)}>Restore</button>}
              </div>
            ))}
            <div className="versionrow">
              <div><b>The original form</b><div className="muted">As it was before any changes.</div></div>
              <button type="button" className="btn sm" onClick={() => onRestore(0, 'the original form')}>Restore</button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

