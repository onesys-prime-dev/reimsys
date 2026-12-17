import { Router, type Request } from 'express';
import { neutraliseFormula } from '../lib/reports.js';
import type { Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import { requireAuth, requirePerm } from '../middleware/auth.js';
import { badRequest } from '../lib/errors.js';
import { dayParam, intParam, pageParam } from '../lib/query.js';
import { sheetPreview } from '../lib/exportPreview.js';

export const auditRouter = Router();
auditRouter.use(requireAuth, requirePerm('audit.view'));

const parse = (s: string | null) => {
  if (!s) return null;
  try { return JSON.parse(s); } catch { return s; }
};
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
/** A date filter that is given but is no real day is refused: leaving it out quietly would show (or export) far more than was asked for. */
const filterDay = (v: unknown, label: string) => {
  if (!str(v)) return undefined;
  const day = dayParam(str(v));
  if (!day) throw badRequest(`${label} is not a valid date.`, 'VALIDATION');
  return day;
};

auditRouter.get('/', async (req, res) => {
  const q = str(req.query.q);
  const where: Prisma.AuditLogWhereInput = {};
  if (q) where.OR = [{ actorName: { contains: q } }, { action: { contains: q } }, { summary: { contains: q } }, { entityId: { contains: q } }];
  if (str(req.query.action)) where.action = { startsWith: str(req.query.action)! };
  if (str(req.query.entityType)) where.entityType = str(req.query.entityType);
  if (str(req.query.actorId)) where.actorId = intParam(req.query.actorId) ?? -1; // text that is no id matches nobody
  const from = filterDay(req.query.from, 'The start date'), to = filterDay(req.query.to, 'The end date');
  if (from || to) {
    where.createdAt = {};
    if (from) where.createdAt.gte = new Date(from + 'T00:00:00');
    if (to) where.createdAt.lte = new Date(to + 'T23:59:59.999');
  }
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 25));
  const page = pageParam(req.query.page);
  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({ where, orderBy: { id: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  res.json({
    total, page, pageSize,
    items: rows.map((r) => ({
      id: r.id, actorId: r.actorId, actorName: r.actorName, action: r.action, entityType: r.entityType, entityId: r.entityId,
      summary: r.summary, before: parse(r.before), after: parse(r.after), ip: r.ip, createdAt: r.createdAt,
    })),
  });
});

const EXPORT_CAP = 50000;
const AUDIT_HEAD = ['Time', 'Person', 'Action', 'Summary', 'Record', 'IP'];

/** The rows of the audit export. The preview and the file are both made from this. */
async function auditSheet(req: Request) {
  const q = str(req.query.q);
  const where: Prisma.AuditLogWhereInput = {};
  if (q) where.OR = [{ actorName: { contains: q } }, { action: { contains: q } }, { summary: { contains: q } }, { entityId: { contains: q } }];
  if (str(req.query.action)) where.action = { startsWith: str(req.query.action)! };
  const from = filterDay(req.query.from, 'The start date'), to = filterDay(req.query.to, 'The end date');
  if (from || to) {
    where.createdAt = {};
    if (from) where.createdAt.gte = new Date(from + 'T00:00:00');
    if (to) where.createdAt.lte = new Date(to + 'T23:59:59.999');
  }
  const [found, rows] = await Promise.all([prisma.auditLog.count({ where }), prisma.auditLog.findMany({ where, orderBy: { id: 'desc' }, take: EXPORT_CAP })]);
  const data: string[][] = rows.map((r) => [r.createdAt.toISOString(), r.actorName ?? '', r.action, r.summary ?? '', `${r.entityType}${r.entityId ? ' #' + r.entityId : ''}`, r.ip ?? '']);
  return { data, found };
}
const auditFile = () => `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;

/** What the screen shows before the file is downloaded. Nothing is logged: only the download is. */
auditRouter.get('/export/preview', async (req, res) => {
  const { data, found } = await auditSheet(req);
  res.json(sheetPreview({ format: 'csv', filename: auditFile(), head: AUDIT_HEAD, data, found, cap: EXPORT_CAP, show: AUDIT_HEAD.slice(0, 5) }));
});

auditRouter.get('/export', async (req, res) => {
  const { data } = await auditSheet(req);
  const esc = (v: unknown) => { const s = String(neutraliseFormula(v as string)); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = '﻿' + [AUDIT_HEAD.join(','), ...data.map((r) => r.map(esc).join(','))].join('\r\n');
  res.type('text/csv').attachment(`audit-log-${new Date().toISOString().slice(0, 10)}.csv`).send(csv);
});
