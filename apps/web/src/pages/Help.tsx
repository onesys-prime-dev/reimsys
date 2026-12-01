import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { canViewBatches } from '@reimsys/shared';
import { api, fmtDateTime } from '../api';
import { useAuth } from '../auth';

/**
 * The Help page: what each person does in REIMSYS, in plain words. Everyone sees "The basics"; the guides below it are shown by what the person is
 * allowed to do (so a custom role gets the right ones). Change the wording here. Keep it short and about the screens as they are.
 */

/** Which version of the page and of the server is running. A server older than the page (not restarted after an update) is the usual cause of "Not found." on a new button. */
function VersionInfo() {
  const q = useQuery({ queryKey: ['build'], queryFn: () => api<{ commit: string; startedAt: string }>('/build'), retry: false });
  const web = __WEB_BUILD__;
  const server = q.data;
  const old = q.isError; // a server that has no /build at all is older than this page
  const differ = !!server && server.commit !== 'unknown' && web.commit !== 'unknown' && server.commit !== web.commit;
  return (
    <div className="card" id="version" style={{ marginTop: 16 }}>
      <div className="card-h"><h2>About this version</h2></div>
      <div className="card-b help">
        <ul style={{ marginTop: 0 }}>
          <li>Page: <b>{web.commit}</b>, built {fmtDateTime(web.builtAt)}</li>
          <li>Server: {old ? <b>not reported (older than this page)</b> : server ? <><b>{server.commit}</b>, running since {fmtDateTime(server.startedAt)}</> : 'checking…'}</li>
        </ul>
        {(old || differ) && <p className="muted" style={{ marginBottom: 0 }}>The server is not the same version as this page, so some new buttons may say "Not found." Ask your administrator to update and restart the server.</p>}
      </div>
    </div>
  );
}

const STATUSES: [string, string][] = [
  ['Draft', 'Being written by the Med Ref. Nobody else sees it yet.'],
  ['Submitted', 'Sent for checking. Waiting for the Checker.'],
  ['Returned', 'The Checker sent it back with what to fix. The Med Ref fixes it and sends it again.'],
  ['Checked', 'The Checker verified it. Waiting for the Approver.'],
  ['Approved', 'The Approver said yes. A reimbursement document is made. Waiting for Accounting to pay.'],
  ['Reserved', 'The Approver put it on hold (with a note) until something is sorted out.'],
  ['Disapproved', 'The Approver said no, with a reason. This is final.'],
  ['Paid', 'Accounting paid it and kept the proof of payment.'],
];

function Guide({ id, title, intro, children }: { id: string; title: string; intro: string; children: ReactNode }) {
  return (
    <section className="card" id={id} style={{ marginTop: 16 }}>
      <div className="card-h"><h2>{title}</h2></div>
      <div className="card-b help">
        <p className="muted" style={{ marginTop: 0 }}>{intro}</p>
        {children}
      </div>
    </section>
  );
}

const Steps = ({ items }: { items: ReactNode[] }) => <ol className="helpsteps">{items.map((s, i) => <li key={i}>{s}</li>)}</ol>;

