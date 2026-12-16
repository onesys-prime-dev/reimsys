import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, api, errMsg, fmtDate, money } from '../api';
import { useAuth } from '../auth';
import type { MyBatch } from '../types';
import { Icon, Modal, useToast } from '../ui';

/** Everything that shows a batch is read again after one is opened, closed, reopened or asked about. */
export const refreshBatches = (qc: QueryClient) => {
  for (const k of ['my-batch', 'batches', 'batch', 'batch-requests', 'receipt', 'receipts', 'dashboard', 'payments-queue', 'notifications', 'meal-check']) void qc.invalidateQueries({ queryKey: [k] });
};

/** The person's own batch: the open one, or none. Only for those who encode receipts. */
export function useMyBatch() {
  const { can } = useAuth();
  return useQuery({ queryKey: ['my-batch'], enabled: can('receipt.create'), queryFn: () => api<MyBatch>('/batches/mine') });
}

export function OpenBatchButton({ className = 'btn pri', onOpened }: { className?: string; onOpened?: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const open = useMutation({
    mutationFn: () => api<{ batch: { id: number; code: string } }>('/batches', { method: 'POST', body: {} }),
    onSuccess: (d) => { toast(`Batch ${d.batch.code} is open.`); refreshBatches(qc); onOpened?.(); },
    onError: (e) => { toast(errMsg(e), 'bad'); refreshBatches(qc); },
  });
  return <button type="button" className={className} disabled={open.isPending} onClick={() => open.mutate()} data-testid="open-batch"><Icon name="plus" size={18} />Open batch</button>;
}

/** Asks before closing. A request still waiting for an admin is named first, and closing then cancels it. */
export function CloseBatchDialog({ batch, forOther, onClose, onClosed }: { batch: { id: number; code: string }; forOther?: string; onClose: () => void; onClosed?: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [waiting, setWaiting] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const close = useMutation({
    mutationFn: () => api(`/batches/${batch.id}/close`, { method: 'POST', body: { cancelRequests: waiting !== null } }),
    onSuccess: () => { toast(`Batch ${batch.code} is closed. Accounting has been told.`); refreshBatches(qc); onClose(); onClosed?.(); },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'REQUESTS_WAITING') setWaiting(e.message);
      else setProblem(errMsg(e));
      refreshBatches(qc);
    },
  });
  return (
    <Modal title={`Close batch ${batch.code}?`} onClose={() => { if (!close.isPending) onClose(); }}>
      {problem ? (
        <div className="callout warn" role="alert" data-testid="close-refused"><Icon name="info" /><div><b>It cannot be closed yet</b><span>{problem}</span></div></div>
      ) : waiting ? (
        <div className="callout bad" role="alert" data-testid="close-requests"><Icon name="info" /><div><b>A request is still waiting</b><span>{waiting}</span></div></div>
      ) : (
        <p>{forOther ? `${forOther} can no longer close this batch, so you are closing it for them. Receipts they never sent stay as drafts. ` : ''}Closing tells Accounting to reimburse what is approved. No new receipts can join it, and only an admin can reopen it. What is still being checked carries on.</p>
      )}
      <div className="btns">
        <button type="button" className="btn" disabled={close.isPending} onClick={onClose}>{problem ? 'OK' : 'Keep it open'}</button>
        {!problem && <button type="button" className={`btn ${waiting ? 'bad' : 'pri'}`} disabled={close.isPending} onClick={() => close.mutate()} data-testid="confirm-close">{close.isPending ? 'Closing…' : waiting ? 'Close anyway' : 'Close batch'}</button>}
      </div>
    </Modal>
  );
}

/** The Med Ref's own batch: what is in it, and the button to close it, or to open one. */
export function MyBatchCard({ link = true }: { link?: boolean }) {
  const q = useMyBatch();
  const [closing, setClosing] = useState<{ id: number; code: string } | null>(null);
  const b = q.data?.open;
  if (!q.data) return null;
  return (
    <>
      <section className="card" style={{ marginBottom: 16 }} data-testid="my-batch">
        <div className="card-b mybatch">
          {b ? (
            <div className="mybatch-what">
              <b>{link ? <Link to={`/batches/${b.id}`}>{b.code}</Link> : b.code} <span className="pill s-app">Open</span></b>
              <span>{b.openedOn ? `Since ${fmtDate(b.openedOn)} · ` : ''}{b.count} receipt{b.count === 1 ? '' : 's'} · {money(b.total)}</span>
              {b.draftsWaiting > 0 && <small className="muted">{b.draftsWaiting} draft{b.draftsWaiting === 1 ? '' : 's'} not submitted yet: submit or delete before closing.</small>}
              {b.requestsWaiting > 0 && <small className="muted">{b.requestsWaiting} request{b.requestsWaiting === 1 ? '' : 's'} waiting for an admin.</small>}
              {b.openedOn && <small className="muted">Takes receipts dated {fmtDate(b.openedOn)} or later.</small>}
            </div>
          ) : (
            <div className="mybatch-what">
              <b>No open batch</b>
              <span className="muted">Open one, or just submit a receipt and you will be asked. A batch takes receipts dated from the day it is opened.</span>
            </div>
          )}
          <div className="mybatch-btns">
            {b ? <button type="button" className="btn" onClick={() => setClosing(b)} data-testid="close-batch"><Icon name="check" size={18} />Close batch</button> : <OpenBatchButton />}
          </div>
        </div>
      </section>
      {closing && <CloseBatchDialog batch={closing} onClose={() => setClosing(null)} />}
    </>
  );
}
