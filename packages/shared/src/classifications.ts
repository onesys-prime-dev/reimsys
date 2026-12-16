import { z } from 'zod';
import { cleanText } from './text';

/** In the same order and words as the client's Google Form. "Other" comes with the person's own words. This is what the list starts as. */
export const CLASSIFICATIONS = ['fuel', 'meal_personal', 'meeting', 'notarial', 'parking', 'printing', 'representation_meal', 'representation_recreation', 'transportation', 'other'] as const;
export const CLASSIFICATION_LABEL: Record<(typeof CLASSIFICATIONS)[number], string> = {
  fuel: 'Fuel', meal_personal: 'Meal - Personal', meeting: 'Meeting, Seminar, or Convention', notarial: 'Notarial', parking: 'Parking', printing: 'Printing or Photocopying',
  representation_meal: 'Representation - Meal', representation_recreation: 'Representation - Recreation', transportation: 'Transportation', other: 'Other',
};

/** One classification choice. A receipt stores the code, which never changes; people read the label. A retired one is no longer offered. */
export interface Choice { code: string; label: string; active: boolean }
export const OTHER = 'other';
export const CHOICE_MAX = 40;
export const CHOICE_LABEL_MAX = 60;
export const DEFAULT_CHOICES: readonly Choice[] = CLASSIFICATIONS.map((code) => ({ code, label: CLASSIFICATION_LABEL[code], active: true }));

// The list in force. An administrator edits it (Access → Form): the server reads it from the database, and each screen from the server.
let current: readonly Choice[] = DEFAULT_CHOICES;
export const setChoices = (list: readonly Choice[]) => { current = list.length ? list : DEFAULT_CHOICES; };
export const allChoices = () => current;
export const findChoice = (code: string | null | undefined) => current.find((c) => c.code === code);
export const classificationLabel = (code: string) => findChoice(code)?.label ?? code;
/** The choice a spreadsheet means: by the name people read first, so a name wins over an old code that happens to match it. */
export const choiceByName = (text: string) => {
  const t = text.trim().toLowerCase();
  return current.find((c) => c.label.toLowerCase() === t) ?? current.find((c) => c.code === t);
};
/** What the form offers: the choices in use, and the one a saved receipt already has even if it was retired since. */
export const choicesFor = (kept?: string | null) => current.filter((c) => c.active || c.code === kept);

/** The classification as people read it: the label, or "Other: what they wrote". */
export const classificationText = (c: string | null | undefined, other?: string | null) =>
  !c ? '' : c === OTHER && other ? `Other: ${other}` : classificationLabel(c);

/* ---------- editing the list ---------- */

/** A choice as the editor sends it. A new one has no code yet. */
export interface ChoiceEdit { code?: string; label: string; active: boolean }
export const choiceEditSchema = z.object({
  /** The version the person was editing, so two people never overwrite each other. */
  version: z.number().int().min(0),
  choices: z.array(z.object({ code: z.string().max(30).optional(), label: z.string().max(200), active: z.boolean() })).min(1).max(CHOICE_MAX, `Keep the list to ${CHOICE_MAX} choices.`),
});

const tidy = (s: string) => cleanText(s).replace(/\s+/g, ' ');

function newCode(label: string, taken: Set<string>) {
  const base = 'c_' + (label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'choice').slice(0, 22);
  let code = base;
  for (let n = 2; taken.has(code); n++) code = `${base}_${n}`;
  return code;
}

/**
 * Checks an edited list against the one in force and returns it ready to save, or the reason it cannot be saved.
 * Nothing is ever removed, because receipts point at the codes. "Other" stays as it is, at the end.
 * `meals` are the codes ticked as meals: one of those has to be unticked before it can be retired.
 */
export function checkChoices(before: readonly Choice[], sent: readonly ChoiceEdit[], meals: readonly string[] = []): { choices: Choice[]; error?: never } | { error: string; choices?: never } {
  const known = new Map(before.map((c) => [c.code, c]));
  const used = new Set<string>();
  const names = new Set<string>();
  const taken = new Set(before.map((c) => c.code));
  const out: Choice[] = [];
  for (const s of sent) {
    const label = tidy(s.label);
    const was = s.code ? known.get(s.code) : undefined;
    if (s.code && !was) return { error: 'The list has changed since you opened it. Reload and try again.' };
    if (was && used.has(was.code)) return { error: 'A choice is in the list twice.' };
    if (was?.code === OTHER) {
      if (!s.active || label !== was.label) return { error: '"Other" is always offered and keeps its name.' };
    } else {
      if (label.length < 2) return { error: 'Give every choice a name of at least 2 letters.' };
      if (label.length > CHOICE_LABEL_MAX) return { error: `Keep each name under ${CHOICE_LABEL_MAX} characters.` };
      // An import reads anything starting with "Other" as the Other choice.
      if (/^other/i.test(label)) return { error: `"${label}" cannot start with "Other", which is already a choice.` };
    }
    if (names.has(label.toLowerCase())) {
      const retired = sent.some((x) => !x.active && tidy(x.label).toLowerCase() === label.toLowerCase());
      return { error: retired ? `"${label}" is already on the list, retired. Press Bring back on it instead.` : `There are two choices called "${label}".` };
    }
    if (was?.active && !s.active && meals.includes(was.code)) return { error: `"${was.label}" counts as a meal. Untick it under Access → Settings → Meal receipts first.` };
    names.add(label.toLowerCase());
    const code = was?.code ?? newCode(label, taken);
    used.add(code);
    taken.add(code);
    out.push({ code, label, active: s.active });
  }
  if (before.some((c) => !used.has(c.code))) return { error: 'A choice cannot be deleted. Retire it instead.' };
  return { choices: [...out.filter((c) => c.code !== OTHER), ...out.filter((c) => c.code === OTHER)] };
}

/** What changed, in words, for the history and the audit log. */
export function choiceChanges(before: readonly Choice[], after: readonly ChoiceEdit[]): string[] {
  const known = new Map(before.map((c) => [c.code, c]));
  const out: string[] = [];
  for (const c of after) {
    const was = c.code ? known.get(c.code) : undefined;
    const label = tidy(c.label);
    if (!was) { out.push(`added "${label}"`); continue; }
    if (was.label !== label) out.push(`renamed "${was.label}" to "${label}"`);
    if (was.active && !c.active) out.push(`retired "${label}"`);
    if (!was.active && c.active) out.push(`brought back "${label}"`);
  }
  return out;
}

/** An earlier version brought back. Choices added since then are kept, retired, because receipts may use them. */
export function restoredChoices(now: readonly Choice[], then: readonly Choice[]): Choice[] {
  const old = new Set(then.map((c) => c.code));
  const names = new Set(then.map((c) => c.label.toLowerCase()));
  const later = now.filter((c) => !old.has(c.code)).map((c) => {
    // A choice added since may have taken a name that an older one gets back.
    let label = c.label;
    for (let n = 2; names.has(label.toLowerCase()); n++) label = `${c.label.slice(0, CHOICE_LABEL_MAX - 6)} (${n})`;
    names.add(label.toLowerCase());
    return { ...c, label, active: false };
  });
  return [...then.filter((c) => c.code !== OTHER), ...later, ...then.filter((c) => c.code === OTHER)];
}