export function HelpPage() {
  const { me, can } = useAuth();
  const guides: ReactNode[] = [];

  if (can('receipt.create')) guides.push(
    <Guide key="medref" id="medref" title="Med Ref: sending in a receipt" intro="You enter the receipt and attach a clear photo or PDF of it. A Checker and an Approver look at it before you are paid.">
      <h3>Make a receipt</h3>
      <Steps items={[
        <>Press <b>New receipt</b>. Answer the questions one step at a time. The steps follow the reimbursement form, and skip what the answers make unnecessary.</>,
        <><b>Reimbursement code:</b> leave it at <b>New</b> (no batch yet), or choose <b>Existing</b> and pick an open batch.</>,
        <><b>Reimbursement details:</b> say whether the invoice is BIR-registered. If it is not, only the date, vendor, address and amount are needed.</>,
        <><b>Invoice details:</b> copy what is on the invoice. Beside the questions that have one, press the small <b>i</b> button to see a sample invoice with the place to look marked. Press outside the picture or <b>Close</b> to go back. The vendor TIN takes numbers only; the dashes are put in for you.</>,
        <><b>VAT details:</b> say whether the invoice is vatable, then the vatable amount, VAT, VAT-exempt amount and discount (write 0 when there is none). Then answer <b>Tax withheld?</b>. With <b>Yes</b> the amounts must add up and you add the withholding rate and amount on the next step. With <b>No</b> the form shows a potential loss in yellow: it is an estimate, not a verified figure.</>,
        <><b>Reason for spending:</b> say why the money was spent, pick what it was for, and choose where to charge it.</>,
        <><b>Proof and review:</b> add the photo or PDF. Press <b>Scan receipt</b> to take the picture with the camera: lay the receipt flat in good light, keep all four corners in view, and wait for the green outline. You can drag the four dots in the editor if the outline is off. Check the summary, then <b>Submit</b>.</>,
      ]} />
      <p>You do not have to finish in one go. What you type is saved as you go, even half filled, so a wrong click or a closed page loses nothing. Come back from <b>New receipt</b> or from the note on <b>Receipts</b> and press <b>Continue</b>; it works from another device too. Photos and PDFs are not part of that and are added again. <b>Start over</b> throws the unfinished form away. You can also press <b>Save draft</b> on the last step. Changed your mind after sending it? Press <b>Withdraw</b> while it is still waiting; it goes back to Draft.</p>
      <h3>Which batch</h3>
      <p>Accounting pays receipts in <b>batches</b> (for example one per week or per branch); a batch code is the reimbursement code. Choose it on the first step of the form, or press <b>Choose batch</b> on the receipt. A draft joins it when you submit; a receipt already sent moves straight away. Only open batches whose cutoff has not passed are offered. If the batch closes or fills up before you submit, nothing is sent: you are asked to choose another batch, or none, and then submit again. Once the batch has closed, only Accounting can move a receipt that is in it.</p>
      <h3>If it comes back</h3>
      <p>A <b>Returned</b> receipt shows what to fix. Each problem has a <b>Fix</b> button that opens the form on the right step. Fix it and send it again. You get a notice and an email whenever something happens to your receipt.</p>
      <h3>Make it look the way you like</h3>
      <p>Open your <b>Profile</b>, then <b>Appearance</b>. Choose light, dark or match your device, a colour, the text size and the spacing. It is saved on your account, so it looks the same on every device you sign in on.</p>
      <h3>Good photos</h3>
      <ul>
        <li>One receipt per photo, flat, in good light, with no finger over the print.</li>
        <li>A white receipt on a white desk is hard to see: put something darker under it.</li>
        <li>Long tickets: take the whole ticket. You can add more pages to the same receipt.</li>
      </ul>
      {can('receipt.import') && <p>Many receipts at once? <Link to="/receipts/import">Import</Link> a CSV or Excel file. You see a preview and any errors before anything is saved.</p>}
    </Guide>,
  );

  if (can('review.check')) guides.push(
    <Guide key="checker" id="checker" title="Checker: verifying receipts" intro="You make sure each receipt is real and complete before it goes to the Approver.">
      <Steps items={[
        <>Open the <b>Receipts</b> list. The oldest waiting receipts are first. A waiting time in orange means it has waited longer than it should.</>,
        <>Open a receipt and press <b>Open evidence</b>. Opening it is recorded with your name. <b>You must open the evidence before you can check it.</b></>,
        <>Compare the photo with the details: vendor, date, amount, invoice number. Zoom in on the photo with the wheel or the + button, and drag it to move around.</>,
        <>All good? <b>Mark checked</b> (remarks are optional). Something wrong? <b>Return</b> it and tick what is wrong. The Med Ref gets a Fix button for each.</>,
        <>Need a quick answer instead? Use the <b>Comments</b> box on the receipt to ask a question without sending it back.</>,
      ]} />
      <p>Many clean receipts? Tick them in the list and use the bar at the bottom to mark them all checked. Each one still follows the same rules, and any you have not opened yet are skipped and listed.</p>
      <p>You cannot check your own receipts.</p>
    </Guide>,
  );

  if (can('review.decide')) guides.push(
    <Guide key="approver" id="approver" title="Approver: deciding" intro="Only receipts the Checker has verified reach you.">
      <Steps items={[
        <>Open your queue on the <b>Dashboard</b> or the <b>Receipts</b> list.</>,
        <>Open the evidence, read the Checker&apos;s remarks, then choose one:</>,
      ]} />
      <ul>
        <li><b>Approve:</b> a reimbursement document is made and Accounting is told to pay.</li>
        <li><b>Disapprove:</b> a reason is required, and the Med Ref sees it. This is final.</li>
        <li><b>Reserve:</b> put it on hold with a note. Press <b>Release to queue</b> when it is sorted out.</li>
        <li><b>Ask for more proof:</b> sends it back to the Med Ref and it is checked again from the start.</li>
      </ul>
      <p>Changed your mind? <b>Take back decision</b> is available for a short time (the time is set by your administrator) if it has not been paid.</p>
    </Guide>,
  );

  if (can('payment.mark')) guides.push(
    <Guide key="accounting" id="accounting" title="Accounting: paying" intro="You record each payment, with proof, so the books and the receipts agree.">
      <Steps items={[
        <>Open <Link to="/pay">Ready to pay</Link>. Approved receipts are grouped by person. One payment covers one person&apos;s receipts.</>,
        <>Tick the receipts you are paying (or <b>Select all</b> for that person), then press <b>Mark as paid</b>.</>,
        <>Choose the payment method and date, and attach the <b>proof of payment</b> (a photo or PDF). A shortfall on a receipt needs a reason.</>,
        <>The Med Ref gets an email. The receipts become <b>Paid</b> and cannot be edited.</>,
      ]} />
      <p>Paid by mistake? <b>Reverse payment</b> (a reason is required) puts the receipt back to Approved, and the original payment stays on record.</p>
      <p>For your books, open <b>Ready to pay</b> and use <b>Export payments</b> to download what was paid in a period.</p>
    </Guide>,
  );

  if (canViewBatches(can)) guides.push(
    <Guide key="batches" id="batches" title="Batches: working on a group" intro="A batch puts receipts under one code, such as B-2026-000004, so everyone can find them and work on them together. Each receipt keeps its own status and its own rules.">
      <Steps items={[
        <>{can('batch.manage') ? <>Open <Link to="/batches">Batches</Link> and press <b>New batch</b>. The code is given automatically; a name (the branch or the week) is optional.</> : <>Accounting or an administrator makes the batch and tells you its code.</>}</>,
        <>{can('batch.manage') ? <>Press <b>Add receipts</b> and tick them. Only submitted receipts that are not yet paid or disapproved, and in no other batch, can be added. One batch holds up to 300.</> : <>Open <Link to="/batches">Batches</Link> and type the code, or pick it from the list.</>}</>,
        <>The batch page shows what is waiting for you. <b>Check</b>, <b>Approve</b> or <b>Pay</b> works on every receipt of the batch at your step at once.</>,
        <>Checking and approving still need the evidence of each receipt opened first (and the company details confirmed when asked). Any that are not ready are skipped and you see why; nothing is skipped silently.</>,
        <>Paying a batch records one payment per person, all with the same date, method and proof. Each person gets their usual payment email.</>,
      ]} />
      <p>People hear about a batch once, in a summary, instead of once per receipt. A returned or disapproved receipt does not hold up the rest.</p>
      {can('batch.manage') && <p><b>Close</b> a batch when it is complete so nothing more is added; its receipts carry on as usual. A receipt can be taken out until it is paid. Only an empty batch can be deleted. <b>Export</b> on the batch page downloads its receipts, and Reports can be limited to one batch.</p>}
      <h3 id="cutoffs">Cutoffs</h3>
      <p>A batch can have a <b>cutoff</b>: a time at which it takes every matching receipt that is in no other batch, then closes. After that it is worked on like any batch.</p>
      <ul>
        {can('batch.schedule') && <li><b>Repeating:</b> under <Link to="/batches?tab=schedules">Batches → Cutoff schedules</Link>, set the days (weekly, or days of the month such as the 15th and the last day), the time, and which receipts it takes. Each schedule keeps one open batch; when it runs, the next one opens by itself.</li>}
        {can('batch.manage') && <li><b>One batch:</b> tick “Fill and close it automatically” when making a batch, or press <b>Set a cutoff</b> on its page.</li>}
        <li><b>Which receipts:</b> approved only, or anything in progress (submitted, checked or approved), with the date that counts (approved, submitted, or the receipt date) and, if wanted, only some places or people. Returned and on-hold receipts are never taken.</li>
        <li><b>Latecomers</b> stay out and go to the next run. <b>Run cutoff now</b> runs it early; that uses up the slot, so a schedule’s next batch gets the following one. <b>Change this cutoff</b> moves one run, for a holiday say.</li>
        <li>Closing a batch before its cutoff cancels the cutoff. When nothing matched, the batch is not closed empty: a schedule’s batch waits for its next slot.</li>
        <li>Everyone who makes batches is told once when a cutoff runs, in the bell and by email.</li>
      </ul>
      {can('batch.manage') && (
        <>
          <h3 id="late">Adding late</h3>
          <p>A receipt that missed the cutoff can still join that run with <b>Add late</b> on the batch page. A reason is required, the batch stays closed, and the receipt is marked <b>Late</b> with the reason (on the batch, the receipt and in exports). It works while the batch still has something unpaid; once everything in it is paid or disapproved, the batch is final. A receipt sitting in another open batch whose cutoff has not run is moved over in the same step.</p>
        </>
      )}
    </Guide>,
  );

  if (can('user.manage') || can('role.manage') || can('settings.manage') || can('audit.view')) guides.push(
    <Guide key="admin" id="admin" title={can('role.manage') ? 'Super Admin: running the system' : 'Admin: running the system'} intro={can('role.manage') ? 'You look after people, rules and settings. By default the Super Admin cannot check, approve or pay, so no one person can do the whole chain.' : 'You look after people and settings and can see every receipt and report. You cannot change roles, and you cannot check, approve or pay.'}>
      <ul>
        {can('user.manage') && <li><b>Access → Users:</b> add people (they get a temporary password and an email invitation), change a role, switch someone off, reset a password, unlock an account. Switching off keeps their history. Each person&apos;s row shows whether they accepted the privacy notice.</li>}
        {can('role.manage') && <li><b>Access → Roles and permissions:</b> choose what each role can do. Locked boxes protect the review path so there is always someone who can check, approve and pay.</li>}
        {can('settings.manage') && <li><b>Access → Settings:</b> the rules of the form, file limits, reminders, when the daily emails go out (time, days and time zone; if the server was down it still sends within a few hours, then skips the day), session times, and the privacy notice (retention period, data protection contact, and the version; raising the version makes everyone accept again).</li>}
        {can('settings.manage') && <li><b>Access → Company and Email templates:</b> your name and logo on documents and emails, and the wording of each email.</li>}
        {can('settings.manage') && <li><b>Access → Email schedules:</b> your own reminder emails. Pick the roles and people, which waiting receipts to list (to check, to decide, to pay, to fix), how often (every 30 minutes up to once a day) and the hours and days it may be sent. <b>Preview</b> shows who would get one now, and <b>Send now</b> sends it at once. The usual set (boss, Checkers, Approvers, Accounting, returned receipts) can be made with <b>pnpm emails:setup</b>.</li>}
        {can('settings.manage') && <li><b>Access → Email:</b> the mail account. <b>Send a test email</b> checks delivery. If email does not arrive, press <b>Run full check</b>: it tests each step and says what to fix.</li>}
        {can('audit.view') && <li><b>Audit log:</b> everything that happened, with who and when. Entries cannot be edited or deleted. The <b>Emails</b> tab shows every email and whether it was sent.</li>}
      </ul>
      {can('reminder.overview') && <p>Once a day you get one email listing every receipt that has waited too long at any step (checking, deciding, payment or a correction), so you can nudge the right person. The waiting times are set under Access → Settings.</p>}
      <p>Before real use: back up, clear the test data, create real users, then switch off the demo accounts (see the deployment notes).</p>
    </Guide>,
  );

  return (
    <>
      <div className="ph"><div><h1>Help</h1><p>How REIMSYS works{me ? `, and what ${me.role.name} can do` : ''}.</p></div></div>

      <nav className="helpnav" aria-label="On this page">
        <a href="#basics">The basics</a>
        {can('receipt.create') && <a href="#medref">Med Ref</a>}
        {can('review.check') && <a href="#checker">Checker</a>}
        {can('review.decide') && <a href="#approver">Approver</a>}
        {can('payment.mark') && <a href="#accounting">Accounting</a>}
        {canViewBatches(can) && <a href="#batches">Batches</a>}
        {(can('user.manage') || can('role.manage') || can('settings.manage') || can('audit.view')) && <a href="#admin">Super Admin</a>}
        <a href="#you">Your account</a>
      </nav>

      <section className="card" id="basics" style={{ marginTop: 16 }}>
        <div className="card-h"><h2>The basics</h2></div>
        <div className="card-b help">
          <p style={{ marginTop: 0 }}>A <b>Med Ref</b> enters a receipt with proof. A <b>Checker</b> verifies it. An <b>Approver</b> decides. <b>Accounting</b> pays it. Each step is recorded, and the people involved are told by the bell and by email.</p>
          <h3>What the labels mean</h3>
          <dl className="helpdl">{STATUSES.map(([s, d]) => <div key={s}><dt>{s}</dt><dd>{d}</dd></div>)}</dl>
          <h3>Finding your way</h3>
          <ul>
            <li>The <b>Dashboard</b> shows what needs you first. The highlighted box is your queue.</li>
            <li><b>Receipts</b> lists receipts. Type any words in the search: the vendor, a word from the reason or a comment, the amount (1,284.50 or 1284), a name, the date (2026-11-20), the status, the batch, or a REIM- or PAY- number. Every word must be on the receipt; put words in quotes to keep them together. The status buttons and filters narrow it further. The footer shows how many there are and their total.</li>
            <li>The <b>bell</b> shows what happened. Tap one to open that receipt.</li>
            <li>Photos open in a viewer: scroll or pinch to zoom, drag to move, double-tap to jump in and out.</li>
          </ul>
        </div>
      </section>

      {guides}

      <section className="card" id="you" style={{ marginTop: 16 }}>
        <div className="card-h"><h2>Your account</h2></div>
        <div className="card-b help">
          <ul style={{ marginTop: 0 }}>
            <li>The first time you sign in you choose your own password (the eye button shows what you typed) and read the <Link to="/privacy">privacy notice</Link>.</li>
            <li><Link to="/profile">Profile</Link> is where you change your photo, name, phone and branch, your password, which emails you get, and light or dark appearance. It also lists the devices you are signed in on, and you can sign any of them out.</li>
            <li>For safety you are signed out after a while of no activity.</li>
            <li>Forgot your password? Use <b>Forgot your password?</b> on the sign-in page. A link is emailed to you.</li>
            <li>Something looks wrong? Tell your administrator what you were doing and what you saw.</li>
          </ul>
        </div>
      </section>
      <VersionInfo />
    </>
  );
}
