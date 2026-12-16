import { Router } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import type { Prisma } from '@prisma/client';
import {
  cut, BATCH_ACTION_PERMISSION, BATCH_MAX, EVIDENCE_MAX_BYTES,
  batchActionSchema, batchCloseSchema, batchDoneText, batchLabel, batchListQuerySchema, batchPaySchema, canViewBatches, cleanDeep, isMeal, likeSafe, parseRequestKinds,
  type BatchAction,
} from '@reimsys/shared';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { getSettings } from '../lib/appSettings.js';
import { audit } from '../lib/audit.js';
import { isAlreadyOpen, isoDate, openBatch, openBatchOf, today } from '../lib/batches.js';
import { HttpError, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notify, usersWithPermission } from '../lib/notify.js';
import { recordPayments } from '../lib/payments.js';
import { PAY_FIELDS, deducted, receiptBrief, receiptInclude, toPay, visibleWhere } from '../lib/receipts.js';
import { requireAuth, requirePerm } from '../middleware/auth.js';
import { runAction } from './receipts.js';
import type { AuthContext } from '../types.js';

export const batchesRouter = Router();
batchesRouter.use(requireAuth);
// A Med Ref sees their own batches; those who act on receipts or answer requests see every batch.
batchesRouter.use((req, _res, next) => next(canViewBatches(req.auth!.permissions) || req.auth!.permissions.has('receipt.create') ? undefined : forbidden()));

const idParam = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > 2_147_483_647) throw notFound('Batch not found.');
  return n;
};
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: EVIDENCE_MAX_BYTES, files: 1 } });
const payLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false, message: { error: { code: 'RATE_LIMIT', message: 'Too many payments in a minute. Wait a moment.' } } });
const php = (n: number) => 'PHP ' + n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const totalOfRows = (rows: { amount: unknown }[]) => rows.reduce((s, r) => s + Math.round(Number(r.amount) * 100), 0) / 100;
/** Accounting is shown what to pay (the net amounts); everyone else the receipt amounts. */
const dueRows = (rows: Parameters<typeof toPay>[0][]) => rows.map((r) => ({ amount: toPay(r) }));
const listOf = (rows: { refNo: string; payee: string; amount: unknown }[]) => {
  const shown = rows.slice(0, 30).map((r) => `• ${r.refNo} · ${r.payee} · ${php(Number(r.amount))}`);
  return [...shown, ...(rows.length > shown.length ? [`… and ${rows.length - shown.length} more`] : [])].join('\n');
};

type Step = BatchAction | 'pay';
const STEPS: Step[] = ['check', 'approve', 'pay'];

/** Not this person, written so a receipt with nobody recorded yet still counts (in SQL a comparison with an empty value is never true). */
const notBy = (field: 'checkedById' | 'decidedById', userId: number): Prisma.ReceiptWhereInput => ({ OR: [{ [field]: null }, { [field]: { not: userId } }] });

/** Receipts waiting for this person at one step: the right status, and never their own or one they already checked or decided. */
function readyWhere(auth: AuthContext, step: Step): Prisma.ReceiptWhereInput {
  const me = auth.user.id;
  if (step === 'check') return { status: 'submitted', encoderId: { not: me } };
  if (step === 'approve') return { AND: [{ status: 'checked', encoderId: { not: me } }, notBy('checkedById', me)] };
  return { AND: [{ status: 'approved', encoderId: { not: me } }, notBy('checkedById', me), notBy('decidedById', me)] };
}
const isReady = (auth: AuthContext, step: Step, r: { status: string; encoderId: number; checkedById: number | null; decidedById: number | null }) => {
  const me = auth.user.id;
  if (r.encoderId === me) return false;
  if (step === 'check') return r.status === 'submitted';
  if (step === 'approve') return r.status === 'checked' && r.checkedById !== me;
  return r.status === 'approved' && r.checkedById !== me && r.decidedById !== me;
};
const stepsFor = (auth: AuthContext) => STEPS.filter((s) => auth.permissions.has(BATCH_ACTION_PERMISSION[s]));

