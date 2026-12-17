import { Router, type Request } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import ExcelJS from 'exceljs';
import type { Prisma } from '@prisma/client';
import {
  cut, EVIDENCE_MAX_BYTES, EVIDENCE_MAX_FILES, TRANSITIONS, actionBodySchema, listQuerySchema, makeReceiptSchema, vatChecks, isCompleteTin, withholdingMismatch,
  formConfig, isHidden, mergeAnswers, parseAnswers, answerText, unanswered,
  type ReceiptAction, type ReceiptStatus, canEditReceipt, transitionFor, bulkSchema, commentSchema,
  cleanFormData, VAT_LABEL, classificationText, issuesText, issuesFor, joinIssues, fixStepFor, RETURN_ISSUE_CODES, type ReturnIssueCode,
  BATCH_MAX, dayIn, lateAnswerSchema, lateRejectSchema, lateRequestSchema,
  NOTHING_LEFT,
  findChoice, MEAL_EXCEPTION_LABEL, REQUEST_KIND_LABEL, inMealList, parseRequestKinds, sentDay, type MealException, type RequestKind,
} from '@reimsys/shared';
import { z } from 'zod';
import { fmtDay, isAlreadyOpen, isoDate, joinOnSubmit, placeOf, waitsForClose } from '../lib/batches.js';
import { holdMeals, mealAfterEdit, mealCheck, mealOf, mealOnSubmit, sentMarks } from '../lib/meals.js';
import { createOnce, requestKeySchema } from '../lib/createOnce.js';
import { prisma, type Tx } from '../db.js';
import { config } from '../config.js';
import { audit } from '../lib/audit.js';
import { HttpError, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { assertClassification } from '../lib/formConfig.js';
import { enqueue } from '../lib/jobs.js';
import { getSettings } from '../lib/appSettings.js';
import { receiptData } from '../lib/emailTemplates.js';
import { notify, receiptUrl, usersWithPermission } from '../lib/notify.js';
import { assertOwner, typeLabel, dateOnly, dueText, filterWhere, loadVisible, receiptBrief, receiptDetail, receiptInclude, toPay, visibleWhere } from '../lib/receipts.js';
import { nextDocNo, nextReceiptRef } from '../lib/sequence.js';
import { copyFile, readFile, removeFile, saveFile, sha256Of, sniff } from '../lib/storage.js';
import { toCsv } from '../lib/reports.js';
import { sheetPreview } from '../lib/exportPreview.js';
import { requireAuth, requirePerm } from '../middleware/auth.js';

export const receiptsRouter = Router();
receiptsRouter.use(requireAuth);

const idParam = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > 2_147_483_647) throw notFound('Receipt not found.');
  return n;
};

const yn = (v: boolean | null) => (v === null ? '' : v ? 'Yes' : 'No');
const num = (v: { toString(): string } | null) => (v === null ? '' : Number(v));

/** The fields of the form as they are written to the database. */
function formColumns(data: ReturnType<ReturnType<typeof makeReceiptSchema>['parse']>) {
  return {
    payee: data.payee, receiptDate: new Date(data.receiptDate + 'T00:00:00Z'), amount: data.amount, description: data.description || null,
    ...cleanFormData(data, getSettings()),
  };
}

/** True when this choice is a hospital on its own although doctors are listed for it. */
async function lacksDoctor(c: { location: string; hospital: string; doctor: string }) {
  return !c.doctor && (await prisma.chargeLocation.count({ where: { isActive: true, location: c.location, hospital: c.hospital, doctor: { not: '' } } })) > 0;
}

/** The place to charge must exist, be switched on and name the doctor where there are doctors (a receipt that already has a place keeps it). */
async function assertChargeLocation(id: number | null | undefined, keep?: number | null) {
  if (id === null || id === undefined || id === keep) return;
  const c = await prisma.chargeLocation.findUnique({ where: { id } });
  if (!c || !c.isActive) throw badRequest('Choose where to charge from the list.', 'BAD_CHARGE_LOCATION');
  if (await lacksDoctor(c)) throw badRequest('Choose the doctor under where to charge.', 'CHOOSE_DOCTOR');
}

/* ---------- list, export, create ---------- */

const SORTS: Record<string, Prisma.ReceiptOrderByWithRelationInput[]> = {
  updated: [{ updatedAt: 'desc' }, { id: 'desc' }],
  newest: [{ receiptDate: 'desc' }, { id: 'desc' }],
  oldest: [{ receiptDate: 'asc' }, { id: 'asc' }],
  amount_high: [{ amount: 'desc' }, { id: 'desc' }],
  amount_low: [{ amount: 'asc' }, { id: 'asc' }],
};

