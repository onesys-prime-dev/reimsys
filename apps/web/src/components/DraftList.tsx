import { useState } from 'react';
import { Link } from 'react-router-dom';
import { fmtDateTime, money } from '../api';

export interface DraftRow { id: number; receiptId: number | null; vendor: string | null; amount: number | null; updatedAt: string }

/** How many unfinished forms show before the rest are asked for. */
const SHOWN = 3;

/**
 * The forms started and not finished (saved as they were typed). Only the newest few show at first, so what is below stays near the top.
 * Discard is offered only where a way to do it is given.
 */
export function DraftList({ drafts, title, note, onDiscard, testId }: { drafts: DraftRow[]; title: string; note: string; onDiscard?: (id: number) => void; testId: string }) {
  const [all, setAll] = useState(false);
  return (
    <section className="card drafts" data-testid={testId}>
      <div className="card-h"><div><b>{title}</b><small>{note}</small></div></div>
      <ul>
        {(all ? drafts : drafts.slice(0, SHOWN)).map((d) => (
          <li key={d.id}>
            <div className="d-main"><b className={d.vendor ? undefined : 'none'}>{d.vendor ?? 'No vendor yet'}</b><small>Saved {fmtDateTime(d.updatedAt)}{d.receiptId ? ' · changes to a saved receipt' : ''}</small></div>
            <span className="d-amt">{d.amount !== null ? money(d.amount) : ''}</span>
            <div className="d-act">
              <Link className="btn sm" to={d.receiptId ? `/receipts/${d.receiptId}/edit` : `/receipts/new?draft=${d.id}`}>Continue</Link>
              {onDiscard && <button type="button" className="btn sm ghost" aria-label={`Discard the unfinished form from ${fmtDateTime(d.updatedAt)}`} onClick={() => onDiscard(d.id)}>Discard</button>}
            </div>
          </li>
        ))}
      </ul>
      {drafts.length > SHOWN && <button type="button" className="d-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show ${drafts.length - SHOWN} more`}</button>}
    </section>
  );
}
