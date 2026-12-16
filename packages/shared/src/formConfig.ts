import { cleanText, isRealDay } from './text';
import { DEFAULT_CHOICES, findChoice, setChoices, type Choice } from './classifications';
import { setTaxRules, type TaxRule } from './taxRules';

/**
 * What an administrator changed about the receipt form (Access → Form): the wording of its questions, the ones that are hidden, the
 * classification choices, the questions added, and the tax rules. Every screen and the server read the one in force from here.
 * With nothing changed the form is exactly as it was built.
 */

/* ---------- the questions the form already has ---------- */
export const FIELD_KEYS = ['birInvoice', 'receiptDate', 'invoiceNo', 'payee', 'vendorAddress', 'vendorTin', 'amount', 'transactionType', 'vatType', 'vatableAmount', 'vatAmount', 'vatExemptAmount', 'discountAmount', 'withheld', 'whtRate', 'whtAmount', 'reasonForSpending', 'classification', 'description'] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export interface FieldInfo {
  /** The question as the form words it. */
  label: string;
  /** The page of the form it is on. */
  where: string;
  /** Can be hidden: it then counts as 0. */
  hideable?: boolean;
}
export const FIELDS: Record<FieldKey, FieldInfo> = {
  birInvoice: { label: 'With BIR-registered invoice?', where: 'Reimbursement details' },
  receiptDate: { label: 'Invoice date', where: 'Invoice details' },
  invoiceNo: { label: 'Invoice no.', where: 'Invoice details' },
  payee: { label: 'Vendor complete name', where: 'Invoice details' },
  vendorAddress: { label: 'Vendor complete address', where: 'Invoice details' },
  vendorTin: { label: 'Vendor Tax ID No. (TIN)', where: 'Invoice details' },
  amount: { label: 'Invoice gross amount, without any deduction (PHP)', where: 'Invoice details' },
  transactionType: { label: 'Business transaction?', where: 'Invoice details' },
  vatType: { label: 'Vatable or non-vatable?', where: 'VAT details' },
  vatableAmount: { label: 'Vatable amount, without VAT and any deduction (PHP)', where: 'VAT details' },
  vatAmount: { label: 'VAT amount - indicate number "0" if NO VAT or VAT is not written or printed in the invoice (PHP)', where: 'VAT details' },
  vatExemptAmount: { label: 'VAT-exempt amount (VEA) - indicate number "0" if NO VEA or VEA is not written or printed in the invoice (PHP)', where: 'VAT details', hideable: true },
  discountAmount: { label: 'Discount - indicate number "0" if NO discount or discount is not written or printed in the invoice (PHP)', where: 'VAT details', hideable: true },
  withheld: { label: 'Tax withheld?', where: 'VAT details' },
  whtRate: { label: 'Withholding tax rate - indicate number "0" if none, or the whole number without % if there is withholding tax', where: 'Tax withheld' },
  whtAmount: { label: 'Withholding tax amount - indicate number "0" if none (PHP)', where: 'Tax withheld' },
  reasonForSpending: { label: 'Specific reason for spending', where: 'Reason for spending' },
  classification: { label: 'Choose the general classification of your reason', where: 'Reason for spending' },
  description: { label: 'Description', where: 'Proof and review' },
};
export const HIDEABLE = FIELD_KEYS.filter((k) => FIELDS[k].hideable);

export const WORD_LABEL_MAX = 200;
export const WORD_HINT_MAX = 200;
export type Wording = Partial<Record<FieldKey, { label?: string; hint?: string }>>;

const tidy = (s: string) => cleanText(String(s)).replace(/\s+/g, ' ');

/** Checks reworded questions and returns only what differs from the original wording. */
export function checkWording(sent: unknown): { wording: Wording; error?: never } | { error: string; wording?: never } {
  if (!sent || typeof sent !== 'object' || Array.isArray(sent)) return { error: 'The wording could not be read.' };
  const out: Wording = {};
  for (const [key, v] of Object.entries(sent as Record<string, unknown>)) {
    if (!(FIELD_KEYS as readonly string[]).includes(key)) return { error: 'That question is not on the form.' };
    const w = (v ?? {}) as { label?: unknown; hint?: unknown };
    const label = typeof w.label === 'string' ? tidy(w.label) : '';
    const hint = typeof w.hint === 'string' ? tidy(w.hint) : '';
    const name = FIELDS[key as FieldKey].label;
    if (label && label.length < 2) return { error: `Give "${name.slice(0, 40)}" a wording of at least 2 letters.` };
    if (label.length > WORD_LABEL_MAX) return { error: `Keep each question under ${WORD_LABEL_MAX} characters.` };
    if (hint.length > WORD_HINT_MAX) return { error: `Keep each hint under ${WORD_HINT_MAX} characters.` };
    const entry: { label?: string; hint?: string } = {};
    if (label && label !== name) entry.label = label;
    if (hint) entry.hint = hint;
    if (entry.label || entry.hint) out[key as FieldKey] = entry;
  }
  return { wording: out };
}

