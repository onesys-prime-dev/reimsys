import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errMsg, fmtDate, fmtDateTime, money } from '../api';
import { Icon, Modal, useToast } from '../ui';

interface Report { id: number; person: string | null; category: string | null; batch: string | null; format: string; status: string; from: string; to: string; rowCount: number | null; total: number | null; createdAt: string; requestedBy: string | null }

const many = (n: number) => `${n} report${n === 1 ? '' : 's'}`;

/** For administrators: make past reports again from today's data, one or all of them. Asks first, because what was saved is replaced. */
export function PastReports() {
  const qc = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState<number[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const list = useQuery({
    queryKey: ['reports'], queryFn: () => api<{ reports: Report[] }>('/reports'),
    refetchInterval: (q) => (q.state.data?.reports.some((r) => r.status === 'pending') ? 1500 : false),
  });
  const reports = list.data?.reports ?? [];
  const free = reports.filter((r) => r.status !== 'pending');
  const shown = showAll ? reports : reports.slice(0, 5);
  const go = useMutation({
    mutationFn: async (ids: number[]) => {
      let started = 0, problem = '';
      for (const id of ids) {
        try { await api(`/reports/${id}/refresh`, { method: 'POST' }); started++; } catch (e) { problem = errMsg(e); }
      }
      return { started, problem };
    },
    onSuccess: (d) => {
      setAsking(null);
      if (d.started) toast(`Refreshing ${many(d.started)} with today's data…`);
      if (d.problem) toast(d.problem, 'bad');
      qc.invalidateQueries({ queryKey: ['reports'] });
      qc.invalidateQueries({ queryKey: ['report-data'] });
    },
  });
  return (
    <section className="card" style={{ marginTop: 16 }} data-testid="past-reports">
      <div className="card-h"><h2>Past reports</h2><small>Make them again from today's data</small></div>
      <div className="card-b" style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <span className="muted">{list.isError ? errMsg(list.error) : !list.data ? 'Loading…' : reports.length ? 'A report keeps the numbers it was made with until it is refreshed.' : 'No reports yet.'}</span>
        {free.length > 0 && <button type="button" className="btn" onClick={() => setAsking(free.map((r) => r.id))} disabled={go.isPending} data-testid="refresh-all"><Icon name="refresh" size={18} />Refresh all ({free.length})</button>}
      </div>
      {shown.map((r) => (
        <div className="rep-row" key={r.id}>
          <div style={{ minWidth: 0 }}>
            <b>#{r.id} · {r.format.toUpperCase()} · {fmtDate(r.from)} to {fmtDate(r.to)}</b>{(r.person || r.category || r.batch) && <span className="pill s-chk" style={{ marginLeft: 8 }}>{[r.person, r.category, r.batch].filter(Boolean).join(' · ')}</span>}<br />
            <small className="muted">
              {r.status === 'ready' ? `${r.rowCount} record${r.rowCount === 1 ? '' : 's'} · ${money(r.total ?? 0)} · ` : r.status === 'failed' ? 'Failed · ' : 'Building… · '}
              {fmtDateTime(r.createdAt)}{r.requestedBy ? ` · ${r.requestedBy}` : ''}
            </small>
          </div>
          {r.status !== 'pending' && <button type="button" className="btn sm" aria-label={`Refresh report ${r.id}`} title="Refresh with today's data" onClick={() => setAsking([r.id])} disabled={go.isPending} data-testid={`refresh-report-${r.id}`}><Icon name="refresh" size={16} />Refresh</button>}
        </div>
      ))}
      {reports.length > 5 && <div style={{ padding: 12, textAlign: 'center', borderTop: '1px solid var(--line)' }}><button type="button" className="btn sm ghost" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : `Show all ${reports.length}`}</button></div>}
      {asking && (
        <Modal title={asking.length === 1 ? `Refresh report #${asking[0]}?` : `Refresh ${many(asking.length)}?`} onClose={() => !go.isPending && setAsking(null)}>
          <p>{asking.length === 1 ? 'This report is' : 'These reports are'} made again from today's data. Dates, person and batch stay the same, and every business transaction is covered, paid and not yet paid. The saved numbers and {asking.length === 1 ? 'file are' : 'files are'} replaced by the new ones.</p>
          <div className="btns">
            <button type="button" className="btn" onClick={() => setAsking(null)} disabled={go.isPending} data-testid="refresh-cancel">Cancel</button>
            <button type="button" className="btn pri" onClick={() => go.mutate(asking)} disabled={go.isPending} data-testid="refresh-confirm">{go.isPending ? 'Refreshing…' : 'Refresh'}</button>
          </div>
        </Modal>
      )}
    </section>
  );
}