receiptsRouter.get('/', async (req, res) => {
  const q = listQuerySchema.parse(req.query);
  const scope = visibleWhere(req.auth!);
  const base = await filterWhere({ ...q, status: undefined });
  const where: Prisma.ReceiptWhereInput = { AND: [scope, base, q.status ? { status: q.status } : {}] };
  const [total, sum, rows, grouped] = await Promise.all([
    prisma.receipt.count({ where }),
    // the amount of ALL receipts matching the filters (every page), for the total at the foot of the list
    prisma.receipt.aggregate({ where, _sum: { amount: true } }),
    prisma.receipt.findMany({ where, include: receiptInclude, orderBy: SORTS[q.sort], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.receipt.groupBy({ by: ['status'], where: { AND: [scope, base] }, _count: { _all: true } }),
  ]);
  const counts: Record<string, number> = {};
  for (const g of grouped) counts[g.status] = g._count._all;
  res.json({ total, totalAmount: Number(sum._sum.amount ?? 0), page: q.page, pageSize: q.pageSize, counts, items: rows.map(receiptBrief) });
});

/** People who have receipts this user can see. Used for the "person" filter on reports and lists. */
receiptsRouter.get('/encoders', async (req, res) => {
  const rows = await prisma.receipt.findMany({ where: visibleWhere(req.auth!), distinct: ['encoderId'], select: { encoder: { select: { id: true, name: true } } } });
  res.json({ people: rows.map((r) => r.encoder).sort((a, b) => a.name.localeCompare(b.name)) });
});

const EXPORT_CAP = 20000;
const receiptFormat = (req: Request) => (req.query.format === 'xlsx' ? 'xlsx' : 'csv');
const receiptFile = (format: string) => `receipts-${new Date().toISOString().slice(0, 10)}.${format}`;

/** The rows of the receipt export. The preview and the file are both made from this, so they cannot differ. */
async function receiptSheet(req: Request) {
  const q = listQuerySchema.parse({ ...req.query, page: 1, pageSize: 100 });
  const where: Prisma.ReceiptWhereInput = { AND: [visibleWhere(req.auth!), await filterWhere(q)] };
  const [found, rows] = await Promise.all([
    prisma.receipt.count({ where }),
    prisma.receipt.findMany({ where, include: receiptInclude, orderBy: { id: 'asc' }, take: EXPORT_CAP }),
  ]);
  // The questions an administrator added, one column each (a retired one only if a receipt here has an answer to it).
  const extraQs = formConfig().questions.filter((q) => q.active || rows.some((r) => parseAnswers(r.extraAnswers)[q.id]));
  const head = ['Reference', 'Status', 'Invoice date', 'Invoice no.', 'Vendor', 'Vendor TIN', 'Vendor address', 'Type', 'BIR invoice', 'Gross amount (PHP)', 'VAT type', 'Vatable amount', 'VAT amount', 'Tax withheld', 'Withholding rate %', 'Withholding amount', 'Classification', 'Reason for spending', 'Description', 'Encoded by', 'Document no.', 'Payment no.', 'Paid on', 'Amount paid (PHP)', 'VAT-exempt amount', 'Discount', 'Where to charge', 'Batch', 'Added late', 'Net amount (PHP)', 'Meal accepted', ...extraQs.map((q) => q.label)];
  const data = rows.map((r) => [r.refNo, r.status, dateOnly(r.receiptDate), r.invoiceNo ?? '', r.payee, r.vendorTin ?? '', r.vendorAddress ?? '', typeLabel(r), yn(r.birInvoice), Number(r.amount), r.vatType ? VAT_LABEL[r.vatType as keyof typeof VAT_LABEL] ?? r.vatType : '', num(r.vatableAmount), num(r.vatAmount), yn(r.withheld), num(r.whtRate), num(r.whtAmount), classificationText(r.classification, r.classificationOther), r.reasonForSpending ?? '', r.description ?? '', r.encoder.name, r.document?.docNo ?? '', r.payment?.paymentNo ?? '', r.payment ? dateOnly(r.payment.paidOn) : '', num(r.paidAmount), num(r.vatExemptAmount), num(r.discountAmount), r.chargeLocation?.name ?? '', r.batch?.code ?? '', r.batchLateNote ? `Yes: ${r.batchLateNote}` : '', toPay(r), r.mealException ? `${MEAL_EXCEPTION_LABEL[r.mealException as MealException]}: ${r.mealNote ?? ''}` : '', ...extraQs.map((q) => { const v = parseAnswers(r.extraAnswers)[q.id]; return v ? answerText(q, v) : ''; })]);
  return { head, data, found };
}

/** What the screen shows before the file is downloaded. Nothing is logged: only the download is. */
receiptsRouter.get('/export/preview', async (req, res) => {
  const format = receiptFormat(req);
  const { head, data, found } = await receiptSheet(req);
  res.json(sheetPreview({
    format, filename: receiptFile(format), head, data, found, cap: EXPORT_CAP,
    show: ['Reference', 'Status', 'Invoice date', 'Vendor', 'Gross amount (PHP)', 'Net amount (PHP)', 'Batch'],
    total: { column: 'Gross amount (PHP)', label: 'Gross total' },
  }));
});

receiptsRouter.get('/export', async (req, res) => {
  const format = receiptFormat(req);
  const { head, data } = await receiptSheet(req);
  await audit(req, { action: 'receipt.exported', entityType: 'export', summary: `exported ${data.length} receipt${data.length === 1 ? '' : 's'} as ${format.toUpperCase()}` });
  const stamp = new Date().toISOString().slice(0, 10);
  if (format === 'csv') {
    res.type('text/csv').attachment(`receipts-${stamp}.csv`).send(toCsv([head, ...data]));
    return;
  }
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Receipts');
  ws.addRow(head).font = { bold: true };
  data.forEach((d) => ws.addRow(d));
  const netCol = head.indexOf('Net amount (PHP)') + 1;
  for (const c of [10, 12, 13, 15, 16, 24, netCol]) ws.getColumn(c).numFmt = '#,##0.00';
  ws.getColumn(netCol).width = 18;
  [16, 12, 13, 16, 28, 18, 30, 10, 11, 16, 12, 14, 12, 10, 12, 14, 22, 30, 30, 20, 16, 18, 12, 16].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').attachment(`receipts-${stamp}.xlsx`).send(Buffer.from(await wb.xlsx.writeBuffer()));
});

receiptsRouter.post('/', requirePerm('receipt.create'), async (req, res) => {
  const data = makeReceiptSchema(getSettings(), false).parse(req.body);
  const { requestKey } = requestKeySchema.parse(req.body);
  await assertChargeLocation(data.chargeLocationId);
  assertClassification(data.classification);
  const { receipt: r, again } = await createOnce(req.auth!.user.id, requestKey, async (tx) =>
    tx.receipt.create({ data: { refNo: await nextReceiptRef(tx), encoderId: req.auth!.user.id, ...formColumns(data) }, include: receiptInclude }),
  );
  if (!again) await audit(req, { action: 'receipt.created', entityType: 'receipt', entityId: r.id, summary: `created the draft ${r.refNo}`, after: { payee: r.payee, amount: data.amount } });
  // `again`: this is the receipt made by an earlier copy of the request; the page then saves its current answers into it.
  res.status(again ? 200 : 201).json({ receipt: await receiptDetail(req.auth!, r), ...(again ? { again: true } : {}) });
});

const mealQuery = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD.').refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), 'Enter a valid date.'),
  classification: z.string().max(30).refine((c) => !!findChoice(c), 'Choose a classification.'),
  id: z.coerce.number().int().positive().max(2_147_483_647).optional(),
});

/** For the form, as the answers stand: whether the meal rule lets this be sent. `id` is the saved receipt being edited. */
receiptsRouter.get('/meal-check', requirePerm('receipt.create'), async (req, res) => {
  const q = mealQuery.parse(req.query);
  const auth = req.auth!;
  const r = q.id ? await loadVisible(auth, q.id) : null;
  if (r) assertOwner(auth, r);
  const answers = { receiptDate: q.date, classification: q.classification };
  // As it would be once these answers were saved: what an edit takes back is not counted for it.
  const base = r ? { ...mealOf(r), ...mealAfterEdit(mealOf(r), answers) } : { id: null, encoderId: auth.user.id, status: 'draft', firstSentOn: null, mealSlotDate: null, mealException: null, mealExempt: false };
  res.json({ meal: await mealCheck({ ...base, ...answers }) });
});

/* ---------- one receipt ---------- */

receiptsRouter.get('/:id', async (req, res) => {
  const r = await loadVisible(req.auth!, idParam(req.params.id));
  res.json({ receipt: await receiptDetail(req.auth!, r) });
});

receiptsRouter.patch('/:id', requirePerm('receipt.create'), async (req, res) => {
  const r = await loadVisible(req.auth!, idParam(req.params.id));
  assertOwner(req.auth!, r);
  if (!canEditReceipt(r.status as ReceiptStatus)) throw conflict('This receipt can no longer be edited.', 'INVALID_STATE');
  const data = makeReceiptSchema(getSettings(), false).parse(req.body);
  await assertChargeLocation(data.chargeLocationId, r.chargeLocationId);
  assertClassification(data.classification, r.classification);
  // Only the receipt as it was just read, and as a new version: it never lands on one that was submitted meanwhile, and a submit
  // that looked at the answers as they were before is refused.
  // A different date or amount undoes what was agreed for the old ones: the acceptance of an older receipt, its place in the batch it was
  // withdrawn from, and a request still waiting. A different date also ends the one-time pass on the date rule.
  const newDate = data.receiptDate !== dateOnly(r.receiptDate);
  const changed = newDate || Math.round(data.amount * 100) !== Math.round(Number(r.amount) * 100);
  const columns = formColumns(data);
  // What was answered to a question that is retired now is kept: the form no longer shows it.
  columns.extraAnswers = mergeAnswers(formConfig().questions, r.extraAnswers, columns.extraAnswers);
  const classification = columns.classification ?? null;
  const reset: Prisma.ReceiptUncheckedUpdateManyInput = {
    ...(changed ? { batchLateAt: null, batchLateNote: null, wantBatchId: null, ...(newDate ? { dateRuleExempt: false } : {}) } : {}),
    ...mealAfterEdit({ receiptDate: dateOnly(r.receiptDate), classification: r.classification }, { receiptDate: data.receiptDate, classification }),
  };
  // A request still waiting is about the receipt as it was: also gone when it stops (or starts) being a meal.
  const stale = changed || inMealList(r.classification, getSettings()) !== inMealList(classification, getSettings());
  const cancelled = await prisma.$transaction(async (tx) => {
    const done = await tx.receipt.updateMany({ where: { id: r.id, version: r.version, status: r.status }, data: { ...columns, ...reset, version: { increment: 1 } } });
    if (!done.count) throw conflict('Someone else changed this receipt. Reload and try again.', 'RECORD_CHANGED');
    return stale ? (await tx.batchRequest.updateMany({ where: { receiptId: r.id, status: 'pending' }, data: { status: 'cancelled', pendingReceiptId: null, decidedAt: new Date() } })).count : 0;
  });
  if (cancelled) await audit(req, { action: 'batch.request_cancelled', entityType: 'receipt', entityId: r.id, summary: 'request to accept it cancelled: the date, amount or meal classification changed' });
  const updated = await prisma.receipt.findUniqueOrThrow({ where: { id: r.id }, include: receiptInclude });
  await audit(req, {
    action: 'receipt.updated', entityType: 'receipt', entityId: r.id, summary: 'updated the receipt',
    before: { vendor: r.payee, amount: Number(r.amount), date: dateOnly(r.receiptDate), invoiceNo: r.invoiceNo, vendorTin: r.vendorTin, type: r.transactionType, bir: r.birInvoice, vatExempt: num(r.vatExemptAmount), discount: num(r.discountAmount), chargeLocationId: r.chargeLocationId, vatType: r.vatType, vatable: num(r.vatableAmount), vat: num(r.vatAmount), withheld: r.withheld, whtRate: num(r.whtRate), whtAmount: num(r.whtAmount) },
    after: { vendor: data.payee, amount: data.amount, date: data.receiptDate, invoiceNo: data.invoiceNo ?? null, vendorTin: data.vendorTin ?? null, type: data.transactionType, bir: data.birInvoice, vatExempt: data.vatExemptAmount ?? null, discount: data.discountAmount ?? null, chargeLocationId: data.chargeLocationId ?? null, vatType: data.vatType ?? null, vatable: data.vatableAmount ?? null, vat: data.vatAmount ?? null, withheld: data.withheld ?? null, whtRate: data.whtRate ?? null, whtAmount: data.whtAmount ?? null },
  });
  res.json({ receipt: await receiptDetail(req.auth!, updated) });
});

