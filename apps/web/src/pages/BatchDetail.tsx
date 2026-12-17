import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BATCH_STEP_LABEL, MEAL_EXCEPTION_LABEL, RECEIPT_STATUSES, STATUS_LABEL, batchLabel, canViewBatches } from '@reimsys/shared';
import { api, errMsg, fmtDateTime, money } from '../api';
import { useAuth } from '../auth';
import { CloseBatchDialog, refreshBatches } from '../components/MyBatch';
import { ExportButton } from '../components/ExportPreview';
import { PayDialog } from '../components/PayDialog';
import type { BatchDetail, BatchStep } from '../types';
import { Empty, Icon, Modal, useToast } from '../ui';
import { batchSpan } from './Batches';
import { ReceiptRow } from './Receipts';

interface Outcome { id: number; refNo: string | null; ok: boolean; message: string }
const STEP_BUTTON: Record<BatchStep, string> = { check: 'Check', approve: 'Approve', pay: 'Pay' };

/** Lists the receipts that were skipped, each with its reason. */
function Results({ title, results, onClose }: { title: string; results: Outcome[]; onClose: () => void }) {
  const skipped = results.filter((x) => !x.ok);
  return (
    <Modal title={title} onClose={onClose}>
      {skipped.length > 0 && <p>These were skipped. Each one follows the usual rules: open it, view its evidence (and confirm the company details when asked), then try again.</p>}
      {skipped.map((x) => <div key={x.id} className="pref" style={{ padding: '8px 0' }}><div><b>{x.refNo ?? `#${x.id}`}</b><br /><small className="muted">{x.message}</small></div></div>)}
      <div className="btns"><button className="btn pri" onClick={onClose}>Close</button></div>
    </Modal>
  );
}

