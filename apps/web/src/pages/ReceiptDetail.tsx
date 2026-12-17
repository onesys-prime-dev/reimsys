import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { answerText, canViewBatches, classificationText, cleanText, deductionsOf, fixStepFor, formConfig, issueLabel, issuesFor, netAmount, wordOr, STATUS_LABEL, TRANSACTION_LABEL, VAT_LABEL, REQUEST_REASON_MAX, MEAL_EXCEPTION_LABEL, REQUEST_KIND_LABEL, type ReceiptAction, type ReturnIssueCode } from '@reimsys/shared';
import { ApiError, api, errMsg, fmtDate, fmtDateTime, money, printUrl } from '../api';
import { useAuth } from '../auth';
import { Comments } from '../components/Comments';
import { EvidenceViewer } from '../components/EvidenceViewer';
import { OpenBatchButton, refreshBatches } from '../components/MyBatch';
import { PayDialog } from '../components/PayDialog';
import type { HistoryItem, ReceiptDetail } from '../types';
import { Empty, Icon, isGone, LoadProblem, Modal, StatusPill, useToast } from '../ui';
import { ReasonModal } from '../components/ReasonModal';

const COPY: Record<ReceiptAction, { label: string; icon: string; cls: string; title: string; desc: string; field: string; ok: string }> = {
  withdraw: { label: 'Withdraw', icon: 'undo', cls: '', title: 'Withdraw this receipt', desc: 'It goes back to Draft so you can change it. Checkers will no longer see it until you submit it again.', field: 'Why are you withdrawing it', ok: 'Withdrawn. It is a draft again.' },
  submit: { label: 'Submit for checking', icon: 'check', cls: 'pri', title: '', desc: '', field: '', ok: 'Submitted. Checkers have been notified.' },
  check: { label: 'Mark checked', icon: 'check', cls: 'pri', title: 'Mark as checked', desc: 'Add remarks for the Approver. Optional.', field: 'Remarks', ok: 'Marked as checked. Approvers have been notified.' },
  return: { label: 'Return', icon: 'undo', cls: '', title: 'Return to Med Ref', desc: 'Tell the Med Ref what to fix. They will get an email.', field: 'What needs to be corrected', ok: 'Returned. The Med Ref has been emailed.' },
  approve: { label: 'Approve', icon: 'check', cls: 'ok', title: 'Approve this record', desc: 'A reimbursement document will be created and the Med Ref will be emailed.', field: 'Remark', ok: 'Approved. The reimbursement document is being prepared.' },
  disapprove: { label: 'Disapprove', icon: 'x', cls: 'bad', title: 'Disapprove this record', desc: 'A reason is required. The Med Ref will see it in the email.', field: 'Reason for disapproval', ok: 'Disapproved. The Med Ref has been emailed.' },
  reserve: { label: 'Reserve', icon: 'pause', cls: 'hold', title: 'Put this record on hold', desc: 'A note is required. You can release it back to your queue later.', field: 'Why is it on hold', ok: 'Put on hold. The Med Ref has been emailed.' },
  request: { label: 'Ask for more proof', icon: 'camera', cls: '', title: 'Ask for more proof', desc: 'The receipt goes back to the Med Ref, who can add photos or fix details and send it again. It will be checked again from the start.', field: 'What proof or correction do you need', ok: 'Sent back to the Med Ref. They have been emailed.' },
  undo: { label: 'Take back decision', icon: 'undo', cls: '', title: 'Take back this decision', desc: 'The receipt goes back to Checked and the Med Ref is told to disregard the earlier decision. Any reimbursement document is removed.', field: 'Why are you taking it back', ok: 'Decision taken back. The receipt is back in your queue.' },
  pay: { label: 'Mark as paid', icon: 'wallet', cls: 'ok', title: '', desc: '', field: '', ok: '' },
  reverse_payment: { label: 'Reverse payment', icon: 'undo', cls: 'bad', title: 'Reverse this payment', desc: 'The receipt goes back to Approved and the Med Ref is told to disregard the payment notice. The payment and its proof stay in the history.', field: 'Why is the payment being reversed', ok: 'Payment reversed. The receipt is Approved again.' },
  release: { label: 'Release to queue', icon: 'check', cls: 'pri', title: 'Release the hold', desc: 'The record returns to your approval queue.', field: 'Remark', ok: 'Released. The record is back in your queue.' },
};
type Seen = { company: boolean; tin: boolean; address: boolean };
const yn = (v: boolean | null) => (v === null ? '-' : v ? 'Yes' : 'No');
const ORDER: ReceiptAction[] = ['reverse_payment', 'undo', 'request', 'withdraw', 'return', 'disapprove', 'reserve', 'check', 'approve', 'release', 'submit', 'pay'];