/** A draft that was started by mistake can be thrown away. Anything that was submitted must be withdrawn first. */
receiptsRouter.delete('/:id', requirePerm('receipt.create'), async (req, res) => {
  const r = await loadVisible(req.auth!, idParam(req.params.id));
  assertOwner(req.auth!, r);
  if (r.status !== 'draft') throw conflict('Only a draft can be deleted. If it was submitted, withdraw it first.', 'INVALID_STATE');
  // The receipt is held while its files are listed and it goes: one submitted meanwhile stays, and a photo arriving
  // meanwhile is either in the list or refused, never left on the disk with nothing pointing at it.
  const files = await prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM receipt WHERE id = ${r.id} FOR UPDATE`;
    if (row?.status !== 'draft') throw conflict('Only a draft can be deleted. If it was submitted, withdraw it first.', 'INVALID_STATE');
    const held = await tx.receiptEvidence.findMany({ where: { receiptId: r.id } });
    await tx.receipt.delete({ where: { id: r.id } });
    return held;
  });
  for (const f of files) await removeFile(f.storedName);
  await audit(req, { action: 'receipt.deleted', entityType: 'receipt', entityId: r.id, summary: `deleted the draft ${r.refNo}`, before: { payee: r.payee, amount: Number(r.amount), files: files.length } });
  res.json({ ok: true });
});

receiptsRouter.post('/:id/copy', requirePerm('receipt.create'), async (req, res) => {
  const r = await loadVisible(req.auth!, idParam(req.params.id));
  assertOwner(req.auth!, r);
  if (r.status !== 'disapproved') throw conflict('Only disapproved receipts can be copied.', 'INVALID_STATE');
  const copy = await prisma.$transaction(async (tx) =>
    tx.receipt.create({
      data: {
        refNo: await nextReceiptRef(tx), encoderId: r.encoderId, payee: r.payee, receiptDate: r.receiptDate, amount: r.amount, categoryId: r.categoryId, description: r.description,
        birInvoice: r.birInvoice, invoiceUnderCompany: r.invoiceUnderCompany, reasonForSpending: r.reasonForSpending, classification: r.classification, classificationOther: r.classificationOther,
        seenCompany: r.seenCompany, seenTin: r.seenTin, seenAddress: r.seenAddress, noBirReason: r.noBirReason, invoiceNo: r.invoiceNo,
        vendorAddress: r.vendorAddress, vendorTin: r.vendorTin, transactionType: r.transactionType, vatType: r.vatType, vatableAmount: r.vatableAmount,
        vatAmount: r.vatAmount, vatExemptAmount: r.vatExemptAmount, discountAmount: r.discountAmount, withheld: r.withheld, whtRate: r.whtRate, whtAmount: r.whtAmount,
        chargeLocationId: r.chargeLocationId, extraAnswers: r.extraAnswers,
      },
      include: receiptInclude,
    }),
  );
  const files = await prisma.receiptEvidence.findMany({ where: { receiptId: r.id, deletedAt: null }, orderBy: { id: 'asc' } });
  const warnings: string[] = [];
  const copied: string[] = [];
  try {
    for (const f of files) {
      // A file that is no longer on the disk is left out and named, so the person can add it again: the rest of the draft is still wanted.
      const storedName = await copyFile(f.storedName, `evidence/${copy.id}`).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null;
        throw err;
      });
      if (!storedName) { warnings.push(`"${f.fileName}" is no longer on the server, so it was not copied. Add it again before submitting.`); continue; }
      copied.push(storedName);
      await prisma.receiptEvidence.create({ data: { receiptId: copy.id, fileName: f.fileName, storedName, mime: f.mime, size: f.size, sha256: f.sha256, uploadedById: req.auth!.user.id } });
    }
  } catch (err) {
    // Anything else leaves no half-made draft behind.
    await prisma.receipt.delete({ where: { id: copy.id } });
    for (const f of copied) await removeFile(f).catch(() => undefined);
    throw err;
  }
  await audit(req, { action: 'receipt.created', entityType: 'receipt', entityId: copy.id, summary: `created the draft ${copy.refNo} as a copy of ${r.refNo}` });
  res.status(201).json({ receipt: await receiptDetail(req.auth!, copy), warnings });
});

/* ---------- evidence ---------- */

/**
 * Holds a receipt that can still be edited while its proof changes, until the end of the transaction: a submit at the same moment waits, or this is
 * refused because the submit was first. Returns the time of the last edit, which a change of proof leaves alone: the form tells typing that was not
 * saved from older typing by that time.
 */
async function holdEditable(tx: Tx, receiptId: number) {
  const [row] = await tx.$queryRaw<{ status: string; updatedAt: Date }[]>`SELECT status, updatedAt FROM receipt WHERE id = ${receiptId} FOR UPDATE`;
  if (!row || !canEditReceipt(row.status as ReceiptStatus)) throw conflict('Evidence is locked while this receipt is in review.', 'INVALID_STATE');
  return row.updatedAt;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: EVIDENCE_MAX_BYTES, files: EVIDENCE_MAX_FILES } });
const uploadLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false, skip: () => config.rateLimitOff, message: { error: { code: 'RATE_LIMIT', message: 'Too many uploads. Wait a minute.' } } });

receiptsRouter.post('/:id/evidence', requirePerm('receipt.create'), uploadLimiter, upload.array('files', EVIDENCE_MAX_FILES), async (req, res) => {
  const r = await loadVisible(req.auth!, idParam(req.params.id));
  assertOwner(req.auth!, r);
  if (!canEditReceipt(r.status as ReceiptStatus)) throw conflict('Evidence is locked while this receipt is in review.', 'INVALID_STATE');
  // Checked, not assumed: what arrives with a request is only treated as a list when it is one.
  let files = Array.isArray(req.files) ? req.files : [];
  if (!files.length) throw badRequest('Choose at least one file.');
  const existing = await prisma.receiptEvidence.findMany({ where: { receiptId: r.id, deletedAt: null } });
  // The page is sending again after an answer that never came: what already arrived is left as it is, not refused as a second copy.
  if (req.body?.again === '1') files = files.filter((f) => !existing.some((e) => e.sha256 === sha256Of(f.buffer)));
  if (existing.length + files.length > getSettings().evidenceMaxFiles) throw badRequest(`A receipt can have up to ${getSettings().evidenceMaxFiles} files.`, 'TOO_MANY_FILES');

  const maxMb = getSettings().evidenceMaxMb;
  const tooBig = files.find((f) => f.size > maxMb * 1_048_576);
  if (tooBig) throw badRequest(`"${tooBig.originalname}" is over ${maxMb} MB.`, 'FILE_TOO_LARGE');

  const created: Awaited<ReturnType<typeof prisma.receiptEvidence.create>>[] = [];
  const warnings: string[] = [];
  for (const f of files) {
    const kind = sniff(f.buffer);
    if (!kind) throw badRequest(`"${f.originalname}" is not a JPG, PNG, WEBP, HEIC or PDF file.`, 'BAD_FILE');
    const hash = sha256Of(f.buffer);
    if (existing.some((e) => e.sha256 === hash) || created.some((c) => c.sha256 === hash)) throw badRequest(`"${f.originalname}" is already attached to this receipt.`, 'DUPLICATE_FILE');
    const other = await prisma.receiptEvidence.findFirst({ where: { sha256: hash, deletedAt: null, receiptId: { not: r.id } }, include: { receipt: { select: { refNo: true } } } });
    if (other) warnings.push(`"${f.originalname}" was also used on ${other.receipt.refNo}.`);
    const storedName = await saveFile(`evidence/${r.id}`, kind.ext, f.buffer);
    const row = await prisma.$transaction(async (tx) => {
      await holdEditable(tx, r.id);
      return tx.receiptEvidence.create({
        data: { receiptId: r.id, fileName: cut(f.originalname, 200), storedName, mime: kind.mime, size: f.size, sha256: hash, uploadedById: req.auth!.user.id },
      });
    }).catch(async (err) => {
      await removeFile(storedName).catch(() => undefined);
      throw err;
    });
    created.push(row);
    await audit(req, { action: 'evidence.uploaded', entityType: 'receipt', entityId: r.id, summary: `uploaded evidence "${row.fileName}"` });
  }
  const fresh = await loadVisible(req.auth!, r.id);
  res.status(201).json({ receipt: await receiptDetail(req.auth!, fresh), warnings });
});

receiptsRouter.delete('/:id/evidence/:eid', requirePerm('receipt.create'), async (req, res) => {
  const r = await loadVisible(req.auth!, idParam(req.params.id));
  assertOwner(req.auth!, r);
  if (!canEditReceipt(r.status as ReceiptStatus)) throw conflict('Evidence is locked while this receipt is in review.', 'INVALID_STATE');
  const ev = await prisma.receiptEvidence.findFirst({ where: { id: idParam(req.params.eid), receiptId: r.id, deletedAt: null } });
  if (!ev) throw notFound('File not found.');
  // Soft delete. The file stays on disk so the audit trail still points at something real.
  // A new version, so a submit that counted this file among the proof is refused.
  await prisma.$transaction(async (tx) => {
    const updatedAt = await holdEditable(tx, r.id);
    await tx.receiptEvidence.update({ where: { id: ev.id }, data: { deletedAt: new Date() } });
    await tx.receipt.update({ where: { id: r.id }, data: { version: { increment: 1 }, updatedAt } });
  });
  await audit(req, { action: 'evidence.removed', entityType: 'receipt', entityId: r.id, summary: `removed evidence "${ev.fileName}"` });
  res.json({ receipt: await receiptDetail(req.auth!, await loadVisible(req.auth!, r.id)) });
});

const MODES = { view: ['evidence.view', 'inline', 'viewed'], print: ['evidence.print', 'inline', 'printed'], download: ['evidence.download', 'attachment', 'downloaded'] } as const;

receiptsRouter.get('/:id/evidence/:eid/file', async (req, res) => {
  const mode = (typeof req.query.mode === 'string' && req.query.mode in MODES ? req.query.mode : 'view') as keyof typeof MODES;
  const [perm, disposition, verb] = MODES[mode];
  if (!req.auth!.permissions.has(perm)) throw forbidden();
  const r = await loadVisible(req.auth!, idParam(req.params.id));
  const ev = await prisma.receiptEvidence.findFirst({ where: { id: idParam(req.params.eid), receiptId: r.id, deletedAt: null } });
  if (!ev) throw notFound('File not found.');
  // The audit row is written before any byte is sent.
  await audit(req, { action: `evidence.${verb}`, entityType: 'receipt', entityId: r.id, summary: `${verb} evidence "${ev.fileName}"` });
  const buf = await readFile(ev.storedName);
  res.setHeader('Content-Type', ev.mime);
  res.setHeader('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(ev.fileName)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(buf);
});

/* ---------- history ---------- */

receiptsRouter.get('/:id/history', async (req, res) => {
  const r = await loadVisible(req.auth!, idParam(req.params.id));
  const rows = await prisma.auditLog.findMany({
    where: { entityType: 'receipt', entityId: String(r.id), NOT: { action: 'evidence.viewed', actorId: r.encoderId } },
    orderBy: { id: 'desc' }, take: 200,
  });
  const after = (a: { after: string | null }) => { try { return a.after ? JSON.parse(a.after) : {}; } catch { return {}; } };
  // Every payment ever recorded on this receipt, so a reversed one (no longer linked to the receipt) can still be found with its proof.
  const paymentNos = rows.filter((a) => a.action === 'payment.marked').map((a) => after(a).paymentNo).filter((x): x is string => typeof x === 'string');
  const payments = paymentNos.length ? await prisma.payment.findMany({ where: { paymentNo: { in: paymentNos } }, select: { id: true, paymentNo: true, payeeId: true } }) : [];
  const auth = req.auth!;
  // The same rule as the proof download: the person paid, Accounting, or anyone who can see a receipt the payment still covers.
  const canOpen = (p: { id: number; payeeId: number }) => auth.permissions.has('evidence.view') && (p.payeeId === auth.user.id || auth.permissions.has('payment.mark') || p.id === r.paymentId);
  res.json({
    items: rows.map((a) => {
      const data = after(a);
      const p = a.action === 'payment.marked' ? payments.find((x) => x.paymentNo === data.paymentNo) : undefined;
      return {
        id: a.id, actor: a.actorName, action: a.action, summary: a.summary, note: data.note ?? null, createdAt: a.createdAt,
        ...(p ? { payment: { id: p.id, paymentNo: p.paymentNo, reversed: p.id !== r.paymentId, canOpenProof: canOpen(p) } } : {}),
      };
    }),
  });
});

/* ---------- workflow actions ---------- */

const SUMMARY: Record<ReceiptAction, string> = {
  submit: 'submitted for checking', withdraw: 'withdrew the receipt', check: 'marked as checked', return: 'returned the record',
  pay: 'marked as paid', reverse_payment: 'reversed the payment',
  undo: 'took back the decision', request: 'asked for more proof', approve: 'approved the record', disapprove: 'disapproved the record', reserve: 'put the record on hold', release: 'released the reservation',
};

/** Everything a receipt needs before it can be sent: proof, a complete form and figures that agree. */
async function assertSubmittable(r: Awaited<ReturnType<typeof loadVisible>>) {
  const n = await prisma.receiptEvidence.count({ where: { receiptId: r.id, deletedAt: null } });
  if (!n) throw badRequest('Add at least one photo or PDF of the receipt before submitting.', 'NO_EVIDENCE');
  // Receipts made before the form changed, or imported from the old template, have no invoice answers yet.
  if (r.birInvoice === null || (r.birInvoice && !r.transactionType)) throw badRequest('Open the receipt and fill in the invoice details before submitting.', 'FORM_INCOMPLETE');
  // Product: No. Service and rental: Yes. Saving the form checks this, but a receipt saved before the rule has not been.
  const mismatch = r.birInvoice && getSettings().askWithholding ? withholdingMismatch(r.transactionType, r.withheld, dateOnly(r.receiptDate)) : '';
  if (mismatch) throw badRequest(`Open the receipt and correct it before submitting. ${mismatch}`, 'WITHHOLDING_MISMATCH');
  // The VAT details must agree before the form can be submitted: always for the total, and for every amount when tax was withheld.
  const num = (v: { toString(): string } | null) => (v === null ? null : Number(v));
  const blockers = vatChecks({ birInvoice: r.birInvoice, amount: Number(r.amount), vatType: r.vatType, vatableAmount: num(r.vatableAmount), vatAmount: num(r.vatAmount), vatExemptAmount: num(r.vatExemptAmount), withheld: r.withheld, whtRate: num(r.whtRate), whtAmount: num(r.whtAmount), receiptDate: dateOnly(r.receiptDate) }, getSettings()).filter((c) => c.level !== 'warn');
  if (blockers.length) throw badRequest(`Fix these before submitting: ${blockers.map((c) => c.message).join(' ')}`, blockers.some((c) => c.total) ? 'TOTAL_MISMATCH' : 'VAT_MISMATCH');
  // The last page of the form: where to charge, the person's own review, and (with a BIR invoice) the VAT-exempt amount and discount.
  const missing: string[] = [];
  if (!r.chargeLocationId) missing.push('where to charge');
  // A draft whose hospital has doctors listed since it was saved still needs one. A receipt that was already sent keeps what it has.
  else if (r.status === 'draft') {
    const place = await prisma.chargeLocation.findUnique({ where: { id: r.chargeLocationId } });
    if (place && (await lacksDoctor(place))) missing.push('the doctor under where to charge');
  }
  // A question that is hidden is not asked, so it is not missing.
  if (r.birInvoice && ((r.vatExemptAmount === null && !isHidden('vatExemptAmount')) || (r.discountAmount === null && !isHidden('discountAmount')))) missing.push('the VAT-exempt amount and discount');
  // The questions an administrator added and made required.
  for (const q of unanswered(formConfig().questions, r.classification, r.extraAnswers)) missing.push(`"${q.label}"`);
  if (missing.length) throw badRequest(`Open the receipt and complete ${missing.join(', ')} before submitting.`, 'FORM_INCOMPLETE');
  if (r.vendorTin && !isCompleteTin(r.vendorTin)) throw badRequest('Enter the complete vendor TIN (000-000-000-00000) before submitting.', 'TIN_INCOMPLETE');
  // A receipt saved before this rule: with nothing left to pay it could be approved and then never be marked as paid.
  if (toPay(r) <= 0) throw badRequest(NOTHING_LEFT, 'NOTHING_TO_PAY');
}

/** What submitting writes, whatever way the receipt was sent: reviewing starts again from the beginning. */
const submitData = (now: Date) => ({ submittedAt: now, checkedById: null, checkedAt: null, checkNote: null, lastNote: null, ckCompany: null, ckTin: null, ckAddress: null });

/** One workflow step on one receipt, with every rule checked. `quiet` skips the notices: a batch sends one summary instead. */
export async function runAction(req: import('express').Request, action: ReceiptAction, receiptId: number = idParam(req.params.id), rawBody: unknown = req.body, opts: { quiet?: boolean } = {}) {
  const auth = req.auth!;
  const t = transitionFor(action)!;
  if (action === 'pay') throw badRequest('Use the payment form to mark receipts as paid.', 'USE_PAYMENT_FORM');
  const body = actionBodySchema.parse(rawBody);
  const r = await loadVisible(auth, receiptId);
  if (!auth.permissions.has(t.permission)) throw forbidden();
  const isOwner = r.encoderId === auth.user.id;
  if (t.owner && !isOwner) throw forbidden('Only the person who encoded this receipt can do that.');
  if (t.notOwner && isOwner) throw forbidden('You cannot review a receipt you encoded.', 'OWN_RECEIPT');
  if (!t.from.includes(r.status as ReceiptStatus)) throw conflict(`This receipt is ${r.status}, so it cannot be changed this way.`, 'INVALID_STATE');
  if (body.version !== r.version) throw conflict('Someone else changed this receipt. Reload and try again.', 'RECORD_CHANGED');
  const note = body.note?.trim() || null;
  // Sending a receipt back: the problems ticked from the short list, with or without a typed note.
  const issues: ReturnIssueCode[] = action === 'return' || action === 'request' ? RETURN_ISSUE_CODES.filter((c) => body.issues?.includes(c)) : [];
  if (body.issues?.length && !issues.length) throw badRequest('Problems can only be listed when sending a receipt back.', 'ISSUES_NOT_ALLOWED');
  const allowed = issuesFor(r.birInvoice).map((i) => i.code) as string[];
  if (issues.some((c) => !allowed.includes(c))) throw badRequest('That problem does not apply to a receipt without a BIR invoice.', 'ISSUE_NOT_APPLICABLE');
  // What people read in notices, emails and the history: the ticked problems, then the note.
  const reason = issues.length ? issuesText(issues, note) : note;
  const hasReason = !!note || issues.some((c) => c !== 'other');
  if (t.note === 'required' && !hasReason) throw badRequest(action === 'return' ? 'Tell the Med Ref what to fix.' : action === 'disapprove' ? 'A reason is required.' : 'A note is required.', 'NOTE_REQUIRED');
  if (issues.includes('other') && !note) throw badRequest('Say what the other problem is.', 'NOTE_REQUIRED');

  if (action === 'submit') await assertSubmittable(r);
  const now = new Date();
  // Defence in depth: whatever the status says, a decision needs a recorded check by someone else.
  if ((action === 'approve' || action === 'disapprove' || action === 'reserve') && (!r.checkedById || !r.checkedAt)) {
    throw conflict('This receipt has not been checked yet, so it cannot be decided.', 'NOT_CHECKED');
  }
  if ((action === 'approve' || action === 'disapprove' || action === 'reserve') && r.checkedById === auth.user.id) {
    throw forbidden('You checked this receipt, so someone else has to make the decision.', 'SAME_PERSON');
  }
  if (action === 'approve' || action === 'disapprove' || action === 'reserve') {
    const seen = await prisma.auditLog.count({
      where: { actorId: auth.user.id, entityType: 'receipt', entityId: String(r.id), action: 'evidence.viewed', createdAt: { gte: r.checkedAt ?? r.submittedAt ?? new Date(0) } },
    });
    if (!seen) throw badRequest('Open the evidence before deciding on this receipt.', 'EVIDENCE_NOT_VIEWED');
  }
  if (action === 'undo') {
    if (r.decidedById !== auth.user.id) throw forbidden('Only the person who made the decision can take it back.', 'NOT_DECIDER');
    if (!r.decidedAt || now.getTime() - r.decidedAt.getTime() > getSettings().undoMinutes * 60_000) {
      throw conflict(`A decision can only be taken back within ${getSettings().undoMinutes} minutes.`, 'UNDO_EXPIRED');
    }
  }
  if (action === 'check') {
    const viewed = await prisma.auditLog.count({
      where: { actorId: auth.user.id, entityType: 'receipt', entityId: String(r.id), action: 'evidence.viewed', createdAt: { gte: r.submittedAt ?? new Date(0) } },
    });
    if (!viewed) throw badRequest('Open the evidence before marking this checked.', 'EVIDENCE_NOT_VIEWED');
    // A receipt with a BIR invoice needs the Checker's own answer on the company name, TIN and address. Anything not seen needs a reason.
    if (r.birInvoice && r.invoiceUnderCompany !== false) {
      if (!body.seen) throw badRequest('Confirm whether the company name, TIN and address can be seen completely on the invoice.', 'SEEN_REQUIRED');
      if ((!body.seen.company || !body.seen.tin || !body.seen.address) && !note) throw badRequest('Say what could not be seen on the invoice.', 'NOTE_REQUIRED');
    }
  }

  const data: Prisma.ReceiptUncheckedUpdateManyInput = { status: t.to, version: { increment: 1 } };
  // A draft is private to its Med Ref, so a withdrawn receipt leaves its batch (nobody else could see it there). It remembers the batch
  // and goes back to it when sent again, as long as its date and amount stay the same. An admin's acceptance stays with it.
  if (action === 'withdraw') Object.assign(data, { submittedAt: null, lastNote: null, batchId: null, wantBatchId: r.batchId });
  if (action === 'submit') Object.assign(data, submitData(now));
  if (action === 'check') Object.assign(data, { checkedById: auth.user.id, checkedAt: now, checkNote: note, ckCompany: body.seen?.company ?? null, ckTin: body.seen?.tin ?? null, ckAddress: body.seen?.address ?? null });
  if (action === 'return' || action === 'reserve' || action === 'request') data.lastNote = note;
  // The ticked problems belong to one return: replaced on every return, cleared by every other action.
  data.returnIssues = action === 'return' || action === 'request' ? joinIssues(issues) : null;
  // Asking for more proof sends it back to be checked again from the start.
  if (action === 'request') Object.assign(data, { checkedById: null, checkedAt: null, checkNote: null, ckCompany: null, ckTin: null, ckAddress: null });
  if (action === 'release') data.lastNote = null;
  if (action === 'undo') Object.assign(data, { decidedById: null, decidedAt: null, decisionNote: null, lastNote: null });
  // The payment row stays (it is the record of what happened); only the receipt's link to it is cleared.
  // The document is made again further down: one made before net amounts were paid would still name the gross as approved.
  if (action === 'reverse_payment') Object.assign(data, { paymentId: null, paidAmount: null, paidShortReason: null, paidAt: null });
  if (action === 'approve' || action === 'disapprove') Object.assign(data, { decidedById: auth.user.id, decidedAt: now, decisionNote: note, lastNote: action === 'disapprove' ? note : null });

  let docNo: string | null = null;
  let batch: Awaited<ReturnType<typeof joinOnSubmit>> | null = null;
  const apply = () => prisma.$transaction(async (tx) => {
    // Submitting puts the receipt in its Med Ref's batch (opening one if there is none), or refuses a date the batch does not take.
    // The meal rule comes first: it holds the Med Ref's meals until this one is saved.
    if (action === 'submit') {
      Object.assign(data, await mealOnSubmit(tx, mealOf(r)));
      batch = await joinOnSubmit(tx, r);
      Object.assign(data, batch.data);
    }
    const res = await tx.receipt.updateMany({ where: { id: r.id, version: r.version, status: r.status }, data });
    if (!res.count) throw conflict('Someone else changed this receipt. Reload and try again.', 'RECORD_CHANGED');
    // Sent without needing the admin after all (the rule was changed, or the other meal was turned down): nothing is left to answer.
    // After the receipt itself, in the order an edit takes them.
    if (action === 'submit' && (await tx.batchRequest.count({ where: { receiptId: r.id, status: 'pending' } }))) {
      await tx.batchRequest.updateMany({ where: { receiptId: r.id, status: 'pending' }, data: { status: 'cancelled', pendingReceiptId: null, decidedAt: now } });
    }
    if (action === 'undo' && r.status === 'approved') await tx.reimbursementDocument.deleteMany({ where: { receiptId: r.id } });
    if (action === 'approve') {
      docNo = await nextDocNo(tx);
      await tx.reimbursementDocument.create({ data: { receiptId: r.id, docNo } });
    }
  });
  // Two first submits at once both try to open a batch: the second finds the one just opened and joins it.
  await apply().catch((e) => { if (action === 'submit' && isAlreadyOpen(e)) return apply(); throw e; });
  if (action === 'approve' || (action === 'reverse_payment' && r.document && toPay(r) !== Number(r.amount))) await enqueue('document', { receiptId: r.id });
  if (action === 'undo' && r.document?.filePath) await removeFile(r.document.filePath).catch(() => undefined);

  await audit(req, {
    action: action === 'reverse_payment' ? 'payment.reversed' : `receipt.${action}`, entityType: 'receipt', entityId: r.id, summary: SUMMARY[action],
    before: { status: r.status, ...(action === 'reverse_payment' && r.payment ? { paymentNo: r.payment.paymentNo, amount: Number(r.paidAmount) } : {}) }, after: { status: t.to, ...(reason ? { note: reason } : {}), ...(issues.length ? { issues } : {}), ...(docNo ? { docNo } : {}), ...(action === 'check' && body.seen ? { seen: body.seen } : {}) },
  });

  const joined = batch as Awaited<ReturnType<typeof joinOnSubmit>> | null;
  if (action === 'withdraw' && r.batch) await audit(req, { action: 'batch.receipt_removed', entityType: 'receipt', entityId: r.id, summary: `removed from batch ${r.batch.code} (withdrawn; it goes back when sent again)`, before: { batch: r.batch.code } });
  if (joined?.opened) await audit(req, { action: 'batch.opened', entityType: 'batch', entityId: joined.opened.id, summary: `opened batch ${joined.opened.code} by submitting ${r.refNo}`, after: { code: joined.opened.code } });
  if (joined?.joined) await audit(req, { action: 'batch.receipt_added', entityType: 'receipt', entityId: r.id, summary: `added to batch ${joined.joined.code}`, after: { batch: joined.joined.code } });

  if (opts.quiet) return null;

  /* notifications */
  const who = auth.user.name;
  const ref = `${r.refNo} (${r.payee})`;
  const others = (ids: (number | null | undefined)[]) => ids.filter((x): x is number => !!x && x !== auth.user.id);
  const mail = receiptData({ refNo: r.refNo, payee: r.payee, amount: Number(r.amount), status: t.to, receiptDate: dateOnly(r.receiptDate), category: typeLabel(r) }, { actorName: who, note: reason, docNo });
  if (action === 'withdraw') await notify({ userIds: others(await usersWithPermission('review.check')), type: 'receipt.withdrawn', receiptId: r.id, text: `${ref} was withdrawn by ${who}.` });
  if (action === 'submit') await notify({ userIds: others(await usersWithPermission('review.check')), type: 'receipt.submitted', receiptId: r.id, text: `${ref} is waiting to be checked.`, email: { template: 'submitted', data: mail } });
  if (action === 'check') await notify({ userIds: others(await usersWithPermission('review.decide')), type: 'receipt.checked', receiptId: r.id, text: `${ref} was checked and is ready for your decision.`, email: { template: 'checked', data: mail } });
  // The Med Ref's email button opens the form on the first problem that has a step to fix.
  const firstStep = issues.map(fixStepFor).find((s) => s);
  const fixLink = issues.length ? `${receiptUrl(r.id)}/edit${firstStep ? `?step=${firstStep}` : ''}` : undefined;
  if (action === 'check') await notify({ userIds: others([r.encoderId]), type: 'receipt.checked', receiptId: r.id, text: `${ref} was checked by ${who} and is now with the Approver.` });
  if (action === 'return') await notify({ userIds: [r.encoderId], type: 'receipt.returned', receiptId: r.id, text: `${ref} was returned. ${reason}`, email: { template: 'returned', data: mail, link: fixLink } });
  if (action === 'request') await notify({ userIds: [r.encoderId], type: 'receipt.returned', receiptId: r.id, text: `${ref}: ${who} needs more proof. ${reason}`, email: { template: 'returned', data: mail, link: fixLink } });
  if (action === 'request' && r.checkedById && r.checkedById !== auth.user.id) await notify({ userIds: [r.checkedById], type: 'receipt.requested', receiptId: r.id, text: `${who} asked the Med Ref for more proof on ${ref}. It will come back to you to check.` });
  if (action === 'approve') await notify({ userIds: [r.encoderId, ...others([r.checkedById])], type: 'receipt.approved', receiptId: r.id, text: `${ref} was approved. Document ${docNo} is ready.`, email: { template: 'approved', data: mail } });
  // Accounting cannot pay while the batch is open: they hear when the Med Ref closes it.
  if (action === 'approve' && !waitsForClose(r.batchId ? await prisma.batch.findUnique({ where: { id: r.batchId }, select: { closedAt: true } }) : null)) await notify({ userIds: others(await usersWithPermission('payment.mark')).filter((id) => id !== r.encoderId), type: 'receipt.ready_to_pay', receiptId: r.id, text: `${ref} was approved and is ready to pay.`, email: { template: 'ready_to_pay', data: { ...mail, amount: dueText(r) } } });
  if (action === 'reverse_payment') await notify({ userIds: [r.encoderId], type: 'payment.reversed', receiptId: r.id, text: `The payment for ${ref} was reversed. ${note}`, email: { template: 'payment_reversed', data: { ...mail, paymentNo: r.payment?.paymentNo ?? '' } } });
  if (action === 'disapprove') await notify({ userIds: [r.encoderId, ...others([r.checkedById])], type: 'receipt.disapproved', receiptId: r.id, text: `${ref} was disapproved. ${note}`, email: { template: 'disapproved', data: mail } });
  if (action === 'reserve') await notify({ userIds: [r.encoderId, ...others([r.checkedById])], type: 'receipt.reserved', receiptId: r.id, text: `${ref} is on hold. ${note}`, email: { template: 'reserved', data: mail } });
  if (action === 'undo') await notify({ userIds: [r.encoderId, ...others([r.checkedById])], type: 'receipt.reversed', receiptId: r.id, text: `The decision on ${ref} was reversed. ${note}`, email: { template: 'reversed', data: mail } });
  if (action === 'release') await notify({ userIds: [r.encoderId], type: 'receipt.released', receiptId: r.id, text: `The hold on ${ref} was released.`, email: { template: 'released', data: mail, respectPref: 'reservationReleased' } });

  // Reload without the visibility filter: the action may have moved the receipt out of this person's view (an approver sending one back), and they should still get a proper reply.
  const fresh = await prisma.receipt.findUniqueOrThrow({ where: { id: r.id }, include: receiptInclude });
  return receiptDetail(auth, fresh);
}

/* ---------- asking for a receipt to be accepted (older than the batch, or against the meal rule) ---------- */

/** The Med Ref asks an admin to accept a receipt that cannot be sent as it is. It stays a draft (or returned) while it waits. */
receiptsRouter.post('/:id/late-request', requirePerm('receipt.create'), async (req, res) => {
  const auth = req.auth!;
  const r = await loadVisible(auth, idParam(req.params.id));
  assertOwner(auth, r);
  if (!canEditReceipt(r.status as ReceiptStatus)) throw conflict('This receipt has already been sent.', 'INVALID_STATE');
  const { reason } = lateRequestSchema.parse(req.body);
  // The admin is only asked about a receipt that could be sent as it is.
  await assertSubmittable(r);
  const place = await placeOf(r);
  const meal = await mealCheck(mealOf(r));
  // A date after today is a mistake to correct, not something to accept.
  if (meal.problems.includes('future')) throw badRequest(meal.message!, 'MEAL_RULE');
  const kinds: RequestKind[] = [
    ...(place.blocked ? ['date' as const] : []),
    ...(meal.problems.includes('late') ? ['meal_late' as const] : []),
    ...(meal.problems.includes('second') ? ['meal_second' as const] : []),
  ];
  if (!kinds.length) throw conflict('This receipt does not need a request. Submit it as usual.', 'NOT_NEEDED');
  if (!place.batch) throw conflict('Open a batch first, then ask for this receipt to be accepted into it.', 'NO_OPEN_BATCH');
  const batch = place.batch;
  const row = await prisma.$transaction(async (tx) => {
    // Not asked of a batch that is being closed at this very moment. A returned receipt stays in its batch, and a withdrawn one goes back
    // to it, closed or not.
    if (!place.stays && !place.returning && !(await tx.batch.updateMany({ where: { id: batch.id, closedAt: null }, data: { updatedAt: new Date() } })).count) {
      throw conflict(`Batch ${batch.code} was just closed. Open a new batch, then ask again.`, 'BATCH_CHANGED');
    }
    return tx.batchRequest.create({ data: { receiptId: r.id, batchId: batch.id, requesterId: auth.user.id, reason, kinds: kinds.join(','), receiptDate: r.receiptDate, amount: r.amount, pendingReceiptId: r.id } });
  }).catch((e) => {
    if (isAlreadyOpen(e)) throw conflict('A request for this receipt is already waiting for an admin.', 'ALREADY_ASKED');
    throw e;
  });
  await audit(req, { action: 'batch.request_made', entityType: 'receipt', entityId: r.id, summary: `asked for it to be accepted into batch ${place.batch.code}`, after: { note: reason, date: isoDate(r.receiptDate), why: kinds.map((k) => REQUEST_KIND_LABEL[k]).join(', '), requestId: row.id } });
  const admins = (await usersWithPermission('batch.override')).filter((id) => id !== auth.user.id);
  await notify({ userIds: admins, type: 'batch.request', receiptId: r.id, text: `${auth.user.name} asks to include ${r.refNo} (${r.payee}), dated ${fmtDay(isoDate(r.receiptDate))}, in batch ${place.batch.code} (${kinds.map((k) => REQUEST_KIND_LABEL[k].toLowerCase()).join(', ')}): ${reason}` });
  res.status(201).json({ receipt: await receiptDetail(auth, await loadVisible(auth, r.id)) });
});

receiptsRouter.delete('/:id/late-request', requirePerm('receipt.create'), async (req, res) => {
  const auth = req.auth!;
  const r = await loadVisible(auth, idParam(req.params.id));
  assertOwner(auth, r);
  const done = await prisma.batchRequest.updateMany({ where: { receiptId: r.id, status: 'pending' }, data: { status: 'cancelled', pendingReceiptId: null, decidedAt: new Date() } });
  if (!done.count) throw conflict('There is no request waiting for this receipt.', 'NO_REQUEST');
  await audit(req, { action: 'batch.request_cancelled', entityType: 'receipt', entityId: r.id, summary: 'cancelled the request to accept it' });
  res.json({ receipt: await receiptDetail(auth, await loadVisible(auth, r.id)) });
});

/** The waiting request of a receipt, for an admin about to answer it. Nobody answers their own. */
async function pendingRequest(auth: import('../types.js').AuthContext, receiptId: number, body: unknown) {
  const q = await prisma.batchRequest.findFirst({ where: { receiptId, status: 'pending' }, include: { batch: true } });
  if (!q) throw conflict('There is no request waiting for this receipt. It may have been answered or cancelled.', 'NO_REQUEST');
  if (q.requesterId === auth.user.id) throw forbidden('You made this request, so another admin has to answer it.', 'OWN_REQUEST');
  // The page names the request it showed: an answer never lands on a later one that was not read.
  const { requestId } = lateAnswerSchema.parse(body ?? {});
  if (requestId && requestId !== q.id) throw conflict('The request changed since you opened it. Read it again, then answer.', 'REQUEST_CHANGED');
  return q;
}

/** Accepting sends the receipt into the batch, marked with what was accepted and the Med Ref's reason, and on to the Checker. */
receiptsRouter.post('/:id/late-request/accept', requirePerm('batch.override'), async (req, res) => {
  const auth = req.auth!;
  const r = await loadVisible(auth, idParam(req.params.id));
  const q = await pendingRequest(auth, r.id, req.body);
  if (!canEditReceipt(r.status as ReceiptStatus) || isoDate(q.receiptDate) !== dateOnly(r.receiptDate) || Number(q.amount) !== Number(r.amount)) {
    throw conflict('This receipt changed since the request was made. The Med Ref has to ask again.', 'RECORD_CHANGED');
  }
  await assertSubmittable(r);
  const now = new Date();
  // Older than the batch: asked about that, or it has come to be so since.
  const older = parseRequestKinds(q.kinds).includes('date') || (await placeOf(r)).blocked;
  // For the meal rule it counts as sent on the day it was asked about, however long the answer took.
  const askedOn = dayIn(q.createdAt, getSettings().emailTimeZone);
  const saved = mealOf(r);
  const mealNow = { ...saved, firstSentOn: sentDay(saved.receiptDate, saved.firstSentOn, askedOn) };
  await prisma.$transaction(async (tx) => {
    await holdMeals(tx, r.encoderId);
    const claimed = await tx.batchRequest.updateMany({ where: { id: q.id, status: 'pending' }, data: { status: 'accepted', pendingReceiptId: null, decidedById: auth.user.id, decidedAt: now } });
    if (!claimed.count) throw conflict('This request was just answered or cancelled.', 'NO_REQUEST');
    const meal = await mealCheck(mealNow, tx);
    if (meal.problems.includes('future')) throw conflict(meal.message!, 'MEAL_RULE');
    const exception: MealException | null = meal.problems.includes('second') ? 'extra' : meal.problems.includes('late') ? 'late' : null;
    // A returned receipt stays in the batch it is in, and a withdrawn one goes back to its own; any other draft goes into the batch
    // that was asked about, if that is still open.
    if (!r.batchId && r.wantBatchId !== q.batchId) {
      const held = await tx.batch.updateMany({ where: { id: q.batchId, closedAt: null }, data: { updatedAt: now } });
      if (!held.count) throw conflict(`Batch ${q.batch.code} has been closed. The Med Ref has to ask again.`, 'BATCH_CHANGED');
      if ((await tx.receipt.count({ where: { batchId: q.batchId } })) >= BATCH_MAX) throw conflict(`Batch ${q.batch.code} is full (${BATCH_MAX} receipts). The Med Ref has to close it, then ask again.`, 'BATCH_FULL');
    }
    const done = await tx.receipt.updateMany({
      where: { id: r.id, version: r.version, status: r.status },
      data: {
        ...submitData(now), status: 'submitted', version: { increment: 1 }, returnIssues: null, batchId: r.batchId ?? q.batchId, wantBatchId: null,
        ...(older ? { batchLateAt: now, batchLateNote: q.reason } : {}),
        ...sentMarks(mealNow, askedOn),
        ...(exception ? { mealException: exception, mealNote: q.reason } : {}),
      },
    });
    if (!done.count) throw conflict('This receipt changed meanwhile. Reload and try again.', 'RECORD_CHANGED');
  });
  const code = r.batch?.code ?? q.batch.code;
  await audit(req, { action: 'batch.request_accepted', entityType: 'receipt', entityId: r.id, summary: `accepted it into batch ${code}; submitted for checking`, before: { status: r.status }, after: { status: 'submitted', batch: code, note: q.reason } });
  await notify({ userIds: [r.encoderId], type: 'batch.request_accepted', receiptId: r.id, text: `${auth.user.name} accepted ${r.refNo} into batch ${code}. It is now with the Checker.` });
  const mail = receiptData({ refNo: r.refNo, payee: r.payee, amount: Number(r.amount), status: 'submitted', receiptDate: dateOnly(r.receiptDate), category: typeLabel(r) }, { actorName: r.encoder.name, note: null, docNo: null });
  await notify({ userIds: (await usersWithPermission('review.check')).filter((id) => id !== r.encoderId && id !== auth.user.id), type: 'receipt.submitted', receiptId: r.id, text: `${r.refNo} (${r.payee}) is waiting to be checked.`, email: { template: 'submitted', data: mail } });
  const fresh = await prisma.receipt.findUniqueOrThrow({ where: { id: r.id }, include: receiptInclude });
  res.json({ receipt: await receiptDetail(auth, fresh) });
});

receiptsRouter.post('/:id/late-request/reject', requirePerm('batch.override'), async (req, res) => {
  const auth = req.auth!;
  const r = await loadVisible(auth, idParam(req.params.id));
  const q = await pendingRequest(auth, r.id, req.body);
  const { note } = lateRejectSchema.parse(req.body);
  const done = await prisma.batchRequest.updateMany({ where: { id: q.id, status: 'pending' }, data: { status: 'rejected', pendingReceiptId: null, decidedById: auth.user.id, decidedAt: new Date(), decisionNote: note } });
  if (!done.count) throw conflict('This request was just answered or cancelled.', 'NO_REQUEST');
  await audit(req, { action: 'batch.request_rejected', entityType: 'receipt', entityId: r.id, summary: 'did not accept it into the batch', after: { note } });
  await notify({ userIds: [r.encoderId], type: 'batch.request_rejected', receiptId: r.id, text: `${auth.user.name} did not accept ${r.refNo} into batch ${q.batch.code}: ${note}` });
  res.json({ ok: true });
});

/* ---------- bulk: check or approve several at once ---------- */

/** Each receipt goes through exactly the same rules as one done by hand, so a bulk action can never skip the evidence or the "checked first" rule. */
receiptsRouter.post('/bulk', async (req, res) => {
  const b = bulkSchema.parse(req.body);
  const results: { id: number; refNo: string | null; ok: boolean; message: string }[] = [];
  for (const id of [...new Set(b.ids)]) {
    const rec = await prisma.receipt.findFirst({ where: { AND: [{ id }, visibleWhere(req.auth!)] }, select: { id: true, refNo: true, version: true } });
    if (!rec) { results.push({ id, refNo: null, ok: false, message: 'Not found.' }); continue; }
    try {
      await runAction(req, b.action, id, { note: b.note, version: rec.version });
      results.push({ id, refNo: rec.refNo, ok: true, message: 'Done.' });
    } catch (e) {
      results.push({ id, refNo: rec.refNo, ok: false, message: e instanceof HttpError ? e.message : 'Something went wrong.' });
    }
  }
  await audit(req, { action: 'receipt.bulk', entityType: 'receipt', summary: `ran "${b.action}" on ${results.length} receipts (${results.filter((x) => x.ok).length} done)` });
  res.json({ results, done: results.filter((x) => x.ok).length, skipped: results.filter((x) => !x.ok).length });
});

/* ---------- comments ---------- */

receiptsRouter.get('/:id/comments', async (req, res) => {
  const r = await loadVisible(req.auth!, idParam(req.params.id));
  const rows = await prisma.comment.findMany({ where: { receiptId: r.id }, include: { author: { select: { id: true, name: true } } }, orderBy: { id: 'asc' }, take: 300 });
  res.json({ comments: rows.map((c) => ({ id: c.id, body: c.body, createdAt: c.createdAt, author: c.author, mine: c.authorId === req.auth!.user.id })) });
});

const commentLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, skip: () => config.rateLimitOff, message: { error: { code: 'RATE_LIMIT', message: 'You are commenting very fast. Wait a moment.' } } });

receiptsRouter.post('/:id/comments', commentLimiter, async (req, res) => {
  const r = await loadVisible(req.auth!, idParam(req.params.id));
  const { body } = commentSchema.parse(req.body);
  const me = req.auth!.user;
  const c = await prisma.comment.create({ data: { receiptId: r.id, authorId: me.id, body } });
  await audit(req, { action: 'receipt.commented', entityType: 'receipt', entityId: r.id, summary: 'added a comment', after: { note: body } });
  // Everyone who has touched this receipt hears about it, except the person who wrote it.
  const earlier = await prisma.comment.findMany({ where: { receiptId: r.id }, select: { authorId: true }, distinct: ['authorId'] });
  const people = [r.encoderId, r.checkedById, r.decidedById, ...earlier.map((x) => x.authorId)].filter((x): x is number => !!x && x !== me.id);
  await notify({ userIds: people, type: 'receipt.commented', receiptId: r.id, text: `${me.name} commented on ${r.refNo}: ${cut(body, 120)}` });
  res.status(201).json({ comment: { id: c.id, body: c.body, createdAt: c.createdAt, author: { id: me.id, name: me.name }, mine: true } });
});

for (const t of TRANSITIONS) {
  if (t.action === 'pay') continue; // paying needs the proof and amounts: POST /api/payments
  receiptsRouter.post(`/:id/${t.action}`, async (req, res) => {
    res.json({ receipt: await runAction(req, t.action) });
  });
}
