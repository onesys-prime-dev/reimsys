// "Where to charge": Location, Hospital or company, Doctor on the receipt form and in App settings, with a long list.
// Needs the API (4000) and web app (5173). Usage: node e2e/charge-picker-ui.mjs [screenshot-dir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { call, loginAll } from './payment-helpers.mjs';
import { pastCode } from './form-helpers.mjs';

const OUT = process.argv[2] ?? path.join(os.tmpdir(), 'reimsys-charge-shots');
fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
const ok = (n, c, x = '') => { console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : x); if (!c) failed++; };
const WEB = process.env.WEB ?? 'http://localhost:5173';
const stamp = String(Date.now()).slice(-6);

const U = await loginAll();
const made = [];
const add = async (body) => { const r = await call(U.admin, 'POST', '/charge-locations', body); if (r.s !== 201) throw new Error(JSON.stringify(r.d)); made.push(r.d.location.id); return r.d.location; };
// A long list: two locations, one hospital with 130 doctors, one without any, and a company with no location.
const north = `Northtown ${stamp}`, south = `Southtown ${stamp}`;
for (let i = 1; i <= 130; i++) await add({ location: north, hospital: `Big Hospital ${stamp}`, doctor: `Dr. Number ${String(i).padStart(3, '0')}` });
await add({ location: north, hospital: `Big Hospital ${stamp}`, doctor: 'Dr. Maria Zamora' });
await add({ location: south, hospital: `Small Clinic ${stamp}` });
await add({ hospital: `Some Company ${stamp}` });

const b = await chromium.launch({ channel: 'chrome' });
const errors = [];
async function signIn(email, size = { width: 1280, height: 860 }) {
  const p = await (await b.newContext({ viewport: size, baseURL: WEB })).newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto('/'); await p.fill('input[type=email]', email); await p.fill('input[type=password]', 'Reimsys#2026'); await p.click('button[type=submit]');
  await p.waitForSelector('.shell');
  return p;
}
async function toReason(p) {
  await p.goto('/receipts/new');
  await pastCode(p);
  await p.getByRole('radio', { name: /^No/ }).first().click();
  await p.click('button:has-text("Next")');
  await p.getByLabel('Vendor complete name').fill('Picker test ' + stamp);
  await p.getByLabel('Vendor complete address').fill('Test Street, Test City');
  await p.getByLabel(/Amount paid to vendor/).fill('12');
  await p.click('button:has-text("Next")');
  await p.getByLabel('Specific reason for spending').fill('Picker test');
  await p.getByRole('radio', { name: /^Fuel/ }).first().click();
}
const box = (p, name) => p.getByRole('combobox', { name, exact: true });
const list = (p, name) => p.getByRole('listbox', { name, exact: true });
const option = (p, name, text) => list(p, name).getByRole('option', { name: text });
const next = (p) => p.click('.card button:has-text("Next")');

