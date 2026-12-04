import { Router } from 'express';
import { chargeGroupSchema, chargeLocationSchema, chargeName } from '@reimsys/shared';
import { prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { conflict, notFound } from '../lib/errors.js';
import { requireAuth, requirePerm } from '../middleware/auth.js';

export const chargeLocationsRouter = Router();
chargeLocationsRouter.use(requireAuth);

const idParam = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > 2_147_483_647) throw notFound();
  return n;
};
const out = (c: { id: number; name: string; location: string; hospital: string; doctor: string; isActive: boolean }, receiptCount?: number) =>
  ({ id: c.id, name: c.name, location: c.location, hospital: c.hospital, doctor: c.doctor, isActive: c.isActive, ...(receiptCount === undefined ? {} : { receiptCount }) });
const duplicate = () => conflict('That is already in the list.', 'DUPLICATE');

/** Everyone signed in sees the active choices (the form's lists). Administrators can ask for all of them, switched off ones included. */
chargeLocationsRouter.get('/', async (req, res) => {
  const all = req.query.all === 'true' && req.auth!.permissions.has('settings.manage');
  const rows = await prisma.chargeLocation.findMany({ where: all ? {} : { isActive: true }, orderBy: [{ location: 'asc' }, { hospital: 'asc' }, { doctor: 'asc' }], include: { _count: { select: { receipts: true } } } });
  res.json({ locations: rows.map((c) => out(c, c._count.receipts)) });
});

chargeLocationsRouter.post('/', requirePerm('settings.manage'), async (req, res) => {
  const data = chargeLocationSchema.parse(req.body);
  const parts = { location: data.location ?? '', hospital: data.hospital, doctor: data.doctor ?? '' };
  const name = chargeName(parts);
  if (await prisma.chargeLocation.findUnique({ where: { name } })) throw duplicate();
  const last = await prisma.chargeLocation.aggregate({ _max: { sortOrder: true } });
  const c = await prisma.chargeLocation.create({ data: { ...parts, name, isActive: data.isActive ?? true, sortOrder: (last._max.sortOrder ?? 0) + 1 } });
  await audit(req, { action: 'chargelocation.created', entityType: 'charge_location', entityId: c.id, summary: `added "${c.name}" to where to charge` });
  res.status(201).json({ location: out(c, 0) });
});

/** Renames or moves a location or a hospital together with everything under it, or switches it all on or off. All of it changes, or none. */
chargeLocationsRouter.patch('/group', requirePerm('settings.manage'), async (req, res) => {
  const data = chargeGroupSchema.parse(req.body);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const rows = await prisma.chargeLocation.findMany();
  const group = rows.filter((c) => same(c.location, data.location) && (data.hospital === undefined || same(c.hospital, data.hospital)));
  if (!group.length) throw notFound('That place was not found.');
  const inGroup = new Set(group.map((c) => c.id));
  const taken = new Set(rows.filter((c) => !inGroup.has(c.id)).map((c) => c.name.toLowerCase()));
  const changes = group.map((c) => {
    const parts = { location: data.toLocation ?? c.location, hospital: data.toHospital ?? c.hospital, doctor: c.doctor };
    const renamed = parts.location !== c.location || parts.hospital !== c.hospital;
    const name = renamed ? chargeName(parts) : c.name;
    if (renamed && taken.has(name.toLowerCase())) throw conflict(`"${name}" is already in the list, so nothing was changed.`, 'DUPLICATE');
    return { id: c.id, data: { location: parts.location, hospital: parts.hospital, name, isActive: data.isActive } };
  });
  await prisma.$transaction(changes.map((c) => prisma.chargeLocation.update({ where: { id: c.id }, data: c.data })));
  const what = chargeName({ location: data.location, hospital: data.hospital ?? '', doctor: '' }) || 'the places with no location';
  const to = chargeName({ location: data.toLocation ?? data.location, hospital: data.toHospital ?? data.hospital ?? '', doctor: '' }) || 'no location';
  const did = data.isActive === undefined ? `changed "${what}" to "${to}"` : `switched ${data.isActive ? 'on' : 'off'} "${what}"`;
  await audit(req, { action: 'chargelocation.updated', entityType: 'charge_location', entityId: group[0]!.id, summary: `${did} in where to charge (${group.length} entr${group.length === 1 ? 'y' : 'ies'})`, before: { name: what }, after: { name: to, isActive: data.isActive } });
  res.json({ changed: group.length });
});

chargeLocationsRouter.patch('/:id', requirePerm('settings.manage'), async (req, res) => {
  const id = idParam(req.params.id);
  const data = chargeLocationSchema.partial().parse(req.body);
  const before = await prisma.chargeLocation.findUnique({ where: { id } });
  if (!before) throw notFound('That place was not found.');
  const parts = { location: data.location ?? before.location, hospital: data.hospital ?? before.hospital, doctor: data.doctor ?? before.doctor };
  const renamed = parts.location !== before.location || parts.hospital !== before.hospital || parts.doctor !== before.doctor;
  const name = renamed ? chargeName(parts) : before.name;
  if (renamed) {
    const other = await prisma.chargeLocation.findUnique({ where: { name } });
    if (other && other.id !== id) throw duplicate();
  }
  const c = await prisma.chargeLocation.update({ where: { id }, data: { ...parts, name, isActive: data.isActive } });
  await audit(req, { action: 'chargelocation.updated', entityType: 'charge_location', entityId: id, summary: `changed "${before.name}" in where to charge`, before: { name: before.name, isActive: before.isActive }, after: { name: c.name, isActive: c.isActive } });
  res.json({ location: out(c) });
});
