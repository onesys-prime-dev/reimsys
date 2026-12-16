import { Router } from 'express';
import { z } from 'zod';
import {
  CHOICE_MAX, HIDEABLE, QUESTION_KINDS, QUESTION_MAX, FIELDS, checkCancel, checkChoices, checkHidden, checkNewRule, checkQuestions, checkWording, choiceChanges, dayIn, mealList,
  originalRule, questionChanges, restoredChoices, ruleChanges, setChoices, wordingChanges, type FormConfig, type Choice,
} from '@reimsys/shared';
import { audit } from '../lib/audit.js';
import { getSettings } from '../lib/appSettings.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { formVersions, getForm, loadForm, lookOf, saveForm, versionConfig } from '../lib/formConfig.js';
import { requireAuth, requirePerm } from '../middleware/auth.js';

export const formRouter = Router();
formRouter.use(requireAuth);

/** Everyone signed in needs it to fill in and read receipts. */
formRouter.get('/', (_req, res) => {
  res.json(getForm());
});

formRouter.get('/versions', requirePerm('settings.manage'), async (_req, res) => {
  res.json({ versions: await formVersions() });
});

const meals = () => mealList(getSettings().mealClassifications);
const today = () => dayIn(new Date(), getSettings().emailTimeZone);
const stale = () => conflict('Someone else changed the form. Reload and try again.', 'RECORD_CHANGED');

const choiceRow = z.object({ code: z.string().max(30).optional(), label: z.string().max(200), active: z.boolean() });
const questionRow = z.object({
  id: z.string().max(10).optional(), label: z.string().max(300), hint: z.string().max(400).default(''), kind: z.enum(QUESTION_KINDS), options: z.array(z.string().max(200)).max(60).default([]),
  required: z.boolean(), step: z.enum(['invoice', 'spend']), classifications: z.array(z.string().max(30)).max(60).default([]), active: z.boolean(),
});
const editBody = z.object({
  version: z.number().int().min(0),
  choices: z.array(choiceRow).min(1).max(CHOICE_MAX).optional(),
  wording: z.record(z.string().max(40), z.object({ label: z.string().max(400).optional(), hint: z.string().max(400).optional() })).optional(),
  hidden: z.array(z.string().max(40)).max(40).optional(),
  questions: z.array(questionRow).max(QUESTION_MAX).optional(),
});

const hiddenChanges = (before: readonly string[], after: readonly string[]) => [
  ...after.filter((k) => !before.includes(k)).map((k) => `hid "${FIELDS[k as keyof typeof FIELDS].label.slice(0, 40)}"`),
  ...before.filter((k) => !after.includes(k)).map((k) => `showed "${FIELDS[k as keyof typeof FIELDS].label.slice(0, 40)}" again`),
];
const names = (c: FormConfig) => ({
  choices: c.choices.map((x: Choice) => (x.active ? x.label : `${x.label} (retired)`)).join(', '),
  wording: Object.keys(c.wording).length, hidden: c.hidden.join(', '), questions: c.questions.map((q) => `${q.label}${q.active ? '' : ' (retired)'}`).join(', '),
  taxChanges: c.taxRules.map((r) => r.from).join(', '),
});

/** Saves a change to the choices, wording, hidden questions and own questions, each part only if it was sent. */
formRouter.put('/', requirePerm('settings.manage'), async (req, res) => {
  const body = editBody.parse(req.body);
  await loadForm();
  const before = getForm();
  if (body.version !== before.version) throw stale();
  const next: FormConfig = { choices: before.choices, wording: before.wording, hidden: before.hidden, questions: before.questions, taxRules: before.taxRules };
  const said: string[] = [];
  try {
    if (body.choices) {
      const r = checkChoices(before.choices, body.choices, meals());
      if (!r.choices) throw badRequest(r.error, 'BAD_CHOICES');
      next.choices = r.choices;
      said.push(...choiceChanges(before.choices, r.choices));
      // A question added in the same save may be about a choice added in it.
      setChoices(r.choices);
    }
    if (body.wording) {
      const r = checkWording(body.wording);
      if (!r.wording) throw badRequest(r.error, 'BAD_WORDING');
      next.wording = r.wording;
      said.push(...wordingChanges(before.wording, r.wording));
    }
    if (body.hidden) {
      const r = checkHidden(body.hidden);
      if (!r.hidden) throw badRequest(r.error, 'BAD_HIDDEN');
      next.hidden = r.hidden;
      said.push(...hiddenChanges(before.hidden, r.hidden));
    }
    if (body.questions) {
      const r = checkQuestions(before.questions, body.questions);
      if (!r.questions) throw badRequest(r.error, 'BAD_QUESTIONS');
      next.questions = r.questions;
      said.push(...questionChanges(before.questions, r.questions));
    }
  } finally {
    setChoices(getForm().choices);
  }
  if (said.length) {
    const summary = said.join(', ');
    await saveForm(before.version, next, req.auth!.user, summary);
    await audit(req, { action: 'settings.form_saved', entityType: 'settings', entityId: 'form', summary: `changed the receipt form: ${summary}`, before: names(before), after: names(next) });
  }
  res.json(getForm());
});