const batchIncludes = {
  createdBy: { select: { id: true, name: true } },
  owner: { select: { id: true, name: true, isActive: true, role: { select: { permissions: { where: { permission: { code: 'receipt.create' } }, select: { permissionId: true } } } } } },
} satisfies Prisma.BatchInclude;
const scopeOf = (auth: AuthContext): Prisma.BatchWhereInput => (canViewBatches(auth.permissions) ? {} : { ownerId: auth.user.id });
async function loadBatch(auth: AuthContext, id: number) {
  const b = await prisma.batch.findFirst({ where: { AND: [{ id }, scopeOf(auth)] }, include: batchIncludes });
  if (!b) throw notFound('Batch not found.');
  return b;
}
type BatchRow = Awaited<ReturnType<typeof loadBatch>>;
const batchHead = (b: BatchRow) => ({
  id: b.id, code: b.code, name: b.name, closed: !!b.closedAt, closedAt: b.closedAt, createdAt: b.createdAt, createdBy: b.createdBy,
  openedOn: b.openedOn ? isoDate(b.openedOn) : null, owner: b.owner ? { id: b.owner.id, name: b.owner.name } : null,
});

/** Whether the person whose batch it is can still close it: switched on, and still someone who encodes receipts. */
const ownerCanClose = (b: BatchRow) => !!b.owner && b.owner.isActive && b.owner.role.permissions.length > 0;
/** The Med Ref closes their own batch. An admin only when they no longer can, or its receipts could never be paid. */
const canClose = (auth: AuthContext, b: BatchRow) => !b.closedAt && !!b.owner
  && (ownerCanClose(b) ? b.owner.id === auth.user.id : auth.permissions.has('batch.override'));

/**
 * Drafts that keep a batch from being closed: withdrawn from it, or dated within it and never submitted. One waiting for an admin is not
 * among them: closing asks about the waiting requests instead.
 */
const draftsOf = (b: { id: number; ownerId: number | null; openedOn: Date | null }): Prisma.ReceiptWhereInput => ({
  encoderId: b.ownerId ?? -1, status: 'draft', lateRequests: { none: { status: 'pending' } },
  OR: [{ wantBatchId: b.id }, ...(b.openedOn ? [{ wantBatchId: null, receiptDate: { gte: b.openedOn } }] : [])],
});

/* ---------- my own batch ---------- */

batchesRouter.get('/mine', requirePerm('receipt.create'), async (req, res) => {
  const me = req.auth!.user.id;
  const b = await openBatchOf(me);
  if (!b) { res.json({ today: today(), open: null }); return; }
  const [rows, drafts, requests] = await Promise.all([
    prisma.receipt.findMany({ where: { batchId: b.id }, select: { amount: true } }),
    prisma.receipt.count({ where: draftsOf(b) }),
    prisma.batchRequest.count({ where: { batchId: b.id, status: 'pending' } }),
  ]);
  res.json({ today: today(), open: { id: b.id, code: b.code, openedOn: b.openedOn ? isoDate(b.openedOn) : null, count: rows.length, total: totalOfRows(rows), draftsWaiting: drafts, requestsWaiting: requests } });
});

batchesRouter.post('/', requirePerm('receipt.create'), async (req, res) => {
  const me = req.auth!.user.id;
  const b = await prisma.$transaction((tx) => openBatch(tx, me)).catch(async (e) => {
    if (!isAlreadyOpen(e)) throw e;
    const open = await openBatchOf(me);
    throw conflict(`You already have an open batch${open ? `, ${open.code}` : ''}. Close it before opening another.`, 'ALREADY_OPEN');
  });
  await audit(req, { action: 'batch.opened', entityType: 'batch', entityId: b.id, summary: `opened batch ${b.code}`, after: { code: b.code, openedOn: today() } });
  res.status(201).json({ batch: { id: b.id, code: b.code, openedOn: today() } });
});

