import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { api, downloadFile, errMsg, fmtDateTime } from '../api';
import { Icon, Modal } from '../ui';

interface Preview {
  format: string; filename: string; count: number; found: number; capped: boolean; cap: number;
  total: number | null; totalLabel: string | null; columnCount: number; columns: string[]; rows: (string | number)[][]; asOf: string;
}

const amount = (n: number) => n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-PH')} ${n === 1 ? one : many}`;

/**
 * Shows what an export holds (how many rows, the total, the first rows) before anything is downloaded.
 * The only ways forward are Cancel and "Confirm and download"; the download is what is written in the audit log.
 */
export function ExportPreview({ path, qs, onClose }: { path: string; qs: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['export-preview', path, qs], queryFn: () => api<Preview>(`${path}/preview?${qs}`), gcTime: 0, staleTime: 0, retry: false });
  const p = q.data;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true); setFailed(null);
    try { await downloadFile(`/api${path}?${qs}`); onClose(); } catch (e) { setFailed(errMsg(e)); setBusy(false); }
  };
  return (
    <Modal title="Check the export" onClose={onClose} className="wide">
      {q.isPending && <p data-testid="export-loading">Getting the file ready to preview…</p>}
      {q.isError && <div className="callout warn" role="alert"><Icon name="info" /><div><b>The preview could not be made</b><span>{errMsg(q.error)}</span></div></div>}
      {p && (
        <div data-testid="export-preview">
          <p>Check what will be in the file, then confirm. Nothing is downloaded until you do.</p>
          <dl className="xp-facts">
            <div><dt>File</dt><dd>{p.format} · {p.filename}</dd></div>
            <div><dt>Rows</dt><dd data-testid="export-count">{p.count.toLocaleString('en-PH')}</dd></div>
            {p.total !== null && <div><dt>{p.totalLabel}</dt><dd data-testid="export-total">₱{amount(p.total)}</dd></div>}
            <div><dt>As of</dt><dd>{fmtDateTime(p.asOf)}</dd></div>
          </dl>
          {p.capped && <div className="callout warn" data-testid="export-capped"><Icon name="info" /><div><b>The file will be cut short</b><span>{plural(p.found, 'row')} match, but a file holds at most {p.cap.toLocaleString('en-PH')}. Narrow the filters or the dates to get the rest.</span></div></div>}
          {p.count === 0
            ? <div className="callout" data-testid="export-empty"><Icon name="info" /><div><b>There is nothing to export</b><span>No rows match what is on the screen. The file would hold only the column names.</span></div></div>
            : (
              <>
                <div className="xp-scroll" tabIndex={0} aria-label="First rows of the file">
                  <table className="xp">
                    <thead><tr>{p.columns.map((c) => <th key={c} className={c.includes('(PHP)') ? 'num' : undefined}>{c.replace(' (PHP)', '')}</th>)}</tr></thead>
                    <tbody>{p.rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} className={p.columns[j].includes('(PHP)') ? 'num' : undefined}>{cell(v, p.columns[j])}</td>)}</tr>)}</tbody>
                  </table>
                </div>
                <p className="xp-note">{p.count > p.rows.length ? `The first ${p.rows.length} of ${plural(p.count, 'row')} are shown. ` : ''}Amounts are in pesos. The file has {p.columnCount} columns; only the main ones are shown here.</p>
              </>
            )}
        </div>
      )}
      {failed && <div className="callout warn" role="alert" data-testid="export-failed"><Icon name="info" /><div><b>The file could not be downloaded</b><span>{failed}</span></div></div>}
      <div className="btns">
        <button type="button" className="btn" onClick={onClose} data-testid="export-cancel">Cancel</button>
        {p && <button type="button" className="btn pri" onClick={confirm} disabled={busy} data-testid="export-confirm"><Icon name="download" size={18} />{busy ? 'Downloading…' : 'Confirm and download'}</button>}
      </div>
    </Modal>
  );
}

function cell(v: string | number, column: string): ReactNode {
  if (typeof v === 'number' && column.includes('(PHP)')) return amount(v);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return fmtDateTime(v);
  return v === '' ? '—' : v;
}

/** A button that opens the preview. */
export function ExportButton({ path, qs, label, className = 'btn', children, disabled, testId }: { path: string; qs: string; label: string; className?: string; children: ReactNode; disabled?: boolean; testId?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} disabled={disabled} onClick={() => setOpen(true)} aria-label={label} title={label} data-testid={testId}>{children}</button>
      {open && <ExportPreview path={path} qs={qs} onClose={() => setOpen(false)} />}
    </>
  );
}
