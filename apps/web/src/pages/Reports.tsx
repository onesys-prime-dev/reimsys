import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { PAYMENT_FILTERS, PAYMENT_FILTER_LABEL, TRANSACTION_LABEL, TRANSACTION_TYPES, batchLabel, canViewBatches } from '@reimsys/shared';
import { Link } from 'react-router-dom';
import { api, downloadFile, errMsg, fmtDate, fmtDateTime, money, printUrl } from '../api';
import { useAuth } from '../auth';
import { Empty, Field, Icon, Modal, useToast } from '../ui';

interface Report { id: number; person: string | null; category: string | null; batch: string | null; format: string; status: string; from: string; to: string; rowCount: number | null; total: number | null; error: string | null; createdAt: string; requestedBy: string }
const firstOfMonth = () => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth(), 1)).toISOString().slice(0, 10); };
const endOfMonth = () => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth() + 1, 0)).toISOString().slice(0, 10); };

interface Sample { docNo: string; refNo: string; date: string; payee: string; category: string; amount: number; paid: boolean }
interface Preview { count: number; total: number; paid: number; unpaid: number; sample?: Sample[] }

/** What the report will hold, shown before it is made. Only Cancel and Confirm are offered. */
function ConfirmReport({ qs, facts, format, onConfirm, onClose }: { qs: string; facts: [string, string][]; format: string; onConfirm: () => void; onClose: () => void }) {
  const q = useQuery({ queryKey: ['report-confirm', qs], queryFn: () => api<Preview>(`/reports/preview?${qs}`), gcTime: 0, staleTime: 0, retry: false });
  const p = q.data;
  return (
    <Modal title="Check the report" onClose={onClose} className="wide">
      {q.isPending && <p data-testid="report-loading">Getting the report ready to preview…</p>}
      {q.isError && <div className="callout warn" role="alert"><Icon name="info" /><div><b>The preview could not be made</b><span>{errMsg(q.error)}</span></div></div>}
      {p && (
        <div data-testid="report-confirm-modal">
          <p>Check what will be in the report, then confirm. Nothing is made until you do.</p>
          <dl className="xp-facts">
            <div><dt>Report</dt><dd>{format.toUpperCase()} · {facts.map(([, v]) => v).join(' · ')}</dd></div>
            <div><dt>Records</dt><dd data-testid="report-count">{p.count.toLocaleString('en-PH')}</dd></div>
            <div><dt>Gross total</dt><dd>{money(p.total)}</dd></div>
            <div><dt>Paid</dt><dd>{money(p.paid)}</dd></div>
            <div><dt>Not yet paid</dt><dd>{money(p.unpaid)}</dd></div>
          </dl>
          {p.count === 0
            ? <div className="callout" data-testid="report-empty"><Icon name="info" /><div><b>No approved record matches</b><span>Only approved or paid receipts are in a report. Change the dates or filters.</span></div></div>
            : (
              <>
                <div className="xp-scroll" tabIndex={0} aria-label="First records of the report">
                  <table className="xp">
                    <thead><tr><th>Document no.</th><th>Date</th><th>Vendor</th><th>Type</th><th className="num">Amount</th><th>Paid</th></tr></thead>
                    <tbody>{(p.sample ?? []).map((r) => <tr key={r.refNo}><td>{r.docNo || r.refNo}</td><td>{r.date}</td><td>{r.payee}</td><td>{r.category}</td><td className="num">{r.amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td><td>{r.paid ? 'Yes' : 'No'}</td></tr>)}</tbody>
                  </table>
                </div>
                <p className="xp-note">{p.count > (p.sample?.length ?? 0) ? `The first ${p.sample?.length} of ${p.count.toLocaleString('en-PH')} records are shown. ` : ''}The report is made when you confirm, so it can differ if receipts change in between.</p>
              </>
            )}
        </div>
      )}
      <div className="btns">
        <button type="button" className="btn" onClick={onClose} data-testid="report-cancel">Cancel</button>
        {p && p.count > 0 && <button type="button" className="btn pri" onClick={onConfirm} data-testid="report-confirm"><Icon name="chart" size={18} />Confirm and generate</button>}
      </div>
    </Modal>
  );
}

export function ReportsPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [from, setFrom] = useState(firstOfMonth());
  const [to, setTo] = useState(endOfMonth());
  const [type, setType] = useState('');
  const [personId, setPersonId] = useState('');
  const [format, setFormat] = useState<'pdf' | 'xlsx' | 'csv'>('pdf');

  const [batchId, setBatchId] = useState('');
  const batches = useQuery({ queryKey: ['batches', 'all'], enabled: canViewBatches(can), queryFn: () => api<{ batches: { id: number; code: string; name: string | null }[] }>('/batches?state=all') });
  const people = useQuery({ queryKey: ['encoders'], queryFn: () => api<{ people: { id: number; name: string }[] }>('/receipts/encoders') });
  const [payment, setPayment] = useState<'all' | 'paid' | 'unpaid'>('all');
  const qs = new URLSearchParams({ from, to, ...(type ? { transactionType: type } : {}), ...(personId ? { encoderId: personId } : {}), ...(batchId ? { batchId } : {}), ...(payment !== 'all' ? { payment } : {}) }).toString();
  const preview = useQuery({ queryKey: ['report-preview', qs], enabled: !!from && !!to && from <= to, queryFn: () => api<{ count: number; total: number; paid: number; unpaid: number }>(`/reports/preview?${qs}`) });
  const list = useQuery({
    queryKey: ['reports'], queryFn: () => api<{ reports: Report[] }>('/reports'),
    refetchInterval: (q) => (q.state.data?.reports.some((r) => r.status === 'pending') ? 1500 : false),
  });
  // Confirm makes the report, waits until it is ready (it is built in the background), then downloads the file.
  const gen = useMutation({
    mutationFn: async () => {
      const { report } = await api<{ report: { id: number } }>('/reports', { method: 'POST', body: { from, to, format, transactionType: type || null, encoderId: personId ? Number(personId) : null, batchId: batchId ? Number(batchId) : null, payment } });
      qc.invalidateQueries({ queryKey: ['reports'] });
      for (let i = 0; i < 80; i++) {
        await new Promise((r) => setTimeout(r, 750));
        const mine = (await api<{ reports: Report[] }>('/reports')).reports.find((r) => r.id === report.id);
        if (mine?.status === 'ready') return { id: report.id, ready: true };
        if (mine?.status === 'failed') throw new Error(mine.error || 'The report could not be made.');
      }
      return { id: report.id, ready: false };
    },
    onSuccess: (d) => {
      qc.invalidateQueries({ queryKey: ['reports'] });
      if (d.ready) downloadFile(`/api/reports/${d.id}/file`).then(() => toast('Report ready. It is downloading.'), (e) => toast(errMsg(e), 'bad'));
      else toast('The report is still being made. It will be under Past reports when ready.');
    },
    onError: (e) => { qc.invalidateQueries({ queryKey: ['reports'] }); toast(errMsg(e), 'bad'); },
  });

  const [showAll, setShowAll] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const facts: [string, string][] = [
    ['Period', `${fmtDate(from)} to ${fmtDate(to)}`],
    ...(personId ? [['Person', people.data?.people.find((p) => String(p.id) === personId)?.name ?? ''] as [string, string]] : []),
    ...(batchId ? [['Batch', batches.data?.batches.find((b) => String(b.id) === batchId)?.code ?? ''] as [string, string]] : []),
    ...(type ? [['Business transaction', TRANSACTION_LABEL[type as keyof typeof TRANSACTION_LABEL] ?? type] as [string, string]] : []),
    ...(payment !== 'all' ? [['Payment', PAYMENT_FILTER_LABEL[payment]] as [string, string]] : []),
  ];
  const reports = list.data?.reports ?? [];
  const shown = showAll ? reports : reports.slice(0, 6);
  const bad = !from || !to || from > to;
  return (
    <>
      <div className="ph"><div><h1>Liquidation reports</h1><p>Approved records only, paid or not yet paid. Pending, returned and disapproved records are never included.</p></div></div>
      <div className="grid2">
        <section className="card rbuild">
          <div className="card-h"><h2>Build a report</h2></div>
          <div className="card-b">
            <div className="form">
              <Field label="From"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
              <Field label="To"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
              {(people.data?.people.length ?? 0) > 1 && (
                <Field label="Person" className="full"><select value={personId} onChange={(e) => setPersonId(e.target.value)}><option value="">Everyone</option>{people.data!.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              )}
              {(batches.data?.batches.length ?? 0) > 0 && (
                <Field label="Batch" className="full"><select value={batchId} onChange={(e) => setBatchId(e.target.value)}><option value="">Any batch or none</option>{batches.data!.batches.map((b) => <option key={b.id} value={b.id}>{batchLabel(b)}</option>)}</select></Field>
              )}
              <Field label="Business transaction"><select value={type} onChange={(e) => setType(e.target.value)}><option value="">All types</option>{TRANSACTION_TYPES.map((t) => <option key={t} value={t}>{TRANSACTION_LABEL[t]}</option>)}</select></Field>
              <Field label="Payment"><select aria-label="Payment" value={payment} onChange={(e) => setPayment(e.target.value as typeof payment)}>{PAYMENT_FILTERS.map((k) => <option key={k} value={k}>{PAYMENT_FILTER_LABEL[k]}</option>)}</select></Field>
              <div className="f"><span>Format</span><div className="seg">{(['pdf', 'xlsx', 'csv'] as const).map((k) => <button key={k} type="button" className={format === k ? 'on' : ''} onClick={() => setFormat(k)}>{k.toUpperCase()}</button>)}</div></div>
            </div>
            <div className="callout ok" style={{ margin: '18px 0 0' }}>
              <Icon name="info" />
              <div>{bad ? <b>Choose a valid date range</b> : preview.data ? <><b>{preview.data.count} {payment === 'paid' ? 'paid' : payment === 'unpaid' ? 'not yet paid' : 'approved'} record{preview.data.count === 1 ? '' : 's'} match</b><span>Gross total {money(preview.data.total)} · paid {money(preview.data.paid)} · not yet paid {money(preview.data.unpaid)}</span></> : <b>Checking…</b>}</div>
            </div>
            <div className="formbar"><button className="btn pri" disabled={bad || !preview.data?.count || gen.isPending || !can('report.generate')} onClick={() => setConfirming(true)} data-testid="report-generate"><Icon name="chart" size={18} />{gen.isPending ? 'Making the report…' : `Generate ${format.toUpperCase()}`}</button></div>
          </div>
        </section>
        <section className="card rpast">
          <div className="card-h"><h2>Past reports</h2></div>
          <div className="dscroll">
          {shown.map((r) => (
            <div className="rep-row" key={r.id}>
              <div style={{ minWidth: 0 }}>
                <b>{r.format.toUpperCase()} · {fmtDate(r.from)} to {fmtDate(r.to)}</b>{(r.person || r.category || r.batch) && <span className="pill s-chk" style={{ marginLeft: 8 }}>{[r.person, r.category, r.batch].filter(Boolean).join(' · ')}</span>}<br />
                <small className="muted">
                  {r.status === 'ready' ? `${r.rowCount} record${r.rowCount === 1 ? '' : 's'} · ${money(r.total ?? 0)} · ` : r.status === 'failed' ? 'Failed · ' : 'Building… · '}
                  {fmtDateTime(r.createdAt)}{r.requestedBy ? ` · ${r.requestedBy}` : ''}
                </small>
              </div>
              {r.status === 'ready' && (
                <div className="acts">
                  <Link className="btn sm" to={`/reports/${r.id}`}><Icon name="eye" size={16} />View</Link>
                  <a className="btn sm" href={`/api/reports/${r.id}/file`} aria-label={`Download report ${r.id}`}><Icon name="download" size={16} /></a>
                  {r.format === 'pdf' && <button className="btn sm" aria-label={`Print report ${r.id}`} onClick={() => printUrl(`/api/reports/${r.id}/file?mode=print`)}><Icon name="print" size={16} /></button>}
                </div>
              )}
            </div>
          ))}
          {list.data && !reports.length && <Empty title="No reports yet">Generate one to see it here.</Empty>}
          </div>
          {reports.length > 6 && <div style={{ padding: 12, textAlign: 'center', borderTop: '1px solid var(--line)' }}><button className="btn sm ghost" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : `Show all ${reports.length}`}</button></div>}
        </section>
      </div>
      {confirming && <ConfirmReport qs={qs} facts={facts} format={format} onClose={() => setConfirming(false)} onConfirm={() => { setConfirming(false); gen.mutate(); }} />}
    </>
  );
}