/* ---------- list and find ---------- */

batchesRouter.get('/', async (req, res) => {
  const auth = req.auth!;
  const q = batchListQuerySchema.parse(req.query);
  const where: Prisma.BatchWhereInput = {
    AND: [
      scopeOf(auth),
      q.state === 'open' ? { closedAt: null } : q.state === 'closed' ? { closedAt: { not: null } } : {},
      q.q ? { OR: [{ code: { contains: likeSafe(q.q) } }, { name: { contains: likeSafe(q.q) } }, { owner: { name: { contains: likeSafe(q.q) } } }] } : {},
    ],
  };
  const batches = await prisma.batch.findMany({ where, include: batchIncludes, orderBy: { id: 'desc' }, take: 100 });
  const ids = batches.map((b) => b.id);
  // Counts and totals are of the receipts this person can see, the same as everywhere else.
  const grouped = ids.length ? await prisma.receipt.groupBy({ by: ['batchId', 'status'], where: { AND: [visibleWhere(auth), { batchId: { in: ids } }] }, _count: { _all: true }, _sum: { amount: true } }) : [];
  const waiting = new Map<string, number>();
  for (const step of stepsFor(auth)) {
    if (!ids.length) break;
    // Nothing is waiting to be paid while the batch is open.
    const of = step === 'pay' ? batches.filter((b) => b.closedAt).map((b) => b.id) : ids;
    if (!of.length) continue;
    const g = await prisma.receipt.groupBy({ by: ['batchId'], where: { AND: [visibleWhere(auth), { batchId: { in: of } }, readyWhere(auth, step)] }, _count: { _all: true } });
    for (const x of g) waiting.set(`${x.batchId}:${step}`, x._count._all);
  }
  res.json({
    batches: batches.map((b) => {
      const mine = grouped.filter((g) => g.batchId === b.id);
      const counts: Record<string, number> = {};
      for (const g of mine) counts[g.status] = g._count._all;
      return {
        ...batchHead(b),
        count: mine.reduce((s, g) => s + g._count._all, 0),
        total: mine.reduce((s, g) => s + Math.round(Number(g._sum.amount ?? 0) * 100), 0) / 100,
        counts,
        waiting: Object.fromEntries(stepsFor(auth).map((s) => [s, waiting.get(`${b.id}:${s}`) ?? 0])),
      };
    }),
  });
});

/** Typing a code: B-2026-000004 opens that batch. */
batchesRouter.get('/lookup', async (req, res) => {
  const code = typeof req.query.code === 'string' ? cut(req.query.code.trim(), 30) : '';
  if (!code) throw badRequest('Type a batch code.', 'NO_CODE');
  const b = await prisma.batch.findFirst({ where: { AND: [{ code: code.toUpperCase() }, scopeOf(req.auth!)] }, select: { id: true } });
  if (!b) throw notFound(`No batch with the code ${code}.`);
  res.json({ id: b.id });
});

/** The receipts Med Refs are asking to have accepted, oldest request first. */
batchesRouter.get('/requests', requirePerm('batch.override'), async (req, res) => {
  const rows = await prisma.batchRequest.findMany({
    where: { status: 'pending' },
    include: { receipt: { include: receiptInclude }, requester: { select: { id: true, name: true } }, batch: { select: { id: true, code: true, openedOn: true } } },
    orderBy: { id: 'asc' }, take: 200,
  });
  res.json({
    requests: rows.map((r) => ({
      id: r.id, reason: r.reason, kinds: parseRequestKinds(r.kinds), createdAt: r.createdAt, requester: r.requester, own: r.requesterId === req.auth!.user.id,
      batch: { id: r.batch.id, code: r.batch.code, openedOn: r.batch.openedOn ? isoDate(r.batch.openedOn) : null },
      receipt: receiptBrief(r.receipt),
    })),
  });
});

