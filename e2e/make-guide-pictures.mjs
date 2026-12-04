// Draws the sample invoices behind the "where to find it" buttons of the receipt form (apps/web/public/guide/*.webp).
// Everything on them is made up. Never put a photo of a real receipt here: these pictures are served to anyone, signed in or not.
// The figures agree with the form's own checks (VAT is 12% of the vatable amount; vatable + VAT + VAT-exempt is the gross amount).
// Run again after changing something:  node e2e/make-guide-pictures.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const out = path.resolve('apps/web/public/guide');
const RED = '#b3121b';
const PRINT = 'Arial, Helvetica, sans-serif';
const HAND = "'Segoe Print', 'Comic Sans MS', cursive";

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const text = (x, y, s, { size = 24, font = PRINT, weight = 400, anchor = 'start', fill = '#111' } = {}) =>
  `<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}" fill="${fill}">${esc(s)}</text>`;
const hand = (x, y, s, o = {}) => text(x, y, s, { size: 30, font: HAND, fill: '#1c2433', ...o });
const line = (x1, y1, x2, y2, stroke = '#222', w = 2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${w}"/>`;
const box = (x, y, w, h, stroke = '#222', sw = 2) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${stroke}" stroke-width="${sw}"/>`;
const ring = (cx, cy, rx, ry) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="none" stroke="${RED}" stroke-width="3"/>`;
/** A hollow red arrow whose point is at (x, y). */
const arrow = (x, y, points) => {
  const d = points === 'right' ? -1 : 1;
  const p = [[0, 0], [34, -24], [34, -11], [84, -11], [84, 11], [34, 11], [34, 24]].map(([a, b]) => `${x + d * a},${y + b}`).join(' ');
  return `<polygon points="${p}" fill="#fff" stroke="${RED}" stroke-width="5"/>`;
};
const watermark = (cx, cy, size) => `<text x="${cx}" y="${cy}" transform="rotate(-24 ${cx} ${cy})" font-family="${PRINT}" font-size="${size}" font-weight="700" text-anchor="middle" fill="#000" opacity="0.07">SAMPLE</text>`;

/* ---------- the handwritten invoice ---------- */
function handwritten() {
  const s = [];
  s.push(text(470, 52, 'SAMPLE FOOD HOUSE', { size: 48, weight: 700, anchor: 'middle', font: 'Georgia, serif' }));
  ['Owned and operated by: EXAMPLE ONLY, NOT A REAL BUSINESS', '123 Example Street, Sample Barangay', 'Sample City, Philippines'].forEach((t, i) => s.push(text(470, 82 + i * 27, t, { size: 22, anchor: 'middle' })));
  s.push(text(470, 180, 'VAT Reg. TIN: 000-000-000-00000', { size: 23, anchor: 'middle' }), line(292, 187, 396, 187, RED, 3));
  s.push(text(52, 205, 'INVOICE', { size: 34, weight: 700 }));
  for (const [y, t] of [[236, 'CASH SALES'], [270, 'CHARGE SALES']]) s.push(box(52, y, 22, 22), text(82, y + 20, t));
  s.push(text(570, 244, '0000001', { size: 46, fill: RED, font: 'Courier New, monospace' }), box(505, 256, 390, 38), text(515, 283, 'Date:'), hand(600, 285, '1/15/2026'));

  // who it was sold to: the company the person works for
  s.push(box(45, 300, 850, 640));
  s.push(text(58, 331, 'SOLD TO:', { weight: 700 }), line(45, 345, 895, 345));
  s.push(text(58, 374, 'Customer Name'), hand(260, 376, "Your company's name"), line(45, 386, 895, 386));
  s.push(text(58, 415, 'TIN:'), hand(260, 417, "Your company's TIN"), line(45, 427, 895, 427));
  s.push(text(58, 456, 'Address:'), hand(260, 458, "Your company's address"), line(45, 468, 895, 468), line(45, 510, 895, 510));

  // items
  s.push(text(280, 540, 'Item Description/', { size: 22, weight: 700, anchor: 'middle' }), text(280, 566, 'Nature of Service', { size: 22, weight: 700, anchor: 'middle' }));
  s.push(text(562, 553, 'Qty.', { size: 22, weight: 700, anchor: 'middle' }), text(655, 553, 'Unit Price', { size: 20, weight: 700, anchor: 'middle' }), text(805, 553, 'Amount', { size: 22, weight: 700, anchor: 'middle' }));
  for (let y = 578; y <= 940; y += 45) s.push(line(45, y, 895, y));
  for (const x of [530, 595, 715]) s.push(line(x, 510, x, 940));
  s.push(hand(180, 614, 'Meals'), hand(728, 614, '6,600.00'));

  // totals
  const left = [['VATable Sales', '5,000.00'], ['VAT', '600.00'], ['Zero-Rated Sales', ''], ['VAT-Exempt Sales', '1,000.00']];
  left.forEach(([label, value], i) => {
    const y = 945 + i * 45;
    s.push(box(45, y, 387, 45), line(245, y, 245, y + 45), text(234, y + 30, label, { size: 21, anchor: 'end' }), hand(262, y + 34, value));
  });
  const right = [['Total Sales (Vat Inclusive)', '6,600.00'], ['Less: VAT', '600.00'], ['Amount: Net of VAT', '6,000.00'], ['Less: Discount', '200.00'], ['Add: VAT', '600.00'], ['Less: Withholding Tax', '120.00'], ['TOTAL AMOUNT DUE', '6,280.00']];
  right.forEach(([label, value], i) => {
    const y = 945 + i * 45;
    s.push(box(450, y, 445, 45), line(718, y, 718, y + 45), text(708, y + 30, label, { size: 21, anchor: 'end', weight: label.startsWith('TOTAL') ? 700 : 400 }), hand(735, y + 34, value));
  });
  s.push(box(48, 1136, 24, 24), text(80, 1156, 'Received the amount of', { size: 22 }));
  ['Six thousand two hundred', 'eighty pesos only'].forEach((t, i) => s.push(hand(52, 1202 + i * 44, t, { size: 23 }), line(45, 1210 + i * 44, 430, 1210 + i * 44, '#222', 1)));
  s.push(text(52, 1348, 'By: ______________________', { size: 22 }), text(130, 1325, '(signature)', { size: 20, fill: '#777' }));
  s.push(text(56, 1397, 'BIR Authority to Print No.: SAMPLE-0000000   Date of ATP: 01-Jan-2026   Approved Series: 0001-1000', { size: 17 }), box(38, 1372, 864, 40, RED, 3));

  // the note about handwriting
  s.push(ring(1105, 1175, 275, 150), line(902, 1374, 1000, 1315, RED, 3), line(902, 1280, 855, 1372, RED, 3));
  ['Manual handwriting is', 'allowed only in the', 'invoice'].forEach((t, i) => s.push(text(935, 1130 + i * 45, t, { size: 31, fill: RED })));
  return s.join('');
}

/* ---------- the printed (computerized) invoice ---------- */
function printed() {
  const s = [];
  s.push('<rect x="50" y="35" width="1375" height="1185" fill="#bfe6f2"/>');
  s.push(text(125, 130, 'SAMPLE HARDWARE', { size: 38, weight: 700 }));
  ['SAMPLE HARDWARE (EXAMPLE ONLY)', '123 Example Avenue, Sample City, Philippines', 'VAT-REG TIN 000-000-000-00000', 'Telephone No. 0000-000-0000'].forEach((t, i) => s.push(text(548, 90 + i * 24, t, { size: 18 })));
  s.push(text(1180, 100, 'SALES INVOICE', { size: 36, weight: 700, anchor: 'middle' }), text(1180, 156, "CUSTOMER'S COPY", { size: 27, weight: 700, anchor: 'middle' }), ring(1262, 88, 125, 34));

  s.push(box(125, 215, 1300, 90), line(125, 260, 1425, 260), line(850, 215, 850, 305), line(1120, 215, 1120, 305));
  s.push(text(135, 245, 'SOLD TO', { size: 18 }), text(290, 245, 'YOUR COMPANY NAME', { size: 22, weight: 700 }));
  s.push(text(135, 290, 'ADDRESS', { size: 18 }), text(290, 290, 'YOUR COMPANY ADDRESS', { size: 22, weight: 700 }));
  s.push(text(860, 245, 'DOCUMENT NO.', { size: 17 }), text(1020, 245, '0001', { size: 22 }), text(860, 290, 'TIN', { size: 17 }), text(920, 290, 'YOUR TIN', { size: 22, weight: 700 }));
  s.push(text(1130, 245, 'DOCUMENT DATE', { size: 17 }), text(1300, 245, '15-Jan-2026', { size: 20 }));

  s.push(box(125, 315, 1300, 535), line(125, 355, 1425, 355));
  for (const [x, t] of [[140, 'ITEM CODE'], [420, 'DESCRIPTION'], [940, 'QTY'], [1080, 'UNIT PRICE'], [1310, 'AMOUNT']]) s.push(text(x, 343, t, { size: 18 }));
  [['0000000001', 'SAMPLE ITEM A', '1', '600.00'], ['0000000002', 'SAMPLE ITEM B', '1', '520.00']].forEach(([code, name, qty, amount], i) => {
    const y = 395 + i * 40;
    s.push(text(140, y, code, { size: 20 }), text(420, y, name, { size: 20 }), text(955, y, qty, { size: 20 }), text(1190, y, amount, { size: 20, anchor: 'end' }), text(1405, y, amount, { size: 20, anchor: 'end' }));
  });
  s.push(text(1180, 500, 'TOTAL', { size: 20, weight: 700, anchor: 'end' }), text(1405, 500, '1,120.00', { size: 20, weight: 700, anchor: 'end' }));

  const sum = (x, w, rows) => rows.forEach(([label, value], i) => {
    const y = 860 + i * 36;
    s.push(box(x, y, w, 36), text(x + 8, y + 25, label, { size: 17 }), text(x + w - 8, y + 25, value, { size: 20, anchor: 'end' }));
  });
  sum(760, 330, [['VATABLE SALES', '1,000.00'], ['VAT EXEMPT SALES', '0.00'], ['ZERO RATED SALES', '0.00'], ['VAT AMOUNT', '120.00']]);
  sum(1095, 330, [['TOTAL SALES W/VAT', '1,120.00'], ['Less: VAT', '120.00'], ['Amount: Net of VAT', '1,000.00'], ['Less: SC/PWD Disc', '0.00'], ['Add: VAT', '120.00'], ['TOTAL AMOUNT DUE', '1,120.00']]);
  s.push(box(1095, 1082, 330, 120), text(1103, 1112, 'INVOICE NO. 000-000000001', { size: 19, weight: 700 }), text(1103, 1150, 'INVOICE DATE 15-Jan-2026', { size: 19, weight: 700 }), text(1103, 1186, 'INVOICE TIME 09:00:00', { size: 19, weight: 700 }));

  ['SAMPLE PRINTING SYSTEMS (EXAMPLE ONLY)', '123 Example Road, Sample City', 'TIN 000-000-000-000   ACCREDITATION NO. SAMPLE-000000', 'BIR PERMIT TO USE: SAMPLE-0000000   DATE ISSUED: 01/01/2026', 'MACHINE SERIAL NO. SAMPLE000'].forEach((t, i) => s.push(text(140, 1055 + i * 30, t, { size: 18 })));
  s.push(box(125, 1025, 690, 170, RED, 4));
  s.push(ring(760, 680, 185, 140), line(625, 776, 645, 1023, RED, 3), line(645, 1023, 700, 810, RED, 3));
  ['Details in the invoice are', 'allowed to be computerized', 'or printed using the printing', 'machine'].forEach((t, i) => s.push(text(612, 632 + i * 38, t, { size: 26, fill: '#7a3b00', weight: 700 })));
  s.push(watermark(740, 640, 300));
  return s.join('');
}

const hw = handwritten();
const single = (marks) => `<svg xmlns="http://www.w3.org/2000/svg" width="1480" height="1580"><rect width="1480" height="1580" fill="#fff"/>${hw}${watermark(470, 800, 230)}${marks}</svg>`;
const PICTURES = {
  total: single(arrow(900, 967, 'left')),
  vatable: single(arrow(88, 967, 'right') + arrow(500, 1057, 'right')),
  vat: single(arrow(186, 1012, 'right') + arrow(590, 1012, 'right') + arrow(600, 1147, 'right')),
  exempt: single(arrow(414, 1102, 'left')),
  discount: single(arrow(556, 1102, 'right')),
  withholding: single(arrow(480, 1192, 'right')),
  overview: `<svg xmlns="http://www.w3.org/2000/svg" width="1480" height="2438"><rect width="1480" height="2438" fill="#fff"/>${printed()}<g transform="translate(20 1262) scale(0.82)">${hw}${ring(150, 258, 145, 105)}${watermark(470, 800, 230)}</g></svg>`,
};

fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
for (const [name, svg] of Object.entries(PICTURES)) {
  const data = await page.evaluate(async (markup) => {
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(markup);
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return c.toDataURL('image/webp', 0.9);
  }, svg);
  if (!data.startsWith('data:image/webp')) throw new Error('this browser cannot write WebP');
  fs.writeFileSync(path.join(out, `${name}.webp`), Buffer.from(data.split(',')[1], 'base64'));
  console.log('wrote', `apps/web/public/guide/${name}.webp`);
}
await browser.close();
