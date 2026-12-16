import { Router } from 'express';
import type { Prisma } from '@prisma/client';
import { categorySchema, taxRuleFor, type ReceiptStatus } from '@reimsys/shared';
import { prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { config } from '../config.js';
import { queueEmail } from '../lib/email.js';
import { renderEmail } from '../lib/emailTemplates.js';
import { resolveMail } from '../lib/mailSettings.js';
import { sendDigestNow } from '../lib/digest.js';
import { sendReminders } from '../lib/reminders.js';
import { enqueue } from '../lib/jobs.js';
import { dateOnly, receiptBrief, receiptInclude, visibleWhere } from '../lib/receipts.js';
import { payableBatch } from '../lib/batches.js';
import { requireAuth, requirePerm } from '../middleware/auth.js';
import { byEmployee, byEmployeeMonth, byMonth, impactRows, problemReceipts, seesEveryone, totalsOf } from '../lib/taxReport.js';
import { getSettings } from '../lib/appSettings.js';
import { dayParam, intParam, pageParam } from '../lib/query.js';

const idParam = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > 2_147_483_647) throw notFound();
  return n;
};

/* ---------- categories ---------- */
export const categoriesRouter = Router();
categoriesRouter.use(requireAuth);

categoriesRouter.get('/', async (req, res) => {
  const all = req.query.all === 'true' && req.auth!.permissions.has('category.manage');
  const rows = await prisma.category.findMany({ where: all ? {} : { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { _count: { select: { receipts: true } } } });
  res.json({ categories: rows.map((c) => ({ id: c.id, name: c.name, isActive: c.isActive, receiptCount: c._count.receipts })) });
});

categoriesRouter.post('/', requirePerm('category.manage'), async (req, res) => {
  const data = categorySchema.parse(req.body);
  const c = await prisma.category.create({ data: { name: data.name, isActive: data.isActive ?? true } });
  await audit(req, { action: 'category.created', entityType: 'category', entityId: c.id, summary: `created category ${c.name}` });
  res.status(201).json({ category: { id: c.id, name: c.name, isActive: c.isActive, receiptCount: 0 } });
});

categoriesRouter.patch('/:id', requirePerm('category.manage'), async (req, res) => {
  const id = idParam(req.params.id);
  const data = categorySchema.partial().parse(req.body);
  const before = await prisma.category.findUnique({ where: { id } });
  if (!before) throw notFound('Category not found.');
  const c = await prisma.category.update({ where: { id }, data });
  await audit(req, { action: 'category.updated', entityType: 'category', entityId: id, summary: `updated category ${c.name}`, before: { name: before.name, isActive: before.isActive }, after: { name: c.name, isActive: c.isActive } });
  res.json({ category: { id: c.id, name: c.name, isActive: c.isActive } });
});

/* ---------- notifications ---------- */
export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);