/* ---------- one batch ---------- */

batchesRouter.get('/:id', async (req, res) => {
  const auth = req.auth!;
  const b = await loadBatch(auth, idParam(req.params.id));
  const mine = b.owner?.id === auth.user.id;
  const [rows, all, drafts, requests] = await Promise.all([
    prisma.receipt.findMany({ where: { AND: [{ batchId: b.id }, visibleWhere(auth)] }, include: receiptInclude, orderBy: [{ encoderId: 'asc' }, { id: 'asc' }], take: BATCH_MAX + 50 }),
    prisma.receipt.count({ where: { batchId: b.id } }),
    mine && !b.closedAt ? prisma.receipt.count({ where: draftsOf(b) }) : Promise.resolve(0),
    mine || auth.permissions.has('batch.override') ? prisma.batchRequest.count({ where: { batchId: b.id, status: 'pending' } }) : Promise.resolve(0),
  ]);
  const steps = stepsFor(auth);
  const stepNow = (s: Step) => s !== 'pay' || !!b.closedAt;
  const readyFor = (r: (typeof rows)[number]) => steps.find((s) => stepNow(s) && isReady(auth, s, r)) ?? null;
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  res.json({
    batch: {
      ...batchHead(b),
      count: rows.length,
      total: totalOfRows(rows),
      // What this person would pay now, which is less than the receipts when tax was withheld or there was a discount.
      toPay: steps.includes('pay') && b.closedAt ? totalOfRows(dueRows(rows.filter((r) => isReady(auth, 'pay', r)))) : 0,
      counts,
      // Receipts in the batch at a step this person cannot see (Accounting sees only what is approved or paid).
      hidden: all - rows.length,
      canClose: canClose(auth, b),
      canReopen: !!b.closedAt && !!b.owner && auth.permissions.has('batch.override'),
      draftsWaiting: drafts,
      requestsWaiting: requests,
      steps,
      ready: Object.fromEntries(steps.map((s) => [s, stepNow(s) ? rows.filter((r) => isReady(auth, s, r)).length : 0])),
      receipts: rows.map((r) => ({ ...receiptBrief(r), readyFor: readyFor(r) })),
      // What the payment form needs for the receipts this person may pay now. Nothing is paid while the batch is open.
      payable: steps.includes('pay') && b.closedAt ? rows.filter((r) => isReady(auth, 'pay', r)).map((r) => ({ id: r.id, refNo: r.refNo, vendor: r.payee, amount: Number(r.amount), toPay: toPay(r), deducted: deducted(r), version: r.version, person: r.encoder.name, personId: r.encoder.id })) : [],
    },
  });
});

/* ---------- closing and reopening ---------- */