/** Adds a tax change. It starts tomorrow or later, and receipts dated before it keep the rule they were made under. */
formRouter.post('/tax-rules', requirePerm('settings.manage'), async (req, res) => {
  const { version, rule } = z.object({ version: z.number().int().min(0), rule: z.unknown() }).parse(req.body);
  await loadForm();
  const before = getForm();
  if (version !== before.version) throw stale();
  const checked = checkNewRule(before.taxRules, rule, today());
  if (!checked.rule) throw badRequest(checked.error, 'BAD_TAX_RULE');
  const previous = before.taxRules.at(-1) ?? originalRule(getSettings());
  const said = ruleChanges(previous, checked.rule);
  if (!said.length) throw badRequest('Nothing is different from the rule before it. Change something first.', 'BAD_TAX_RULE');
  const summary = `scheduled a tax change from ${checked.rule.from}: ${said.join(', ')}`;
  const next: FormConfig = { choices: before.choices, wording: before.wording, hidden: before.hidden, questions: before.questions, taxRules: [...before.taxRules, checked.rule] };
  await saveForm(before.version, next, req.auth!.user, summary);
  await audit(req, { action: 'settings.tax_rule_added', entityType: 'settings', entityId: 'form', summary: `changed the receipt form: ${summary}`, before: names(before), after: names(next) });
  res.json(getForm());
});

formRouter.post('/tax-rules/cancel', requirePerm('settings.manage'), async (req, res) => {
  const { version, from } = z.object({ version: z.number().int().min(0), from: z.string().max(10) }).parse(req.body);
  await loadForm();
  const before = getForm();
  if (version !== before.version) throw stale();
  const problem = checkCancel(before.taxRules, from, today());
  if (problem) throw badRequest(problem, 'BAD_TAX_RULE');
  const summary = `cancelled the tax change that was to start on ${from}`;
  const next: FormConfig = { choices: before.choices, wording: before.wording, hidden: before.hidden, questions: before.questions, taxRules: before.taxRules.filter((r) => r.from !== from) };
  await saveForm(before.version, next, req.auth!.user, summary);
  await audit(req, { action: 'settings.tax_rule_cancelled', entityType: 'settings', entityId: 'form', summary: `changed the receipt form: ${summary}`, before: names(before), after: names(next) });
  res.json(getForm());
});

/** Brings back the choices, wording and hidden questions of an earlier version. Own questions and tax changes stay as they are. */
formRouter.post('/versions/:version/restore', requirePerm('settings.manage'), async (req, res) => {
  const wanted = z.coerce.number().int().min(0).max(999_999).parse(req.params.version);
  const { version } = z.object({ version: z.number().int().min(0) }).parse(req.body);
  await loadForm();
  const before = getForm();
  if (version !== before.version) throw stale();
  const then = await versionConfig(wanted);
  if (!then) throw notFound('That version was not found.');
  const checked = checkChoices(before.choices, restoredChoices(before.choices, then.choices), meals());
  if (!checked.choices) throw badRequest(checked.error, 'BAD_CHOICES');
  const next: FormConfig = { choices: checked.choices, wording: then.wording, hidden: then.hidden.filter((k) => (HIDEABLE as readonly string[]).includes(k)), questions: before.questions, taxRules: before.taxRules };
  const said = [...choiceChanges(before.choices, checked.choices), ...wordingChanges(before.wording, next.wording), ...hiddenChanges(before.hidden, next.hidden)];
  if (said.length && lookOf(next) !== lookOf(before)) {
    const summary = wanted === 0 ? 'went back to the original form' : `went back to version ${wanted}`;
    await saveForm(before.version, next, req.auth!.user, summary);
    await audit(req, { action: 'settings.form_restored', entityType: 'settings', entityId: 'form', summary: `changed the receipt form: ${summary}`, before: names(before), after: names(next) });
  }
  res.json(getForm());
});
