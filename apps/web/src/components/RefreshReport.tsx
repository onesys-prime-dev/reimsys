import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errMsg } from '../api';
import { Icon, Modal, useToast } from '../ui';

/** Makes a past report again from today's data. Asks first, because the saved numbers and file are replaced. */
export function RefreshReport({ id, compact = false }: { id: number; compact?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const go = useMutation({
    mutationFn: () => api<{ report: { id: number } }>(`/reports/${id}/refresh`, { method: 'POST' }),
    onSuccess: () => { setAsking(false); toast('Refreshing the report with today\'s data…'); qc.invalidateQueries({ queryKey: ['reports'] }); qc.invalidateQueries({ queryKey: ['report-data', id] }); },
    onError: (e) => { setAsking(false); toast(errMsg(e), 'bad'); },
  });
  return (
    <>
      <button type="button" className={compact ? 'btn sm' : 'btn'} aria-label={`Refresh report ${id}`} title="Refresh with today's data" onClick={() => setAsking(true)} data-testid={`refresh-report-${id}`}>
        <Icon name="refresh" size={compact ? 16 : 18} />{compact ? null : 'Refresh'}
      </button>
      {asking && (
        <Modal title={`Refresh report #${id}?`} onClose={() => !go.isPending && setAsking(false)}>
          <p>This makes the report again from today's data. Its dates, person and batch stay the same, and it covers every business transaction, paid and not yet paid. The saved numbers and file are replaced by the new ones.</p>
          <div className="btns">
            <button type="button" className="btn" onClick={() => setAsking(false)} disabled={go.isPending} data-testid="refresh-cancel">Cancel</button>
            <button type="button" className="btn pri" onClick={() => go.mutate()} disabled={go.isPending} data-testid="refresh-confirm">{go.isPending ? 'Refreshing…' : 'Refresh report'}</button>
          </div>
        </Modal>
      )}
    </>
  );
}