batchesRouter.post('/:id/close', async (req, res) => {
  const auth = req.auth!;
  const b = await loadBatch(auth, idParam(req.params.id));
  if (b.closedAt) throw conflict('This batch is already closed.', 'BATCH_CLOSED');
  if (!canClose(auth, b)) throw forbidden('Only the Med Ref whose batch this is can close it.');
  const { cancelRequests } = batchCloseSchema.parse(req.body ?? {});
  const cancelled = await prisma.$transaction(async (tx) => {
    // Taken first, which locks the row: a submit arriving now waits, then finds the batch closed.
    const held = await tx.batch.updateMany({ where: { id: b.id, closedAt: null }, data: { closedAt: new Date(), openOwnerId: null } });
    if (!held.count) throw conflict('This batch is already closed.', 'BATCH_CLOSED');
    if (!(await tx.receipt.count({ where: { batchId: b.id } }))) throw conflict('There is nothing in this batch yet, so it cannot be closed.', 'BATCH_EMPTY');
    // Closing for someone who no longer can: their unsent drafts do not hold it back, since nobody else can send or delete them.
    const drafts = ownerCanClose(b) ? await tx.receipt.findMany({ where: draftsOf(b), select: { refNo: true, classification: true }, orderBy: { id: 'asc' }, take: 6 }) : [];
    if (drafts.length) {
      const names = drafts.slice(0, 5).map((d) => d.refNo).join(', ') + (drafts.length > 5 ? ' and more' : '');
      // A meal that breaks the rule cannot just be submitted.
      const meals = drafts.some((d) => isMeal(d.classification, getSettings())) ? ' A meal receipt that needs an admin can be asked about first.' : '';
      throw conflict(`Submit or delete your unsent draft${drafts.length === 1 ? '' : 's'} first: ${names}.${meals}`, 'DRAFTS_WAITING');
    }
    const waiting = await tx.batchRequest.findMany({ where: { batchId: b.id, status: 'pending' }, select: { id: true, receiptId: true, receipt: { select: { refNo: true } } } });
    if (waiting.length && !cancelRequests) {
      throw conflict(`${waiting.length === 1 ? 'A request is' : `${waiting.length} requests are`} still waiting for an admin (${waiting.map((w) => w.receipt.refNo).join(', ')}). Closing now cancels ${waiting.length === 1 ? 'it' : 'them'}.`, 'REQUESTS_WAITING');
    }
    if (waiting.length) await tx.batchRequest.updateMany({ where: { id: { in: waiting.map((w) => w.id) }, status: 'pending' }, data: { status: 'cancelled', pendingReceiptId: null, decidedAt: new Date() } });
    return waiting;
  });
  await audit(req, { action: 'batch.closed', entityType: 'batch', entityId: b.id, summary: `closed batch ${b.code}${cancelled.length ? `, cancelling ${cancelled.length} waiting request${cancelled.length === 1 ? '' : 's'}` : ''}`, before: { closed: false }, after: { closed: true } });
  for (const c of cancelled) await audit(req, { action: 'batch.request_cancelled', entityType: 'receipt', entityId: c.receiptId, summary: `request to accept it cancelled: batch ${b.code} was closed` });
  await announceClosed(auth, b);
  res.json({ ok: true });
});

/** Closing is the signal to reimburse: Accounting hears once, with what is ready to pay now. */
async function announceClosed(auth: AuthContext, b: BatchRow) {
  const rows = await prisma.receipt.findMany({ where: { batchId: b.id }, select: { refNo: true, payee: true, status: true, ...PAY_FIELDS }, orderBy: { id: 'asc' } });
  const ready = rows.filter((r) => r.status === 'approved');
  const asPaid = (list: typeof rows) => list.map((r) => ({ ...r, amount: toPay(r) }));
  const later = rows.filter((r) => ['submitted', 'checked', 'reserved', 'returned'].includes(r.status)).length;
  const whose = b.owner?.name ?? b.createdBy.name;
  const summary = `${whose}'s batch is closed. ${ready.length} receipt${ready.length === 1 ? ' is' : 's are'} ready to pay (${php(totalOfRows(dueRows(ready)))})${later ? `, ${later} still being checked or approved` : ''}.`;
  const payers = (await usersWithPermission('payment.mark')).filter((id) => id !== auth.user.id && id !== b.owner?.id);
  await notify({ userIds: payers, type: 'batch.closed', batchId: b.id, text: `${b.code}: ${summary}`, email: { template: 'batch_update', data: { actorName: auth.user.name, batchCode: batchLabel(b), summary, receiptList: listOf(asPaid(ready.length ? ready : rows)) } } });
}

