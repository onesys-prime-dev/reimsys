// The tax figures on the dashboard (a small row) and on their own page (everything), as management and as a Med Ref, on a computer and on a phone.
// Needs the API (4000) and web app (5173). Usage: node e2e/tax-dashboard-ui.mjs
import { chromium } from 'playwright';

const b = await chromium.launch({ channel: 'chrome' });
let failed = 0;
const ok = (n, c, x = '') => { console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : x); if (!c) failed++; };

async function open(email, size) {
  const p = await (await b.newContext({ viewport: size, baseURL: process.env.WEB ?? 'http://localhost:5173' })).newPage();
  p.errors = [];
  p.on('pageerror', (e) => p.errors.push(String(e)));
  await p.goto('/'); await p.fill('input[type=email]', email); await p.fill('input[type=password]', 'Reimsys#2026'); await p.click('button[type=submit]'); await p.waitForSelector('.shell');
  return p;
}
const noSideways = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

for (const [label, size] of [['computer', { width: 1366, height: 800 }], ['phone', { width: 390, height: 800 }]]) {
  console.log('\n' + label);
  const m = await open('liza.santos@example.com', size);
  await m.waitForSelector('.tisum .tile b');
  ok('management: the dashboard has a small tax row with three figures', (await m.locator('.tisum .tile').count()) === 3 && /₱/.test(await m.locator('.tisum .tile b').nth(1).innerText()));
  ok('the row says the figures are potential, not verified', /potential, not verified/.test(await m.locator('.tisum-h').innerText()));
  ok('and it is not the whole detail: no chart or employee table on the dashboard', (await m.locator('.tibars, [data-testid=ti-employees]').count()) === 0);
  const q = await m.locator('.tisum').boundingBox(), tiles = await m.locator('.tiles').first().boundingBox();
  ok('the row sits right under the status tiles and above the queue', q.y >= tiles.y + tiles.height - 1 && q.height < (label === 'phone' ? 320 : 200), JSON.stringify([q, tiles]));
  ok('no sideways scrolling on the dashboard', await noSideways(m));
  ok('each of the three figures is a link to the report', (await m.locator('.tisum a.tile').count()) === 3);
  await m.click('.tisum a.tile >> nth=0'); await m.waitForURL(/tab=employees$/); await m.waitForSelector('[data-testid=ti-eval]');
  ok('the Answered No tile opens the employee evaluation', await m.getByRole('tab', { name: /Employee evaluation/ }).getAttribute('aria-selected') === 'true');
  await m.goBack(); await m.waitForSelector('.tisum .tile b');
  await m.goto('/tax-impact'); await m.waitForSelector('.taximpact .tile b');
  ok('the list is the simple one: no month-by-month switch on the tab', (await m.getByRole('radio', { name: 'Month by month' }).count()) === 0 && (await m.locator('[data-testid=ti-months]').count()) === 0);
  await m.locator('[data-testid=ti-employees] .ev-name').first().click(); await m.waitForSelector('.ev-modal');
  const sel = m.locator('[data-testid=ev-month]');
  const now = new Date(); const curMonth = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
  ok('the person\'s window has a month filter that starts on the current month', (await sel.count()) === 1 && (await sel.inputValue()) === curMonth);
  ok('and shows that month only', / in [A-Z][a-z]{2} \d{4}/.test(await m.locator('.ev-modal h3', { hasText: 'Receipts with a problem' }).innerText()));
  await sel.selectOption('');
  ok('Whole period goes back', !/ in [A-Z][a-z]{2} \d{4}/.test(await m.locator('.ev-modal h3', { hasText: 'Receipts with a problem' }).innerText()));
  ok('the window fits the screen with no sideways scrolling', await noSideways(m));
  await m.keyboard.press('Escape'); await m.waitForTimeout(300);
  ok('there is one set of filters, all in the top bar: the employee, the dates and "only people who need attention"', (await m.locator('.tifilter').getByRole('checkbox', { name: 'Only people who need attention' }).count()) === 1 && (await m.locator('[data-testid=ti-eval] input[type=checkbox]').count()) === 0);
  const lossAll = await m.locator('[data-testid=ti-loss]').innerText();
  await m.locator('.tifilter').getByRole('checkbox', { name: 'Only people who need attention' }).check(); await m.waitForTimeout(800);
  ok('switching it on keeps the people who need attention, and every figure follows', /need attention/.test(await m.locator('.tifilterbar').innerText()) && Number((await m.locator('[data-testid=ti-loss]').innerText()).replace(/[^\d.]/g, '')) <= Number(lossAll.replace(/[^\d.]/g, '')));
  await m.getByRole('button', { name: 'Clear' }).click(); await m.waitForTimeout(600);
  ok('Clear switches it off again', (await m.locator('.tifilter').getByRole('checkbox', { name: 'Only people who need attention' }).isChecked()) === false && (await m.locator('[data-testid=ti-loss]').innerText()) === lossAll);
  ok('management lands on the employee evaluation, and it is the first tab', await m.getByRole('tab').first().innerText().then((x) => /Employee evaluation/.test(x)) && await m.getByRole('tab', { name: /Employee evaluation/ }).getAttribute('aria-selected') === 'true');
  await m.goBack(); await m.waitForSelector('.tisum .tile b');
  await m.click('.tisum a.tile >> nth=1');
  await m.waitForURL(/\/tax-impact\?tab=worst/); await m.waitForSelector('.taximpact .tile b');
  ok('the loss tile opens the report on the largest losses', await m.getByRole('tab', { name: /Largest losses/ }).getAttribute('aria-selected') === 'true');
  await m.goBack(); await m.waitForSelector('.tisum .tile b');
  await m.click('.tisum a.tile >> nth=2'); await m.waitForURL(/tab=employees&flagged=1/);
  ok('the "people who need attention" tile opens the employee evaluation, narrowed to them', await m.getByRole('tab', { name: /Employee evaluation/ }).getAttribute('aria-selected') === 'true' && await m.locator('.tifilter').getByRole('checkbox', { name: 'Only people who need attention' }).isChecked());
  await m.goBack(); await m.waitForSelector('.tisum .tile b');
  await m.click('.tisum a:has-text("Details")');
  await m.waitForURL(/\/tax-impact$/);
  await m.waitForSelector('.taximpact .tile b');
  ok('the details page has the four figures, and none about savings', (await m.locator('.taximpact .tile').count()) === 4 && !/savings/i.test(await m.locator('.taximpact').innerText()));
  ok('the dates are side by side, not stacked', await m.evaluate(() => { const l = [...document.querySelectorAll('.tifilter label')].filter((x) => /^(From|To)$/.test(x.querySelector('span').textContent)).map((x) => x.getBoundingClientRect()); return l.length === 2 && (Math.abs(l[0].top - l[1].top) < 4 || innerWidth < 500); }));
  ok('the detail is in three tabs, the employee evaluation first and open', (await m.getByRole('tab').count()) === 3 && (await m.locator('[data-testid=ti-eval]').count()) === 1 && (await m.locator('.tibars').count()) === 0);
  await m.getByRole('tab', { name: 'By month' }).click(); await m.waitForSelector('.tibars');
  ok('only one tab is open at a time', (await m.locator('.tibars').count()) === 1 && (await m.locator('.taximpact table').count()) === 0 && (await m.locator('[data-testid=ti-eval]').count()) === 0);
  ok('the long explanation is folded away until asked for', !(await m.locator('.tihow p').first().isVisible()));
  await m.getByRole('tab', { name: /Largest losses/ }).click();
  ok('the largest losses tab has the table', (await m.locator('.taximpact table').count()) === 1 && (await m.locator('.tibars').count()) === 0);
  await m.getByRole('tab', { name: /Employee evaluation/ }).click();
  await m.getByRole('tab', { name: 'By month' }).click();
  ok('every month is one line: the label, the bars, then the amounts', label === 'phone' || (await m.locator('.tibar').first().evaluate((r) => { const k = [...r.children].map((x) => x.getBoundingClientRect().top); return Math.max(...k) - Math.min(...k) < 12; })));
  await m.getByRole('tab', { name: 'By month' }).click();
  ok('the monthly chart is back', (await m.locator('.tibars').count()) === 1);
  await m.getByRole('tab', { name: /Employee evaluation/ }).click();
  ok('the list comes first, right under the tabs', (await m.locator('[data-testid=ti-employees]').boundingBox()).y < (await m.getByRole('tab', { name: /Employee evaluation/ }).boundingBox()).y + 230, 'the table is too low');
  await m.locator('[data-testid=ti-employees] .ev-name').first().click();
  await m.waitForSelector('.ev-modal');
  ok('a click on a name opens a window with that person', (await m.locator('.ev-modal .ev-mt').count()) === 1 && (await m.locator('.ev-modal h2').innerText()).length > 2);
  await m.locator('[data-testid=ev-month]').selectOption(''); // this month may have none yet
  await m.locator('.ev-modal .ev-r').first().waitFor({ timeout: 8000 }).catch(() => undefined); // the list is fetched when asked for
  ok('it lists their receipts with a problem', (await m.locator('.ev-modal .ev-r').count()) >= 1);
  ok('and fits the screen', (await m.locator('.ev-modal').boundingBox()).y >= 0 && await noSideways(m));
  await m.keyboard.press('Escape'); await m.waitForTimeout(300);
  ok('Escape closes it', (await m.locator('.ev-modal').count()) === 0);
  ok('no sideways scrolling on the details page', await noSideways(m));
  await m.click('.ph a:has-text("Dashboard")');
  await m.waitForSelector('.tisum');
  ok('the back button returns to the dashboard', new URL(m.url()).pathname === '/');
  ok('no browser errors', m.errors.length === 0, m.errors.join(' | '));

  const a = await open('ana.reyes@example.com', size);
  await a.waitForSelector('.tisum .tile b');
  await a.goto('/tax-impact'); await a.waitForSelector('.taximpact .tile b');
  ok('a Med Ref sees their own figures and no employee evaluation tab', (await a.getByRole('tab').count()) === 2 && (await a.getByRole('tab', { name: /Employee/ }).count()) === 0 && /Your receipts/.test(await a.locator('.taximpact').innerText()));
  await a.getByRole('tab', { name: /Largest losses/ }).click();
  ok('and no other person is named', !(await a.locator('.taximpact table').allInnerTexts()).join(' ').includes('Liza'));
  ok('no sideways scrolling', await noSideways(a));
}
console.log('\nThe administrator: everyone as a whole, and one person at a time');
{
  const ad = await open('admin@example.com', { width: 1366, height: 800 });
  await ad.goto('/tax-impact'); await ad.waitForSelector('.taximpact .tile b');
  const sel = ad.getByLabel('Employee');
  // the list of people arrives with the figures, a moment after the page shows
  await sel.waitFor({ timeout: 10000 }).catch(() => undefined);
  for (let i = 0; i < 30 && (await sel.locator('option').count()) < 2; i++) await ad.waitForTimeout(200);
  ok('the administrator can choose an employee, with "Everyone" first', (await sel.count()) === 1 && (await sel.locator('option').first().innerText()) === 'Everyone' && (await sel.locator('option').count()) >= 2);
  const whole = await ad.locator('[data-testid=ti-loss]').innerText();
  ok('with Everyone chosen the figures are the whole', /everyone/i.test(await ad.locator('.tifilterbar').innerText()));
  const names = await sel.locator('option').allInnerTexts();
  await sel.selectOption({ index: 1 });
  await ad.waitForTimeout(700);
  const person = names[1];
  ok('choosing a person says whose figures these are', (await ad.locator('.tifilterbar').innerText()).includes(person), await ad.locator('.tifilterbar').innerText());
  ok('and the list of people does not shrink', (await sel.locator('option').count()) === names.length);
  const one = await ad.locator('[data-testid=ti-loss]').innerText();
  ok('one person is never more than the whole', Number(one.replace(/[^\d.]/g, '')) <= Number(whole.replace(/[^\d.]/g, '')), one + ' vs ' + whole);
  await ad.getByRole('tab', { name: /Employee evaluation/ }).click();
  ok('the employee table is only that person', (await ad.locator('[data-testid=ti-employees] > tbody > tr:not(.sub)').count()) <= 1);
  await ad.getByRole('button', { name: 'Clear' }).click();
  await ad.waitForTimeout(500);
  ok('Clear goes back to everyone', (await sel.inputValue()) === '' && (await ad.locator('[data-testid=ti-loss]').innerText()) === whole);
}

console.log('\nShort windows: the bottom of the dashboard can always be reached');
for (const h of [560, 640, 720, 800, 900]) {
  const m = await open('liza.santos@example.com', { width: 1519, height: h });
  await m.waitForSelector('.row');
  await m.evaluate(() => { document.querySelector('.main').scrollTop = 99999; });
  await m.waitForTimeout(250);
  const r = await m.evaluate(() => ({ bottom: Math.round(document.querySelector('.page.dash .grid2').getBoundingClientRect().bottom), h: innerHeight }));
  ok(`a window ${h}px high: once scrolled to the end the cards end inside the window with room below them`, r.bottom <= r.h - 12, JSON.stringify(r));
}
await b.close();
console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