export function BatchDetailPage() {
  const id = Number(useParams().id);
  const qc = useQueryClient();
  const toast = useToast();
  const { me, can } = useAuth();
  const q = useQuery({ queryKey: ['batch', id], queryFn: () => api<{ batch: BatchDetail }>(`/batches/${id}`), retry: false });
  const [step, setStep] = useState<'check' | 'approve' | null>(null);
  const [note, setNote] = useState('');
  const [paying, setPaying] = useState(false);
  const [closing, setClosing] = useState(false);
  const [confirmReopen, setConfirmReopen] = useState(false);
  const [results, setResults] = useState<{ title: string; list: Outcome[] } | null>(null);
  const refresh = () => refreshBatches(qc);

  const process = useMutation({
    mutationFn: (action: 'check' | 'approve') => api<{ done: number; skipped: number; results: Outcome[] }>(`/batches/${id}/process`, { method: 'POST', body: { action, note: note.trim() || undefined } }),
    onSuccess: (d, action) => {
      setStep(null); setNote(''); refresh();
      if (d.skipped) setResults({ title: `${d.done} of ${d.results.length} done`, list: d.results });
      else toast(`${d.done} receipt${d.done === 1 ? '' : 's'} ${action === 'check' ? 'checked' : 'approved'}.`);
    },
    onError: (e) => { toast(errMsg(e), 'bad'); refresh(); },
  });
  const reopen = useMutation({
    mutationFn: () => api(`/batches/${id}/reopen`, { method: 'POST', body: {} }),
    onSuccess: () => { setConfirmReopen(false); toast('Batch reopened.'); refresh(); },
    onError: (e) => { setConfirmReopen(false); toast(errMsg(e), 'bad'); refresh(); },
  });

  const back = <Link className="back" to="/batches"><Icon name="back" size={18} />{canViewBatches(can) ? 'Back to batches' : 'Back to my batch'}</Link>;
  if (q.isError) return <>{back}<Empty title="Batch not found">{errMsg(q.error)}</Empty></>;
  if (!q.data || !me) return <div className="empty">Loading…</div>;
  const b = q.data.batch;
  const mine = b.owner?.id === me.id;
  const people = [...new Map(b.receipts.map((r) => [r.encoder.id, r.encoder.name])).entries()];
  const lateCount = b.receipts.filter((r) => r.batchLateAt).length;
  // Said to those waiting on the money: the Med Ref and Accounting.
  const heldBack = !b.closed && !!b.owner && (mine || can('payment.mark')) && (b.counts.approved ?? 0) > 0;

  return (
    <>
      {back}
      <div className="dh">
        <div className="ttl">
          <h1>{b.code}{b.name && <span className="muted" style={{ fontWeight: 500 }}> · {b.name}</span>}</h1>
          <div className="meta">
            {b.closed ? <span className="pill s-draft">Closed</span> : <span className="pill s-app">Open</span>}
            <span className="muted">{b.owner ? `${b.owner.name} · ` : ''}{b.count} receipt{b.count === 1 ? '' : 's'} · {batchSpan(b)}</span>
            <span className="amt-big">{money(b.total)}</span>
            {b.payable.length > 0 && b.payable.some((p) => p.toPay !== p.amount) && <span className="muted" data-testid="batch-to-pay">{money(b.toPay)} to pay</span>}
          </div>
        </div>
        <div className="actionbar">
          {mine && !b.closed && can('receipt.create') && <Link className="btn pri" to="/receipts/new" data-testid="add-receipt"><Icon name="plus" size={18} />Add receipt</Link>}
          {b.steps.filter((s) => s !== 'pay').map((s) => (b.ready[s] ?? 0) > 0 && <button key={s} className="btn pri" onClick={() => setStep(s as 'check' | 'approve')}><Icon name="check" size={18} />{STEP_BUTTON[s]} {b.ready[s]}</button>)}
          {b.steps.includes('pay') && b.payable.length > 0 && <button className="btn ok" onClick={() => setPaying(true)}><Icon name="wallet" size={18} />Pay {b.payable.length}</button>}
          {b.canClose && <button className="btn" onClick={() => setClosing(true)} data-testid="close-batch"><Icon name="check" size={18} />Close batch</button>}
          {b.canReopen && <button className="btn" onClick={() => setConfirmReopen(true)} data-testid="reopen-batch"><Icon name="undo" size={18} />Reopen</button>}
          <ExportButton className="btn compact" path="/receipts/export" qs={`format=xlsx&batchId=${b.id}`} label="Export" testId="export-batch"><Icon name="download" size={18} /><span>Export</span></ExportButton>
        </div>
      </div>

      {heldBack && <div className="callout warn" data-testid="pay-after-close"><Icon name="wallet" /><div><b>Paid after it is closed</b><span>{mine ? 'Accounting can reimburse you once you close this batch.' : `Accounting can pay it once ${b.owner!.name} closes the batch.`}</span></div></div>}
      {mine && b.draftsWaiting > 0 && <div className="callout" data-testid="waiting-drafts"><Icon name="info" /><div><b>{b.draftsWaiting} draft{b.draftsWaiting === 1 ? ' is' : 's are'} not submitted yet</b><span>Submit or delete {b.draftsWaiting === 1 ? 'it' : 'them'} before closing. <Link to="/receipts?status=draft" style={{ color: 'var(--accent)' }}>See your drafts</Link></span></div></div>}
      {!b.closed && b.requestsWaiting > 0 && <div className="callout" data-testid="requests-waiting"><Icon name="info" /><div><b>{b.requestsWaiting} receipt{b.requestsWaiting === 1 ? ' is' : 's are'} waiting for an admin</b>{!mine && can('batch.override') && <span><Link to="/batches" style={{ color: 'var(--accent)' }}>See the requests</Link></span>}</div></div>}
      {b.hidden > 0 && <div className="callout ok"><Icon name="info" /><div><b>{b.hidden} more receipt{b.hidden === 1 ? ' is' : 's are'} in this batch</b><span>at a step you do not see. They appear here when they reach you.</span></div></div>}
      {b.steps.length > 0 && !b.steps.some((s) => (b.ready[s] ?? 0) > 0) && b.count > 0 && <div className="callout ok"><Icon name="check" /><div><b>Nothing in this batch is waiting for you</b></div></div>}

      <section className="card tcard">
        <div className="panel-bar">
          <div className="chips">
            {RECEIPT_STATUSES.filter((s) => b.counts[s]).map((s) => <span key={s} className="chip">{STATUS_LABEL[s]}<span className="n">{b.counts[s]}</span></span>)}
            {lateCount > 0 && <span className="chip" data-testid="late-count">Accepted late<span className="n">{lateCount}</span></span>}
          </div>
        </div>
        <div className="panel-body">
          {people.map(([pid, name]) => {
            const rows = b.receipts.filter((r) => r.encoder.id === pid);
            return (
              <div key={pid} className="paygrp">
                <div className="card-h"><h2>{name}</h2><small>{rows.length} receipt{rows.length === 1 ? '' : 's'} · {money(rows.reduce((s, r) => s + Math.round(r.amount * 100), 0) / 100)}</small></div>
                {rows.map((r) => (
                  <div key={r.id} className="bat-line">
                    <div className="bat-main"><ReceiptRow r={r} showEncoder={false} hideBatch /></div>
                    <div className="bat-tags">
                      {r.batchLateAt && <button type="button" className="pill late" title={`Accepted late, ${fmtDateTime(r.batchLateAt)}: ${r.batchLateNote ?? ''}`} aria-label={`${r.refNo} was accepted late: ${r.batchLateNote ?? ''}`} onClick={() => toast(`Accepted late, ${fmtDateTime(r.batchLateAt)}: ${r.batchLateNote ?? ''}`)}>Late</button>}
                      {r.mealException && <button type="button" className="pill late" title={`${MEAL_EXCEPTION_LABEL[r.mealException]}: ${r.mealNote ?? ''}`} aria-label={`${r.refNo}, ${MEAL_EXCEPTION_LABEL[r.mealException].toLowerCase()}: ${r.mealNote ?? ''}`} onClick={() => toast(`${MEAL_EXCEPTION_LABEL[r.mealException!]}: ${r.mealNote ?? ''}`)}>{MEAL_EXCEPTION_LABEL[r.mealException]}</button>}
                      {r.readyFor && <span className="pill s-chk" title="Waiting for you">{BATCH_STEP_LABEL[r.readyFor]}</span>}
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
          {!b.receipts.length && <Empty title="No receipts here yet">{mine && !b.closed ? 'Receipts you submit now join this batch.' : 'None of its receipts are at a step you see.'}</Empty>}
        </div>
      </section>

      {step && (
        <Modal title={`${STEP_BUTTON[step]} ${b.ready[step]} receipt${b.ready[step] === 1 ? '' : 's'} in ${b.code}`} onClose={() => setStep(null)}>
          <p>Each receipt follows the usual rules. You must already have opened its evidence{step === 'check' ? ', and receipts with a BIR invoice need the company details confirmed on their own page' : ''}. Any that are not ready are skipped, and you will see which and why.</p>
          <label className="f"><span>Remark for all <span className="hint">Optional</span></span><textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></label>
          <div className="btns"><button className="btn" onClick={() => setStep(null)}>Cancel</button><button className="btn pri" disabled={process.isPending} onClick={() => process.mutate(step)}>{process.isPending ? 'Working…' : STEP_BUTTON[step]}</button></div>
        </Modal>
      )}
      {paying && (
        <PayDialog
          payee={batchLabel(b)}
          endpoint={`/batches/${b.id}/pay`}
          lines={[...b.payable].sort((x, y) => x.person.localeCompare(y.person) || x.id - y.id).map((p) => ({ id: p.id, refNo: p.refNo, vendor: p.vendor, amount: p.amount, toPay: p.toPay, deducted: p.deducted, version: p.version, person: p.person }))}
          onClose={() => setPaying(false)}
          onDone={() => { setPaying(false); refresh(); }}
        />
      )}
      {closing && <CloseBatchDialog batch={b} forOther={mine ? undefined : b.owner?.name} onClose={() => setClosing(false)} />}
      {confirmReopen && (
        <Modal title={`Reopen ${b.code}?`} onClose={() => setConfirmReopen(false)}>
          <p>{b.owner?.name} can add receipts to it again, and Accounting cannot pay what is left in it until it is closed once more.</p>
          <div className="btns"><button className="btn" onClick={() => setConfirmReopen(false)}>Cancel</button><button className="btn pri" disabled={reopen.isPending} onClick={() => reopen.mutate()}>Reopen</button></div>
        </Modal>
      )}
      {results && <Results title={results.title} results={results.list} onClose={() => setResults(null)} />}
    </>
  );
}