notificationsRouter.get('/', async (req, res) => {
  const userId = req.auth!.user.id;
  const [items, unread] = await Promise.all([
    prisma.notification.findMany({ where: { userId }, orderBy: { id: 'desc' }, take: 30 }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);
  res.json({ unread, items: items.map((n) => ({ id: n.id, type: n.type, text: n.text, receiptId: n.receiptId, batchId: n.batchId, read: !!n.readAt, createdAt: n.createdAt })) });
});

notificationsRouter.post('/read', async (req, res) => {
  // A huge number is still a whole number but would crash the query (too big for the column), so ids outside the column's range are ignored.
  const dbId = (n: number) => Number.isInteger(n) && n > 0 && n <= 2_147_483_647;
  const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(Number).filter(dbId) : null;
  const receiptId = dbId(Number(req.body?.receiptId)) ? Number(req.body.receiptId) : null;
  await prisma.notification.updateMany({
    where: { userId: req.auth!.user.id, readAt: null, ...(ids ? { id: { in: ids } } : {}), ...(receiptId ? { receiptId } : {}) },
    data: { readAt: new Date() },
  });
  res.json({ ok: true });
});

/* ---------- dashboard ---------- */
export const dashboardRouter = Router();
dashboardRouter.use(requireAuth);

dashboardRouter.get('/', async (req, res) => {
  const auth = req.auth!;
  const p = auth.permissions;
  const scope = visibleWhere(auth);
  const grouped = await prisma.receipt.groupBy({ by: ['status'], where: scope, _count: { _all: true }, _sum: { amount: true, paidAmount: true } });
  const counts: Record<string, number> = {};
  const sums: Record<string, number> = {};
  // "Paid" is the money that went out, which is less than the receipts when tax was withheld or there was a discount.
  for (const g of grouped) { counts[g.status] = g._count._all; sums[g.status] = Number((g.status === 'paid' ? g._sum.paidAmount : g._sum.amount) ?? 0); }
  // Money still to go out is the net: the gross less the discount and the tax withheld.
  const dueTotal = async (where: Prisma.ReceiptWhereInput) => {
    const [all, held] = await Promise.all([
      prisma.receipt.aggregate({ where, _count: { _all: true }, _sum: { amount: true, discountAmount: true } }),
      prisma.receipt.aggregate({ where: { AND: [where, { withheld: true }] }, _sum: { whtAmount: true } }),
    ]);
    const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);
    return { count: all._count._all, total: (cents(all._sum.amount) - cents(all._sum.discountAmount) - cents(held._sum.whtAmount)) / 100 };
  };

  let queueWhere: Prisma.ReceiptWhereInput;
  let queueTitle: string;
  let oldestFirst = true;
  if (p.has('review.check')) { queueWhere = { status: 'submitted' }; queueTitle = 'Waiting to be checked'; }
  else if (p.has('review.decide')) { queueWhere = { status: 'checked' }; queueTitle = 'Ready for your decision'; }
  else if (p.has('receipt.create')) { queueWhere = { encoderId: auth.user.id, status: { in: ['returned', 'reserved', 'draft'] } }; queueTitle = 'Your next steps'; oldestFirst = false; }
  else if (p.has('payment.mark')) { queueWhere = { AND: [{ status: 'approved', encoderId: { not: auth.user.id } }, payableBatch] }; queueTitle = 'Ready to pay'; }
  else { queueWhere = { status: { in: ['submitted', 'checked'] } }; queueTitle = 'Pending in the workflow'; }
  const queue = await prisma.receipt.findMany({
    where: { AND: [scope, queueWhere] }, include: receiptInclude,
    orderBy: oldestFirst ? [{ submittedAt: 'asc' }, { id: 'asc' }] : [{ updatedAt: 'desc' }], take: 6,
  });
  const queueTotal = await prisma.receipt.count({ where: { AND: [scope, queueWhere] } });
  // Approved is not the same as payable: receipts in an open batch wait. The payment tiles count only what can be paid now.
  const payable = p.has('payment.mark') ? await dueTotal({ AND: [scope, { status: 'approved' }, payableBatch] }) : null;
  const approvedDue = (await dueTotal({ AND: [scope, { status: 'approved' }] })).total;
  const now = new Date();
  const paidMonth = await prisma.receipt.aggregate({
    where: { AND: [scope, { status: 'paid', paidAt: { gte: new Date(now.getFullYear(), now.getMonth(), 1) } }] },
    _count: { _all: true }, _sum: { paidAmount: true },
  });

  let activity;
  if (p.has('audit.view')) {
    // Sign-ins and evidence views would drown out the real work, so the feed skips them. The audit log still has everything.
    activity = await prisma.auditLog.findMany({ where: { NOT: [{ action: { startsWith: 'auth.' } }, { action: { startsWith: 'evidence.' } }] }, orderBy: { id: 'desc' }, take: 8 });
  } else {
    const recent = await prisma.receipt.findMany({ where: scope, select: { id: true }, orderBy: { updatedAt: 'desc' }, take: 50 });
    activity = await prisma.auditLog.findMany({ where: { entityType: 'receipt', entityId: { in: recent.map((r) => String(r.id)) }, action: { notIn: ['evidence.viewed', 'evidence.downloaded', 'evidence.printed'] } }, orderBy: { id: 'desc' }, take: 8 });
  }
  const refs = await prisma.receipt.findMany({ where: { id: { in: activity.filter((a) => a.entityType === 'receipt' && a.entityId).map((a) => Number(a.entityId)) } }, select: { id: true, refNo: true } });
  res.json({
    counts, sums, approvedDue, queueTitle, queueTotal,
    payable,
    paidThisMonth: { count: paidMonth._count._all, total: Number(paidMonth._sum.paidAmount ?? 0) },
    queue: queue.map((r) => ({ ...receiptBrief(r), status: r.status as ReceiptStatus })),
    activity: activity.map((a) => ({ id: a.id, actor: a.actorName, summary: a.summary ?? a.action, receiptId: a.entityType === 'receipt' && a.entityId ? Number(a.entityId) : null, refNo: refs.find((x) => String(x.id) === a.entityId)?.refNo ?? null, createdAt: a.createdAt })),
    today: dateOnly(new Date()),
  });
});

/** Potential tax loss. Everyone sees their own receipts; management also sees every employee. All figures are potential, not verified. */
dashboardRouter.get('/tax-impact', async (req, res) => {
  const auth = req.auth!;
  const all = seesEveryone(auth);
  const employeeId = all ? intParam(req.query.employeeId) : undefined;
  // Everyone's rows first: the list of people to choose from must not shrink when one person is chosen.
  const everyone = await impactRows(auth, { from: dayParam(req.query.from), to: dayParam(req.query.to) });
  const people = all ? [...new Map(everyone.map((r) => [r.employeeId, r.employee])).entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)) : [];
  // "Only people who need attention" (three or more receipts with a problem) narrows every figure on the page, not just the list. Management only.
  const flaggedOnly = all && req.query.flagged === '1';
  const flaggedIds = flaggedOnly ? new Set(byEmployee(everyone).filter((e) => e.recurring).map((e) => e.employeeId)) : null;
  const pickedRows = everyone.filter((r) => (!employeeId || r.employeeId === employeeId) && (!flaggedIds || flaggedIds.has(r.employeeId)));
  const rows = Object.assign(pickedRows, { truncated: (everyone as { truncated?: boolean }).truncated });
  const worst = rows.filter((r) => r.potentialLoss > 0 || r.reasons.length).sort((a, b) => b.potentialLoss - a.potentialLoss).slice(0, 10);
  const employees = all ? byEmployee(rows) : [];
  res.json({
    scope: all ? 'all' : 'own',
    people,
    employeeId: employeeId ?? null,
    flagged: flaggedOnly,
    rate: taxRuleFor(undefined, getSettings()).defaultWhtRate,
    totals: totalsOf(rows),
    truncated: (rows as { truncated?: boolean }).truncated === true,
    months: byMonth(rows),
    worst,
    employees,
    employeeMonths: all ? byEmployeeMonth(rows, employees) : { months: [], employees: [] },
  });
});