batchesRouter.post('/:id/reopen', requirePerm('batch.override'), async (req, res) => {
  const auth = req.auth!;
  const b = await loadBatch(auth, idParam(req.params.id));
  if (!b.closedAt) throw conflict('This batch is already open.', 'BATCH_OPEN');
  if (!b.owner) throw conflict('This batch was made before Med Refs had their own, so it stays closed.', 'OLD_BATCH');
  await prisma.batch.updateMany({ where: { id: b.id, closedAt: { not: null } }, data: { closedAt: null, openOwnerId: b.owner.id } }).catch((e) => {
    if (isAlreadyOpen(e)) throw conflict(`${b.owner!.name} already has an open batch. It has to be closed first.`, 'OWNER_HAS_OPEN');
    throw e;
  });
  await audit(req, { action: 'batch.reopened', entityType: 'batch', entityId: b.id, summary: `reopened batch ${b.code}`, before: { closed: true }, after: { closed: false } });
  if (b.owner.id !== auth.user.id) await notify({ userIds: [b.owner.id], type: 'batch.reopened', batchId: b.id, text: `${auth.user.name} reopened your batch ${b.code}. Close it again when you are done.` });
  res.json({ ok: true });
});

/* ---------- working on the whole batch ---------- */

/**
 * Checks or approves every receipt in the batch that is waiting for this person. Each one goes through exactly the same rules
 * as one done by hand (evidence opened, company details confirmed, not their own), so anything not ready is skipped and the
 * reason is listed. People hear about it once, in a summary, instead of once per receipt.
 */
batchesRouter.post('/:id/process', async (req, res) => {
  const auth = req.auth!;
  const body = batchActionSchema.parse(req.body);
  const step = body.action;
  if (!auth.permissions.has(BATCH_ACTION_PERMISSION[step])) throw forbidden();
  const b = await loadBatch(auth, idParam(req.params.id));
  const rows = await prisma.receipt.findMany({
    where: { AND: [{ batchId: b.id }, visibleWhere(auth), readyWhere(auth, step)] },
    select: { id: true, refNo: true, version: true, encoderId: true, checkedById: true, payee: true, ...PAY_FIELDS },
    orderBy: { id: 'asc' }, take: BATCH_MAX,
  });
  if (!rows.length) throw conflict(`Nothing in this batch is waiting for you to ${step}.`, 'NOTHING_READY');

  const results: { id: number; refNo: string; ok: boolean; message: string }[] = [];
  for (const r of rows) {
    try {
      await runAction(req, step, r.id, { note: body.note, version: r.version }, { quiet: true });
      results.push({ id: r.id, refNo: r.refNo, ok: true, message: 'Done.' });
    } catch (e) {
      results.push({ id: r.id, refNo: r.refNo, ok: false, message: e instanceof HttpError ? e.message : 'Something went wrong.' });
    }
  }
  const done = rows.filter((r) => results.find((x) => x.id === r.id)!.ok).map((r) => ({ ...r, amount: Number(r.amount), due: toPay(r) }));
  await audit(req, { action: 'batch.processed', entityType: 'batch', entityId: b.id, summary: `ran "${step}" on batch ${b.code}: ${done.length} of ${rows.length} done`, after: { action: step, done: done.map((r) => r.refNo), skipped: results.filter((x) => !x.ok).map((x) => x.refNo) } });
  if (done.length) await announceBatch(auth, b, step, done);
  res.json({ results, done: done.length, skipped: results.length - done.length });
});

