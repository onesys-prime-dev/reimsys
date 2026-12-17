import type { Prisma } from '@prisma/client';
import { Router, type Request } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import ExcelJS from 'exceljs';
import { EVIDENCE_MAX_BYTES, cleanDeep, paymentMethodsSchema, paymentRequestSchema, totalOf } from '@reimsys/shared';
import { prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { getPaymentMethods, savePaymentMethods } from '../lib/paymentMethods.js';
import { dateOnly, deducted, receiptBrief, receiptInclude, toPay, visibleWhere } from '../lib/receipts.js';
import { payableBatch } from '../lib/batches.js';
import { toCsv } from '../lib/reports.js';
import { sheetPreview } from '../lib/exportPreview.js';
import { readFile } from '../lib/storage.js';
import { recordPayments } from '../lib/payments.js';
import { requireAuth, requirePerm } from '../middleware/auth.js';

export const paymentsRouter = Router();
paymentsRouter.use(requireAuth);

const idParam = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > 2_147_483_647) throw notFound('Payment not found.');
  return n;
};
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: EVIDENCE_MAX_BYTES, files: 1 } });
const payLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false, message: { error: { code: 'RATE_LIMIT', message: 'Too many payments in a minute. Wait a moment.' } } });

/* ---------- payment methods ---------- */

paymentsRouter.get('/methods', async (_req, res) => {
  res.json({ methods: await getPaymentMethods() });
});

paymentsRouter.put('/methods', requirePerm('settings.manage'), async (req, res) => {
  const { methods } = paymentMethodsSchema.parse(req.body);
  const before = await getPaymentMethods();
  await savePaymentMethods(methods, req.auth!.user.id);
  await audit(req, { action: 'settings.payment_methods', entityType: 'settings', entityId: 'payment.methods', summary: `changed the payment methods to ${methods.join(', ')}`, before: { methods: before }, after: { methods } });
  res.json({ methods });
});

/* ---------- what is waiting to be paid ---------- */

paymentsRouter.get('/queue', requirePerm('payment.mark'), async (req, res) => {
  const auth = req.auth!;
  const mine: Prisma.ReceiptWhereInput = { AND: [visibleWhere(auth), { status: 'approved', encoderId: { not: auth.user.id } }] };
  // Only what can be paid now: receipts in a batch that is still open wait for the Med Ref to close it.
  const rows = await prisma.receipt.findMany({ where: { AND: [mine, payableBatch] }, include: receiptInclude, orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }], take: 1000 });
  const waitingForClose = await prisma.receipt.count({ where: { AND: [mine, { batch: { closedAt: null } }] } });
  const people = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.encoderId))] } }, select: { id: true, name: true, branch: true } });
  // Every total here is money to be paid: the net amounts.
  const due = (list: typeof rows) => totalOf(list.map((r) => ({ amount: toPay(r) })));
  const groups = people.map((payee) => {
    const mine = rows.filter((r) => r.encoderId === payee.id);
    return { payee, count: mine.length, total: due(mine), receipts: mine.map(receiptBrief) };
  }).sort((a, b) => a.payee.name.localeCompare(b.payee.name));
  // The same receipts seen by batch, so a whole batch can be paid from its own page.
  const batches = [...new Map(rows.filter((r) => r.batch).map((r) => [r.batch!.id, r.batch!])).values()].map((b) => {
    const mine = rows.filter((r) => r.batchId === b.id);
    return { ...b, count: mine.length, people: new Set(mine.map((r) => r.encoderId)).size, total: due(mine) };
  }).sort((a, b) => a.code.localeCompare(b.code));
  res.json({ waitingForClose, groups, batches, totals: { count: rows.length, total: due(rows) } });
});

/* ---------- mark as paid ---------- */

paymentsRouter.post('/', requirePerm('payment.mark'), payLimiter, upload.single('proof'), async (req, res) => {
  let lines: unknown;
  try { lines = cleanDeep(JSON.parse(String(req.body?.lines ?? ''))); } catch { throw badRequest('The list of receipts could not be read. Reload and try again.', 'BAD_LINES'); }
  const body = paymentRequestSchema.parse({ method: req.body?.method, paidOn: req.body?.paidOn, lines });
  const [p] = await recordPayments(req, body, req.file, { onePerson: true });
  const method = (await getPaymentMethods()).find((m) => m.toLowerCase() === body.method.toLowerCase())!;
  res.status(201).json({ payment: { id: p!.id, paymentNo: p!.paymentNo, method, paidOn: body.paidOn, count: p!.count, total: p!.total } });
});

/* ---------- proof of payment ---------- */

const MODES = { view: ['evidence.view', 'inline', 'viewed'], print: ['evidence.print', 'inline', 'printed'], download: ['evidence.download', 'attachment', 'downloaded'] } as const;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf' };

/** The person who was paid, Accounting, and anyone who can see a receipt in the payment. Everyone else gets "not found". */
/* ---------- export for the accountant ---------- */

const day = (v: unknown, label: string) => {
  const s = typeof v === 'string' ? v : '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + 'T00:00:00Z') : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw badRequest(`${label} must be a date like 2026-10-31.`, 'BAD_DATE');
  return d;
};

