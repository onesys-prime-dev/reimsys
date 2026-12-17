import { useRef, useState } from 'react';
import {
  FIELDS, FIELD_KEYS, HIDEABLE, OPTION_LABEL_MAX, QUESTION_KINDS, QUESTION_KIND_LABEL, QUESTION_LABEL_MAX, QUESTION_MAX, QUESTION_STEP_LABEL, WORD_HINT_MAX, WORD_LABEL_MAX,
  type Choice, type FieldKey, type Question, type QuestionKind, type Wording,
} from '@reimsys/shared';
import { Icon, Switch } from '../ui';
import { FLAG_FOR, type Flags, type QRow } from './formEditorTypes';

/** The pages of the receipt form, in order, with the questions each one holds. */
const PAGES = ['Reimbursement details', 'Invoice details', 'VAT details', 'Tax withheld', 'Reason for spending', 'Proof and review'];

/** The form's questions as a short list: each one can be opened to reword it, and switched to optional or not asked. */
export function QuestionsTab({ wording, hidden, flags, onWording, onReset, onHide, onFlag }: {
  wording: Wording; hidden: FieldKey[]; flags: Flags;
  onWording: (k: FieldKey, p: { label?: string; hint?: string }) => void; onReset: (k: FieldKey) => void; onHide: (k: FieldKey, hide: boolean) => void; onFlag: (k: keyof Flags, v: boolean) => void;
}) {
  const [open, setOpen] = useState<FieldKey[]>([]);
  const toggle = (k: FieldKey) => setOpen((o) => (o.includes(k) ? o.filter((x) => x !== k) : [...o, k]));
  return (
    <>
      <p className="fe-help">This is the form as a Med Ref reads it. Press <b>Edit</b> to reword a question or add a hint. Excel and PDF reports keep their own column names. The company checks, batch code, place to charge and photos are not changed here.</p>
      {PAGES.map((page) => {
        const keys = FIELD_KEYS.filter((k) => FIELDS[k].where === page);
        if (!keys.length) return null;
        return (
          <section className="card fe-card" key={page} data-testid={`page-${page}`}>
            <div className="card-h"><h3>{page}</h3></div>
            <div className="fe-list">
              {keys.map((k) => {
                const flag = FLAG_FOR[k];
                const hideable = (HIDEABLE as readonly string[]).includes(k);
                const custom = !!(wording[k]?.label || wording[k]?.hint);
                const off = hideable ? hidden.includes(k) : flag === 'showDescription' ? !flags.showDescription : false;
                const optional = !!flag && flag !== 'showDescription' && !flags[flag];
                const editing = open.includes(k);
                return (
                  <div key={k} className={`qrow ${off ? 'off' : ''} ${editing ? 'open' : ''}`} data-testid={`q-${k}`}>
                    <div className="qrow-main">
                      <span className="qname">{(wording[k]?.label ?? '').trim() || FIELDS[k].label}</span>
                      {wording[k]?.hint && <small className="muted">{wording[k]!.hint}</small>}
                      {(custom || optional || off) && (
                        <span className="qtags">
                          {custom && <span className="pill s-sub">Reworded</span>}
                          {optional && <span className="pill s-draft">Optional</span>}
                          {off && <span className="pill s-draft">{hideable ? 'Not asked: counts as 0' : 'Not shown on the form'}</span>}
                        </span>
                      )}
                    </div>
                    <div className="qrow-side">
                      {flag && flag !== 'showDescription' && <label className="qswitch">Required <Switch checked={flags[flag]} label={`${FIELDS[k].label} is required`} onChange={(v) => onFlag(flag, v)} /></label>}
                      {flag === 'showDescription' && <label className="qswitch">Shown <Switch checked={flags.showDescription} label="Show the description box" onChange={(v) => onFlag('showDescription', v)} /></label>}
                      {hideable && <label className="qswitch">Asked <Switch checked={!hidden.includes(k)} label={`Ask ${FIELDS[k].label}`} onChange={(v) => onHide(k, !v)} /></label>}
                      <button type="button" className="btn sm" aria-expanded={editing} aria-label={`Edit ${FIELDS[k].label}`} onClick={() => toggle(k)}>{editing ? 'Done' : 'Edit'}</button>
                    </div>
                    {editing && (
                      <div className="qrow-edit">
                        <label className="f"><span>Question</span><input type="text" autoFocus value={wording[k]?.label ?? ''} maxLength={WORD_LABEL_MAX} placeholder={FIELDS[k].label} aria-label={`Wording of ${FIELDS[k].label}`} onChange={(e) => onWording(k, { label: e.target.value })} /></label>
                        <label className="f"><span>Hint under it (optional)</span><input type="text" value={wording[k]?.hint ?? ''} maxLength={WORD_HINT_MAX} aria-label={`Hint under ${FIELDS[k].label}`} onChange={(e) => onWording(k, { hint: e.target.value })} /></label>
                        <div className="qrow-orig">
                          <small className="muted">Original: {FIELDS[k].label.replace(/\.$/, '')}. Leave the question empty to use it.</small>
                          {custom && <button type="button" className="btn sm ghost" onClick={() => onReset(k)}>Use original</button>}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </>
  );
}

const blank = (n: number): QRow => ({ key: `new-${n}`, label: '', hint: '', kind: 'text', options: [], required: false, step: 'invoice', classifications: [], active: true });

/** Questions of the person's own: add them, say what kind of answer and when they are asked, retire them. */
export function OwnTab({ rows, choices, savedQuestions, onChange }: { rows: QRow[]; choices: readonly Choice[]; savedQuestions: readonly Question[]; onChange: (rows: QRow[]) => void }) {
  const made = useRef(0);
  const [open, setOpen] = useState<string[]>([]);
  const patch = (key: string, p: Partial<QRow>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const offered = choices.filter((c) => c.active);
  const state = (r: QRow) => savedQuestions.find((x) => x.id === r.id);
  const toggle = (key: string) => setOpen((o) => (o.includes(key) ? o.filter((x) => x !== key) : [...o, key]));
  const namesOf = (codes: readonly string[]) => codes.map((c) => choices.find((x) => x.code === c)?.label ?? c).join(', ');
  return (
    <>
      <p className="fe-help">Extra questions for the receipt form. The answers show on the receipt and in the Excel export, and never change an amount. A question is retired rather than deleted, so answers already given are kept.</p>
      <section className="card fe-card" data-testid="own-editor">
        <div className="card-h"><h3>Your questions</h3><small>{rows.length} of {QUESTION_MAX}</small></div>
        <div className="card-b" style={{ display: 'grid', gap: 10 }}>
          {!rows.length && <span className="muted">None yet. Add one, for example "Plate number".</span>}
          {rows.map((r) => {
            const was = state(r);
            // A question not saved yet is always open: there is nothing to fold it down to.
            const editing = !was || open.includes(r.key);
            const listText = r.options.join('\n');
            return (
              <div key={r.key} className={`owncard ${r.active ? '' : 'off'}`} data-testid="own-row">
                <div className="ownhead">
                  <div className="qrow-main">
                    <span className="qname">{r.label.trim() || 'New question'}</span>
                    <small className="muted">
                      {QUESTION_KIND_LABEL[r.kind]} · {r.classifications.length ? `only for ${namesOf(r.classifications)}` : `every receipt, on ${QUESTION_STEP_LABEL[r.step]}`} · {r.required ? 'must be answered' : 'optional'}
                    </small>
                    {!r.active && <span className="qtags"><span className="pill s-draft">Retired: no longer asked, answers are kept</span></span>}
                  </div>
                  <div className="qrow-side">
                    {was && <button type="button" className="btn sm" aria-expanded={editing} aria-label={`Edit ${r.label || 'the question'}`} onClick={() => toggle(r.key)}>{editing ? 'Done' : 'Edit'}</button>}
                    {!was ? <button type="button" className="btn sm ghost" onClick={() => onChange(rows.filter((x) => x.key !== r.key))}>Remove</button>
                      : r.active ? <button type="button" className="btn sm ghost" onClick={() => patch(r.key, { active: false })}>Retire</button>
                      : <button type="button" className="btn sm" onClick={() => patch(r.key, { active: true })}>Bring back</button>}
                  </div>
                </div>
                {editing && (
                  <div className="ownbody">
                    <div className="owngrid">
                      <label className="f"><span>Question</span><input type="text" value={r.label} maxLength={QUESTION_LABEL_MAX} aria-label={`Question ${r.id ?? 'new'}`} placeholder="For example: Plate number" onChange={(e) => patch(r.key, { label: e.target.value })} /></label>
                      <label className="f"><span>Kind of answer{was ? ' (cannot change)' : ''}</span>
                        <select value={r.kind} disabled={!!was} aria-label={`Kind of answer for ${r.label || 'the new question'}`} onChange={(e) => patch(r.key, { kind: e.target.value as QuestionKind })}>
                          {QUESTION_KINDS.map((k) => <option key={k} value={k}>{QUESTION_KIND_LABEL[k]}</option>)}
                        </select>
                      </label>
                      <label className="f"><span>Hint under it (optional)</span><input type="text" value={r.hint} maxLength={160} aria-label={`Hint for ${r.label || 'the new question'}`} onChange={(e) => patch(r.key, { hint: e.target.value })} /></label>
                    </div>
                    {r.kind === 'list' && (
                      <label className="f"><span>The choices, one on each line{was ? ' (more can be added, none taken away)' : ''}</span>
                        <textarea rows={Math.min(8, Math.max(3, r.options.length + 1))} value={listText} aria-label={`Choices for ${r.label || 'the new question'}`} onChange={(e) => patch(r.key, { options: e.target.value.split('\n').map((x) => x.slice(0, OPTION_LABEL_MAX)) })} />
                      </label>
                    )}
                    <div className="qrow-side">
                      <label className="qswitch">Must be answered <Switch checked={r.required} label={`${r.label || 'The new question'} must be answered`} onChange={(v) => patch(r.key, { required: v })} /></label>
                      <label className="qswitch">Asked on
                        <select value={r.classifications.length ? 'spend' : r.step} disabled={r.classifications.length > 0} aria-label={`Page for ${r.label || 'the new question'}`} onChange={(e) => patch(r.key, { step: e.target.value as QRow['step'] })}>
                          {(['invoice', 'spend'] as const).map((s) => <option key={s} value={s}>{QUESTION_STEP_LABEL[s]}</option>)}
                        </select>
                      </label>
                    </div>
                    <div>
                      <div className="muted" style={{ fontSize: '.86rem', marginBottom: 6 }}>{r.classifications.length ? 'Asked only when the classification is one of these (then it is on the Reason for spending page):' : 'Asked on every receipt. To ask it only for some classifications, tick them:'}</div>
                      <div className="sf-chips" role="group" aria-label={`Classifications for ${r.label || 'the new question'}`}>
                        {offered.map((c) => (
                          <label key={c.code} className={`sf-chip ${r.classifications.includes(c.code) ? 'on' : ''}`}>
                            <input type="checkbox" checked={r.classifications.includes(c.code)} onChange={() => patch(r.key, { classifications: r.classifications.includes(c.code) ? r.classifications.filter((x) => x !== c.code) : [...r.classifications, c.code] })} /><span>{c.label}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                    {r.required && r.active && <small className="muted">A receipt saved earlier as a draft, or sent back, has to answer it before it can be sent.</small>}
                  </div>
                )}
              </div>
            );
          })}
          <div><button type="button" className="btn" disabled={rows.length >= QUESTION_MAX} onClick={() => onChange([...rows, blank(++made.current)])} data-testid="add-question"><Icon name="plus" size={16} />Add a question</button></div>
        </div>
      </section>

      <details className="card fe-more" data-testid="own-preview">
        <summary>See how a Med Ref sees them</summary>
        <div className="card-b" style={{ display: 'grid', gap: 14 }}>
          {!rows.some((r) => r.active && r.label.trim()) && <span className="muted">Nothing to show yet.</span>}
          {rows.filter((r) => r.active && r.label.trim()).map((r) => (
            <div key={r.key}>
              <div className="q">{r.label.trim()}{r.required && <i className="req"> *</i>} <small className="muted">{r.classifications.length ? `only for ${namesOf(r.classifications)}` : 'every receipt'}</small></div>
              {r.hint.trim() && <small className="muted qhint">{r.hint.trim()}</small>}
              {r.kind === 'yesno' ? <div className="choices"><div className="choice" style={{ cursor: 'default' }}><span className="dot" /><span><b>Yes</b></span></div><div className="choice" style={{ cursor: 'default' }}><span className="dot" /><span><b>No</b></span></div></div>
                : r.kind === 'list' ? <select disabled aria-hidden="true"><option>Choose…</option>{r.options.filter((o) => o.trim()).map((o) => <option key={o}>{o}</option>)}</select>
                : <input disabled aria-hidden="true" type={r.kind === 'date' ? 'date' : 'text'} placeholder={r.kind === 'number' ? 'A number' : ''} />}
            </div>
          ))}
        </div>
      </details>
    </>
  );
}
