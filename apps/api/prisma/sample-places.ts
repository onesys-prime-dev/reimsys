import './migrateLogin.js';
import { chargeLocationSchema, chargeName } from '@reimsys/shared';
import { prisma } from '../src/db.js';

/**
 * Made-up "Where to charge" places for trying out Location, Hospital, Doctor on a test server. The staging deploy runs this; production never does.
 * By hand: pnpm --filter @reimsys/api sample:places
 *
 * They are added once. After that, whatever an administrator renames or switches off stays that way. Every location starts with "Sample",
 * so each can be switched off with one click, together with everything under it.
 */
const DONE = 'chargelocation.samples_added';

// [location, hospital or company, doctors]. A hospital with no doctors can be chosen on its own.
const PLACES: [string, string, string[]][] = [
  ['Sample Quezon City', 'Example Medical Center', ['Dr. Alex Sample', 'Dr. Bea Sample', 'Dr. Carlo Sample']],
  ['Sample Quezon City', 'Example General Hospital', ['Dr. Dana Sample']],
  ['Sample Quezon City', 'Example Pharma Corp.', []],
  ['Sample Cebu', 'Example Doctors Hospital', ['Dr. Eli Sample', 'Dr. Faye Sample']],
  ['Sample Cebu', 'Example Community Clinic', []],
  ['Sample Davao', 'Example Regional Hospital', ['Dr. Gio Sample', 'Dr. Hana Sample']],
];

async function main() {
  if (await prisma.auditLog.count({ where: { action: DONE } })) {
    console.log('Sample places were added before. Nothing changed.');
    return;
  }
  const rows = PLACES.flatMap(([location, hospital, doctors]) => (doctors.length ? doctors : ['']).map((doctor) => {
    const p = chargeLocationSchema.parse({ location, hospital, doctor });
    return { location: p.location ?? '', hospital: p.hospital, doctor: p.doctor ?? '' };
  }));
  const last = (await prisma.chargeLocation.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? 0;
  const added = await prisma.$transaction(async (tx) => {
    const { count } = await tx.chargeLocation.createMany({ data: rows.map((p, i) => ({ ...p, name: chargeName(p), sortOrder: last + i + 1 })), skipDuplicates: true });
    await tx.auditLog.create({ data: { actorName: 'System', action: DONE, entityType: 'charge_location', summary: `added ${count} sample places to where to charge` } });
    return count;
  });
  console.log(`Added ${added} sample places to where to charge.`);
}

main().finally(() => prisma.$disconnect());
