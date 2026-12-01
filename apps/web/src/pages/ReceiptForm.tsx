import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { BatchSelect } from '../components/BatchSelect';
import { DraftList } from '../components/DraftList';
import { FieldGuide } from '../components/FieldGuide';
import { TinInput } from '../components/TinInput';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { fmtCutoff, FIX_STEPS, issueLabel, resolveFixStep, type FixStep, CLASSIFICATIONS, CLASSIFICATION_LABEL, classificationText, DEFAULT_COMPANY, DEFAULT_SETTINGS, TRANSACTION_LABEL, VAT_LABEL, makeReceiptSchema, peso, receiptProblems, receiptWarnings, taxImpact, vatChecks, type FormCheck, type AppSettings, type Company } from '@reimsys/shared';
import { useAuth } from '../auth';
import { ApiError, api, errMsg, fmtDateTime, todayIso } from '../api';
import type { ReceiptDetail } from '../types';
import { FilePreview } from '../components/FilePreview';
import { LiveScanner } from '../components/LiveScanner';
import { ScanDialog } from '../components/ScanDialog';
import { pageToFile } from '../scanPage';
import { Field, Icon, isGone, LoadProblem, useToast } from '../ui';
import { useFormDraft } from '../useFormDraft';

/** Back to the top of the screen. On a computer the area beside the menu scrolls, not the browser window. */
const toTop = () => { document.querySelector('.main')?.scrollTo({ top: 0 }); window.scrollTo({ top: 0 }); };

