import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  TAX_BASES, TX_TYPES, TX_TYPE_NAME, originalRule, peso, ruleChanges, ruleExample, taxRuleFor,
  type AppSettings, type FormNow, type TaxBase, type TaxRule, type TxType,
} from '@reimsys/shared';
import { api, errMsg, fmtDate, localToday } from '../api';
import { Modal, Switch, useToast } from '../ui';

/** What is typed for a change. Numbers stay text until it is sent, so a box can be emptied. */
interface Form { from: string; vatRate: string; defaultWhtRate: string; types: Record<TxType, { withheld: boolean; rate: string }>; base: TaxBase; takeTax: boolean; takeDiscount: boolean }

const toForm = (r: TaxRule): Form => ({
  from: '', vatRate: String(r.vatRate), defaultWhtRate: String(r.defaultWhtRate), base: r.base, takeTax: r.takeTax, takeDiscount: r.takeDiscount,
  types: Object.fromEntries(TX_TYPES.map((t) => [t, { withheld: r.types[t].withheld, rate: r.types[t].rate === null ? '' : String(r.types[t].rate) }])) as Form['types'],
});
const toRule = (f: Form): TaxRule => ({
  from: f.from, vatRate: Number(f.vatRate), defaultWhtRate: Number(f.defaultWhtRate), base: f.base, takeTax: f.takeTax, takeDiscount: f.takeDiscount,
  types: Object.fromEntries(TX_TYPES.map((t) => [t, { withheld: f.types[t].withheld, rate: f.types[t].rate.trim() === '' ? null : Number(f.types[t].rate) }])) as TaxRule['types'],
});
const tomorrow = () => new Date(Date.parse(`${localToday()}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** What the tax is figured on, as it reads inside a formula. */
const BASE_TERM: Record<TaxBase, string> = { net: 'Amount without VAT (vatable + VAT-exempt)', vatable: 'Vatable amount', gross: 'Invoice total' };

/** A rule as two formulas and a small table. */
function RuleView({ rule }: { rule: TaxRule }) {
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="formulas">
        <div className="formula"><b>Tax withheld</b><i>=</i><span className="term">{BASE_TERM[rule.base]}</span><i>×</i><span className="term">Withholding rate</span></div>
        <div className="formula">
          <b>Amount paid</b><i>=</i><span className="term">Invoice total</span>
          {rule.takeTax && <><i>−</i><span className="term">Tax withheld</span></>}
          {rule.takeDiscount && <><i>−</i><span className="term">Discount</span></>}
        </div>
      </div>
      <table className="ruletable">
        <thead><tr><th>Business transaction</th><th>Tax withheld?</th><th>Rate</th></tr></thead>
        <tbody>
          {TX_TYPES.map((t) => (
            <tr key={t}>
              <td>{TX_TYPE_NAME[t]}</td>
              <td><span className={`pill ${rule.types[t].withheld ? 's-app' : 's-draft'}`}>{rule.types[t].withheld ? 'Yes' : 'No'}</span></td>
              <td>{!rule.types[t].withheld ? '—' : rule.types[t].rate === null ? 'Typed by the Med Ref' : `${rule.types[t].rate}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <small className="muted">VAT rate {rule.vatRate}% · default withholding rate {rule.defaultWhtRate}% (used for the potential loss estimate when no rate is typed)</small>
    </div>
  );
}

