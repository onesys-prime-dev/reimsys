// Runs every automatic check in turn and prints one summary: typecheck, unit tests, then the API checks and the browser checks.
// Needs the API (4000) and web app (5173) running. Start the API with RATE_LIMIT_OFF=1 (development only) so repeated sign-ins are not refused;
// the two checks that look for the rate limit itself (password-links, security) are skipped in this run, and pass when you run them alone on a normal API.
// It adds some test records and test users while it runs, so use it on a development copy, never on live data.
// Usage: node e2e/run-all.mjs [--quick] [--part N/M]   (--quick skips the slowest browser checks; --part 2/3 runs only the second third)
import { spawnSync } from 'node:child_process';

const quick = process.argv.includes('--quick');
const [part, parts] = (process.argv.find((a) => /^--part=?\d+\/\d+$/.test(a) || /^\d+\/\d+$/.test(a)) ?? '1/1').replace('--part', '').replace('=', '').split('/').map(Number);
const ALL = [
  ['typecheck', 'pnpm', ['typecheck']],
  ['unit tests', 'pnpm', ['test']],
  // API
  ...['api-flow', 'privacy-flow', 'profile-flow', 'payment-flow', 'batch-flow', 'search-flow', 'return-issues-flow', 'client-form', 'form-fields', 'form-drafts', 'missing-file', 'admin-role', 'safety-fixes', 'email-roles', 'tax-impact', 'email-timing', 'password-links', 'realtime-api', 'session', 'security', 'reminders', 'list-total', 'retention', 'mail-check', 'blank-text', 'friendly-error', 'bad-input', 'build-info'].map((n) => [n, 'node', [`e2e/${n}.mjs`]]),
  // browser
  ...['ui-flow', 'invoice-date-ui', 'edit-submitted-ui', 'amount-wheel-ui', 'blank-ui', 'error-toast', 'evidence-loading', 'guide-loading', 'privacy-ui', 'privacy-scroll', 'privacy-settings-ui', 'profile-ui', 'password-eye', 'access-tabs', 'help-ui', 'payment-ui', 'batch-ui', 'search-ui', 'new-features-roles', 'return-ui', 'scan-ui', 'scan-live', 'zoom-ui', 'scan-scroll', 'phone-fixes', 'settings-input', 'profile-photo', 'role-sweep', ...(quick ? [] : ['dark-sweep', 'appearance', 'email-schedules', 'all-emails', 'client-form-ui', 'withholding-rule-ui', 'tax-dashboard-ui', 'form-errors-ui', 'form-draft-ui', 'form-retry-ui', 'tax-form-ui', 'more-proof-ui', 'guide-ui', 'date-block', 'export-preview', 'report-refresh'])].map((n) => [n, 'node', [`e2e/${n}.mjs`]]),
];
const size = Math.ceil(ALL.length / parts);
const STEPS = ALL.slice((part - 1) * size, part * size);
const results = [];
// These two need the server that also serves the built web app (security headers, the real sign-in page), not the development web server.
const SERVED = { WEB: new URL(process.env.API ?? 'http://localhost:4000/api').origin };
for (const [name, cmd, args] of STEPS) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { env: { ...process.env, RATE_LIMIT_OFF: '1', ...(name === 'session' || name === 'security' ? SERVED : {}) }, encoding: 'utf8', shell: process.platform === 'win32', timeout: 480_000, maxBuffer: 1 << 26 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const ok = r.status === 0 && !r.error;
  const secs = Math.round((Date.now() - t0) / 1000);
  results.push({ name, ok, secs, tail: out.split('\n').filter((l) => /FAIL|FAILED|Error|passed|All |problems|Tests |low-contrast/.test(l)).slice(-4).join(' | ').slice(0, 220) });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(20)} ${String(secs).padStart(4)}s  ${ok ? '' : results.at(-1).tail}`);
}
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length} of ${results.length} checks passed${bad.length ? `. Not passed: ${bad.map((b) => b.name).join(', ')}` : '.'}`);
process.exit(bad.length ? 1 : 0);