/** Which questions are hidden. Only some can be. */
export function checkHidden(sent: unknown): { hidden: FieldKey[]; error?: never } | { error: string; hidden?: never } {
  if (!Array.isArray(sent)) return { error: 'The hidden questions could not be read.' };
  const bad = sent.find((k) => !(HIDEABLE as readonly string[]).includes(k));
  if (bad !== undefined) return { error: 'That question cannot be hidden, because the form needs it.' };
  return { hidden: HIDEABLE.filter((k) => sent.includes(k)) };
}

export function wordingChanges(before: Wording, after: Wording): string[] {
  const out: string[] = [];
  for (const k of FIELD_KEYS) {
    const a = before[k], b = after[k];
    if ((a?.label ?? '') !== (b?.label ?? '')) out.push(b?.label ? `reworded "${FIELDS[k].label.slice(0, 40)}"` : `put back the wording of "${FIELDS[k].label.slice(0, 40)}"`);
    if ((a?.hint ?? '') !== (b?.hint ?? '')) out.push(b?.hint ? `added a hint to "${(b?.label ?? FIELDS[k].label).slice(0, 40)}"` : `removed the hint of "${(a?.label ?? FIELDS[k].label).slice(0, 40)}"`);
  }
  return out;
}

/* ---------- questions of your own ---------- */
export const QUESTION_KINDS = ['text', 'number', 'date', 'yesno', 'list'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];
export const QUESTION_KIND_LABEL: Record<QuestionKind, string> = { text: 'Text', number: 'Number', date: 'Date', yesno: 'Yes or No', list: 'Pick from a list' };
export type QuestionStep = 'invoice' | 'spend';
export const QUESTION_STEP_LABEL: Record<QuestionStep, string> = { invoice: 'Invoice details', spend: 'Reason for spending' };

export interface Question {
  /** q1, q2 ... never changes. */
  id: string;
  label: string;
  hint: string;
  kind: QuestionKind;
  /** The choices of a list. They can be added to, never taken away, so an answer given always stays on the list. */
  options: string[];
  required: boolean;
  step: QuestionStep;
  /** Only asked for these classifications. Empty: asked on every receipt. */
  classifications: string[];
  /** Retired: no longer asked, answers already given are kept. */
  active: boolean;
}
export interface QuestionEdit extends Omit<Question, 'id'> { id?: string }

export const QUESTION_MAX = 20;
export const QUESTION_LABEL_MAX = 80;
export const QUESTION_HINT_MAX = 160;
export const OPTION_MAX = 20;
export const OPTION_LABEL_MAX = 60;
export const ANSWER_MAX = 300;

