import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { RECEIPT_STATUSES, STATUS_LABEL, batchWaitingText, canViewBatches, REQUEST_KIND_LABEL } from '@reimsys/shared';
import { api, errMsg, fmtDate, fmtDateTime, money } from '../api';
import { useAuth } from '../auth';
import { MyBatchCard } from '../components/MyBatch';
import type { BatchRequestItem, BatchSummary } from '../types';
import { Empty, Field, Icon, useToast } from '../ui';

/** "Dec 1, 2026 to Dec 11, 2026", "Since Dec 1, 2026", or who made a batch from before Med Refs had their own. */
export const batchSpan = (b: { openedOn: string | null; closed: boolean; closedAt: string | null; createdAt: string; createdBy: { name: string } }) => {
  if (!b.openedOn) return `made by ${b.createdBy.name}, ${fmtDateTime(b.createdAt)}`;
  return b.closed && b.closedAt ? `opened ${fmtDate(b.openedOn)}, closed ${fmtDateTime(b.closedAt)}` : `open since ${fmtDate(b.openedOn)}`;
};

/** The receipts Med Refs are asking to have accepted. Each is answered on its own page, where the proof can be seen. */
function Requests() {
  const q = useQuery({ queryKey: ['batch-requests'], queryFn: () => api<{ requests: BatchRequestItem[] }>('/batches/requests') });
  const list = q.data?.requests ?? [];
  if (!list.length) return null;
  return (
    <section className="card" style={{ marginBottom: 16 }} data-testid="batch-requests">
      <div className="card-h"><h2>Receipts to accept ({list.length})</h2><small>Open one to see its proof, then accept it or not</small></div>
      {list.map((r) => (
        <Link key={r.id} className="rep-row" to={`/receipts/${r.receipt.id}`} style={{ color: 'inherit', textDecoration: 'none' }} data-testid="request-row">
          <div style={{ minWidth: 0, flex: '1 1 260px' }}>
            <b>{r.requester.name}</b> · {r.receipt.payee}
            <small className="muted" style={{ display: 'block' }}>{r.receipt.refNo} · dated {fmtDate(r.receipt.receiptDate)} · batch {r.batch.code}{r.batch.openedOn ? `, opened ${fmtDate(r.batch.openedOn)}` : ''}</small>
            <small style={{ display: 'block', fontWeight: 600 }}>{r.kinds.map((k) => REQUEST_KIND_LABEL[k]).join(' · ')}</small>
            <small style={{ display: 'block', overflowWrap: 'anywhere' }}>“{r.reason}”</small>
          </div>
          <div style={{ textAlign: 'right' }}>
            <b>{money(r.receipt.amount)}</b>
            <span className="btn sm" style={{ display: 'flex', marginTop: 4 }}>{r.own ? 'Yours' : 'Review'}</span>
          </div>
        </Link>
      ))}
    </section>
  );
}

export function BatchesPage() {
  const nav = useNavigate();
  const toast = useToast();
  const { can } = useAuth();
  const sees = canViewBatches(can);
  const encodes = can('receipt.create');
  // Those who check and approve work on open batches; Accounting pays closed ones; a Med Ref looks at all of their own.
  const [state, setState] = useState<'open' | 'closed' | 'all'>(!sees ? 'all' : can('payment.mark') && !can('review.check') && !can('review.decide') ? 'closed' : 'open');
  const [q, setQ] = useState('');
  const [code, setCode] = useState('');
  const params = new URLSearchParams({ state, ...(q.trim() ? { q: q.trim() } : {}) });
  const list = useQuery({ queryKey: ['batches', params.toString()], queryFn: () => api<{ batches: BatchSummary[] }>(`/batches?${params}`), placeholderData: (p) => p });
  const find = useMutation({
    mutationFn: () => api<{ id: number }>(`/batches/lookup?code=${encodeURIComponent(code.trim())}`),
    onSuccess: (d) => nav(`/batches/${d.id}`),
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (code.trim()) find.mutate(); };
  const batches = list.data?.batches ?? [];

  return (
    <>
      <div className="ph">
        <div>
          <h1>{sees ? 'Batches' : 'My batch'}</h1>
          <p>{sees ? 'Each Med Ref opens and closes their own batch. Check and approve as receipts arrive; pay once the batch is closed.' : 'The receipts you submit go into your open batch. Close it when you are done, so Accounting can reimburse you.'}</p>
        </div>
      </div>
      {encodes && <MyBatchCard />}
      {can('batch.override') && <Requests />}
      {sees && (
        <form className="card" style={{ marginBottom: 16 }} onSubmit={submit}>
          <div className="card-b" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <Field label="Find a batch by its code" className="full"><input type="text" value={code} onChange={(e) => setCode(e.target.value)} placeholder="B-2026-000004" aria-label="Batch code" style={{ maxWidth: 260 }} /></Field>
            <button className="btn" type="submit" disabled={!code.trim() || find.isPending}><Icon name="search" size={18} />Find</button>
          </div>
        </form>
      )}
      <section className="card">
        <div className="panel-bar">
          <div className="tools">
            <div className="search"><Icon name="search" size={18} /><input type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder={sees ? 'Search code or name' : 'Search code'} aria-label="Search batches" /></div>
            <div className="seg" role="group" aria-label="Which batches">
              {(['open', 'closed', 'all'] as const).map((s) => <button key={s} type="button" className={state === s ? 'on' : ''} onClick={() => setState(s)}>{s === 'open' ? 'Open' : s === 'closed' ? 'Closed' : 'All'}</button>)}
            </div>
          </div>
        </div>
        <div>
          {batches.map((b) => {
            const waiting = batchWaitingText(b.waiting);
            return (
              <Link key={b.id} className="rep-row" to={`/batches/${b.id}`} style={{ color: 'inherit', textDecoration: 'none' }} data-testid="batch-row">
                <div style={{ minWidth: 0, flex: '1 1 240px' }}>
                  <b>{b.code}</b>{sees && b.owner ? <span> · {b.owner.name}</span> : b.name ? <span> · {b.name}</span> : null}
                  <span className={`pill ${b.closed ? 's-draft' : 's-app'}`} style={{ marginLeft: 8 }}>{b.closed ? 'Closed' : 'Open'}</span>
                  <small className="muted" style={{ display: 'block' }}>
                    {b.count} receipt{b.count === 1 ? '' : 's'}{b.count ? ` · ${RECEIPT_STATUSES.filter((s) => b.counts[s]).map((s) => `${b.counts[s]} ${STATUS_LABEL[s].toLowerCase()}`).join(', ')}` : ''} · {batchSpan(b)}
                  </small>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <b>{money(b.total)}</b>
                  {waiting && <span className="pill s-chk" style={{ display: 'flex', marginTop: 4 }}>{waiting}</span>}
                </div>
              </Link>
            );
          })}
          {list.data && !batches.length && (
            <Empty title={q ? 'No batch matches' : state === 'closed' ? 'No closed batches' : state === 'open' ? 'No open batches' : 'No batches yet'}>
              {sees ? 'A batch appears when a Med Ref opens one or submits a receipt.' : 'Your first one appears when you open it or submit a receipt.'}
            </Empty>
          )}
          {!list.data && <div className="empty">Loading…</div>}
        </div>
      </section>
    </>
  );
}
