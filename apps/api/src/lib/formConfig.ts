import { DEFAULT_FORM, findChoice, readConfig, setFormConfig, type FormConfig } from '@reimsys/shared';
import { prisma } from '../db.js';
import { badRequest, conflict } from './errors.js';

/**
 * What an administrator changed about the receipt form (Access → Form): classification choices, the wording and hiding of questions, questions
 * of their own, and the tax rules. Every save is a new row in the settings table, so an earlier one can be read back; the newest is in force.
 * With no row, the form is as it was built.
 */
const PREFIX = 'form:v';
const keyOf = (version: number) => PREFIX + String(version).padStart(6, '0');
const versionOf = (key: string) => Number(key.slice(PREFIX.length));

type Stored = FormConfig & { summary: string; by: string };
export type FormNow = FormConfig & { version: number };

let current: FormNow = { version: 0, ...DEFAULT_FORM };
export const getForm = () => current;

function apply(c: FormConfig, version: number) {
  current = { version, ...c };
  setFormConfig(c, version);
}

const read = (value: string): Stored | null => {
  try {
    const raw = JSON.parse(value) as Record<string, unknown>;
    const c = readConfig(raw);
    return c ? { ...c, summary: String(raw.summary ?? ''), by: String(raw.by ?? '') } : null;
  } catch {
    return null;
  }
};

export async function loadForm() {
  try {
    const rows = await prisma.setting.findMany({ where: { key: { startsWith: PREFIX } }, orderBy: { key: 'desc' }, take: 20 });
    if (!rows.length) return apply(DEFAULT_FORM, 0);
    // The newest version that can be read is in force. The version number stays the newest one, so a new save never asks for a key already taken.
    for (const row of rows) {
      const stored = read(row.value);
      if (stored) return apply(stored, versionOf(rows[0]!.key));
    }
  } catch {
    /* keep what is in force */
  }
}

const changed = () => conflict('Someone else changed the form. Reload and try again.', 'RECORD_CHANGED');

/** Saves the configuration as the next version. `base` is the version it was edited from. */
export async function saveForm(base: number, config: FormConfig, user: { id: number; name: string }, summary: string) {
  if (base !== current.version) throw changed();
  const value = JSON.stringify({ ...config, summary, by: user.name } satisfies Stored);
  try {
    // Two saves from the same version ask for the same key, so only the first gets in.
    await prisma.setting.create({ data: { key: keyOf(base + 1), value, updatedById: user.id } });
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') throw changed();
    throw err;
  }
  apply(config, base + 1);
}

/** What restoring brings back: the choices, the wording and what is hidden. */
export const lookOf = (c: FormConfig) => JSON.stringify([c.choices, c.wording, c.hidden]);

export async function formVersions() {
  const rows = await prisma.setting.findMany({ where: { key: { startsWith: PREFIX } }, orderBy: { key: 'desc' }, take: 50 });
  return rows.map((r) => {
    const s = read(r.value);
    return { version: versionOf(r.key), at: r.updatedAt, by: s?.by ?? null, summary: s?.summary ?? 'could not be read', restorable: !!s && lookOf(s) !== lookOf(current) };
  });
}

/** The configuration as it was in a version. 0 is the form as it was built. */
export async function versionConfig(version: number): Promise<FormConfig | null> {
  if (version === 0) return DEFAULT_FORM;
  const row = await prisma.setting.findUnique({ where: { key: keyOf(version) } });
  return row ? read(row.value) : null;
}

/** A retired choice can stay on a receipt that already has it, and cannot be newly picked. */
export function assertClassification(code: string | null | undefined, previous?: string | null) {
  const c = findChoice(code);
  if (c && !c.active && code !== previous) throw badRequest(`"${c.label}" is no longer offered. Choose another classification.`, 'CLASSIFICATION_RETIRED');
}