/** Checks the list of own questions against the one in force. Nothing is deleted and a question keeps its kind. */
export function checkQuestions(before: readonly Question[], sent: readonly QuestionEdit[]): { questions: Question[]; error?: never } | { error: string; questions?: never } {
  if (sent.length > QUESTION_MAX) return { error: `Keep the list to ${QUESTION_MAX} questions.` };
  const known = new Map(before.map((q) => [q.id, q]));
  const used = new Set<string>();
  const names = new Set<string>();
  let next = before.reduce((m, q) => Math.max(m, Number(q.id.slice(1)) || 0), 0);
  const out: Question[] = [];
  for (const s of sent) {
    const was = s.id ? known.get(s.id) : undefined;
    if (s.id && !was) return { error: 'The questions have changed since you opened them. Reload and try again.' };
    if (was && used.has(was.id)) return { error: 'A question is in the list twice.' };
    const label = tidy(s.label);
    if (label.length < 2) return { error: 'Give every question a name of at least 2 letters.' };
    if (label.length > QUESTION_LABEL_MAX) return { error: `Keep each question under ${QUESTION_LABEL_MAX} characters.` };
    if (names.has(label.toLowerCase())) return { error: `There are two questions called "${label}".` };
    names.add(label.toLowerCase());
    const hint = tidy(s.hint ?? '');
    if (hint.length > QUESTION_HINT_MAX) return { error: `Keep each hint under ${QUESTION_HINT_MAX} characters.` };
    if (!(QUESTION_KINDS as readonly string[]).includes(s.kind)) return { error: 'Choose what kind of answer "' + label + '" takes.' };
    if (was && was.kind !== s.kind) return { error: `"${was.label}" cannot change from ${QUESTION_KIND_LABEL[was.kind].toLowerCase()} to ${QUESTION_KIND_LABEL[s.kind].toLowerCase()}, because answers were given already. Retire it and add a new one.` };
    let options: string[] = [];
    if (s.kind === 'list') {
      const seen = new Set<string>();
      for (const o of s.options ?? []) {
        const t = tidy(o);
        if (!t) continue;
        if (t.length > OPTION_LABEL_MAX) return { error: `Keep each choice of "${label}" under ${OPTION_LABEL_MAX} characters.` };
        if (seen.has(t.toLowerCase())) return { error: `"${label}" lists "${t}" twice.` };
        seen.add(t.toLowerCase());
        options.push(t);
      }
      if (!options.length) return { error: `Give "${label}" at least one choice.` };
      if (options.length > OPTION_MAX) return { error: `Keep each list to ${OPTION_MAX} choices.` };
      if (was && was.options.some((o) => !options.some((x) => x.toLowerCase() === o.toLowerCase()))) return { error: `A choice of "${was.label}" cannot be taken away, because answers may use it.` };
      // Keep the earlier spelling of a choice that is already there.
      options = options.map((o) => was?.options.find((x) => x.toLowerCase() === o.toLowerCase()) ?? o);
    }
    const classifications = [...new Set(s.classifications ?? [])];
    if (classifications.some((c) => !findChoice(c))) return { error: `Choose classifications from the list for "${label}".` };
    // A classification is chosen on the "Reason for spending" page, so a question that depends on it goes there.
    const step: QuestionStep = classifications.length ? 'spend' : s.step === 'spend' ? 'spend' : 'invoice';
    const id = was?.id ?? `q${++next}`;
    used.add(id);
    out.push({ id, label, hint, kind: s.kind, options, required: !!s.required, step, classifications, active: !!s.active });
  }
  if (before.some((q) => !used.has(q.id))) return { error: 'A question cannot be deleted. Retire it instead.' };
  return { questions: out };
}

export function questionChanges(before: readonly Question[], after: readonly Question[]): string[] {
  const known = new Map(before.map((q) => [q.id, q]));
  const out: string[] = [];
  for (const q of after) {
    const was = known.get(q.id);
    if (!was) { out.push(`added the question "${q.label}"`); continue; }
    if (was.label !== q.label) out.push(`renamed the question "${was.label}" to "${q.label}"`);
    if (was.active && !q.active) out.push(`retired the question "${q.label}"`);
    if (!was.active && q.active) out.push(`brought back the question "${q.label}"`);
    const same = was.hint === q.hint && was.required === q.required && was.step === q.step && was.options.join('|') === q.options.join('|') && was.classifications.join('|') === q.classifications.join('|');
    if (!same) out.push(`changed the question "${q.label}"`);
  }
  return out;
}

/** The questions asked for this classification, on this page if one is given. */
export const shownQuestions = (list: readonly Question[], classification: string | null | undefined, step?: QuestionStep) =>
  list.filter((q) => q.active && (!step || q.step === step) && (!q.classifications.length || (!!classification && q.classifications.includes(classification))));

/** One typed answer, as it is kept. '' when nothing was answered. */
export function normalizeAnswer(q: Question, raw: unknown): { value: string; error?: never } | { error: string; value?: never } {
  const text = raw === null || raw === undefined ? '' : typeof raw === 'boolean' ? (raw ? 'yes' : 'no') : cleanText(String(raw));
  if (!text) return { value: '' };
  switch (q.kind) {
    case 'text': return text.length > ANSWER_MAX ? { error: `Keep the answer to "${q.label}" under ${ANSWER_MAX} characters.` } : { value: text };
    case 'number': {
      const n = Number(text.replace(/,/g, ''));
      return Number.isFinite(n) && Math.abs(n) < 1e12 ? { value: String(Math.round(n * 10000) / 10000) } : { error: `"${q.label}" must be a number.` };
    }
    case 'date': return isRealDay(text) ? { value: text } : { error: `"${q.label}" must be a date.` };
    case 'yesno': return text === 'yes' || text === 'no' ? { value: text } : { error: `Choose Yes or No for "${q.label}".` };
    case 'list': {
      const found = q.options.find((o) => o.toLowerCase() === text.toLowerCase());
      return found ? { value: found } : { error: `Choose from the list for "${q.label}".` };
    }
  }
}