export function ReceiptDetailPage() {
  const id = Number(useParams().id);
  const { me, can } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [modal, setModal] = useState<ReceiptAction | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [allHistory, setAllHistory] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  // Submitting with no open batch asks first; asking an admin, and answering one, each take a few words.
  const [askOpen, setAskOpen] = useState(false);
  const [asking, setAsking] = useState<'ask' | 'reject' | null>(null);
  // The request that was on screen when the admin began to say no.
  const [answering, setAnswering] = useState<number | undefined>(undefined);
  const [askEdit, setAskEdit] = useState(false);

  const q = useQuery({
    queryKey: ['receipt', id],
    queryFn: () => api<{ receipt: ReceiptDetail }>(`/receipts/${id}`),
    // The document is built in the background, so keep checking until it is ready. After a passing failure, ask again.
    refetchInterval: (query) => (query.state.status === 'error' && !isGone(query.state.error) ? 5000 : query.state.data?.receipt.document?.status === 'pending' ? 1500 : false),
  });
  const history = useQuery({ queryKey: ['history', id], queryFn: () => api<{ items: HistoryItem[] }>(`/receipts/${id}/history`), enabled: q.isSuccess });
  const r = q.data?.receipt;

  // Looking at a receipt is reading what the bell said about it, so clear those notices.
  useEffect(() => {
    if (!q.isSuccess) return;
    api('/notifications/read', { method: 'POST', body: { receiptId: id } })
      .then(() => qc.invalidateQueries({ queryKey: ['notifications'] }))
      .catch(() => undefined);
  }, [id, q.isSuccess]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => { qc.invalidateQueries({ queryKey: ['receipt', id] }); qc.invalidateQueries({ queryKey: ['history', id] }); qc.invalidateQueries({ queryKey: ['receipts'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); };
  const act = useMutation({
    // thenEdit: the Edit button on a submitted receipt withdraws it and goes straight to the form.
    mutationFn: ({ action, note, seen, issues }: { action: ReceiptAction; note?: string; seen?: Seen; issues?: ReturnIssueCode[]; thenEdit?: boolean }) => api<{ receipt: ReceiptDetail }>(`/receipts/${id}/${action}`, { method: 'POST', body: { note, seen, issues, version: r!.version } }),
    onSuccess: (d, v) => {
      toast(v.thenEdit ? 'It is a draft now. Submit it again when you are done.' : COPY[v.action].ok); setModal(null); setAskEdit(false);
      // The form must be given the draft, or it would say this receipt can no longer be edited.
      if (v.thenEdit) { qc.setQueryData(['receipt', id], d); refresh(); nav(`/receipts/${id}/edit`); return; }
      // Sending it back takes the receipt out of the approver's view, so go to the list instead of showing "not found".
      if (v.action === 'request') { qc.removeQueries({ queryKey: ['receipt', id] }); refresh(); nav('/receipts'); return; }
      qc.setQueryData(['receipt', id], d); refresh();
    },
    onError: (e) => { toast(errMsg(e), 'bad'); setModal(null); setAskEdit(false); refreshBatches(qc); },
  });
  // The request to accept a receipt: made or cancelled by its Med Ref, answered by an admin.
  const request = useMutation({
    mutationFn: ({ what, text, requestId }: { what: 'ask' | 'cancel' | 'accept' | 'reject'; text?: string; requestId?: number }) =>
      what === 'ask' ? api<{ receipt?: ReceiptDetail }>(`/receipts/${id}/late-request`, { method: 'POST', body: { reason: text } })
        : what === 'cancel' ? api<{ receipt?: ReceiptDetail }>(`/receipts/${id}/late-request`, { method: 'DELETE' })
          : api<{ receipt?: ReceiptDetail }>(`/receipts/${id}/late-request/${what}`, { method: 'POST', body: what === 'reject' ? { note: text, requestId } : { requestId } }),
    onSuccess: (d, v) => {
      setAsking(null);
      toast(v.what === 'ask' ? 'Sent to the admins. You will be told their answer.' : v.what === 'cancel' ? 'Request cancelled.' : v.what === 'accept' ? 'Accepted. It is now with the Checker.' : 'Not accepted. The Med Ref has been told.');
      // A draft is private to its Med Ref: once answered with no, the admin cannot open it any more.
      if (v.what === 'reject' && r?.status === 'draft') { qc.removeQueries({ queryKey: ['receipt', id] }); refreshBatches(qc); nav('/batches'); return; }
      if (d.receipt) qc.setQueryData(['receipt', id], d);
      refreshBatches(qc); qc.invalidateQueries({ queryKey: ['history', id] });
    },
    onError: (e) => { setAsking(null); toast(errMsg(e), 'bad'); refreshBatches(qc); qc.invalidateQueries({ queryKey: ['history', id] }); },
  });
  const del = useMutation({
    mutationFn: () => api(`/receipts/${id}`, { method: 'DELETE' }),
    onSuccess: () => { toast('Draft deleted.'); qc.removeQueries({ queryKey: ['receipt', id] }); qc.invalidateQueries({ queryKey: ['receipts'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); nav('/receipts'); },
    onError: (e) => { toast(errMsg(e), 'bad'); setConfirmDelete(false); },
  });
  const copy = useMutation({
    mutationFn: () => api<{ receipt: ReceiptDetail; warnings: string[] }>(`/receipts/${id}/copy`, { method: 'POST' }),
    // A file that could not be copied is named, so it is not missed before submitting.
    onSuccess: (d) => { toast('Copied into a new draft.'); d.warnings.forEach((w) => toast(w, 'bad')); qc.invalidateQueries({ queryKey: ['receipts'] }); nav(`/receipts/${d.receipt.id}`); },
    onError: (e) => toast(errMsg(e), 'bad'),
  });

  // "Not found" only when the server says so. A receipt already on screen stays there when reading it again fails.
  if (q.isError && isGone(q.error)) return <Empty title="Receipt not found">It may have been removed, or you may not have access. <Link to="/receipts" style={{ color: 'var(--accent)' }}>Back to receipts</Link></Empty>;
  if (q.isError && !r) return <LoadProblem what="This receipt" error={q.error} onRetry={() => void q.refetch()} />;
  if (!r || !me) return <div className="empty">Loading…</div>;
  // Only an invoice has tax withheld or a discount to take off the gross amount.
  const net = r.form.birInvoice ? netAmount({ amount: r.amount, discountAmount: r.form.discountAmount, withheld: r.form.withheld, whtAmount: r.form.whtAmount, receiptDate: r.receiptDate }) : null;
  // What the tax rule of the invoice date takes off the gross amount.
  const off = deductionsOf({ amount: r.amount, discountAmount: r.form.discountAmount, withheld: r.form.withheld, whtAmount: r.form.whtAmount, receiptDate: r.receiptDate });
  // The questions an administrator added: the ones with an answer, and the ones that are asked and still unanswered.
  const ownQs = formConfig().questions.filter((x) => r.form.extra?.[x.id] || (x.active && (!x.classifications.length || x.classifications.includes(r.form.classification ?? ''))));

  // A reviewer must have opened the evidence since the last submission before checking.
  const since = r.status === 'checked' ? r.checkedAt ?? r.submittedAt : r.submittedAt;
  const viewedSince = !!history.data?.items.some((h) => h.action === 'evidence.viewed' && h.actor === me.name && (!since || new Date(h.createdAt) >= new Date(since)));
  const actions = [...r.actions].sort((a, b) => ORDER.indexOf(a.action) - ORDER.indexOf(b.action));
  const needsView = (a: ReceiptAction) => ['check', 'approve', 'disapprove', 'reserve'].includes(a) && !viewedSince && r.evidence.length > 0;
  const note = r.status === 'reserved' ? { cls: 'hold', icon: 'pause', title: 'On hold', text: r.lastNote }
    : r.status === 'disapproved' ? { cls: 'bad', icon: 'x', title: 'Disapproved', text: r.lastNote } : null;
  // "Fix" opens the receipt form on the step where that problem is fixed.
  const fixUrl = (step: string | null) => `/receipts/${r.id}/edit${step ? `?step=${step}` : ''}`;
  const firstStep = r.returnIssues.map(fixStepFor).find((s) => s) ?? null;
  const modalCfg = modal ? COPY[modal] : null;
  const waiting = r.lateRequest?.status === 'pending';
  // Dated before the batch, or against the meal rule: it is not submitted but asked about. While a request waits there is nothing to submit.
  const dateStop = !!r.place?.blocked;
  const mealStop = !!r.place && !!r.meal?.blocked;
  // A date after today is not something to ask about: it has to be corrected.
  const wrongDate = mealStop && r.meal!.problems.includes('future');
  const blocked = dateStop || mealStop;
  const shownActions = actions.filter((a) => !(a.action === 'submit' && (blocked || waiting)));
  const stopped = blocked && !waiting && actions.some((a) => a.action === 'submit');
  const mayAsk = stopped && !wrongDate;
  const kinds = r.lateRequest?.kinds ?? [];
  const aboutMeal = kinds.some((k) => k !== 'date');
  const submitNow = () => (r.place && !r.place.code ? setAskOpen(true) : act.mutate({ action: 'submit' }));
  // A submitted receipt is not edited where it is (a Checker may be reading it): Edit takes it back first, so it follows Withdraw's rules.
  const editByTakingBack = actions.some((a) => a.action === 'withdraw');

  return (
    <>
      <Link className="back" to="/receipts"><Icon name="back" size={18} />Back to receipts</Link>
      <div className="dh">
        <div className="ttl">
          <h1>{r.payee}</h1>
          <div className="meta"><StatusPill status={r.status} /><span className="muted">{r.refNo}</span>{r.batch && (canViewBatches(can) || r.isOwner ? <Link className="pill s-chk" to={`/batches/${r.batch.id}`} title="Open the batch" style={{ textDecoration: 'none' }}>Batch {r.batch.code}</Link> : <span className="muted">Batch {r.batch.code}</span>)}{r.batchLateAt && <span className="pill late" title={'Accepted late: ' + (r.batchLateNote ?? '')} data-testid="late-pill">Accepted late: {r.batchLateNote}</span>}{r.mealException && <span className="pill late" title={`${MEAL_EXCEPTION_LABEL[r.mealException]}: ${r.mealNote ?? ''}`} data-testid="meal-pill">{MEAL_EXCEPTION_LABEL[r.mealException]}{r.batchLateAt ? '' : `: ${r.mealNote ?? ''}`}</span>}{r.wantBatch && <span className="pill s-draft" data-testid="want-batch">Goes back to {r.wantBatch.code} when submitted</span>}<span className="amt-big">{money(r.amount)}</span></div>
        </div>
        <div className="actionbar">
          {r.canEdit && <Link className="btn" to={`/receipts/${r.id}/edit`}><Icon name="edit" size={18} />Edit</Link>}
          {/* The batch is read again as the question opens: it may have closed since the page was loaded, and the warning depends on it. */}
          {editByTakingBack && <button type="button" className="btn" disabled={act.isPending} onClick={() => { setAskEdit(true); void q.refetch(); }} data-testid="edit-submitted"><Icon name="edit" size={18} />Edit</button>}
          {r.canCopy && <button className="btn" onClick={() => copy.mutate()} disabled={copy.isPending}>Copy to new draft</button>}
          {r.canDelete && <button className="btn bad" onClick={() => setConfirmDelete(true)}><Icon name="x" size={18} />Delete draft</button>}
          {mayAsk && r.place!.code && <button type="button" className="btn pri" disabled={request.isPending} onClick={() => setAsking('ask')} data-testid="ask-accept"><Icon name="check" size={18} />Ask to accept it</button>}
          {mayAsk && !r.place!.code && <OpenBatchButton />}
          {shownActions.map((a) => {
            const c = COPY[a.action];
            const click = () => (a.action === 'submit' ? submitNow() : a.action === 'pay' ? setPayOpen(true) : setModal(a.action));
            return <button key={a.action} className={`btn ${c.cls}`} disabled={act.isPending || needsView(a.action)} onClick={click}><Icon name={c.icon} size={18} />{a.action === 'submit' && r.status === 'returned' ? 'Resubmit' : c.label}</button>;
          })}
          {actions.some((a) => needsView(a.action)) && <span className="hint-line"><Icon name="eye" size={16} />Open the evidence first. The buttons unlock after you view it.</span>}
        </div>
      </div>

      {stopped && dateStop && (
        <div className="callout warn" data-testid="date-blocked">
          <Icon name="info" />
          <div><b>Dated before your batch</b><span>This receipt is dated {fmtDate(r.receiptDate)}. {r.place!.code ? `Batch ${r.place!.code} takes receipts dated ${fmtDate(r.place!.openedOn!)} or later. If it really belongs there, ask an admin to accept it, with your reason.` : 'A batch opened today takes receipts from today only. Open a batch, then ask an admin to accept this one.'}{r.lateRequest?.status === 'rejected' ? '' : ' If the date is wrong, edit it.'}</span></div>
        </div>
      )}
      {stopped && mealStop && (
        <div className="callout warn" data-testid="meal-blocked">
          <Icon name="info" />
          <div><b>{wrongDate ? 'Check the date' : 'This meal receipt needs an admin'}</b><span>{r.meal!.message}{wrongDate || dateStop ? '' : r.place!.code ? ' Ask for it to be accepted, with your reason.' : ' Open a batch, then ask for it to be accepted, with your reason.'}</span></div>
        </div>
      )}
      {r.lateRequest?.status === 'rejected' && (
        <div className="callout bad" data-testid="request-rejected">
          <Icon name="x" />
          <div><b>Not accepted{r.lateRequest.decidedBy ? ` by ${r.lateRequest.decidedBy}` : ''}</b><span>{r.lateRequest.decisionNote}</span></div>
        </div>
      )}
      {waiting && !r.canAnswerRequest && (
        <div className="callout" data-testid="request-pending">
          <Icon name="info" />
          <div><b>Waiting for an admin</b><span>Asked to be accepted into batch {r.lateRequest!.batchCode} ({kinds.map((k) => REQUEST_KIND_LABEL[k].toLowerCase()).join(', ')}): “{r.lateRequest!.reason}”. {aboutMeal ? 'Changing the date or amount, or no longer calling it a meal, cancels the request.' : 'Changing the date or amount cancels the request.'}</span>
            {r.isOwner && <button type="button" className="btn sm ghost" style={{ marginTop: 6 }} disabled={request.isPending} onClick={() => request.mutate({ what: 'cancel' })}>Cancel request</button>}</div>
        </div>
      )}
      {waiting && r.canAnswerRequest && (
        <div className="callout warn" data-testid="answer-request">
          <Icon name="info" />
          <div><b>{r.lateRequest!.requester} asks to include this {aboutMeal ? (kinds.includes('date') ? 'older meal receipt' : 'meal receipt') : 'older receipt'} in batch {r.lateRequest!.batchCode}</b><span style={{ display: 'block' }}>Dated {fmtDate(r.receiptDate)}. Reason: “{r.lateRequest!.reason}”</span>{r.meal?.message && <span style={{ display: 'block' }} data-testid="answer-meal">{r.meal.message}</span>}<span style={{ display: 'block' }}>Look at the proof first. Accepting sends it to the Checker.</span>
            <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
              <button type="button" className="btn sm ok" disabled={request.isPending} onClick={() => request.mutate({ what: 'accept', requestId: r.lateRequest!.id })} data-testid="accept-request">Accept</button>
              <button type="button" className="btn sm bad" disabled={request.isPending} onClick={() => { setAnswering(r.lateRequest!.id); setAsking('reject'); }} data-testid="reject-request">Do not accept</button>
            </span>
          </div>
        </div>
      )}
      {r.waitsForClose && r.status === 'approved' && (
        <div className="callout" data-testid="pay-after-close"><Icon name="wallet" /><div><b>Not payable yet</b><span>Batch {r.batch!.code} is still open. Accounting can reimburse it once {r.isOwner ? 'you close' : `${r.encoder.name} closes`} the batch.</span></div></div>
      )}

      {r.status === 'returned' && (r.lastNote || r.returnIssues.length > 0) && (
        <div className="callout warn">
          <Icon name="undo" />
          <div>
            <b>Returned for correction</b>
            {r.returnIssues.length > 0 && (
              <div className="fixlist">
                {r.returnIssues.map((c) => {
                  const step = fixStepFor(c);
                  return (
                    <div key={c} className="fixrow">
                      {r.canEdit && step ? <Link className="fixlink" to={fixUrl(step)}><span>{issueLabel(c)}</span><span aria-hidden>Fix →</span></Link> : <span>{c === 'other' ? 'Something else: see the note' : issueLabel(c)}</span>}
                                          </div>
                  );
                })}
              </div>
            )}
            {r.lastNote && <span>{r.lastNote}</span>}
            {r.canEdit && !(r.returnIssues.length === 1 && fixStepFor(r.returnIssues[0])) && <div style={{ marginTop: 10 }}><Link className="btn sm pri" to={fixUrl(firstStep)}>Start fixing</Link></div>}
          </div>
        </div>
      )}

      {note?.text && <div className={`callout ${note.cls}`}><Icon name={note.icon} /><div><b>{note.title}</b><span>{note.text}</span></div></div>}

      {r.warnings.length > 0 && !['approved', 'disapproved', 'paid'].includes(r.status) && (
        <div className="callout warn">
          <Icon name="info" />
          <div><b>Worth a closer look</b>{r.warnings.map((w) => <span key={w} style={{ display: 'block' }}>{w}</span>)}</div>
        </div>
      )}

      {r.possibleDuplicates.length > 0 && !['approved', 'disapproved', 'paid'].includes(r.status) && (
        <div className="callout warn">
          <Icon name="info" />
          <div>
            <b>Possible duplicate</b>
            <span>Same invoice (vendor TIN and invoice no.), or same vendor, amount and date, as {r.possibleDuplicates.map((d, i) => <span key={d.id}>{i > 0 && ', '}<Link to={`/receipts/${d.id}`} style={{ color: 'inherit', fontWeight: 600 }}>{d.refNo}</Link> ({STATUS_LABEL[d.status].toLowerCase()}, {d.encoder})</span>)}. Check it is not the same expense twice.</span>
          </div>
        </div>
      )}

      <div className="dgrid">
        <div className="stack">
          {r.payment && (
            <section className="card">
              <div className="card-h"><h3>Payment</h3><StatusPill status="paid" /></div>
              <div className="card-b">
                <dl className="dl">
                  <dt>Payment no.</dt><dd>{r.payment.paymentNo}</dd>
                  <dt>Paid on</dt><dd>{fmtDate(r.payment.paidOn)}</dd>
                  <dt>Method</dt><dd>{r.payment.method}</dd>
                  <dt>Amount paid</dt><dd>{money(r.payment.amount)}{r.payment.amount < r.toPay && <small className="muted"> of {money(r.toPay)}</small>}</dd>
                  {r.payment.shortReason && <><dt>Why less was paid</dt><dd>{r.payment.shortReason}</dd></>}
                  <dt>Recorded by</dt><dd>{r.payment.recordedBy}{r.payment.recordedAt ? ` · ${fmtDateTime(r.payment.recordedAt)}` : ''}</dd>
                  {r.form.chargeLocation && <><dt>Where to charge</dt><dd>{r.form.chargeLocation.name}</dd></>}
                </dl>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                  {can('evidence.view') && <a className="btn sm" href={`/api/payments/${r.payment.id}/proof?mode=view`} target="_blank" rel="noopener"><Icon name="eye" size={16} />View proof</a>}
                  {can('evidence.download') && <a className="btn sm" href={`/api/payments/${r.payment.id}/proof?mode=download`}><Icon name="download" size={16} />Download</a>}
                  {can('evidence.print') && <button className="btn sm" onClick={() => printUrl(`/api/payments/${r.payment!.id}/proof?mode=print`)}><Icon name="print" size={16} />Print</button>}
                </div>
                <small className="muted" style={{ display: 'block', marginTop: 8 }}>Opening the proof is recorded in the audit log.</small>
              </div>
            </section>
          )}
          {(r.status === 'approved' || r.status === 'paid') && r.document && (
            <section className="card">
              <div className="card-h"><h3>Reimbursement document</h3><StatusPill status="approved" /></div>
              <div className="card-b" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 150 }}><b>{r.document.docNo}</b><br /><small className="muted">One document for this approved transaction</small></div>
                {r.document.status === 'ready' ? (
                  <>
                    <a className="btn sm" href={`/api/documents/${r.document.id}/file?mode=download`}><Icon name="download" size={16} />Download</a>
                    <button className="btn sm" onClick={() => printUrl(`/api/documents/${r.document!.id}/file?mode=print`)}><Icon name="print" size={16} />Print</button>
                  </>
                ) : r.document.status === 'failed' ? <span className="pill s-dis">Could not be created</span> : <span className="muted">Preparing the document…</span>}
              </div>
            </section>
          )}
          <section className="card">
            <div className="card-h"><h3>Details</h3></div>
            <div className="card-b">
              <dl className="dl">
                <dt>{wordOr('payee', 'Vendor')}</dt><dd>{r.payee}</dd>
                {r.form.vendorAddress && <><dt>{wordOr('vendorAddress', 'Vendor address')}</dt><dd>{r.form.vendorAddress}</dd></>}
                {r.form.vendorTin && <><dt>{wordOr('vendorTin', 'Vendor TIN')}</dt><dd>{r.form.vendorTin}</dd></>}
                <dt>{wordOr('invoiceNo', 'Invoice no.')}</dt><dd>{r.form.invoiceNo || '-'}</dd>
                <dt>{wordOr('receiptDate', 'Invoice date')}</dt><dd>{fmtDate(r.receiptDate)}</dd>
                <dt>Type</dt><dd>{r.form.transactionType ? TRANSACTION_LABEL[r.form.transactionType as keyof typeof TRANSACTION_LABEL] ?? r.form.transactionType : r.category?.name ?? '-'}</dd>
                <dt>{wordOr('amount', 'Gross amount')}</dt><dd>{money(r.amount)}</dd>
                {net !== null && <><dt>Net amount</dt><dd>{money(net)}</dd></>}
                <dt>Encoded by</dt><dd>{r.encoder.name}</dd>
                <dt>{wordOr('description', 'Description')}</dt><dd>{r.description || '-'}</dd>
                {r.checkedBy && <><dt>Checked by</dt><dd>{r.checkedBy}{r.checkedAt ? ` · ${fmtDateTime(r.checkedAt)}` : ''}</dd></>}
                {r.checkNote && <><dt>Checker remarks</dt><dd>{r.checkNote}</dd></>}
                {r.decidedBy && <><dt>Decided by</dt><dd>{r.decidedBy}{r.decidedAt ? ` · ${fmtDateTime(r.decidedAt)}` : ''}</dd></>}
                {r.decisionNote && <><dt>Approver remarks</dt><dd>{r.decisionNote}</dd></>}
              </dl>
            </div>
          </section>
          {r.form.birInvoice === null ? (
            <section className="card"><div className="card-h"><h3>Invoice details</h3></div><div className="card-b muted">This receipt was made before the invoice form, so these answers were not recorded.{r.canEdit ? ' Edit it to add them.' : ''}</div></section>
          ) : (
            <section className="card">
              <div className="card-h"><h3>Invoice details</h3><small>Answers from the reimbursement form</small></div>
              <div className="card-b">
                <dl className="dl">
                  <dt>BIR-registered invoice</dt><dd>{yn(r.form.birInvoice)}</dd>
                  {r.form.birInvoice && <><dt>Invoice under the company</dt><dd>{r.form.invoiceUnderCompany === null ? 'Yes' : yn(r.form.invoiceUnderCompany)}</dd></>}
                  {r.form.classification && <><dt>{wordOr('classification', 'Classification')}</dt><dd>{classificationText(r.form.classification, r.form.classificationOther)}</dd></>}
                  {r.form.reasonForSpending && <><dt>{wordOr('reasonForSpending', 'Reason for spending')}</dt><dd>{r.form.reasonForSpending}</dd></>}
                  {ownQs.map((x) => <Fragment key={x.id}><dt>{x.label}</dt><dd data-testid={`own-answer-${x.id}`}>{r.form.extra?.[x.id] ? (x.kind === 'date' ? fmtDate(r.form.extra[x.id]!) : answerText(x, r.form.extra[x.id]!)) : '-'}{!x.active && <small className="muted"> (no longer asked)</small>}</dd></Fragment>)}
                  {r.form.chargeLocation && <><dt>Where to charge</dt><dd>{r.form.chargeLocation.name}</dd></>}
                  {r.form.birInvoice && r.form.invoiceUnderCompany !== false && (
                    <>
                      <dt>Company name seen</dt><dd>{seenText(r.form.seenCompany, r.form.checked?.company)}</dd>
                      <dt>Company TIN seen</dt><dd>{seenText(r.form.seenTin, r.form.checked?.tin)}</dd>
                      <dt>Company address seen</dt><dd>{seenText(r.form.seenAddress, r.form.checked?.address)}</dd>
                    </>
                  )}
                  {r.form.birInvoice && (
                    <>
                      <dt>{wordOr('vatType', 'VAT')}</dt><dd>{r.form.vatType ? VAT_LABEL[r.form.vatType as keyof typeof VAT_LABEL] ?? r.form.vatType : '-'}</dd>
                      <dt>{wordOr('vatableAmount', 'Vatable amount')}</dt><dd>{r.form.vatableAmount === null ? '-' : money(r.form.vatableAmount)}</dd>
                      <dt>{wordOr('vatAmount', 'VAT amount')}</dt><dd>{r.form.vatAmount === null ? '-' : money(r.form.vatAmount)}</dd>
                      <dt>{wordOr('vatExemptAmount', 'VAT-exempt amount')}</dt><dd>{r.form.vatExemptAmount === null ? '-' : money(r.form.vatExemptAmount)}</dd>
                      <dt>{wordOr('discountAmount', 'Discount')}</dt><dd>{r.form.discountAmount === null ? '-' : money(r.form.discountAmount)}</dd>
                      <dt>{wordOr('withheld', 'Tax withheld')}</dt><dd>{yn(r.form.withheld)}</dd>
                      {r.impact.computable && r.impact.potentialLoss > 0 && r.form.withheld === false && <><dt>Potential loss</dt><dd>{money(r.impact.potentialLoss)} <br /><small className="muted">Estimate only. Without withholding, the {r.impact.rate}% applies to {money(r.impact.gross)} ({money(r.impact.ifNo)}) instead of {money(r.impact.net)} ({money(r.impact.ifYes)}).</small></dd></>}
                      {r.form.withheld && <><dt>Withholding</dt><dd>{r.form.whtRate}% · {r.form.whtAmount === null ? '-' : money(r.form.whtAmount)}</dd></>}
                      {net !== null && <><dt>Net amount</dt><dd>{money(net)}<br /><small className="muted">Gross {money(r.amount)} less tax withheld {money(off.tax)} and discount {money(off.discount)}</small></dd></>}
                    </>
                  )}
                </dl>
              </div>
            </section>
          )}
          <Comments receiptId={r.id} />
          <section className="card">
            <div className="card-h"><h3>History</h3><small>Every action is recorded</small></div>
            <div className="card-b">
              <ol className="tl">
                {history.data?.items.slice(0, allHistory ? 200 : 6).map((h) => (
                  <li key={h.id}><span className="dot" /><div><b>{h.actor}</b> {h.summary ?? h.action}{h.payment?.reversed && <span className="pill s-dis" style={{ marginLeft: 6 }}>Reversed</span>}<small>{fmtDateTime(h.createdAt)}</small>{h.payment?.canOpenProof && <a href={`/api/payments/${h.payment.id}/proof?mode=view`} target="_blank" rel="noopener" style={{ color: 'var(--accent)', fontSize: '.84rem' }}>View proof</a>}{h.note && <q>{h.note}</q>}</div></li>
                ))}
              </ol>
              {history.data && !history.data.items.length && <span className="muted">Nothing yet.</span>}
              {history.data && history.data.items.length > 6 && <button className="btn sm ghost" style={{ marginTop: 8 }} onClick={() => setAllHistory(!allHistory)}>{allHistory ? 'Show fewer' : `Show all ${history.data.items.length}`}</button>}
            </div>
          </section>
        </div>

        <section className="card sticky">
          <div className="card-h"><h3>Evidence</h3><small>{r.evidence.length} file{r.evidence.length === 1 ? '' : 's'}</small></div>
          <EvidenceViewer key={r.id + ':' + r.version} receiptId={r.id} files={r.evidence} gated={!r.isOwner} onOpened={() => setTimeout(() => qc.invalidateQueries({ queryKey: ['history', id] }), 900)} />
        </section>
      </div>

      {askOpen && (
        <Modal title="Open a new batch?" onClose={() => setAskOpen(false)}>
          <p>You have no open batch. Submitting opens one today and puts {r.refNo} in it. It takes receipts dated today or later until you close it.</p>
          <div className="btns"><button type="button" className="btn" onClick={() => setAskOpen(false)}>Not yet</button><button type="button" className="btn pri" disabled={act.isPending} onClick={() => { setAskOpen(false); act.mutate({ action: 'submit' }); }} data-testid="confirm-open-batch">Open and submit</button></div>
        </Modal>
      )}
      {asking && <ReasonModal
        title={asking === 'ask' ? `Ask to accept ${r.refNo}` : 'Do not accept it'}
        intro={asking !== 'ask' ? 'The Med Ref will see your reason.' : mealStop ? `Say why this meal receipt dated ${fmtDate(r.receiptDate)} should be accepted into batch ${r.place?.code}. An admin reads this.` : `Say why a receipt dated ${fmtDate(r.receiptDate)} belongs in batch ${r.place?.code}. An admin reads this.`}
        label={asking === 'ask' ? 'Why should it be accepted' : 'Why not'}
        button={asking === 'ask' ? 'Send request' : 'Do not accept'}
        max={REQUEST_REASON_MAX}
        busy={request.isPending}
        onClose={() => setAsking(null)}
        onSubmit={(text) => request.mutate({ what: asking, text, requestId: asking === 'reject' ? answering : undefined })}
      />}
      {confirmDelete && (
        <Modal title="Delete this draft?" onClose={() => setConfirmDelete(false)}>
          <p>{r.refNo} and its attached files will be removed for good. This cannot be undone.</p>
          <div className="btns"><button className="btn" onClick={() => setConfirmDelete(false)}>Keep it</button><button className="btn bad" disabled={del.isPending} onClick={() => del.mutate()}>Delete draft</button></div>
        </Modal>
      )}
      {askEdit && (
        <Modal title="Edit this receipt?" onClose={() => { if (!act.isPending) setAskEdit(false); }}>
          <p>This takes {r.refNo} back from checking and opens the form. Submit it again when you are done: until then it is a draft and the Checker cannot see it.</p>
          {r.batch && (r.batch.closedAt
            ? <div className="callout warn" role="alert" data-testid="edit-batch-closed"><Icon name="info" /><div><b>Batch {r.batch.code} is closed</b><span>It goes back into it when you submit again, as long as the date and amount stay the same. If you change either, the date rule applies again.</span></div></div>
            : <p data-testid="edit-batch-open">It leaves batch {r.batch.code} for now and goes back when you submit it again. If you change the date or amount, the date rule applies again.</p>)}
          <div className="btns"><button className="btn" disabled={act.isPending} onClick={() => setAskEdit(false)}>Cancel</button><button className="btn pri" disabled={act.isPending || q.isFetching} onClick={() => act.mutate({ action: 'withdraw', thenEdit: true })}>Edit receipt</button></div>
        </Modal>
      )}
      {payOpen && <PayDialog payee={r.encoder.name} lines={[{ id: r.id, refNo: r.refNo, vendor: r.payee, amount: r.amount, toPay: r.toPay, deducted: r.deducted, version: r.version }]} onClose={() => setPayOpen(false)} onDone={() => { setPayOpen(false); refresh(); }} />}
      {modal && modalCfg && <NoteModal receipt={r} action={modal} cfg={modalCfg} required={r.actions.find((a) => a.action === modal)?.note === 'required'} busy={act.isPending} onClose={() => setModal(null)} onSubmit={(note, seen, issues) => act.mutate({ action: modal, note, seen, issues })} />}
    </>
  );
}

const seenText = (ticked: boolean | null, checker: boolean | null | undefined) =>
  `Med Ref: ${ticked === null ? '-' : ticked ? 'ticked' : 'not ticked'} · Checker: ${checker === undefined || checker === null ? 'not checked yet' : checker ? 'seen' : 'NOT seen'}`;

function NoteModal({ receipt, action, cfg, required: baseRequired, busy, onClose, onSubmit }: { receipt: ReceiptDetail; action: ReceiptAction; cfg: (typeof COPY)[ReceiptAction]; required: boolean; busy: boolean; onClose: () => void; onSubmit: (note: string, seen?: Seen, issues?: ReturnIssueCode[]) => void }) {
  const [text, setText] = useState('');
  // For a receipt with a BIR invoice, the Checker answers for themselves whether the company details can be seen on it.
  const askSeen = action === 'check' && receipt.form.birInvoice === true && receipt.form.invoiceUnderCompany !== false;
  const [seen, setSeen] = useState<Partial<Record<keyof Seen, boolean>>>({});
  const answered = !askSeen || (seen.company !== undefined && seen.tin !== undefined && seen.address !== undefined);
  const anyNo = askSeen && (seen.company === false || seen.tin === false || seen.address === false);
  const required = baseRequired || anyNo;
  // Sending a receipt back: the problems are ticked from a short list, and typing becomes optional.
  const picking = action === 'return' || action === 'request';
  const [issues, setIssues] = useState<ReturnIssueCode[]>([]);
  const real = issues.some((c) => c !== 'other');
  const needsWords = picking ? issues.length === 0 || issues.includes('other') : required;
  const ok = answered && (picking ? (real || cleanText(text).length >= 4) && (!needsWords || cleanText(text).length >= 4) : !required || cleanText(text).length >= 4);
  return (
    <Modal title={cfg.title} onClose={onClose} className={picking ? 'issues-modal' : ''}>
      <div className="callout" style={{ margin: '0 0 14px', display: 'block' }}>
        <b>{receipt.payee}</b>
        <span style={{ display: 'block' }}>{receipt.refNo} · {money(receipt.amount)}{receipt.toPay !== receipt.amount ? ` · ${money(receipt.toPay)} to pay` : ''}</span>
        {(action === 'approve' || action === 'disapprove' || action === 'reserve' || action === 'release') && (
          <span style={{ display: 'block', color: 'var(--muted)' }}>
            {receipt.checkedBy ? `Checked by ${receipt.checkedBy}${receipt.checkedAt ? ` on ${fmtDateTime(receipt.checkedAt)}` : ''}` : 'Not checked yet'}
          </span>
        )}
      </div>
      <p>{cfg.desc}</p>
      {askSeen && (
        <div style={{ display: 'grid', gap: 10, margin: '0 0 14px' }}>
          <b style={{ fontSize: '.9rem' }}>Looking at the invoice, can these be seen completely?</b>
          {([['company', 'Company name', receipt.form.seenCompany], ['tin', 'Company TIN', receipt.form.seenTin], ['address', 'Company address', receipt.form.seenAddress]] as const).map(([k, label, ticked]) => (
            <div key={k} style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <span>{label} <small className="muted">(Med Ref ticked: {yn(ticked)})</small></span>
              <span className="seg" role="radiogroup" aria-label={label}>
                <button type="button" role="radio" aria-checked={seen[k] === true} className={seen[k] === true ? 'on' : ''} onClick={() => setSeen((s) => ({ ...s, [k]: true }))}>Seen</button>
                <button type="button" role="radio" aria-checked={seen[k] === false} className={seen[k] === false ? 'on' : ''} onClick={() => setSeen((s) => ({ ...s, [k]: false }))}>Not seen</button>
              </span>
            </div>
          ))}
          {anyNo && <small style={{ color: 'var(--warn)' }}>Say what could not be seen. The Approver will read it.</small>}
        </div>
      )}
      {picking && (
        <div style={{ margin: '0 0 14px' }}>
          <b style={{ fontSize: '.9rem', display: 'block', marginBottom: 8 }}>What is the problem? <span className="hint muted">Pick all that apply</span></b>
          <div className="issues" role="group" aria-label="Problems">
            {issuesFor(receipt.form.birInvoice).map((i) => {
              const on = issues.includes(i.code);
              return <button key={i.code} type="button" className={`issue ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => setIssues((s) => (on ? s.filter((x) => x !== i.code) : [...s, i.code]))}>{i.label}</button>;
            })}
          </div>
        </div>
      )}
      <label className="f">
        <span>{picking ? (needsWords ? 'Say what is wrong' : 'Add details') : cfg.field}{!needsWords && <span className="hint"> Optional</span>}</span>
        <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={picking ? (needsWords ? 'Required' : 'Add details') : required ? 'Required' : 'Add a remark'} autoFocus={!picking} maxLength={1000} />
      </label>
      <div className="btns">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className={`btn ${cfg.cls || 'pri'}`} disabled={!ok || busy} onClick={() => onSubmit(cleanText(text), askSeen ? (seen as Seen) : undefined, picking ? issues : undefined)}>{action === 'return' ? 'Return record' : cfg.label}</button>
      </div>
    </Modal>
  );
}