/** One notice (and email where the single-receipt step would email) per person, listing their receipts. */
async function announceBatch(auth: AuthContext, b: { id: number; code: string; name: string | null; closedAt: Date | null }, step: BatchAction, done: { id: number; refNo: string; encoderId: number; checkedById: number | null; payee: string; amount: number; due: number }[]) {
  const who = auth.user.name;
  const label = batchLabel(b);
  const mail = (summary: string, rows: typeof done) => ({ actorName: who, batchCode: label, summary, receiptList: listOf(rows) });
  // A Med Ref's email button goes to their receipts.
  const receiptsLink = `${config.webOrigin}/receipts`;
  const others = (ids: number[]) => ids.filter((id) => id !== auth.user.id);
  const owners = [...new Set(done.map((r) => r.encoderId))];

  if (step === 'check') {
    const summary = `${batchDoneText('check', done.length)} by ${who} and ${done.length === 1 ? 'is' : 'are'} ready for your decision.`;
    await notify({ userIds: others(await usersWithPermission('review.decide')), type: 'batch.checked', batchId: b.id, text: `${label}: ${summary}`, email: { template: 'batch_update', data: mail(summary, done) } });
    for (const o of others(owners)) {
      const mine = done.filter((r) => r.encoderId === o);
      await notify({ userIds: [o], type: 'batch.checked', batchId: b.id, text: `${mine.length} of your receipts in ${b.code} ${mine.length === 1 ? 'was' : 'were'} checked by ${who} and ${mine.length === 1 ? 'is' : 'are'} now with the Approver.` });
    }
    return;
  }
  // Approved: the Med Ref and the Checker of each receipt, then Accounting.
  const people = new Map<number, typeof done>();
  for (const r of done) for (const id of others([r.encoderId, ...(r.checkedById ? [r.checkedById] : [])])) people.set(id, [...(people.get(id) ?? []), r]);
  for (const [id, mine] of people) {
    const own = owners.includes(id);
    const was = mine.length === 1 ? 'was' : 'were';
    const summary = own ? `${mine.length} of your receipts ${was} approved by ${who}.` : `${mine.length} receipt${mine.length === 1 ? '' : 's'} you checked ${was} approved by ${who}.`;
    await notify({ userIds: [id], type: 'batch.approved', batchId: b.id, text: `${b.code}: ${summary}`, email: { template: 'batch_update', data: mail(summary, mine), ...(own ? { link: receiptsLink } : {}) } });
  }
  // Accounting cannot pay while the batch is open: they hear when the Med Ref closes it.
  if (!b.closedAt) return;
  const payers = others(await usersWithPermission('payment.mark')).filter((id) => !people.has(id));
  const summary = `${batchDoneText('approve', done.length)} by ${who} and ${done.length === 1 ? 'is' : 'are'} ready to pay.`;
  await notify({ userIds: payers, type: 'batch.ready_to_pay', batchId: b.id, text: `${label}: ${summary}`, email: { template: 'batch_update', data: mail(summary, done.map((r) => ({ ...r, amount: r.due }))) } });
}

/** Pays a closed batch: one date, method and proof, one payment per person. Every receipt must still be in it and payable, or nothing is recorded. */
batchesRouter.post('/:id/pay', requirePerm('payment.mark'), payLimiter, upload.single('proof'), async (req, res) => {
  const b = await loadBatch(req.auth!, idParam(req.params.id));
  if (!b.closedAt) throw conflict(`Batch ${b.code} is still open. It can be paid once the Med Ref closes it.`, 'BATCH_OPEN');
  let lines: unknown;
  try { lines = cleanDeep(JSON.parse(String(req.body?.lines ?? ''))); } catch { throw badRequest('The list of receipts could not be read. Reload and try again.', 'BAD_LINES'); }
  const body = batchPaySchema.parse({ method: req.body?.method, paidOn: req.body?.paidOn, lines });
  const payments = await recordPayments(req, body, req.file, { onePerson: false, batchId: b.id });
  const count = payments.reduce((s, p) => s + p.count, 0);
  await audit(req, { action: 'batch.paid', entityType: 'batch', entityId: b.id, summary: `paid ${count} receipt${count === 1 ? '' : 's'} of batch ${b.code} (${payments.map((p) => p.paymentNo).join(', ')})`, after: { payments: payments.map((p) => ({ paymentNo: p.paymentNo, count: p.count, total: p.total })) } });
  res.status(201).json({ payments: payments.map((p) => ({ id: p.id, paymentNo: p.paymentNo, count: p.count, total: p.total })) });
});