const kb = (n: number) => (n > 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,application/pdf';

interface DraftBrief { id: number; receiptId: number | null; step: number; updatedAt: string; vendor: string | null; amount: number | null; invoiceNo: string | null }
interface DraftFull extends DraftBrief { data: Partial<FormState> }

/** Everything on the form, as text, exactly as typed. Turned into numbers and flags only when it is checked or saved. */
interface FormState {
  bir: '' | 'yes' | 'no';
  underCo: '' | 'yes' | 'no';
  seenCompany: boolean; seenTin: boolean; seenAddress: boolean;
  spendReason: string; classification: '' | (typeof CLASSIFICATIONS)[number]; classificationOther: string;
  date: string; invoiceNo: string; payee: string; vendorAddress: string; vendorTin: string; amount: string; type: '' | 'product' | 'service';
  vatType: '' | 'vatable' | 'non_vatable'; vatable: string; vat: string; vatExempt: string; discount: string;
  withheld: '' | 'yes' | 'no'; whtRate: string; whtAmount: string;
  description: string;
  chargeLocationId: string;
  /** The reimbursement code (batch) picked here: '' = left as the receipt has it, 'none' = New (no batch), 'pick' = Existing with none chosen yet, otherwise the batch's id. */
  batch: string;
  /** Sent when a new form is first saved, so sending it again never makes a second receipt. Kept with the unfinished form. */
  sendKey: string;
}
/** 32 random hex digits. (crypto.randomUUID is missing on a page opened over plain http.) */
const newSendKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
const EMPTY: FormState = {
  bir: '', underCo: '', seenCompany: false, seenTin: false, seenAddress: false, spendReason: '', classification: '', classificationOther: '', date: todayIso(), invoiceNo: '', payee: '', vendorAddress: '', vendorTin: '', amount: '',
  type: '', vatType: '', vatable: '', vat: '', vatExempt: '', discount: '', withheld: '', whtRate: '', whtAmount: '', description: '',
  chargeLocationId: '', batch: '', sendKey: '',
};

type StepId = 'code' | 'bir' | 'underco' | 'company' | 'invoice' | 'vat' | 'wht' | 'spend' | 'evidence';
const STEP_TITLE: Record<StepId, string> = {
  code: 'Reimbursement code', bir: 'Reimbursement details',underco: 'BIR-registered invoice', company: 'Company check', invoice: 'Invoice details', vat: 'VAT details', wht: 'Tax withheld', spend: 'Reason for spending', evidence: 'Proof and review',
};
/** A shorter name for the progress bar, where the full one would be cut to the same words as the next step's. */
const STEP_SHORT: Partial<Record<StepId, string>> = { code: 'Batch code' };
const STEP_FIELDS: Record<StepId, string[]> = {
  code: ['batch'], bir: ['birInvoice'], underco: ['invoiceUnderCompany'], company: ['seenCompany', 'seenTin', 'seenAddress'], spend: ['reasonForSpending', 'classification', 'classificationOther', 'chargeLocationId'],
  invoice: ['receiptDate', 'invoiceNo', 'payee', 'vendorAddress', 'vendorTin', 'amount', 'transactionType'],
  vat: ['vatType', 'vatableAmount', 'vatAmount', 'vatExemptAmount', 'discountAmount', 'withheld'], wht: ['whtRate', 'whtAmount'], evidence: ['description'],
};

const toCandidate = (f: FormState, rules: AppSettings) => ({
  birInvoice: f.bir, invoiceUnderCompany: f.bir === 'yes' ? f.underCo : '', seenCompany: f.underCo === 'yes' ? f.seenCompany : null, seenTin: f.underCo === 'yes' ? f.seenTin : null, seenAddress: f.underCo === 'yes' ? f.seenAddress : null,
  reasonForSpending: f.spendReason, classification: f.classification, classificationOther: f.classificationOther, receiptDate: f.date, invoiceNo: f.invoiceNo, payee: f.payee, vendorAddress: f.vendorAddress, vendorTin: f.vendorTin, amount: f.amount,
  transactionType: f.bir === 'yes' ? f.type : '', vatType: f.vatType, vatableAmount: f.vatable, vatAmount: f.vat, vatExemptAmount: f.vatExempt, discountAmount: f.discount, chargeLocationId: f.chargeLocationId, withheld: rules.askWithholding ? f.withheld : f.bir === 'yes' ? 'no' : '', whtRate: f.whtRate, whtAmount: f.whtAmount, description: f.description || null,
});

const fromReceipt = (r: ReceiptDetail): FormState => {
  const x = r.form;
  const yn = (v: boolean | null) => (v === null ? '' : v ? 'yes' : 'no');
  const n = (v: number | null) => (v === null ? '' : String(v));
  return {
    bir: yn(x.birInvoice), underCo: x.birInvoice ? (x.invoiceUnderCompany === null ? 'yes' : yn(x.invoiceUnderCompany)) : '', seenCompany: !!x.seenCompany, seenTin: !!x.seenTin, seenAddress: !!x.seenAddress,
    spendReason: x.reasonForSpending ?? '', classification: (x.classification as FormState['classification']) ?? '', classificationOther: x.classificationOther ?? '',
    date: r.receiptDate, invoiceNo: x.invoiceNo ?? '', payee: r.payee, vendorAddress: x.vendorAddress ?? '', vendorTin: x.vendorTin ?? '', amount: String(r.amount),
    type: (x.transactionType as FormState['type']) ?? '', vatType: (x.vatType as FormState['vatType']) ?? '', vatable: n(x.vatableAmount), vat: n(x.vatAmount), vatExempt: n(x.vatExemptAmount), discount: n(x.discountAmount),
    chargeLocationId: x.chargeLocation ? String(x.chargeLocation.id) : '',
   
    withheld: yn(x.withheld), whtRate: n(x.whtRate), whtAmount: n(x.whtAmount), description: r.description ?? '',
    batch: '', sendKey: '',
  };
};

function Choice<T extends string>({ value, onChange, options, name }: { value: T | ''; onChange: (v: T) => void; options: { value: T; label: string; sub?: string; disabled?: boolean }[]; name: string }) {
  return (
    <div className="choices" role="radiogroup" aria-label={name}>
      {options.map((o) => (
        <button type="button" key={o.value} role="radio" aria-checked={value === o.value} disabled={o.disabled} className={`choice ${value === o.value ? 'on' : ''}`} onClick={() => onChange(o.value)}>
          <span className="dot" aria-hidden="true" /><span><b>{o.label}</b>{o.sub && <small>{o.sub}</small>}</span>
        </button>
      ))}
    </div>
  );
}

function Tick({ checked, onChange, label, value, error }: { checked: boolean; onChange: (v: boolean) => void; label: string; value: string; error?: string }) {
  return (
    <div className={`tick ${error ? 'bad' : ''}`}>
      <label>
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span><b>{label}<i className="req" aria-hidden="true"> *</i></b><em>{value}</em></span>
      </label>
      {error && <span className="err">{error}</span>}
    </div>
  );
}

export function ReceiptFormPage() {
  const id = useParams().id ? Number(useParams().id) : null;
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const pick = useRef<HTMLInputElement>(null);
  const scanPick = useRef<HTMLInputElement>(null);
  const [scanFile, setScanFile] = useState<File | null>(null);
  const [liveOpen, setLiveOpen] = useState(false);
  // The live camera needs a secure page and the person's permission. When it cannot open, the phone's own camera app is used instead.
  const [liveBlocked, setLiveBlocked] = useState(false);
  const startScan = () => {
    if (!liveBlocked && window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === 'function') setLiveOpen(true);
    else scanPick.current?.click();
  };
  const [previewing, setPreviewing] = useState<{ title: string; url: string; pdf: boolean; revoke: boolean } | null>(null);
  const closePreview = () => setPreviewing((p) => { if (p?.revoke) URL.revokeObjectURL(p.url); return null; });
  const previewQueued = (x: File) => setPreviewing({ title: x.name, url: URL.createObjectURL(x), pdf: x.type === 'application/pdf' || /\.pdf$/i.test(x.name), revoke: true });
  const [over, setOver] = useState(false);
  const [params, setParams] = useSearchParams();
  const wantedStep = params.get('step');
  /** A new form that was saved as a draft is opened by its number: /receipts/new?draft=12 */
  const draftParam = id === null ? params.get('draft') : null;
  const [restoredAt, setRestoredAt] = useState<number | null>(null);
  const [f, setF] = useState<FormState>(EMPTY);
  const [stepIx, setStepIx] = useState(0);
  const [done, setDone] = useState(false);
  const jumped = useRef(false);
  const [queued, setQueued] = useState<File[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // When editing, or opening an unfinished form, the form stays hidden until the saved values are in it, so nothing flashes empty and nothing typed early gets overwritten.
  const [ready, setReady] = useState(id === null && !draftParam);

  const company = useQuery({ queryKey: ['company'], queryFn: () => api<{ company: Company }>('/company') });
  const co = company.data?.company ?? DEFAULT_COMPANY;
  const appSet = useQuery({ queryKey: ['app-settings'], queryFn: () => api<{ settings: AppSettings }>('/app-settings') });
  const rules = appSet.data?.settings ?? DEFAULT_SETTINGS;
  const MAX_FILES = rules.evidenceMaxFiles;
  const MAX_BYTES = rules.evidenceMaxMb * 1_048_576;
  const charges = useQuery({ queryKey: ['charge-locations'], queryFn: () => api<{ locations: { id: number; name: string }[] }>('/charge-locations') });
  const existing = useQuery({
    queryKey: ['receipt', id], enabled: id !== null, queryFn: () => api<{ receipt: ReceiptDetail }>(`/receipts/${id}`),
    // After a passing failure (no connection, the server restarting), ask again.
    refetchInterval: (query) => (query.state.status === 'error' && !isGone(query.state.error) ? 5000 : false),
  });
  const rec = existing.data?.receipt;
  // The batch Accounting will process this receipt with. A draft keeps the choice and joins when it is submitted.
  const { can } = useAuth();
  const encodes = can('receipt.create');
  const batchChoices = useQuery({ queryKey: ['batch-choices'], enabled: encodes, queryFn: () => api<{ batches: { id: number; code: string; name: string | null; cutoffAt: string | null; timeZone: string }[] }>('/receipts/batch-choices') });
  const choosable = batchChoices.data?.batches ?? [];
  const batchNow = rec ? String(rec.wantBatch?.id ?? rec.batch?.id ?? '') : '';
  const batchValue = f.batch === '' ? batchNow : f.batch === 'none' || f.batch === 'pick' ? '' : f.batch;
  /** "New" is no batch yet; "Existing" is one of the open batches, chosen or still to be chosen. */
  const batchMode: 'new' | 'existing' = batchValue || f.batch === 'pick' ? 'existing' : 'new';
  // In a batch that is closed or cut off: only Accounting can move it now.
  const stuckIn = rec?.batch && batchChoices.data && !choosable.some((b) => b.id === rec.batch!.id) ? rec.batch : null;
  const wantGone = rec?.wantBatch && batchChoices.data && !choosable.some((b) => b.id === rec.wantBatch!.id) ? rec.wantBatch : null;
  // A batch picked on this form (perhaps before a refresh) that has since closed or been cut off.
  const pickGone = !!batchChoices.data && !!batchValue && batchValue !== String(wantGone?.id ?? '') && !choosable.some((b) => String(b.id) === batchValue);
  /** What is wrong with the reimbursement code, judged against the batches that are open in `list`. Null when it can go on. */
  const batchProblem = (list: { id: number }[] | undefined) => {
    if (!encodes || (rec?.batch && list && !list.some((b) => b.id === rec.batch!.id))) return null;
    if (batchMode === 'new') return null;
    if (!batchValue) return 'Choose a batch, or choose New.';
    return list && !list.some((b) => String(b.id) === batchValue) ? 'That batch has closed. Choose another, or choose New.' : null;
  };
  // The batch as the review at the end states it.
  const batchName = (b: { code: string; name?: string | null }) => `${b.code}${b.name ? ` · ${b.name}` : ''}`;
  const picked = choosable.find((b) => String(b.id) === batchValue) ?? [rec?.wantBatch, rec?.batch].find((b) => b && String(b.id) === batchValue);
  const batchReview = stuckIn ? batchName(stuckIn) : batchMode === 'new' ? 'New (no batch yet)' : !batchValue ? 'Existing, none chosen yet' : pickGone ? 'The batch you chose has closed: choose another' : !picked ? '-' : wantGone && String(wantGone.id) === batchValue ? `${wantGone.code} (closed now: choose another)` : batchName(picked);

  const untouched = useMemo(() => (rec ? fromReceipt(rec) : EMPTY), [rec]);
  // What is typed is saved on the server as it goes, even half filled, so a wrong exit loses nothing.
  const sync = useFormDraft<FormState>({ enabled: ready && !done, receiptId: id, state: f, step: stepIx, untouched });
  const shown = useRef<string | null>(null); // the draft the form is showing
  const drafts = useQuery({ queryKey: ['form-drafts'], enabled: id === null, queryFn: () => api<{ drafts: DraftBrief[] }>('/form-drafts') });

  // Opening a receipt to edit: the form shows the saved receipt, or the changes that were typed after it was last saved.
  useEffect(() => {
    if (!rec) return;
    const saved = fromReceipt(rec);
    let alive = true;
    (async () => {
      try {
        const list = await api<{ drafts: DraftBrief[] }>('/form-drafts');
        const mine = list.drafts.find((d) => d.receiptId === rec.id);
        if (mine && Date.parse(mine.updatedAt) > Date.parse(rec.updatedAt)) {
          const d = await api<{ draft: DraftFull }>(`/form-drafts/${mine.id}`);
          // Built on the saved receipt, so the answers stay in its order: "unchanged" is told by comparing the two as text.
          const s = { ...saved, ...d.draft.data };
          if (JSON.stringify(s) !== JSON.stringify(saved)) {
            if (!alive) return;
            setF(s); if (!wantedStep) setStepIx(d.draft.step); sync.adopt(d.draft.id, s, d.draft.step); setRestoredAt(Date.parse(d.draft.updatedAt)); setReady(true);
            return;
          }
        }
        if (mine) await api(`/form-drafts/${mine.id}`, { method: 'DELETE' }).catch(() => undefined); // older than the saved receipt, or the same as it
      } catch { /* no saved changes could be read: the saved receipt is shown */ }
      if (alive) { setF(saved); setReady(true); }
    })();
    return () => { alive = false; };
  }, [rec?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The unfinished form named in the address could not be read just now: it is asked for again, and the address keeps its number.
  const [draftTrouble, setDraftTrouble] = useState<unknown>(null);
  const [draftTry, setDraftTry] = useState(0);
  const retryDraft = () => setDraftTry((n) => n + 1);
  useEffect(() => {
    if (!draftTrouble) return;
    const t = window.setTimeout(retryDraft, 5000);
    return () => window.clearTimeout(t);
  }, [draftTrouble]);
  // A new form: open the unfinished one named in the address, or start fresh when "New receipt" is pressed while one is open.
  useEffect(() => {
    if (id !== null) return;
    if (!draftParam) {
      if (shown.current !== null || draftTrouble) { shown.current = null; setDraftTrouble(null); sync.adopt(null, EMPTY, 0); setF(EMPTY); setStepIx(0); setErrors({}); setRestoredAt(null); setReady(true); }
      return;
    }
    if (shown.current === draftParam) return;
    shown.current = draftParam;
    setReady(false);
    setDraftTrouble(null);
    api<{ draft: DraftFull }>(`/form-drafts/${draftParam}`).then((d) => {
      const s = { ...EMPTY, ...d.draft.data };
      setF(s); setStepIx(d.draft.step); sync.adopt(d.draft.id, s, d.draft.step); setRestoredAt(Date.parse(d.draft.updatedAt)); setReady(true);
    }).catch((err) => {
      if (!isGone(err)) { shown.current = null; setDraftTrouble(err); return; }
      toast('That unfinished form was not found. It may have been finished or discarded.', 'bad');
      shown.current = null; setParams({}, { replace: true }); setReady(true);
    });
  }, [draftParam, id, draftTry]); // eslint-disable-line react-hooks/exhaustive-deps
  // The first save of a new form gives it a number, which goes into the address so a refresh opens the same form.
  useEffect(() => {
    if (id !== null || !ready) return;
    if (sync.draftId !== null && String(sync.draftId) !== shown.current) { shown.current = String(sync.draftId); setParams({ draft: String(sync.draftId) }, { replace: true }); }
    else if (sync.draftId === null && shown.current !== null && draftParam === shown.current) { shown.current = null; setParams({}, { replace: true }); } // the answers went back to empty, so the draft was dropped
  }, [sync.draftId]); // eslint-disable-line react-hooks/exhaustive-deps

  const startOver = async () => {
    await sync.discard(); shown.current = null; setRestoredAt(null); setStepIx(0); setErrors({});
    setF(untouched);
    if (id === null) setParams({}, { replace: true });
    qc.invalidateQueries({ queryKey: ['form-drafts'] });
  };
  const discardOther = async (draftId: number) => { await api(`/form-drafts/${draftId}`, { method: 'DELETE' }).catch(() => undefined); qc.invalidateQueries({ queryKey: ['form-drafts'] }); };
  const unfinished = drafts.data?.drafts.filter((d) => d.receiptId === null) ?? [];
  /** A photo upload was sent and not answered, so some of it may already be on the receipt. */
  const unanswered = useRef(false);
  /** The unfinished copy of a form that has since become a receipt, still to be removed (the server may not be answering yet). */
  const leftover = useRef<number | null>(null);
  const dropLeftover = async () => {
    const draftId = leftover.current;
    if (draftId === null) return;
    try { await api(`/form-drafts/${draftId}`, { method: 'DELETE' }); leftover.current = null; qc.invalidateQueries({ queryKey: ['form-drafts'] }); } catch { /* tried again when the receipt next loads, or on the next save */ }
  };
  useEffect(() => { if (existing.isSuccess) void dropLeftover(); }, [existing.isSuccess, existing.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = <K extends keyof FormState>(k: K, v: FormState[K], ...errKeys: string[]) => {
    setF((p) => ({ ...p, [k]: v }));
    if (errKeys.length) setErrors((e) => { const n = { ...e }; errKeys.forEach((x) => delete n[x]); return n; });
  };

  // The steps follow the client's form, and skip whatever the answers make unnecessary.
  const steps = useMemo<StepId[]>(() => {
    // The client's form asks for the reimbursement code first, on its own page.
    const s: StepId[] = encodes ? ['code', 'bir'] : ['bir'];
    if (f.bir === 'yes') { s.push('underco'); if (f.underCo === 'yes') s.push('company'); }
    s.push('invoice');
    const taxWithheld = f.bir === 'yes' && rules.askWithholding && f.withheld === 'yes';
    if (f.bir === 'yes') { s.push('vat'); if (taxWithheld) s.push('wht'); }
    // As in the client's form, the reason for spending is asked on every path, also after the withholding step.
    s.push('spend');
    s.push('evidence');
    return s;
  }, [encodes, f.bir, f.underCo, f.withheld, rules.askWithholding]);
  const step = steps[Math.min(stepIx, steps.length - 1)]!;

  // "Fix" in the returned-receipt box opens the form on the step to fix. Done once, after the saved answers are in (the steps depend on them).
  useEffect(() => {
    if (jumped.current || !ready || !rec || !(appSet.isSuccess || appSet.isError) || !wantedStep || !(FIX_STEPS as readonly string[]).includes(wantedStep)) return;
    jumped.current = true;
    const target = resolveFixStep(wantedStep as FixStep, steps);
    const at = target ? steps.indexOf(target as StepId) : -1;
    if (at > 0) setStepIx(at);
  }, [ready, rec?.id, steps, appSet.isSuccess, appSet.isError]); // eslint-disable-line react-hooks/exhaustive-deps

  const files = rec?.evidence ?? [];
  const total = files.length + queued.length;
  const required = f.bir === 'yes';

  const figures = useMemo(() => {
    const n = (v: string) => (v.trim() === '' || Number.isNaN(Number(v)) ? null : Number(v));
    const amount = n(f.amount);
    if (amount === null) return null;
    return {
      birInvoice: f.bir === '' ? null : f.bir === 'yes', amount, vendorTin: f.vendorTin, vatType: f.vatType || null, vatableAmount: n(f.vatable), vatAmount: n(f.vat), vatExemptAmount: n(f.vatExempt) ?? 0,
      withheld: f.withheld === '' ? null : f.withheld === 'yes',
      // A rate typed earlier under "Yes" is not kept when the answer is No, so the estimate must not use it either.
      whtRate: f.withheld === 'yes' ? n(f.whtRate) : null, whtAmount: f.withheld === 'yes' ? n(f.whtAmount) : null,
    };
  }, [f]);
  const warnings = useMemo(() => (figures ? receiptWarnings(figures, rules) : []), [figures, rules]);
  /** The VAT checks, each with its level. They are shown right under the field they are about. */
  const checks = useMemo<FormCheck[]>(() => (figures ? vatChecks(figures, rules) : []), [figures, rules]);
  const impact = useMemo(() => (figures ? taxImpact(figures, rules) : null), [figures, rules]);
  /** Red problems that stop the form being submitted, wherever the person is in the form. */
  const submitBlockers = checks.filter((c) => c.level !== 'warn');
  const notes = (field: string) => checks.filter((c) => c.field === field).map((c) => (
    <span key={c.message} className={`note ${c.level === 'warn' ? 'warn' : 'bad'}`} role={c.level === 'warn' ? 'status' : 'alert'}><b>{c.level === 'warn' ? 'Check this' : c.level === 'blockSubmit' ? 'Fix before submitting' : 'Fix to continue'}</b> {c.message}</span>
  ));

  /** Problems in the whole form, grouped by the field they belong to. */
  const validate = () => {
    const candidate = toCandidate(f, rules);
    const errs = receiptProblems(candidate, rules);
    return { parsed: makeReceiptSchema(rules).safeParse(candidate), errs };
  };

  function next() {
    const { errs } = validate();
    const mine = Object.fromEntries(Object.entries(errs).filter(([k]) => STEP_FIELDS[step].includes(k) && step !== 'evidence'));
    const wrongBatch = step === 'code' ? batchProblem(batchChoices.data?.batches) : null;
    if (wrongBatch) mine.batch = wrongBatch;
    setErrors((e) => ({ ...e, ...mine }));
    // Tax withheld = Yes is strict: amounts on this page that do not match stop the person here.
    const stop = checks.some((c) => c.level === 'error' && STEP_FIELDS[step].includes(c.field));
    if (stop) { window.setTimeout(() => document.querySelector('.note.bad')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 0); return; }
    if (Object.keys(mine).length) { window.setTimeout(() => document.querySelector('.err')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 0); return; }
    setStepIx((i) => Math.min(i + 1, steps.length - 1));
    toTop();
  }
  const back = () => { setStepIx((i) => Math.max(0, i - 1)); toTop(); };

  function addFiles(list: FileList | File[]) {
    const incoming = Array.from(list);
    const nextFiles: File[] = [];
    for (const x of incoming) {
      if (x.size > MAX_BYTES) { toast(`"${x.name}" is over ${rules.evidenceMaxMb} MB.`, 'bad'); continue; }
      if (!ACCEPT.split(',').includes(x.type) && !/\.(heic|pdf|jpe?g|png|webp)$/i.test(x.name)) { toast(`"${x.name}" is not a photo or PDF.`, 'bad'); continue; }
      nextFiles.push(x);
    }
    if (files.length + queued.length + nextFiles.length > MAX_FILES) { toast(`A receipt can have up to ${MAX_FILES} files.`, 'bad'); return; }
    setQueued((q) => [...q, ...nextFiles]);
    setErrors((e) => ({ ...e, evidence: '' }));
  }
  const onDrop = (e: DragEvent) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); };

  const removeSaved = useMutation({
    mutationFn: (eid: number) => api<{ receipt: ReceiptDetail }>(`/receipts/${id}/evidence/${eid}`, { method: 'DELETE' }),
    onSuccess: (d) => qc.setQueryData(['receipt', id], d),
    onError: (e) => toast(errMsg(e), 'bad'),
  });

  async function save(andSubmit: boolean) {
    const { parsed, errs } = validate();
    if (andSubmit && submitBlockers.length) {
      const at = steps.indexOf('vat');
      if (at >= 0) setStepIx(at);
      toast('The amounts do not add up. Correct them before submitting.', 'bad');
      window.setTimeout(() => document.querySelector('.note.bad')?.scrollIntoView({ block: 'center' }), 50);
      return;
    }
    if (andSubmit && !total) errs.evidence = 'Add at least one photo or PDF of the receipt.';
    setBusy(true);
    // Before submitting, or saving a newly picked batch, the open batches are read again: one may have closed while the form was filled in.
    let open = batchChoices.data?.batches;
    if (encodes && batchValue && (andSubmit || f.batch !== '')) open = (await batchChoices.refetch()).data?.batches ?? open;
    const wrongBatch = andSubmit || f.batch !== '' ? batchProblem(open) : null;
    if (wrongBatch) errs.batch = wrongBatch;
    setErrors(errs);
    if (Object.keys(errs).length || !parsed.success) {
      // Take the person to the first step that has a problem.
      const bad = steps.findIndex((s) => STEP_FIELDS[s].some((k) => errs[k]) || (s === 'evidence' && errs.evidence));
      if (bad >= 0) setStepIx(bad);
      if (wrongBatch) toast(`Nothing was ${andSubmit ? 'submitted' : 'saved'}. ${wrongBatch}`, 'bad');
      window.setTimeout(() => document.querySelector('.err')?.scrollIntoView({ block: 'center' }), 50);
      setBusy(false);
      return;
    }
    let made: number | null = null; // a receipt this press created, before something after it failed
    let batchRefused = false;
    let current = rec; // the receipt as the server last answered
    /** The receipt is where it should be: the unfinished copy goes, and its page opens. */
    const finished = async (receipt: ReceiptDetail, message: string) => {
      setDone(true); await sync.discard(); await dropLeftover(); qc.invalidateQueries({ queryKey: ['form-drafts'] });
      toast(message);
      qc.invalidateQueries({ queryKey: ['batch-choices'] });
      qc.invalidateQueries({ queryKey: ['receipts'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.setQueryData(['receipt', receipt.id], { receipt });
      nav(`/receipts/${receipt.id}`);
    };
    const submitted = (receipt: ReceiptDetail) => (receipt.batch ? `Submitted into batch ${receipt.batch.code}. Checkers have been notified.` : 'Submitted. Checkers have been notified.');
    try {
      if (id) current = (await api<{ receipt: ReceiptDetail }>(`/receipts/${id}`, { method: 'PATCH', body: parsed.data })).receipt;
      else {
        const requestKey = f.sendKey || newSendKey();
        if (!f.sendKey) setF((p) => ({ ...p, sendKey: requestKey }));
        const first = await api<{ receipt: ReceiptDetail; again?: boolean }>('/receipts', { method: 'POST', body: { ...parsed.data, requestKey } });
        current = first.receipt; made = current.id;
        // Made by an earlier try whose answer never came: the answers as they are now go into it.
        if (first.again) current = (await api<{ receipt: ReceiptDetail }>(`/receipts/${made}`, { method: 'PATCH', body: parsed.data })).receipt;
      }
      if (queued.length) {
        const form = new FormData();
        // After a try whose answer never came, a photo may be there already: the server then leaves it, and does not refuse it.
        if (unanswered.current) form.append('again', '1');
        queued.forEach((x) => form.append('files', x, x.name));
        unanswered.current = true;
        const up = await api<{ receipt: ReceiptDetail; warnings: string[] }>(`/receipts/${current!.id}/evidence`, { method: 'POST', form });
        unanswered.current = false;
        current = up.receipt;
        up.warnings.forEach((w) => toast(w));
        // They are on the receipt now: pressing again after a later failure must not send them twice.
        setQueued([]);
        qc.setQueryData(['receipt', current.id], { receipt: current });
      }
      // The chosen batch is saved before submitting, so a draft joins it as it is sent. If it is refused, nothing is submitted.
      const stuck = !!rec?.batch && !!open && !open.some((b) => b.id === rec.batch!.id);
      if (f.batch !== '' && !stuck && batchValue !== batchNow) {
        try { current = (await api<{ receipt: ReceiptDetail }>(`/receipts/${current!.id}/batch`, { method: 'PUT', body: { batchId: batchValue ? Number(batchValue) : null } })).receipt; }
        catch (err) { batchRefused = true; throw err; }
      }
      if (andSubmit) current = (await api<{ receipt: ReceiptDetail }>(`/receipts/${current!.id}/submit`, { method: 'POST', body: { version: current!.version } })).receipt;
      await finished(current!, andSubmit ? submitted(current!) : 'Draft saved.');
    } catch (e) {
      // A submit can go through although its answer never arrived (or a try before this one did). Ask the server before calling it a failure.
      const rid = id ?? made;
      if (rid !== null && e instanceof ApiError && (e.status === 0 || e.status >= 500 || e.code === 'INVALID_STATE')) {
        const now = await api<{ receipt: ReceiptDetail }>(`/receipts/${rid}`).catch(() => null);
        if (now && !now.receipt.canEdit) { await finished(now.receipt, now.receipt.status === 'submitted' ? submitted(now.receipt) : 'This receipt was already sent.'); return; }
      }
      const aboutBatch = batchRefused || (e instanceof ApiError && (e.code === 'BATCH_NOT_OPEN' || e.code === 'BATCH_FULL'));
      toast(made !== null ? `${errMsg(e)} Your receipt is saved. Press the button again once this is sorted out.` : errMsg(e), 'bad');
      if (aboutBatch) {
        // Stop and ask: back to the first step, where the reimbursement code is chosen.
        setErrors((x) => ({ ...x, batch: errMsg(e) }));
        setStepIx(0);
        toTop();
        qc.invalidateQueries({ queryKey: ['batch-choices'] });
      }
      // The record may exist already (created before the upload failed), so reload it.
      qc.invalidateQueries({ queryKey: ['receipts'] });
      if (made !== null) {
        // The form carries on as an edit of that receipt, so pressing again updates it instead of making another. Photos not yet sent stay here.
        // What the server answered is shown at once, so the form stays usable even if it has stopped answering.
        setReady(false);
        setRestoredAt(null);
        if (current) qc.setQueryData(['receipt', made], { receipt: current });
        leftover.current = sync.draftId;
        void sync.discard();
        qc.invalidateQueries({ queryKey: ['form-drafts'] });
        nav(`/receipts/${made}/edit`, { replace: true });
      }
    } finally {
      setBusy(false);
    }
  }

  // "Not found" only when the server says so. A form already filled in stays when reading the receipt again fails.
  if (id && existing.isError && isGone(existing.error)) return <div className="empty"><b>Receipt not found</b></div>;
  if (id && existing.isError && !rec) return <LoadProblem what="This receipt" error={existing.error} onRetry={() => void existing.refetch()} />;
  if (draftParam && draftTrouble) return <LoadProblem what="Your unfinished form" error={draftTrouble} onRetry={retryDraft} />;
  // Also an unfinished form being opened: nothing shows until its answers are in, so no empty first step flashes and nothing typed early is overwritten.
  if ((id || draftParam) && !ready && !(rec && !rec.canEdit)) return <div className="empty">Loading…</div>;
  if (id && rec && !rec.canEdit) return <div className="empty"><b>This receipt can no longer be edited</b><Link to={`/receipts/${id}`} style={{ color: 'var(--accent)' }}>Open it</Link></div>;

  const last = stepIx >= steps.length - 1;
  const money = (v: string) => (v.trim() === '' || Number.isNaN(Number(v)) ? '-' : peso(Number(v)));
  const e = errors;
  const inv = (label: string, children: ReactNode) => <div className="rv"><span>{label}</span><b>{children}</b></div>;

  return (
    <>
      <Link className="back" to={id ? `/receipts/${id}` : '/receipts'}><Icon name="back" size={18} />Back</Link>
      <div className="ph"><div><h1>{id ? 'Edit receipt' : 'New receipt'}</h1><p>Answer the questions about the invoice, then attach a clear photo or PDF.</p><p className="draftstat" data-testid="draft-status" aria-live="polite">{sync.status === 'saving' ? 'Saving…' : sync.status === 'saved' ? 'All changes saved' : sync.status === 'failed' ? 'Could not save yet. Trying again. Your answers are still on this page.' : ''}</p></div></div>
      {restoredAt !== null && (
        <div className="callout ok" role="status" data-testid="draft-restored"><Icon name="info" /><div><b>Continuing your unfinished form</b><span>Last saved {fmtDateTime(new Date(restoredAt).toISOString())}. A photo or PDF that was not saved has to be added again.</span>
          <button type="button" className="btn sm ghost" style={{ marginTop: 6 }} onClick={() => void startOver()}>Start over</button></div></div>
      )}
      {id === null && !sync.draftId && ready && JSON.stringify(f) === JSON.stringify(EMPTY) && unfinished.length > 0 && <DraftList testId="draft-list" title={`Unfinished forms (${unfinished.length})`} note="These were saved as you typed. Continue one, or start a new form below." drafts={unfinished} onDiscard={(d) => void discardOther(d)} />}
      {rec?.status === 'returned' && (rec.lastNote || rec.returnIssues.length > 0) && (
        <div className="callout warn"><Icon name="undo" /><div><b>Returned for correction</b>{rec.returnIssues.filter((c) => c !== 'other').length > 0 && <span style={{ display: 'block' }}>{rec.returnIssues.filter((c) => c !== 'other').map(issueLabel).join(' · ')}</span>}{rec.lastNote && <span style={{ display: 'block' }}>{rec.lastNote}</span>}</div></div>
      )}

      <ol className="steps" aria-label="Progress">
        {steps.map((s, i) => (
          <li key={s} className={i === stepIx ? 'on' : i < stepIx ? 'done' : ''} aria-current={i === stepIx ? 'step' : undefined}><span>{i < stepIx ? '✓' : i + 1}</span><em>{STEP_SHORT[s] ?? STEP_TITLE[s]}</em></li>
        ))}
      </ol>

      <section className="card">
        <form className="card-b" noValidate onSubmit={(ev) => { ev.preventDefault(); if (last) void save(false); else next(); }}>
          <h2 className="steph">{STEP_TITLE[step]}</h2>

          {step === 'code' && (
            <div className="form">
              {/* The reimbursement code of the client's form is the batch here. */}
              {stuckIn ? (
                <div className="full">
                  <div className="q">Reimbursement code (batch)</div>
                  <span className="muted" data-testid="batch-stuck">In batch {batchName(stuckIn)}, which is closed or already cut off. Ask Accounting if it should move.</span>
                </div>
              ) : (
                <div className="full" data-testid="batch-question">
                  <div className="q">Reimbursement code (batch)</div>
                  <Choice name="Reimbursement code" value={batchMode} onChange={(v) => { if (v !== batchMode) set('batch', v === 'new' ? (batchNow ? 'none' : '') : batchNow ? '' : 'pick', 'batch'); }} options={[
                    { value: 'new', label: 'New', sub: 'No batch yet. Accounting can add it to one later' },
                    { value: 'existing', label: 'Existing', sub: !batchChoices.data ? 'Loading the open batches…' : choosable.length ? 'Add it to an open batch' : 'There is no open batch right now', disabled: batchMode !== 'existing' && !choosable.length },
                  ]} />
                  {batchMode === 'existing' && (
                    <div style={{ marginTop: 8 }}>
                      <BatchSelect value={batchValue} disabled={!batchChoices.data} onChange={(v) => set('batch', v === batchNow ? '' : v, 'batch')} options={[
                        ...choosable.map((b) => ({ value: String(b.id), label: batchName(b), sub: b.cutoffAt ? `Cutoff ${fmtCutoff(b.cutoffAt, b.timeZone)}` : undefined })),
                        ...(wantGone ? [{ value: String(wantGone.id), label: `${wantGone.code} (closed now: choose another)`, disabled: true }] : []),
                        ...(pickGone ? [{ value: batchValue, label: 'The batch you chose has closed: choose another', disabled: true }] : []),
                      ]} />
                    </div>
                  )}
                  {batchMode === 'existing' && batchValue && !pickGone && !(wantGone && String(wantGone.id) === batchValue) && <small className="muted" style={{ display: 'block', marginTop: 4 }}>{rec && rec.status !== 'draft' ? 'It moves to this batch when you save.' : 'It joins the batch when you submit.'}</small>}
                  {batchMode === 'new' && rec?.batch && <small className="muted" style={{ display: 'block', marginTop: 4 }}>It leaves batch {rec.batch.code} when you save.</small>}
                  {e.batch && <span className="err">{e.batch}</span>}
                </div>
              )}
            </div>
          )}

          {step === 'bir' && (
            <div className="form">
              <div className="full">
                <div className="q">With BIR-registered invoice? <i>*</i><FieldGuide field="birInvoice" /></div>
                <Choice name="BIR-registered invoice" value={f.bir} onChange={(v) => set('bir', v, 'birInvoice')} options={[{ value: 'yes', label: 'Yes', sub: 'Either of the sample invoices, as allowed' }, ...(rules.allowNoBir ? [{ value: 'no' as const, label: 'No', sub: 'Only the date, vendor, address and amount are needed' }] : [])]} />
                {e.birInvoice && <span className="err">{e.birInvoice}</span>}
              </div>
            </div>
          )}

          {step === 'underco' && (
            <div className="form">
              <div className="full">
                <div className="q">With BIR-registered invoice under <b>{co.name}</b>? <i>*</i></div>
                <Choice name="Invoice under the company" value={f.underCo} onChange={(v) => set('underCo', v, 'invoiceUnderCompany')} options={[{ value: 'yes', label: 'Yes', sub: 'Allowed by BIR only. You will confirm the name, TIN and address on it' }, { value: 'no', label: 'No' }]} />
                {e.invoiceUnderCompany && <span className="err">{e.invoiceUnderCompany}</span>}
              </div>
            </div>
          )}

          {step === 'company' && (
            <div className="form">
              <p className="full muted" style={{ margin: 0 }}>Look at the invoice. Tick each one only if it can be seen <b>completely</b>.</p>
              <div className="full"><Tick label={`Check if ${co.name} can be seen COMPLETELY in the invoice`} value={`Company name: ${co.name}`} checked={f.seenCompany} onChange={(v) => set('seenCompany', v, 'seenCompany')} error={e.seenCompany} /></div>
              <div className="full"><Tick label={`Check if TIN ${co.tin} can be seen COMPLETELY in the invoice`} value={`Tax ID No. (TIN): ${co.tin}`} checked={f.seenTin} onChange={(v) => set('seenTin', v, 'seenTin')} error={e.seenTin} /></div>
              <div className="full"><Tick label="Check if the complete address can be seen COMPLETELY in the invoice" value={`Complete address: ${co.address}`} checked={f.seenAddress} onChange={(v) => set('seenAddress', v, 'seenAddress')} error={e.seenAddress} /></div>
            </div>
          )}

          {step === 'invoice' && (
            <div className="form">
                            <Field required label={required ? 'Invoice date' : 'Date'} error={e.receiptDate} guide={required ? <FieldGuide field="invoiceDate" /> : undefined}><input type="date" value={f.date} max={todayIso()} onChange={(ev) => set('date', ev.target.value, 'receiptDate')} /></Field>
              {required && <Field required={rules.requireInvoiceNo} label="Invoice no." hint={rules.requireInvoiceNo ? undefined : 'Optional'} error={e.invoiceNo} guide={<FieldGuide field="invoiceNo" />}><input type="text" value={f.invoiceNo} maxLength={60} onChange={(ev) => set('invoiceNo', ev.target.value, 'invoiceNo')} /></Field>}
              <Field required label="Vendor complete name" className="full" error={e.payee} guide={required ? <FieldGuide field="vendorName" /> : undefined}><input type="text" value={f.payee} maxLength={160} onChange={(ev) => set('payee', ev.target.value, 'payee')} placeholder="Store or provider name" /></Field>
              <Field required={!required || rules.requireVendorAddress} label="Vendor complete address" hint={!required || rules.requireVendorAddress ? undefined : 'Optional'} className="full" error={e.vendorAddress} guide={required ? <FieldGuide field="vendorAddress" /> : undefined}><input type="text" value={f.vendorAddress} maxLength={300} onChange={(ev) => set('vendorAddress', ev.target.value, 'vendorAddress')} /></Field>
              {required && <Field required={rules.requireVendorTin} label="Vendor Tax ID No. (TIN)" hint={rules.requireVendorTin ? undefined : 'Optional'} error={e.vendorTin} guide={<FieldGuide field="vendorTin" />}><TinInput value={f.vendorTin} onChange={(v) => set('vendorTin', v, 'vendorTin')} /></Field>}
              <Field required label={required ? 'Invoice gross amount, without any deduction (PHP)' : 'Amount paid to vendor (PHP)'} error={e.amount} guide={required ? <FieldGuide field="grossAmount" /> : undefined}><input type="number" step="0.01" min="0" inputMode="decimal" value={f.amount} onChange={(ev) => set('amount', ev.target.value, 'amount')} placeholder="0.00" /></Field>
              {required && <div className="full">
                <div className="q">Business transaction? <i>*</i></div>
                <Choice name="Business transaction" value={f.type} onChange={(v) => set('type', v, 'transactionType')} options={[{ value: 'product', label: 'Product' }, { value: 'service', label: 'Service' }]} />
                {e.transactionType && <span className="err">{e.transactionType}</span>}
              </div>}
            </div>
          )}

          {step === 'vat' && (
            <div className="form">
              <div className="full">
                <div className="q">Vatable or non-vatable? <i>*</i></div>
                <Choice name="VAT type" value={f.vatType} onChange={(v) => set('vatType', v, 'vatType')} options={[{ value: 'vatable', label: 'Vatable', sub: '"VAT" can be seen in the letterhead of the invoice' }, { value: 'non_vatable', label: 'Non-vatable', sub: '"NON-VAT" appeared in the letterhead of the invoice' }]} />
                {e.vatType && <span className="err">{e.vatType}</span>}
              </div>
              <Field required label="Vatable amount, without VAT and any deduction (PHP)" error={e.vatableAmount} guide={<FieldGuide field="vatableAmount" />}><input type="number" step="0.01" min="0" inputMode="decimal" value={f.vatable} onChange={(ev) => set('vatable', ev.target.value, 'vatableAmount')} placeholder="0.00" />{notes('vatableAmount')}</Field>
              <Field required label='VAT amount - indicate number "0" if NO VAT or VAT is not written or printed in the invoice (PHP)' error={e.vatAmount} guide={<FieldGuide field="vatAmount" />}><input type="number" step="0.01" min="0" inputMode="decimal" value={f.vat} onChange={(ev) => set('vat', ev.target.value, 'vatAmount')} placeholder="0.00" />{notes('vatAmount')}</Field>
              <Field required label='VAT-exempt amount (VEA) - indicate number "0" if NO VEA or VEA is not written or printed in the invoice (PHP)' error={e.vatExemptAmount} guide={<FieldGuide field="vatExempt" />}><input type="number" step="0.01" min="0" inputMode="decimal" value={f.vatExempt} onChange={(ev) => set('vatExempt', ev.target.value, 'vatExemptAmount')} placeholder="0.00" />{notes('vatExemptAmount')}</Field>
              <Field required label='Discount - indicate number "0" if NO discount or discount is not written or printed in the invoice (PHP)' error={e.discountAmount} guide={<FieldGuide field="discount" />}><input type="number" step="0.01" min="0" inputMode="decimal" value={f.discount} onChange={(ev) => set('discount', ev.target.value, 'discountAmount')} placeholder="0.00" /></Field>
              {rules.askWithholding && <div className="full">
                <div className="q">Tax withheld? <i>*</i><FieldGuide field="taxWithheld" /></div>
                <Choice name="Tax withheld" value={f.withheld} onChange={(v) => set('withheld', v, 'withheld')} options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} />
                {e.withheld && <span className="err">{e.withheld}</span>}
                {impact?.computable && impact.difference > 0 && f.withheld !== '' && (
                  <div className={`callout ${f.withheld === 'no' ? 'warn' : 'ok'}`} style={{ marginTop: 10, marginBottom: 0 }} role="status" data-testid="tax-impact">
                    <Icon name="info" />
                    <div>
                      <b>{f.withheld === 'no' ? `Potential loss: ${peso(impact.potentialLoss)}` : `Potential savings: ${peso(impact.potentialSavings)}`}</b>
                      <span>
                        {f.withheld === 'no'
                          ? `Answering No means the tax is worked out on the gross amount (${peso(impact.gross)} × ${impact.rate}% = ${peso(impact.ifNo)}) instead of the net amount (${peso(impact.net)} × ${impact.rate}% = ${peso(impact.ifYes)}). Answering Yes could save ${peso(impact.difference)}.`
                          : `Answering Yes works the tax out on the net amount (${peso(impact.net)} × ${impact.rate}% = ${peso(impact.ifYes)}) instead of the gross amount (${peso(impact.gross)} × ${impact.rate}% = ${peso(impact.ifNo)}). That is ${peso(impact.difference)} less than answering No.`}
                        {' '}These are potential figures, not verified. {impact.rateSource === 'default' ? `The usual rate of ${impact.rate}% is used because none was entered.` : `The rate you entered (${impact.rate}%) is used.`}
                      </span>
                    </div>
                  </div>
                )}
              </div>}
            </div>
          )}

          {step === 'wht' && (
            <div className="form">
              <Field required label='Withholding tax rate - indicate number "0" if none, or the whole number without % if there is withholding tax' error={e.whtRate} guide={<FieldGuide field="whtRate" />}><input type="number" step="0.01" min="0" max="100" inputMode="decimal" value={f.whtRate} onChange={(ev) => set('whtRate', ev.target.value, 'whtRate')} placeholder="e.g. 1" /></Field>
              <Field required label='Withholding tax amount - indicate number "0" if none (PHP)' error={e.whtAmount} guide={<FieldGuide field="whtAmount" />}><input type="number" step="0.01" min="0" inputMode="decimal" value={f.whtAmount} onChange={(ev) => set('whtAmount', ev.target.value, 'whtAmount')} placeholder="0.00" />{notes('whtAmount')}</Field>
            </div>
          )}

          {step === 'spend' && (
            <div className="form">
              <Field required label="Specific reason for spending" className="full" error={e.reasonForSpending}>
                <input type="text" value={f.spendReason} maxLength={300} onChange={(ev) => set('spendReason', ev.target.value, 'reasonForSpending')} autoFocus />
              </Field>
              <div className="full">
                <div className="q">Choose the general classification of your reason <i>*</i></div>
                <Choice name="Classification" value={f.classification} onChange={(v) => set('classification', v, 'classification', 'classificationOther')} options={CLASSIFICATIONS.map((c) => ({ value: c, label: c === 'other' ? 'Other:' : CLASSIFICATION_LABEL[c] }))} />
                {e.classification && <span className="err">{e.classification}</span>}
              </div>
              {f.classification === 'other' && (
                <Field required label="Other classification" className="full" error={e.classificationOther}>
                  <input type="text" value={f.classificationOther} maxLength={100} onChange={(ev) => set('classificationOther', ev.target.value, 'classificationOther')} placeholder="Write what it is" autoFocus />
                </Field>
              )}
              <Field required label="Choose where to charge" className="full" error={e.chargeLocationId}>
                <select value={f.chargeLocationId} onChange={(ev) => set('chargeLocationId', ev.target.value, 'chargeLocationId')}>
                  <option value="">Choose</option>
                  {(charges.data?.locations ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  {rec?.form.chargeLocation && !(charges.data?.locations ?? []).some((c) => c.id === rec.form.chargeLocation!.id) && <option value={rec.form.chargeLocation.id}>{rec.form.chargeLocation.name}</option>}
                </select>
              </Field>
            </div>
          )}

          {step === 'evidence' && (
            <div className="form">
              <div className="full">
                <div style={{ fontWeight: 600, fontSize: '.84rem', marginBottom: 6 }}>Evidence <i className="req" aria-hidden="true">*</i> <span className="hint muted" style={{ fontWeight: 400 }}>{total} of {MAX_FILES}</span></div>
                <div className={`drop ${over ? 'over' : ''}`} onDragOver={(ev) => { ev.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
                  <Icon name="upload" />
                  <div style={{ marginTop: 6 }}><b style={{ color: 'var(--ink)' }}>Drop files here</b><br />JPG, PNG, WEBP, HEIC or PDF · up to {rules.evidenceMaxMb} MB each</div>
                  <div className="btns">
                    <button type="button" className="btn" onClick={() => pick.current?.click()}><Icon name="upload" size={18} />Choose files</button>
                    <button type="button" className="btn" onClick={startScan}><Icon name="scan" size={18} />Scan receipt</button>
                  </div>
                  <input ref={pick} type="file" multiple accept={ACCEPT} onChange={(ev) => { if (ev.target.files) addFiles(ev.target.files); ev.target.value = ''; }} />
                  <input ref={scanPick} type="file" accept="image/*" capture="environment" aria-label="Scan a receipt photo" onChange={(ev) => { const x = ev.target.files?.[0]; if (x) setScanFile(x); ev.target.value = ''; }} />
                </div>
                {e.evidence && <span className="err">{e.evidence}</span>}
                <div className="files">
                  {files.map((x) => (
                    <div className="file" key={x.id}><span className="thumb"><Icon name={x.mime === 'application/pdf' ? 'file' : 'camera'} /></span><div><b>{x.fileName}</b><small className="muted">Saved · {kb(x.size)}</small></div>
                      <button type="button" className="btn sm ghost" aria-label={`Preview ${x.fileName}`} title="Preview" onClick={() => setPreviewing({ title: x.fileName, url: `/api/receipts/${id}/evidence/${x.id}/file?mode=view`, pdf: x.mime === 'application/pdf', revoke: false })}><Icon name="eye" size={16} /></button>
                      <button type="button" className="btn sm ghost" aria-label={`Remove ${x.fileName}`} onClick={() => removeSaved.mutate(x.id)}><Icon name="x" size={16} /></button></div>
                  ))}
                  {queued.map((x, i) => (
                    <div className="file" key={x.name + i}><span className="thumb"><Icon name={x.type === 'application/pdf' ? 'file' : 'camera'} /></span><div><b>{x.name}</b><small className="muted">Ready to upload · {kb(x.size)}</small></div>
                      <button type="button" className="btn sm ghost" aria-label={`Preview ${x.name}`} title="Preview" onClick={() => previewQueued(x)}><Icon name="eye" size={16} /></button>
                      <button type="button" className="btn sm ghost" aria-label={`Remove ${x.name}`} onClick={() => setQueued((q) => q.filter((_, j) => j !== i))}><Icon name="x" size={16} /></button></div>
                  ))}
                </div>
              </div>

              {rules.showDescription && <Field label="Description" hint="Optional" className="full"><input type="text" value={f.description} onChange={(ev) => set('description', ev.target.value)} placeholder="What was this for?" maxLength={500} /></Field>}

              <div className="full">
                <div style={{ fontWeight: 600, fontSize: '.84rem', marginBottom: 6 }}>Review</div>
                <div className="review">
                  {inv('BIR-registered invoice', f.bir === 'yes' ? 'Yes' : f.bir === 'no' ? 'No' : '-')}
                  {inv('Vendor', f.payee || '-')}
                  {inv('Vendor address', f.vendorAddress || '-')}
                  {inv(f.bir === 'yes' ? 'Invoice no. · date' : 'Date', f.bir === 'yes' ? `${f.invoiceNo || '-'} · ${f.date || '-'}` : f.date || '-')}
                  {f.vendorTin && inv('Vendor TIN', f.vendorTin)}
                  {f.bir === 'yes' && inv('Invoice under the company', f.underCo === 'yes' ? 'Yes' : f.underCo === 'no' ? 'No' : '-')}
                  {f.bir === 'yes' && inv('Type', f.type ? TRANSACTION_LABEL[f.type] : '-')}
                  {steps.includes('spend') && inv('Reason for spending', f.spendReason || '-')}
                  {steps.includes('spend') && inv('Classification', f.classification ? classificationText(f.classification, f.classificationOther) : '-')}
                  {inv('Gross amount', money(f.amount))}
                  {f.bir === 'yes' && inv('VAT', `${f.vatType ? VAT_LABEL[f.vatType] : '-'} · vatable ${money(f.vatable)} · VAT ${money(f.vat)} · VAT-exempt ${money(f.vatExempt)} · discount ${money(f.discount)}`)}
                  {inv('Where to charge', (charges.data?.locations ?? []).find((c) => String(c.id) === f.chargeLocationId)?.name ?? rec?.form.chargeLocation?.name ?? '-')}
                  {encodes && inv('Reimbursement code (batch)', batchReview)}
                  {impact?.computable && impact.difference > 0 && f.withheld !== '' && inv(f.withheld === 'no' ? 'Potential loss' : 'Potential savings', peso(impact.difference))}
                  {f.bir === 'yes' && rules.askWithholding && inv('Tax withheld', f.withheld === 'yes' ? `${f.whtRate || '-'}% · ${money(f.whtAmount)}` : f.withheld === 'no' ? 'None' : '-')}
                </div>
                {rec && rec.possibleDuplicates.length > 0 && <div className="callout warn" style={{ marginTop: 12, marginBottom: 0 }}><Icon name="info" /><div><b>Possible duplicate</b><span>Same invoice, or same vendor, amount and date, as {rec.possibleDuplicates.map((d, i) => <span key={d.id}>{i > 0 && ', '}<Link to={`/receipts/${d.id}`} style={{ color: 'inherit', fontWeight: 600 }}>{d.refNo}</Link></span>)}. If this is a different purchase, carry on.</span></div></div>}
                {submitBlockers.length > 0 && <div className="callout bad" style={{ marginTop: 12, marginBottom: 0 }} role="alert"><Icon name="info" /><div><b>This cannot be submitted yet</b>{submitBlockers.map((c) => <span key={c.message} style={{ display: 'block' }}>{c.message}</span>)}<button type="button" className="btn sm" style={{ marginTop: 8 }} onClick={() => { const at = steps.indexOf('vat'); if (at >= 0) { setStepIx(at); toTop(); } }}>Go to the VAT details</button></div></div>}
                {warnings.length > 0 && <div className="callout warn" style={{ marginTop: 12, marginBottom: 0 }}><Icon name="info" /><div><b>The Checker will see these notes</b><span>{warnings.map((w) => <span key={w} style={{ display: 'block' }}>{w}</span>)}</span></div></div>}
              </div>
            </div>
          )}

          <div className="formbar">
            {stepIx > 0 && <button type="button" className="btn" disabled={busy} onClick={back}>Back</button>}
            {!last && <button type="submit" className="btn pri">Next</button>}
            {last && <button type="submit" className="btn" disabled={busy}>Save draft</button>}
            {last && <button type="button" className="btn pri" disabled={busy || submitBlockers.length > 0} onClick={() => void save(true)}>{rec?.status === 'returned' ? 'Resubmit for checking' : 'Submit for checking'}</button>}
          </div>
        </form>
      </section>
      {previewing && <FilePreview title={previewing.title} url={previewing.url} pdf={previewing.pdf} onClose={closePreview} />}
      {liveOpen && (
        <LiveScanner
          maxPages={Math.max(0, MAX_FILES - total)}
          onClose={() => setLiveOpen(false)}
          onUnavailable={() => { setLiveOpen(false); setLiveBlocked(true); toast("The camera could not be opened here. Press Scan receipt again to use your phone's camera app.", 'bad'); }}
          onDone={(pages) => {
            setLiveOpen(false);
            void Promise.all(pages.map((pg) => pageToFile(pg, MAX_BYTES))).then((made) => {
              const ok = made.filter((f): f is File => !!f);
              if (ok.length) addFiles(ok);
              if (ok.length < pages.length) toast('One of the pages could not be saved. Scan it again.', 'bad');
            });
          }}
        />
      )}
      {scanFile && (
        <ScanDialog
          file={scanFile}
          onCancel={() => setScanFile(null)}
          onRetake={() => { setScanFile(null); scanPick.current?.click(); }}
          onApply={(pg, another) => {
            setScanFile(null);
            if (another) scanPick.current?.click(); // inside the tap, so the phone allows the camera to open
            void pageToFile(pg, MAX_BYTES).then((f) => (f ? addFiles([f]) : toast('The scan could not be saved. Try again.', 'bad')));
          }}
          onUnreadable={() => { addFiles([scanFile]); setScanFile(null); toast('This photo could not be opened in the scanner, so it was added as it is.', 'bad'); }}
        />
      )}
    </>
  );
}