/** Access → Form → Tax rules: the rule in force, changes that are planned, and a way to plan one. */
export function TaxTab({ saved, settings }: { saved: FormNow; settings: AppSettings }) {
  const toast = useToast();
  const qc = useQueryClient();
  const today = localToday();
  const original = originalRule(settings);
  const list = saved.taxRules;
  const inForce = taxRuleFor(today, settings);
  const last = list.at(-1) ?? original;
  const [form, setForm] = useState<Form>(() => toForm(last));
  const [confirm, setConfirm] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);
  // Planning a change is rare, so it stays folded away until asked for.
  const [planning, setPlanning] = useState(false);

  const candidate = toRule(form);
  const valid = [candidate.vatRate, candidate.defaultWhtRate, ...TX_TYPES.map((t) => candidate.types[t].rate ?? 0)].every((n) => Number.isFinite(n) && n >= 0 && n <= 100) && candidate.vatRate <= 30;
  const said = ruleChanges(last, candidate);
  const before = ruleExample(last);
  const after = ruleExample(candidate);

  const done = (d: FormNow, message: string) => { qc.setQueryData(['form'], d); void qc.invalidateQueries({ queryKey: ['form-versions'] }); toast(message); };
  const add = useMutation({
    mutationFn: () => api<FormNow>('/form/tax-rules', { method: 'POST', body: { version: saved.version, rule: candidate } }),
    onSuccess: (d) => { setConfirm(false); setPlanning(false); setForm(toForm(d.taxRules.at(-1) ?? original)); done(d, `Saved. It starts on ${fmtDate(candidate.from)}.`); },
    onError: (e) => { setConfirm(false); toast(errMsg(e), 'bad'); void qc.invalidateQueries({ queryKey: ['form'] }); },
  });
  const cancel = useMutation({
    mutationFn: (from: string) => api<FormNow>('/form/tax-rules/cancel', { method: 'POST', body: { version: saved.version, from } }),
    onSuccess: (d) => { setCancelling(null); setForm(toForm(d.taxRules.at(-1) ?? original)); done(d, 'Cancelled.'); },
    onError: (e) => { setCancelling(null); toast(errMsg(e), 'bad'); void qc.invalidateQueries({ queryKey: ['form'] }); },
  });

  const set = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }));
  const setType = (t: TxType, p: Partial<Form['types'][TxType]>) => setForm((f) => ({ ...f, types: { ...f.types, [t]: { ...f.types[t], ...p } } }));
  const problem = !form.from ? 'Choose the date the change starts.' : form.from < tomorrow() ? 'A change can start tomorrow or later.' : !valid ? 'Check the rates: each is a number from 0 to 100 (the VAT rate up to 30).' : !said.length ? 'Change something first.' : '';

  return (
    <>
      <p className="fe-help">Nothing here needs changing from day to day. A change starts on a date you choose, tomorrow or later. A receipt follows the rule in force on its invoice date, so nothing already made is changed.</p>

      <section className="card fe-card" data-testid="tax-now">
        <div className="card-h"><h3>Rule in force now</h3><small>{list.some((r) => r.from <= today) ? `Since ${fmtDate(inForce.from || today)}` : 'Since the start'}</small></div>
        <div className="card-b"><RuleView rule={inForce} /></div>
      </section>

      <section className="card fe-card" data-testid="tax-history">
        <div className="card-h"><h3>Changes</h3><small>{list.length ? 'Oldest first' : 'None yet'}</small></div>
        <div className="card-b" style={{ display: 'grid', gap: 12 }}>
          {list.map((r, i) => (
            <div className="versionrow" key={r.from} data-testid="tax-change">
              <div>
                <b>From {fmtDate(r.from)}</b> {r.from > today ? <span className="pill s-sub">Planned</span> : <span className="pill s-app">In force</span>}
                <div className="muted" style={{ fontSize: '.9rem' }}>{ruleChanges(i === 0 ? original : list[i - 1]!, r).join(', ') || 'No difference'}</div>
              </div>
              {r.from > today && <button type="button" className="btn sm" onClick={() => setCancelling(r.from)}>Cancel</button>}
            </div>
          ))}
          <small className="muted">Before any change, the VAT rate {original.vatRate}% and default withholding rate {original.defaultWhtRate}% come from Settings.</small>
        </div>
      </section>

      {!planning ? (
        <section className="card fe-card fe-ask">
          <div><b>Need to change a formula or a rate?</b><div className="muted">You see an example of the result before anything is saved.</div></div>
          <button type="button" className="btn pri" onClick={() => setPlanning(true)} data-testid="tax-plan">Plan a change</button>
        </section>
      ) : (
        <section className="card fe-card" data-testid="tax-add">
          <div className="card-h"><h3>Plan a change</h3><button type="button" className="btn sm ghost" onClick={() => { setPlanning(false); setForm(toForm(last)); }}>Close without saving</button></div>
          <div className="card-b fe-steps">
            <div className="fe-step">
              <h4><span>1</span>When does it start?</h4>
              <label className="f" style={{ maxWidth: 260 }}><span>Starts on</span><input type="date" min={tomorrow()} value={form.from} aria-label="The change starts on" onChange={(e) => set({ from: e.target.value })} /></label>
            </div>

            <div className="fe-step">
              <h4><span>2</span>The formulas</h4>
              <div className="formulas">
                <div className="formula">
                  <b>Tax withheld</b><i>=</i>
                  <select value={form.base} aria-label="The tax is figured on" onChange={(e) => set({ base: e.target.value as TaxBase })}>{TAX_BASES.map((b) => <option key={b} value={b}>{BASE_TERM[b]}</option>)}</select>
                  <i>×</i><span className="term">Withholding rate</span>
                </div>
                <div className="formula">
                  <b>Amount paid</b><i>=</i><span className="term">Invoice total</span>
                  <label className={`term pick ${form.takeTax ? '' : 'out'}`}><i>−</i> Tax withheld <Switch checked={form.takeTax} label="Take off the tax withheld" onChange={(v) => set({ takeTax: v })} /></label>
                  <label className={`term pick ${form.takeDiscount ? '' : 'out'}`}><i>−</i> Discount <Switch checked={form.takeDiscount} label="Take off the discount" onChange={(v) => set({ takeDiscount: v })} /></label>
                </div>
              </div>
            </div>

            <div className="fe-step">
              <h4><span>3</span>Which transactions have tax withheld, and the rates</h4>
              <table className="ruletable">
                <thead><tr><th>Business transaction</th><th>Tax withheld?</th><th>Rate (%)</th></tr></thead>
                <tbody>
                  {TX_TYPES.map((t) => (
                    <tr key={t} data-testid={`tax-type-${t}`}>
                      <td>{TX_TYPE_NAME[t]}</td>
                      <td><select value={form.types[t].withheld ? 'yes' : 'no'} aria-label={`Tax withheld on ${TX_TYPE_NAME[t]}`} onChange={(e) => setType(t, { withheld: e.target.value === 'yes' })}><option value="yes">Yes</option><option value="no">No</option></select></td>
                      <td><input type="number" step="0.5" min="0" max="100" value={form.types[t].rate} disabled={!form.types[t].withheld} placeholder={form.types[t].withheld ? '' : '—'} aria-label={`Rate for ${TX_TYPE_NAME[t]}`} onChange={(e) => setType(t, { rate: e.target.value })} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <small className="muted">Leave a rate empty and the Med Ref types it on each receipt.</small>
              <div className="owngrid">
                <label className="f"><span>VAT rate (%)</span><input type="number" step="0.5" min="0" max="30" value={form.vatRate} aria-label="VAT rate from then" onChange={(e) => set({ vatRate: e.target.value })} /></label>
                <label className="f"><span>Default withholding rate (%)</span><input type="number" step="0.5" min="0" max="100" value={form.defaultWhtRate} aria-label="Default withholding rate from then" onChange={(e) => set({ defaultWhtRate: e.target.value })} /></label>
              </div>
            </div>

            <div className="fe-step">
              <h4><span>4</span>Check the result</h4>
              <div className="exbox" data-testid="tax-example">
                <b>Example: a vatable invoice of {peso(1120)} (₱1,000 and 12% VAT)</b>
                <div className="taxex">
                  <span />
                  <b>Now</b><b>With the change</b>
                  {TX_TYPES.map((t) => (
                    <span key={t} style={{ display: 'contents' }}>
                      <span>{TX_TYPE_NAME[t]}</span>
                      <span>{before[t].withheld ? `tax ${peso(before[t].tax)}` : 'no tax'}, pay {peso(before[t].pay)}</span>
                      <span data-testid={`tax-example-${t}`} className={before[t].pay !== after[t].pay || before[t].tax !== after[t].tax ? 'diff' : ''}>{after[t].withheld ? `tax ${peso(after[t].tax)}` : 'no tax'}, pay {peso(after[t].pay)}</span>
                    </span>
                  ))}
                </div>
              </div>
              {said.length > 0 && <div className="muted" data-testid="tax-says">You change: {said.join(', ')}.</div>}
              {problem && form.from !== '' && <span className="err" role="alert">{problem}</span>}
              {problem && form.from === '' && <small className="muted">{problem}</small>}
              <div><button type="button" className="btn pri" disabled={!!problem || add.isPending} onClick={() => setConfirm(true)}>Plan this change</button></div>
            </div>
          </div>
        </section>
      )}

      {confirm && (
        <Modal title="Plan this tax change?" onClose={() => setConfirm(false)}>
          <p>From <b>{fmtDate(form.from)}</b>: {said.join(', ')}.</p>
          <p>Receipts dated on or after that day follow the new rule. Receipts dated before it keep the old one. You can cancel it until it starts.</p>
          <div className="btns"><button className="btn" onClick={() => setConfirm(false)}>Cancel</button><button className="btn pri" disabled={add.isPending} onClick={() => add.mutate()} data-testid="confirm-tax">Plan it</button></div>
        </Modal>
      )}
      {cancelling && (
        <Modal title="Cancel this change?" onClose={() => setCancelling(null)}>
          <p>The change that starts on <b>{fmtDate(cancelling)}</b> will not happen.</p>
          <div className="btns"><button className="btn" onClick={() => setCancelling(null)}>Keep it</button><button className="btn bad" disabled={cancel.isPending} onClick={() => cancel.mutate(cancelling)}>Cancel the change</button></div>
        </Modal>
      )}
    </>
  );
}