const EXPORT_CAP = 20000;

/** One row per receipt paid in the period, ordered by payment date. The preview and the file are both made from this. */
async function paymentSheet(req: Request) {
  const from = day(req.query.from, 'The start date');
  const to = day(req.query.to, 'The end date');
  if (from > to) throw badRequest('The start date is after the end date.', 'BAD_PERIOD');
  const where: Prisma.ReceiptWhereInput = { AND: [visibleWhere(req.auth!), { paymentId: { not: null }, payment: { paidOn: { gte: from, lte: to } } }] };
  const found = await prisma.receipt.count({ where });
  const rows = await prisma.receipt.findMany({
    where,
    include: { payment: { include: { payee: { select: { name: true } }, recordedBy: { select: { name: true } } } }, batch: { select: { code: true } } },
    take: EXPORT_CAP,
  });
  rows.sort((a, b) => a.payment!.paidOn.getTime() - b.payment!.paidOn.getTime() || a.payment!.paymentNo.localeCompare(b.payment!.paymentNo) || a.id - b.id);
  // The last three explain a payment lower than the receipt, and give the accountant the tax that was held back.
  const head = ['Payment no.', 'Paid on', 'Method', 'Paid to', 'Receipt ref.', 'Vendor', 'Invoice no.', 'Invoice date', 'Receipt amount (PHP)', 'Amount paid (PHP)', 'Short-payment reason', 'Recorded by', 'Batch', 'Tax withheld (PHP)', 'Discount (PHP)', 'Net amount (PHP)'];
  const data = rows.map((r) => [r.payment!.paymentNo, dateOnly(r.payment!.paidOn), r.payment!.method, r.payment!.payee.name, r.refNo, r.payee, r.invoiceNo ?? '', dateOnly(r.receiptDate), Number(r.amount), Number(r.paidAmount ?? 0), r.paidShortReason ?? '', r.payment!.recordedBy.name, r.batch?.code ?? '', deducted(r).tax, deducted(r).discount, toPay(r)]);
  return { head, data, found, name: `payments-${from.toISOString().slice(0, 10)}-to-${to.toISOString().slice(0, 10)}`, period: `${from.toISOString().slice(0, 10)} to ${to.toISOString().slice(0, 10)}` };
}

/** What the screen shows before the file is downloaded. Nothing is logged: only the download is. */
paymentsRouter.get('/export/preview', requirePerm('payment.mark'), async (req, res) => {
  const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
  const { head, data, found, name } = await paymentSheet(req);
  res.json(sheetPreview({
    format, filename: `${name}.${format}`, head, data, found, cap: EXPORT_CAP,
    show: ['Payment no.', 'Paid on', 'Method', 'Vendor', 'Receipt ref.', 'Amount paid (PHP)'],
    total: { column: 'Amount paid (PHP)', label: 'Total paid' },
  }));
});

/** One row per receipt paid in the period, ordered by payment date, as CSV or Excel. */
paymentsRouter.get('/export', requirePerm('payment.mark'), async (req, res) => {
  const { head, data, name, period } = await paymentSheet(req);
  await audit(req, { action: 'payment.exported', entityType: 'export', summary: `exported ${data.length} paid receipt${data.length === 1 ? '' : 's'} (${period})` });
  if (req.query.format !== 'xlsx') {
    res.type('text/csv').attachment(`${name}.csv`).send(toCsv([head, ...data]));
    return;
  }
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Payments');
  ws.addRow(head).font = { bold: true };
  data.forEach((d) => ws.addRow(d));
  ws.columns.forEach((c) => { c.width = 20; });
  for (const c of [9, 10, 14, 15, 16]) ws.getColumn(c).numFmt = '#,##0.00';
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').attachment(`${name}.xlsx`).send(Buffer.from(await wb.xlsx.writeBuffer()));
});

paymentsRouter.get('/:id/proof', async (req, res) => {
  const auth = req.auth!;
  const mode = (typeof req.query.mode === 'string' && req.query.mode in MODES ? req.query.mode : 'view') as keyof typeof MODES;
  const [perm, disposition, verb] = MODES[mode];
  if (!auth.permissions.has(perm)) throw forbidden();
  const p = await prisma.payment.findUnique({ where: { id: idParam(req.params.id) } });
  if (!p) throw notFound('Payment not found.');
  const allowed = p.payeeId === auth.user.id || auth.permissions.has('payment.mark')
    || !!(await prisma.receipt.findFirst({ where: { AND: [{ paymentId: p.id }, visibleWhere(auth)] }, select: { id: true } }));
  if (!allowed) throw notFound('Payment not found.');
  // The audit row is written before any byte is sent.
  await audit(req, { action: `payment.proof_${verb}`, entityType: 'payment', entityId: p.id, summary: `${verb} the proof of payment ${p.paymentNo}` });
  const buf = await readFile(p.proofFile);
  res.setHeader('Content-Type', p.proofMime);
  res.setHeader('Content-Disposition', `${disposition}; filename="${p.paymentNo}.${EXT[p.proofMime] ?? 'bin'}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(buf);
});
