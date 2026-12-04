import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PAYMENT_METHODS_MAX, paymentMethodsSchema } from '@reimsys/shared';
import { api, errMsg } from '../api';
import { Icon, useToast } from '../ui';

/** The list Accounting picks from when marking a receipt paid. The first one is already chosen on that screen. */
export function PaymentMethodsCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['payment-methods'], queryFn: () => api<{ methods: string[] }>('/payments/methods') });
  const [draft, setDraft] = useState<string[]>([]);
  const list = useRef<HTMLOListElement>(null);
  /** The row just added, so the cursor goes into it. */
  const added = useRef<number | null>(null);
  useEffect(() => { if (q.data) setDraft(q.data.methods); }, [q.data]);
  useEffect(() => {
    if (added.current === null) return;
    list.current?.querySelectorAll('input')[added.current]?.focus();
    added.current = null;
  }, [draft.length]);

  const saved = q.data?.methods ?? [];
  const parsed = paymentMethodsSchema.safeParse({ methods: draft });
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const save = useMutation({
    mutationFn: () => api<{ methods: string[] }>('/payments/methods', { method: 'PUT', body: { methods: draft } }),
    onSuccess: (d) => { qc.setQueryData(['payment-methods'], d); setDraft(d.methods); toast('Payment methods saved.'); },
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (dirty && parsed.success && !save.isPending) save.mutate(); };
  const add = () => { added.current = draft.length; setDraft((d) => [...d, '']); };
  const move = (from: number, to: number) => setDraft((d) => { const n = [...d]; n.splice(to, 0, ...n.splice(from, 1)); return n; });
  const wrong = (m: string) => !m.trim() || draft.filter((x) => x.trim().toLowerCase() === m.trim().toLowerCase()).length > 1;

  return (
    <section className="card">
      <div className="card-h"><h2>Payment methods</h2><small>What Accounting can choose when marking a receipt paid</small></div>
      <form className="card-b pm" onSubmit={submit}>
        <small className="muted">The first one is already chosen when Accounting records a payment. Use the arrows to change the order.</small>
        <ol className="pm-list" ref={list}>
          {draft.map((m, i) => (
            <li key={i}>
              <span className="pm-n" aria-hidden="true">{i + 1}</span>
              <input type="text" value={m} maxLength={40} placeholder="Name of the method, e.g. GCash" aria-label={`Payment method ${i + 1}`} aria-invalid={wrong(m)} autoComplete="off"
                onChange={(e) => setDraft((d) => d.map((x, j) => (j === i ? e.target.value : x)))} />
              <span className={`pm-first${i === 0 ? '' : ' none'}`} aria-hidden={i > 0}>Chosen first</span>
              <button className="pm-icon up" type="button" aria-label={`Move ${m || 'this method'} up`} title="Move up" disabled={i === 0} onClick={() => move(i, i - 1)}><Icon name="back" size={16} /></button>
              <button className="pm-icon down" type="button" aria-label={`Move ${m || 'this method'} down`} title="Move down" disabled={i === draft.length - 1} onClick={() => move(i, i + 1)}><Icon name="back" size={16} /></button>
              <button className="pm-icon remove" type="button" aria-label={`Remove ${m || 'this method'}`} title={draft.length <= 1 ? 'Keep at least one' : 'Remove'} disabled={draft.length <= 1} onClick={() => setDraft((d) => d.filter((_, j) => j !== i))}><Icon name="x" size={16} /></button>
            </li>
          ))}
        </ol>
        {q.data && !parsed.success && <span className="err" role="alert">{parsed.error.issues[0]?.message}</span>}
        <div className="pm-foot">
          <button className="btn sm" type="button" disabled={draft.length >= PAYMENT_METHODS_MAX} onClick={add}><Icon name="plus" size={16} />Add a method</button>
          <small className="muted">{draft.length} of {PAYMENT_METHODS_MAX}</small>
          <span className="pm-save">
            {dirty && <small className="pm-unsaved">Not saved yet</small>}
            {dirty && <button className="btn sm" type="button" onClick={() => setDraft(saved)}>Undo</button>}
            <button className="btn pri sm" type="submit" disabled={!dirty || !parsed.success || save.isPending}>Save methods</button>
          </span>
        </div>
      </form>
    </section>
  );
}