/**
 * The answers to the questions asked for this classification. `needed`: a required question left empty is a problem (the form asks;
 * the API leaves it to be answered before the receipt is submitted).
 */
export function checkAnswers(list: readonly Question[], classification: string | null | undefined, raw: Record<string, unknown> | null | undefined, needed: boolean) {
  const values: Record<string, string> = {};
  const problems: Record<string, string> = {};
  for (const q of shownQuestions(list, classification)) {
    const r = normalizeAnswer(q, raw?.[q.id]);
    if (r.error !== undefined) problems[q.id] = r.error;
    else if (r.value) values[q.id] = r.value;
    else if (needed && q.required) problems[q.id] = `Answer "${q.label}".`;
  }
  return { values, problems };
}

export const answersJson = (values: Record<string, string>) => (Object.keys(values).length ? JSON.stringify(values) : null);
export function parseAnswers(json: string | null | undefined): Record<string, string> {
  try {
    const v = json ? JSON.parse(json) : null;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Record<string, string>;
  } catch { return {}; }
}
/** A saved edit keeps what was answered to questions that are retired now, which the form no longer shows. */
export function mergeAnswers(list: readonly Question[], oldJson: string | null | undefined, newJson: string | null | undefined): string | null {
  const old = parseAnswers(oldJson);
  const keep = Object.fromEntries(Object.entries(old).filter(([id]) => list.some((q) => q.id === id && !q.active)));
  return answersJson({ ...keep, ...parseAnswers(newJson) });
}
/** An answer as people read it. */
export const answerText = (q: Question, value: string) => (q.kind === 'yesno' ? (value === 'yes' ? 'Yes' : 'No') : value);
/** The own questions that must still be answered before a receipt can be submitted. */
export const unanswered = (list: readonly Question[], classification: string | null | undefined, json: string | null | undefined) => {
  const have = parseAnswers(json);
  return shownQuestions(list, classification).filter((q) => q.required && !have[q.id]);
};

/* ---------- the whole configuration ---------- */
export interface FormConfig {
  choices: Choice[];
  wording: Wording;
  hidden: FieldKey[];
  questions: Question[];
  taxRules: TaxRule[];
}
export const DEFAULT_FORM: FormConfig = { choices: [...DEFAULT_CHOICES], wording: {}, hidden: [], questions: [], taxRules: [] };

let current: FormConfig = DEFAULT_FORM;
let currentVersion = 0;
export function setFormConfig(c: FormConfig, version = 0) {
  current = c;
  currentVersion = version;
  setChoices(c.choices);
  setTaxRules(c.taxRules);
}
export const formConfig = () => current;
/** What the screens read from the server: the configuration and the version it is. */
export type FormNow = FormConfig & { version: number };
export const formVersion = () => currentVersion;

/** The question as the form words it now. */
export const fieldLabel = (key: FieldKey) => current.wording[key]?.label || FIELDS[key].label;
export const fieldHint = (key: FieldKey) => current.wording[key]?.hint || '';
export const isHidden = (key: FieldKey) => current.hidden.includes(key);
/** The wording an administrator gave a question, or the page's own words when there is none. */
export const wordOr = (key: FieldKey, fallback: string) => current.wording[key]?.label || fallback;

/** A saved configuration, read defensively: a part that is missing (an older save) is the original. */
export function readConfig(raw: unknown): FormConfig | null {
  const v = raw as Partial<FormConfig> | null;
  if (!v || typeof v !== 'object' || !Array.isArray(v.choices) || !v.choices.length) return null;
  return {
    choices: v.choices,
    wording: v.wording && typeof v.wording === 'object' ? v.wording : {},
    hidden: Array.isArray(v.hidden) ? v.hidden : [],
    questions: Array.isArray(v.questions) ? v.questions : [],
    taxRules: Array.isArray(v.taxRules) ? v.taxRules : [],
  };
}