try {
  const p = await signIn('ana.reyes@example.com');
  await toReason(p);
  console.log('On the form');
  ok('there are Location and Hospital or company, and no Doctor yet', await box(p, 'Location').isVisible() && await box(p, 'Hospital or company').isVisible() && (await box(p, 'Doctor').count()) === 0);
  await next(p);
  ok('Next without a choice is stopped', (await p.locator('.err', { hasText: /where to charge/i }).count()) === 1);

  await box(p, 'Location').click(); await box(p, 'Location').fill('north');
  await option(p, 'Location', north).click();
  await box(p, 'Hospital or company').click();
  const offered = await list(p, 'Hospital or company').getByRole('option').allInnerTexts();
  ok('the location narrows the hospitals', offered.length === 1 && offered[0].includes('Big Hospital'), JSON.stringify(offered));
  await option(p, 'Hospital or company', `Big Hospital ${stamp}`).click();
  ok('a hospital with doctors shows the Doctor box', await box(p, 'Doctor').isVisible());
  await next(p);
  ok('Next without the doctor asks for the doctor', (await p.locator('.err', { hasText: 'Choose the doctor.' }).count()) === 1);

  await box(p, 'Doctor').click();
  ok('a long list shows the first hundred and says how many more', (await list(p, 'Doctor').getByRole('option').count()) === 100 && /31 more/.test(await list(p, 'Doctor').innerText()));
  await p.screenshot({ path: path.join(OUT, 'charge-1-long-list.png') });
  await box(p, 'Doctor').fill('zamora maria');
  ok('typing finds one among them, words in any order', (await list(p, 'Doctor').getByRole('option').count()) === 1);
  await box(p, 'Doctor').press('Enter');
  ok('Enter picks it and stays on the page', (await box(p, 'Doctor').inputValue()) === 'Dr. Maria Zamora' && await box(p, 'Doctor').isVisible() && (await p.locator('.err').count()) === 0);
  await box(p, 'Doctor').click(); await box(p, 'Doctor').fill('nobody like this');
  ok('a name that is not listed cannot be entered', /Ask an administrator/.test(await list(p, 'Doctor').innerText()));
  await box(p, 'Doctor').press('Escape');
  ok('Escape closes the list and keeps the choice', (await list(p, 'Doctor').count()) === 0 && (await box(p, 'Doctor').inputValue()) === 'Dr. Maria Zamora');
  await p.screenshot({ path: path.join(OUT, 'charge-2-chosen.png') });

  await p.getByRole('button', { name: 'Clear location' }).click();
  ok('clearing the location empties the rest', (await box(p, 'Hospital or company').inputValue()) === '' && (await box(p, 'Doctor').count()) === 0);
  await box(p, 'Hospital or company').click(); await box(p, 'Hospital or company').fill(`small clinic ${stamp}`);
  await option(p, 'Hospital or company', `Small Clinic ${stamp}`).click();
  ok('a hospital can be searched first: its location fills in and no doctor is asked', (await box(p, 'Location').inputValue()) === south && (await box(p, 'Doctor').count()) === 0);
  await next(p);
  await p.waitForSelector('.drop');
  ok('the review shows the whole choice', (await p.locator('.card').innerText()).includes(`${south} / Small Clinic ${stamp}`));
  await p.click('button:has-text("Save draft")');
  await p.waitForURL(/\/receipts\/\d+$/);
  // Looked for beside its label on the receipt page: the form's review, still on screen for a moment, also holds the text.
  ok('the saved receipt shows it', await p.locator(`dt:text-is("Where to charge") + dd:text-is("${south} / Small Clinic ${stamp}")`).waitFor({ timeout: 8000 }).then(() => true, () => false));
  await p.goto(p.url() + '/edit');
  for (let i = 0; i < 6 && !(await box(p, 'Hospital or company').count()); i++) await next(p);
  ok('editing it again shows the choice filled in', (await box(p, 'Hospital or company').inputValue()) === `Small Clinic ${stamp}` && (await box(p, 'Location').inputValue()) === south);

  console.log('\nOn a phone');
  const m = await signIn('ana.reyes@example.com', { width: 390, height: 740 });
  await toReason(m);
  await box(m, 'Hospital or company').click(); await box(m, 'Hospital or company').fill(`big hospital ${stamp}`);
  await option(m, 'Hospital or company', `Big Hospital ${stamp}`).click();
  await box(m, 'Doctor').click();
  const area = await list(m, 'Doctor').boundingBox();
  ok('the list fits the width of the screen', !!area && area.x >= 0 && area.x + area.width <= 390 && (await m.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1, JSON.stringify(area));
  await m.waitForTimeout(700);
  const seen = await list(m, 'Doctor').boundingBox();
  const field = await box(m, 'Doctor').boundingBox();
  ok('the whole list is on screen, clear of the bottom bar and not over its box', !!seen && !!field && seen.y >= 60 && seen.y + seen.height <= 740 - 60 && (seen.y + seen.height <= field.y + 1 || seen.y >= field.y + field.height - 1), JSON.stringify({ seen, field }));
  await m.screenshot({ path: path.join(OUT, 'charge-3-phone.png') });
  await option(m, 'Doctor', 'Dr. Number 007').click();
  ok('a doctor is picked by tapping', (await box(m, 'Doctor').inputValue()) === 'Dr. Number 007');

  console.log('\nIn App settings');
  const a = await signIn('admin@example.com');
  await a.goto('/access');
  await a.getByRole('tab', { name: 'Settings', exact: true }).click();
  const card = a.locator('section.card', { has: a.locator('#cl-h') });
  await card.waitFor();
  const column = (name) => card.getByRole('group', { name, exact: true });
  const line = (name, kind, text) => column(name).locator(`[data-testid=${kind}]`, { hasText: text });
  const east = `Eastville ${stamp}`, moveTo = `Westfield ${stamp}`;
  const typeIn = async (label, value) => { await card.getByLabel(label, { exact: true }).fill(value); await card.getByLabel(label, { exact: true }).press('Enter'); };

  await typeIn('New location', east);
  await line('1. Location', 'charge-location', east).waitFor();
  ok('a new location is added and picked, ready for its first hospital', /Not saved until it has a hospital/.test(await line('1. Location', 'charge-location', east).innerText()) && (await column('2. Hospital or company').locator('[data-testid=charge-hospital]').count()) === 0 && (await column('2. Hospital or company').innerText()).includes(`in ${east}`));
  const hosp = (text) => line('2. Hospital or company', 'charge-hospital', text);
  const docs = (text) => column('3. Doctor').locator('[data-testid=charge-doctor]', { hasText: text });
  await typeIn('New hospital or company', `East Hospital ${stamp}`);
  await hosp(`East Hospital ${stamp}`).waitFor();
  await column('3. Doctor').getByText(`at East Hospital ${stamp}`).waitFor();
  await typeIn('New doctor', 'Dr. First Here');
  await docs('Dr. First Here').waitFor();
  await typeIn('New doctor', 'Dr. Second Here');
  await docs('Dr. Second Here').waitFor();
  ok('doctors are typed one after another under the picked hospital', (await docs('Dr.').count()) === 2 && (await card.getByLabel('New doctor', { exact: true }).inputValue()) === '' && /2 doctors/.test(await hosp('East Hospital').innerText()));

  await column('3. Doctor').getByRole('button', { name: 'Change Dr. First Here' }).click();
  await card.getByLabel('Doctor name').fill('Dr. Renamed Here');
  await card.getByRole('button', { name: 'Save', exact: true }).click();
  await docs('Dr. Renamed Here').waitFor();
  ok('a doctor is renamed', true);

  await column('2. Hospital or company').getByRole('button', { name: `Change East Hospital ${stamp}` }).click();
  await card.getByLabel('Under which location').selectOption({ label: 'New location…' });
  await card.getByLabel('Name of the new location').fill(moveTo);
  await card.getByRole('button', { name: 'Save', exact: true }).click();
  await line('1. Location', 'charge-location', moveTo).waitFor();
  await docs('Dr. Renamed Here').waitFor();
  ok('a hospital is moved to another location and its doctors go with it', (await column('2. Hospital or company').innerText()).includes(`in ${moveTo}`) && (await docs('Dr.').count()) === 2 && (await line('1. Location', 'charge-location', east).count()) === 0);

  await column('1. Location').getByRole('button', { name: `Change ${moveTo}` }).click();
  await card.getByLabel('Location name').fill(east);
  await card.getByRole('button', { name: 'Save', exact: true }).click();
  await line('1. Location', 'charge-location', east).waitFor();
  ok('renaming a location keeps everything under it', (await line('1. Location', 'charge-location', moveTo).count()) === 0 && (await docs('Dr.').count()) === 2);

  await column('2. Hospital or company').getByRole('checkbox', { name: /is offered on the form/ }).click();
  await hosp(`East Hospital ${stamp}`).waitFor({ state: 'detached' });
  ok('a hospital switched off leaves the list', true);
  await card.getByLabel(/^Show switched off/).check();
  await line('1. Location', 'charge-location', east).locator('button').first().click();
  await column('2. Hospital or company').getByRole('checkbox', { name: /is offered on the form/ }).click();
  await a.waitForFunction(() => document.querySelector('[data-testid=charge-hospital].on input[type=checkbox]')?.checked);
  ok('and is switched back on with its doctors', (await docs('Dr.').locator('input[type=checkbox]:checked').count()) === 2);

  await card.getByLabel('Search the places to charge').fill(`zamora ${stamp}`);
  await card.locator('[data-testid=charge-found]').first().click();
  ok('finding a doctor opens its location and hospital', (await column('2. Hospital or company').innerText()).includes(`in ${north}`) && (await docs('Dr. Maria Zamora').count()) === 1);
  await line('1. Location', 'charge-location', east).locator('button').first().click();
  await a.screenshot({ path: path.join(OUT, 'charge-4-settings.png') });
  await a.setViewportSize({ width: 390, height: 740 });
  ok('the columns fit a phone', (await a.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1);
  await a.screenshot({ path: path.join(OUT, 'charge-5-settings-phone.png'), fullPage: false });
  ok('no errors in the browser', errors.length === 0, errors.join(' | '));
} finally {
  const all = (await call(U.admin, 'GET', '/charge-locations?all=true')).d.locations.filter((l) => l.name.includes(stamp));
  for (const l of all) await call(U.admin, 'PATCH', `/charge-locations/${l.id}`, { isActive: false });
  await b.close();
}
console.log(failed ? `\n${failed} FAILED. Screenshots in ${OUT}` : `\nAll checks passed. Screenshots in ${OUT}`);
process.exit(failed ? 1 : 0);