/** The receipts with a problem of one person, asked for when their window is opened: one month, or the whole period. Management only. */
dashboardRouter.get('/tax-impact/receipts', async (req, res) => {
  const auth = req.auth!;
  if (!seesEveryone(auth)) throw forbidden();
  const employeeId = intParam(req.query.employeeId);
  if (!employeeId) throw badRequest('Choose a person.', 'VALIDATION');
  const month = typeof req.query.month === 'string' ? req.query.month : '';
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw badRequest('That is not a month.', 'VALIDATION');
  res.json(problemReceipts(await impactRows(auth, { from: dayParam(req.query.from), to: dayParam(req.query.to), employeeId }), month || undefined));
});

/* ---------- email log (admin) ---------- */
export const emailLogRouter = Router();
emailLogRouter.use(requireAuth, requirePerm('audit.view'));

emailLogRouter.get('/', async (req, res) => {
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
  const page = pageParam(req.query.page);
  const where: Prisma.EmailLogWhereInput = status ? { status } : {};
  const [total, rows] = await Promise.all([
    prisma.emailLog.count({ where }),
    prisma.emailLog.findMany({ where, orderBy: { id: 'desc' }, skip: (page - 1) * 25, take: 25 }),
  ]);
  res.json({ total, page, pageSize: 25, items: rows.map((e) => ({ id: e.id, to: e.toEmail, template: e.template, subject: e.subject, status: e.status, attempts: e.attempts, error: e.error, createdAt: e.createdAt, sentAt: e.sentAt, response: e.response })) });
});

emailLogRouter.post('/:id/retry', async (req, res) => {
  const id = idParam(req.params.id);
  const row = await prisma.emailLog.findUnique({ where: { id } });
  if (!row) throw notFound();
  if (row.status === 'sent') throw conflict('That email was already sent.');
  await prisma.emailLog.update({ where: { id }, data: { status: 'queued', error: null } });
  await enqueue('email', { emailLogId: id });
  await audit(req, { action: 'email.retried', entityType: 'email', entityId: id, summary: `retried email to ${row.toEmail}` });
  res.json({ ok: true });
});

emailLogRouter.get('/status', async (_req, res) => {
  const mail = await resolveMail();
  res.json({ configured: !!mail.smtp, source: mail.source, testRedirect: mail.redirectTo ?? null, passwordUnreadable: !!mail.passwordUnreadable, host: mail.smtp?.host ?? null, port: mail.smtp?.port ?? null, from: mail.from });
});

/** Sends a short message so an administrator can confirm the mail settings work. It goes through the same queue as real emails. */
emailLogRouter.post('/test', async (req, res) => {
  const to = typeof req.body?.to === 'string' ? req.body.to.trim() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw badRequest('Enter a valid email address.');
  const mail = await renderEmail({ key: 'test', data: { actorName: req.auth!.user.name }, link: config.webOrigin });
  await queueEmail({ to, template: 'test', subject: mail.subject, html: mail.html });
  await audit(req, { action: 'email.test', entityType: 'email', summary: `sent a test email to ${to}` });
  res.status(202).json({ ok: true });
});

/** Sends the reminders for receipts that have waited too long right now (they also go out by themselves at 9am), so an administrator can try the settings. */
emailLogRouter.post('/reminders-now', async (req, res) => {
  const sent = await sendReminders();
  await audit(req, { action: 'email.reminders_sent', entityType: 'email', summary: `sent waiting-receipt reminders to ${sent} people now` });
  res.json({ sent });
});

/** Sends one person their daily summary right now, so an administrator can see what it looks like. */
emailLogRouter.post('/digest-now', async (req, res) => {
  const userId = Number(req.body?.userId);
  if (!Number.isInteger(userId) || userId <= 0 || userId > 2_147_483_647) throw badRequest('Choose a person.');
  const sent = await sendDigestNow(userId);
  if (sent) await audit(req, { action: 'email.digest_sent', entityType: 'email', summary: `sent the daily summary to user #${userId} now` });
  res.json({ sent });
});
