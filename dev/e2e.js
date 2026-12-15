'use strict';
/**
 * Browser walkthrough against the local preview (real UI code + real server code + fake workbook).
 *   node dev/e2e.js            checks behaviour and writes screenshots to dev/.screens/
 * Needs Playwright with Chromium (not part of `npm test`).
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer } = require('./server');

const SHOTS = path.join(__dirname, '.screens');
fs.mkdirSync(SHOTS, { recursive: true });

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };

async function open(browser, url, as, viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: viewport.width < 721 });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') page.errors.push(m.text()); });
  await page.goto(`${url}/?as=${as}`);
  await page.waitForSelector('.main, .fatal');
  return page;
}

const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const text = (page, sel) => page.locator(sel).first().innerText();

(async () => {
  const { server, gas, url } = await startServer({ port: 0 });
  let statusWrites = 0; // how many times the browser asked the server to change an item's status
  const statusAt = []; // and when each of them arrived
  const request = gas.request.bind(gas);
  gas.request = (action, ...rest) => { if (action === 'item.status') { statusWrites++; statusAt.push(Date.now()); } return request(action, ...rest); };
  const browser = await chromium.launch();
  const results = [];
  const step = async (name, fn) => {
    try { await fn(); results.push(['ok', name]); } catch (e) { results.push(['FAIL', name + ' :: ' + (process.env.E2E_VERBOSE ? e.message : e.message.split('\n')[0])]); process.exitCode = 1; }
  };

  /* ---------- phone: bottom tabs, add item in a bottom sheet ---------- */
  const phone = await open(browser, url, 'por@gmail.com', PHONE);
  // other people, opened up-front: the desktop walkthrough later removes น้องมิว from the family
  const viewer = await open(browser, url, 'yai@gmail.com', DESKTOP);
  const member = await open(browser, url, 'mew@gmail.com', PHONE);
  const stranger = await open(browser, url, 'stranger@gmail.com', PHONE);

  await step('phone: bottom tab bar replaces the top menu', async () => {
    assert.equal(await phone.locator('.topnav').isVisible(), false);
    assert.equal(await phone.locator('.tabbar').isVisible(), true);
    const box = await phone.locator('.tabbar').boundingBox();
    assert.ok(Math.abs(box.y + box.height - PHONE.height) < 2, 'tab bar sits at the bottom of the screen');
    assert.ok(box.height < 90, 'menu takes little room: ' + box.height);
    await shot(phone, 'phone-dashboard');
  });

  await step('phone: + opens "add item" as a bottom sheet with empty fields and example placeholders', async () => {
    await phone.getByRole('button', { name: 'เพิ่มรายการ' }).click();
    const dlg = phone.getByRole('dialog');
    await dlg.waitFor();
    await phone.waitForTimeout(350); // let the slide-up finish
    const b = await dlg.boundingBox();
    assert.ok(Math.abs(b.y + b.height - PHONE.height) < 2 && b.width === PHONE.width, `sheet is docked to the bottom, full width (${JSON.stringify(b)})`);
    assert.equal(await phone.locator('#f-amount').inputValue(), '');
    assert.equal(await phone.locator('#f-amount').getAttribute('placeholder'), 'เช่น 350.00');
    assert.equal(await phone.locator('#f-name').getAttribute('placeholder'), 'เช่น ค่าน้ำมันรถ');
    assert.equal(await phone.locator('#f-date').inputValue(), '2026-10-25');
    assert.equal(await phone.evaluate(() => document.activeElement.id), 'f-amount', 'focus starts on the amount');
    assert.equal(await phone.locator('#f-statusId option:checked').innerText(), 'ชำระแล้ว', 'new items start as paid');
    assert.deepEqual(await phone.locator('#f-statusId option').allInnerTexts(), ['รอดำเนินการ (ไม่นับในยอดสรุป)', 'ชำระแล้ว', 'ยกเลิก (ไม่นับเลย)']);
    await shot(phone, 'phone-add-item');
  });

  await step('phone: empty submit explains what is missing and keeps the sheet open', async () => {
    await phone.getByRole('button', { name: 'บันทึก' }).click();
    assert.match(await text(phone, '#f-amount-e'), /กรุณาใส่จำนวนเงิน/);
    assert.equal(await phone.locator('#f-amount').getAttribute('aria-invalid'), 'true');
    assert.equal(await phone.getByRole('dialog').isVisible(), true);
  });

  await step('phone: type decides which categories are offered; saving updates the list and dashboard', async () => {
    await phone.locator('#f-typeId').selectOption({ label: 'รายรับ' });
    const cats = await phone.locator('#f-categoryId option').allInnerTexts();
    assert.deepEqual(cats.sort(), ['รายได้ประจำ', 'รายได้เสริม'].sort());
    await phone.locator('#f-typeId').selectOption({ label: 'รายจ่าย' });
    await phone.locator('#f-categoryId').selectOption({ label: 'อาหาร' });
    await phone.locator('#f-amount').fill('1,240.50');
    await phone.locator('#f-name').fill('ก๋วยเตี๋ยวเรือ');
    await phone.getByRole('button', { name: 'บันทึก' }).click();
    await phone.getByRole('dialog').waitFor({ state: 'detached' });
    assert.match(await text(phone, '#toast'), /เพิ่มรายการแล้ว/);
    assert.match(await text(phone, '.recent'), /ก๋วยเตี๋ยวเรือ/);
    assert.match(await text(phone, '.kpis'), /11,780.50/);
    assert.equal(await phone.evaluate(() => document.getElementById('root').inert), false);
  });

  await step('phone: Escape closes a dialog and focus returns to the control that opened it', async () => {
    await phone.getByRole('button', { name: 'เพิ่มรายการ' }).click();
    await phone.keyboard.press('Escape');
    await phone.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal(await phone.evaluate(() => document.activeElement.getAttribute('aria-label')), 'เพิ่มรายการ');
  });

  await step('phone: "เพิ่มเติม" lifts ประเภท / สถานะ / ผู้ใช้ / ครอบครัว above the bar', async () => {
    await phone.getByRole('button', { name: 'เพิ่มเติม' }).click();
    assert.equal(await phone.locator('.more button').count(), 4);
    await shot(phone, 'phone-more');
    await phone.locator('.more button', { hasText: 'ผู้ใช้' }).click();
    assert.match(await text(phone, 'h1'), /ผู้ใช้ \(User\)/);
    assert.equal(await phone.locator('.more').count(), 0);
    await shot(phone, 'phone-users');
  });

  await step('phone: month stepper moves to the previous month and the trend follows', async () => {
    await phone.getByRole('button', { name: 'ภาพรวม' }).click();
    await phone.getByRole('button', { name: 'เดือนก่อนหน้า' }).click();
    await phone.waitForFunction(() => document.querySelector('.stepper b').textContent === 'ก.ย. 2569');
    assert.match(await text(phone, '.kpis'), /21,000/);
    assert.match(await text(phone, 'h1'), /ภาพรวมเดือน ก\.ย\. 2569/);
  });

  /* ---------- desktop: top menu, modal, edit / delete ---------- */
  const desk = await open(browser, url, 'por@gmail.com', DESKTOP);

  await step('desktop: top pills, no bottom bar', async () => {
    assert.equal(await desk.locator('.topnav').isVisible(), true);
    assert.equal(await desk.locator('.tabbar').isVisible(), false);
    assert.equal(await desk.locator('.pill[aria-current="page"]').innerText(), 'ภาพรวม');
  });

  await step('desktop: items list; edit opens a centred modal pre-filled; saving changes the row', async () => {
    await desk.locator('.pill', { hasText: 'รายการ' }).click();
    assert.match(await text(desk, '.page-h p'), /12 รายการ/); // 11 sample items + the one added on the phone
    await shot(desk, 'desktop-items');
    await desk.getByRole('button', { name: 'แก้ไข ค่าน้ำมันรถ' }).click();
    const dlg = desk.getByRole('dialog');
    await dlg.waitFor();
    await desk.waitForTimeout(350);
    const b = await dlg.boundingBox();
    assert.ok(b.width <= 560 && Math.abs(b.x + b.width / 2 - DESKTOP.width / 2) < 2, 'centred, max 560px wide');
    assert.equal(await desk.locator('#f-amount').inputValue(), '350');
    assert.equal(await desk.locator('#f-name').inputValue(), 'ค่าน้ำมันรถ');
    await shot(desk, 'desktop-edit-item');
    await desk.locator('#f-amount').fill('420');
    await desk.getByRole('button', { name: 'บันทึก' }).click();
    await dlg.waitFor({ state: 'detached' });
    assert.match(await text(desk, '.list'), /-420/);
  });

  await step('desktop: delete asks first, names what will go, and removes the row', async () => {
    await desk.getByRole('button', { name: 'ลบ ค่าน้ำมันรถ' }).click();
    assert.match(await text(desk, '[role=dialog]'), /ลบ “ค่าน้ำมันรถ”.*420 บาท/);
    await shot(desk, 'desktop-delete-item');
    await desk.getByRole('button', { name: 'ลบรายการ' }).click();
    await desk.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal(await desk.locator('.list', { hasText: 'ค่าน้ำมันรถ' }).count(), 0);
  });

  await step('desktop: dashboard says which statuses it counts and what it left out', async () => {
    await desk.locator('.pill', { hasText: 'ภาพรวม' }).click();
    const scope = await text(desk, '.scope');
    assert.match(scope, /นับเฉพาะรายการที่สถานะ ชำระแล้ว/);
    assert.match(scope, /ไม่รวม 2 รายการในเดือนนี้ \(รอดำเนินการ 1, ยกเลิก 1\) รายจ่าย 3,799 บาท/);
    assert.match(await text(desk, '.kpis'), /11,430.50/, 'pending and cancelled items are not in the expense total');
    await shot(desk, 'desktop-dashboard-scope');
  });

  await step('desktop: ratio card counts every status except cancelled, and says what it added', async () => {
    const card = desk.locator('.overall');
    assert.match(await card.locator('h2').innerText(), /รวมทุกสถานะ ยกเว้นยกเลิก/);
    assert.equal((await card.locator('.ov-r b').innerText()).trim(), '27%');
    assert.match(await card.locator('.lead').innerText(), /^รายจ่ายเป็น 27% ของรายรับ · คงเหลือ 32,970.50 บาท$/);
    const rows = await card.locator('.bar-t').allInnerTexts();
    assert.match(rows[0], /รายรับ[\s\S]*45,000/);
    assert.match(rows[1], /รายจ่าย[\s\S]*ยังไม่เสร็จ 599[\s\S]*12,029.50/);
    const note = await card.locator('.note').innerText();
    assert.match(note, /รวมรายการที่ยังไม่เสร็จ 1 รายการ \(รายจ่าย 599 บาท\) ซึ่งยอดสรุปด้านบนยังไม่นับ · ไม่รวม 1 รายการที่ยกเลิก/);
    assert.equal(await card.locator('.seg .open.exp').count(), 1, 'the open part of the expense bar is drawn');
    assert.match(await text(desk, '.kpis'), /11,430.50/, 'the totals above are unchanged by it');
    await shot(desk, 'desktop-dashboard-overall');
  });

  await step('desktop: spending by category, by person and the trend show open items beside the counted ones', async () => {
    const cat = desk.locator('[data-fk="by-category"]');
    const row = cat.locator('.bar', { hasText: 'บ้านและสาธารณูปโภค' });
    assert.match(await row.locator('.bar-t').innerText(), /บ้านและสาธารณูปโภค[\s\S]*ยังไม่เสร็จ 599[\s\S]*3,049/, 'ค่าไฟ 2,450 counted + ค่าอินเทอร์เน็ต 599 open');
    assert.equal(await row.locator('.seg .done.cat').count(), 1);
    assert.equal(await row.locator('.seg .open.cat').count(), 1);
    assert.equal(await cat.locator('.bar .fill').count() > 0, true, 'rows with nothing open stay plain bars');
    assert.match(await cat.locator('.note').innerText(), /รวมทุกสถานะ ยกเว้นยกเลิก · รวมรายจ่ายที่ยังไม่เสร็จเดือนนี้ 599 บาท ซึ่งยอดสรุปด้านบนยังไม่นับ/);
    assert.equal(await cat.locator('.legend').count(), 1);

    const person = desk.locator('[data-fk="by-person"]');
    assert.match(await person.locator('.bar', { hasText: 'พ่อ' }).locator('.bar-t').innerText(), /พ่อ[\s\S]*ยังไม่เสร็จ 599[\s\S]*4,289.50/);
    assert.equal(await person.locator('.bar', { hasText: 'พ่อ' }).locator('.seg .open.alt').count(), 1);

    const trend = desk.locator('[data-fk="trend"]');
    assert.match(await trend.locator('.trend').getAttribute('aria-label'), /ก\.ย\. 2569 25,200 บาท \(ยังไม่เสร็จ 4,200\)/);
    assert.equal(await trend.locator('.col.split').count(), 2, 'September and October have something open');
    assert.equal(await trend.locator('.col.split').last().locator('.o').count(), 1);
    assert.match(await trend.locator('.note').innerText(), /ส่วนลายทแยงคือรายการที่ยังไม่เสร็จ/);
    assert.match(await text(desk, '.kpis'), /11,430.50/, 'the totals above are still the counted ones');
    await desk.locator('.row-cards').screenshot({ path: path.join(SHOTS, 'desktop-dashboard-open-parts.png') });
  });

  await step('desktop: status chips filter the items list and show how many each holds', async () => {
    await desk.locator('.pill', { hasText: 'รายการ' }).click();
    assert.deepEqual(await desk.locator('.chip').allInnerTexts(), ['ทั้งหมด\n11', 'รอดำเนินการ\n1', 'ชำระแล้ว\n9', 'ยกเลิก\n1']);
    assert.equal(await desk.locator('.chip[aria-pressed="true"]').innerText().then((t) => t.split('\n')[0]), 'ทั้งหมด');
    await desk.locator('.chip', { hasText: 'รอดำเนินการ' }).click();
    assert.equal(await desk.locator('.list .item').count(), 1);
    assert.match(await text(desk, '.list'), /ค่าอินเทอร์เน็ต/);
    assert.match(await text(desk, '.list .item .tag.st.off'), /รอดำเนินการ/);
    assert.match(await text(desk, '.page-h p'), /1 จาก 11 รายการ/);
    await shot(desk, 'desktop-items-filtered');
    await desk.locator('.chip', { hasText: 'ทั้งหมด' }).click();
    assert.equal(await desk.locator('.list .item').count(), 11);
  });

  await step('desktop: owner / type / category filters sit beside the status chips and say how many each leaves', async () => {
    assert.deepEqual(await desk.locator('.fsel > span').allInnerTexts(), ['เจ้าของ', 'ประเภท', 'หมวดหมู่']);
    const owner = desk.locator('[data-fk="filter:owner"]');
    assert.deepEqual(await owner.locator('option').allInnerTexts(), ['ทุกคน (11)', 'น้องมิว (2)', 'พ่อ (4)', 'ยาย (0)', 'แม่ (5)']);
    await owner.focus();
    await owner.selectOption({ label: 'แม่ (5)' });
    assert.equal(await desk.evaluate(() => document.activeElement.getAttribute('data-fk')), 'filter:owner', 'the control in use keeps the focus');
    assert.match(await text(desk, '.page-h p'), /5 จาก 11 รายการ/);
    assert.deepEqual(await desk.locator('.chip').allInnerTexts(), ['ทั้งหมด\n5', 'รอดำเนินการ\n0', 'ชำระแล้ว\n4', 'ยกเลิก\n1'], 'the chips count what the other filters leave');
    assert.deepEqual(await desk.locator('[data-fk="filter:type"] option').allInnerTexts(), ['ทุกประเภท (5)', 'รายจ่าย (3)', 'รายรับ (2)']);
    const groups = await desk.locator('[data-fk="filter:cat"] optgroup').evaluateAll((n) => n.map((g) => g.label));
    assert.deepEqual(groups, ['รายจ่าย', 'รายรับ'], 'with no type chosen the categories are grouped by type');

    await desk.locator('[data-fk="filter:type"]').selectOption({ label: 'รายจ่าย (3)' });
    assert.equal(await desk.locator('[data-fk="filter:cat"] optgroup').count(), 0);
    assert.deepEqual(await desk.locator('[data-fk="filter:cat"] option').allInnerTexts(), ['ทุกหมวดหมู่ (3)', 'อาหาร (1)', 'บ้านและสาธารณูปโภค (0)', 'เดินทาง (1)', 'สุขภาพ (0)', 'การศึกษา (1)', 'อื่น ๆ (0)']);
    await desk.locator('[data-fk="filter:cat"]').selectOption({ label: 'เดินทาง (1)' });
    assert.equal(await desk.locator('.list .item').count(), 1);
    assert.match(await text(desk, '.list'), /จองโรงแรม/);
    assert.equal(await desk.locator('.fsel select[data-on]').count(), 3, 'chosen filters are highlighted');
    await shot(desk, 'desktop-items-filtered-more');

    // a type that does not hold the chosen category drops the category instead of showing nothing, and says so up front
    assert.deepEqual(await desk.locator('[data-fk="filter:type"] option').allInnerTexts(), ['ทุกประเภท (1)', 'รายจ่าย (1)', 'รายรับ (2)']);
    await desk.locator('[data-fk="filter:type"]').selectOption({ label: 'รายรับ (2)' });
    assert.equal(await desk.locator('[data-fk="filter:cat"]').inputValue(), 'all');
    assert.equal(await desk.locator('.list .item').count(), 2);
    await desk.locator('.chip', { hasText: 'ยกเลิก' }).click();
    assert.match(await text(desk, '.list .empty'), /ไม่มีรายการที่ตรงกับตัวกรองในเดือนนี้ \(สถานะ ยกเลิก · เจ้าของ แม่ · ประเภท รายรับ\)/);
    await desk.locator('.list .empty').getByRole('button', { name: 'ล้างตัวกรอง' }).click();
    assert.equal(await desk.locator('.list .item').count(), 11);
    assert.equal(await desk.locator('.fsel select[data-on]').count(), 0);
    assert.equal(await desk.getByRole('button', { name: 'ล้างตัวกรอง' }).count(), 0, 'nothing to clear');
  });

  await step('desktop: marking a pending bill as paid moves it into the totals', async () => {
    await desk.getByRole('button', { name: 'สถานะ ค่าอินเทอร์เน็ต' }).click();
    const dlg = desk.getByRole('dialog');
    await dlg.waitFor();
    assert.equal(await desk.locator('#f-statusId option:checked').innerText(), 'รอดำเนินการ (ไม่นับในยอดสรุป)');
    await shot(desk, 'desktop-change-status');
    await desk.locator('#f-statusId').selectOption({ label: 'ชำระแล้ว' });
    await desk.getByRole('button', { name: 'บันทึก' }).click();
    await dlg.waitFor({ state: 'detached' });
    assert.match(await text(desk, '#toast'), /เปลี่ยนสถานะแล้ว/);
    await desk.locator('.pill', { hasText: 'ภาพรวม' }).click();
    assert.match(await text(desk, '.kpis'), /12,029.50/);
    assert.match(await text(desk, '.scope'), /ไม่รวม 1 รายการในเดือนนี้ \(ยกเลิก 1\) รายจ่าย 3,200 บาท/);
    assert.equal((await desk.locator('.overall .ov-r b').innerText()).trim(), '27%', 'the ratio does not move: the bill was already in it');
    assert.match(await text(desk, '.overall .note'), /ตรงกับยอดสรุปด้านบน เพราะเดือนนี้ไม่มีรายการที่ยังไม่เสร็จ · ไม่รวม 1 รายการที่ยกเลิก/);
    assert.equal(await desk.locator('.overall .seg .open').evaluateAll((n) => n.every((x) => x.getBoundingClientRect().width === 0)), true);
  });

  await step('desktop: managing statuses: add one, stop counting another, delete with items asks where to move them', async () => {
    await desk.locator('.pill', { hasText: 'สถานะ' }).click();
    assert.match(await text(desk, 'h1'), /สถานะ \(Status\)/);
    const listText = await text(desk, '.list');
    assert.match(listText, /ชำระแล้ว[\s\S]*นับรวมในยอดสรุป และในสัดส่วนทุกสถานะ · 15 รายการ · เริ่มต้นของรายการใหม่/, JSON.stringify(listText));
    // the only status that counts cannot stop counting
    await desk.getByRole('button', { name: 'แก้ไข ชำระแล้ว' }).click();
    assert.deepEqual(await desk.locator('#f-meaning option').allInnerTexts(), ['เสร็จแล้ว (นับรวมในยอดสรุป)', 'ยังไม่เสร็จ (ไม่นับในยอดสรุป)', 'ยกเลิก (ไม่นับเลย)']);
    await desk.locator('#f-meaning').selectOption({ label: 'ยกเลิก (ไม่นับเลย)' });
    await desk.getByRole('button', { name: 'บันทึก' }).click();
    await desk.locator('#f-meaning-e', { hasText: /ต้องมีสถานะที่นับรวมในยอดสรุปอย่างน้อย 1 สถานะ/ }).waitFor();
    await desk.keyboard.press('Escape');

    await desk.getByRole('button', { name: '+ เพิ่มสถานะ' }).click();
    assert.equal(await desk.locator('#f-name').getAttribute('placeholder'), 'เช่น รอดำเนินการ');
    await desk.locator('#f-name').fill('ชำระแล้ว');
    await desk.getByRole('button', { name: 'บันทึก' }).click();
    await desk.locator('#f-name-e', { hasText: /มีสถานะชื่อ "ชำระแล้ว" อยู่แล้ว/ }).waitFor();
    await desk.locator('#f-name').fill('ผ่อนชำระ');
    await shot(desk, 'desktop-add-status');
    await desk.getByRole('button', { name: 'บันทึก' }).click();
    await desk.getByRole('dialog').waitFor({ state: 'detached' });
    assert.match(await text(desk, '.list'), /ผ่อนชำระ/);

    await desk.getByRole('button', { name: 'ลบ ยกเลิก' }).click();
    assert.match(await text(desk, '[role=dialog]'), /มี 1 รายการ เลือกสถานะที่จะย้ายรายการไป/);
    await desk.locator('#f-moveToId').selectOption({ label: 'รอดำเนินการ (ไม่นับในยอดสรุป)' });
    await shot(desk, 'desktop-delete-status');
    await desk.getByRole('button', { name: 'ย้ายรายการและลบสถานะ' }).click();
    await desk.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal(await desk.locator('.list .item', { hasText: /^ยกเลิก/ }).count(), 0);
    assert.match(await text(desk, '.list'), /รอดำเนินการ[\s\S]*ไม่นับในยอดสรุป แต่นับในสัดส่วนทุกสถานะ · 2 รายการ/, 'the moved one plus last month\'s open insurance bill');
  });

  await step('desktop: deleting a category that has items asks where to move them', async () => {
    await desk.locator('.pill', { hasText: 'หมวดหมู่' }).click();
    await desk.getByRole('button', { name: 'ลบ อาหาร' }).click();
    assert.match(await text(desk, '[role=dialog]'), /เลือกหมวดที่จะย้ายรายการไป/);
    await desk.locator('#f-moveToId').selectOption({ label: 'บ้านและสาธารณูปโภค' });
    await shot(desk, 'desktop-delete-category');
    await desk.getByRole('button', { name: 'ย้ายรายการและลบหมวด' }).click();
    await desk.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal(await desk.locator('.list .item', { hasText: /^อาหาร/ }).count(), 0);
    await desk.locator('.pill', { hasText: 'รายการ' }).click();
    assert.match(await text(desk, '.list'), /ซื้อของเข้าบ้าน/);
    assert.match(await text(desk, '.list'), /บ้านและสาธารณูปโภค · แม่/);
  });

  await step('desktop: adding a user needs a valid email and shows the server message under the field', async () => {
    await desk.locator('.pill', { hasText: 'ผู้ใช้' }).click();
    await desk.getByRole('button', { name: '+ เพิ่มผู้ใช้' }).click();
    await desk.locator('#f-name').fill('ลุง');
    await desk.locator('#f-email').fill('lung-at-gmail');
    await desk.getByRole('button', { name: 'บันทึก' }).click();
    await desk.locator('#f-email-e', { hasText: /รูปแบบอีเมลไม่ถูกต้อง/ }).waitFor(); // the server answers asynchronously
    await desk.locator('#f-email').fill('mew@gmail.com');
    await desk.getByRole('button', { name: 'บันทึก' }).click();
    await desk.locator('#f-email-e', { hasText: /อยู่ในครอบครัวนี้แล้ว/ }).waitFor();
    await shot(desk, 'desktop-add-user-error');
    await desk.locator('#f-email').fill('lung@gmail.com');
    await desk.getByRole('button', { name: 'บันทึก' }).click();
    await desk.getByRole('dialog').waitFor({ state: 'detached' });
    assert.match(await text(desk, '.list'), /lung@gmail\.com/);
  });

  await step('desktop: removing a user who owns items offers to hand them over', async () => {
    await desk.getByRole('button', { name: 'ลบ น้องมิว' }).click();
    assert.match(await text(desk, '[role=dialog]'), /เป็นเจ้าของ \d+ รายการ/);
    await desk.locator('#f-reassignToId').selectOption({ label: 'แม่' });
    await desk.getByRole('button', { name: 'นำออก' }).click();
    await desk.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal(await desk.locator('.list', { hasText: 'น้องมิว' }).count(), 0);
  });

  await step('desktop: families: create, switch from the chip, and the list marks the one in use', async () => {
    await desk.locator('.pill', { hasText: 'ครอบครัว' }).click();
    assert.equal(await desk.locator('.item[aria-current="true"]').count(), 1);
    await desk.getByRole('button', { name: '+ สร้างครอบครัว' }).click();
    await desk.locator('#f-name').fill('บ้านป้า');
    await desk.getByRole('button', { name: 'บันทึก' }).click();
    await desk.getByRole('dialog').waitFor({ state: 'detached' });
    assert.match(await text(desk, '.fam'), /บ้านป้า/);
    await desk.locator('.fam').click();
    await desk.locator('#f-familyId').selectOption({ label: 'บ้านสุขใจ' });
    await desk.getByRole('button', { name: 'แสดง', exact: true }).click();
    await desk.getByRole('dialog').waitFor({ state: 'detached' });
    assert.match(await text(desk, '.fam'), /บ้านสุขใจ/);
    await shot(desk, 'desktop-families');
  });

  /* ---------- copy items from another month ---------- */
  // last month's recurring bills, recorded straight in the fake Sheet (the steps above never touch September)
  const sukjai = gas.request('state', {}, 'por@gmail.com').data.state.families.find((f) => f.name === 'บ้านสุขใจ').id;
  const sukjaiState = gas.request('state', { view: { familyId: sukjai } }, 'por@gmail.com').data.state;
  const cat = (n) => sukjaiState.family.categories.find((c) => c.name === n).id;
  const maeId = sukjaiState.family.members.find((m) => m.name === 'แม่').userId;
  const addSep = (name, amount, date, category, ownerId) => {
    const res = gas.request('item.save', { familyId: sukjai, name, amount, date, categoryId: cat(category), ownerId, view: { familyId: sukjai } }, 'por@gmail.com');
    assert.equal(res.ok, true, name);
  };
  addSep('ค่าเช่าบ้าน', 8000, '2026-09-05', 'บ้านและสาธารณูปโภค', sukjaiState.me.id);
  addSep('ค่าเช่าห้องแถว', 4500, '2026-09-24', 'รายได้เสริม', sukjaiState.me.id);
  addSep('ค่าอินเทอร์เน็ต', 599, '2026-09-28', 'บ้านและสาธารณูปโภค', sukjaiState.me.id); // October already has this one
  addSep('ค่าโทรศัพท์', 399, '2026-09-30', 'บ้านและสาธารณูปโภค', maeId);
  await desk.reload();
  await desk.waitForSelector('.main');
  const importBtn = (page) => page.getByRole('button', { name: 'นำเข้าจากเดือนอื่น' });
  const checked = (page) => page.locator('.pick input:checked').count();

  await step('desktop: import dialog lists the month, ticks what is new, unticks what is already there', async () => {
    await desk.locator('.pill', { hasText: 'รายการ' }).click();
    const kpiBefore = await desk.evaluate(() => null); // totals are compared on the dashboard below
    assert.equal(kpiBefore, null);
    await importBtn(desk).click();
    const dlg = desk.getByRole('dialog');
    await dlg.waitFor();
    await desk.locator('.pick').first().waitFor();
    assert.match(await text(desk, '[role=dialog] h2'), /นำเข้ารายการจากเดือนอื่น/);
    assert.match(await text(desk, '[role=dialog] .dlg-b > p'), /มาไว้ในเดือน ต\.ค\. 2569/);
    assert.equal(await desk.locator('#f-month option:checked').innerText(), 'ก.ย. 2569 · 6 รายการ', 'starts from the month before');
    assert.equal(await desk.locator('.pick').count(), 6);
    assert.equal(await checked(desk), 5, 'the one October already has is not ticked');
    const net = desk.locator('.pick', { hasText: 'ค่าอินเทอร์เน็ต' });
    assert.equal(await net.locator('input').isChecked(), false);
    assert.match(await net.innerText(), /มีในเดือนนี้แล้ว/);
    assert.match(await desk.locator('.pick', { hasText: 'ค่าเช่าบ้าน' }).innerText(), /5\sก\.ย\.\s→\s5\sต\.ค\.[\s\S]*-8,000/);
    assert.equal(await desk.locator('.picks-h .n').innerText(), 'เลือกแล้ว 5 จาก 6 รายการ');
    assert.equal(await desk.locator('.foot .btn:not(.ghost)').innerText(), 'นำเข้า 5 รายการ');
    assert.equal(await desk.locator('#f-statusId option:checked').innerText(), 'รอดำเนินการ (ไม่นับในยอดสรุป)', 'copies start as still to do');
    assert.match(await text(desk, '#f-statusId-h'), /ยังไม่เสร็จ รายการที่นำเข้าจะยังไม่บวกในยอดสรุป/);
    await desk.locator('#f-statusId').selectOption({ label: 'ชำระแล้ว' });
    assert.match(await text(desk, '#f-statusId-h'), /นับรวมในยอดสรุป รายการที่นำเข้าจะถูกบวก/);
    await desk.locator('#f-statusId').selectOption({ label: 'รอดำเนินการ (ไม่นับในยอดสรุป)' });
    await shot(desk, 'desktop-import');
  });

  await step('desktop: ticking one by one and "select all / none" keep the count and the button in step', async () => {
    await desk.locator('.pick', { hasText: 'ค่าโทรศัพท์' }).locator('input').uncheck();
    assert.equal(await desk.locator('.foot .btn:not(.ghost)').innerText(), 'นำเข้า 4 รายการ');
    await desk.locator('.picks-h .act').click(); // เลือกทั้งหมด
    assert.equal(await checked(desk), 6);
    assert.equal(await desk.locator('.picks-h .act').innerText(), 'ไม่เลือกเลย');
    await desk.locator('.picks-h .act').click();
    assert.equal(await checked(desk), 0);
    assert.equal(await desk.locator('.foot .btn:not(.ghost)').isDisabled(), true, 'nothing ticked, nothing to import');
    assert.equal(await desk.locator('.foot .btn:not(.ghost)').innerText(), 'นำเข้า');
    for (const name of ['ค่าเช่าบ้าน', 'ค่าเช่าห้องแถว', 'ค่าอินเทอร์เน็ต']) await desk.locator('.pick', { hasText: name }).locator('input').check();
    assert.equal(await desk.locator('.picks-h .n').innerText(), 'เลือกแล้ว 3 จาก 6 รายการ');
  });

  await step('desktop: importing adds the ticked items to October, still to do, and the totals stay as they were', async () => {
    await desk.keyboard.press('Escape');
    await desk.locator('.pill', { hasText: 'ภาพรวม' }).click();
    const kpisBefore = await text(desk, '.kpis');
    await desk.locator('.pill', { hasText: 'รายการ' }).click();
    const countBefore = await desk.locator('.list .item').count();
    await importBtn(desk).click();
    await desk.locator('.pick').first().waitFor();
    await desk.locator('.pick', { hasText: 'ค่าโทรศัพท์' }).locator('input').uncheck();
    await desk.locator('.foot .btn:not(.ghost)').click();
    await desk.getByRole('dialog').waitFor({ state: 'detached' });
    assert.match(await text(desk, '#toast'), /นำเข้า 4 รายการจาก ก\.ย\. 2569 แล้ว · สถานะ “รอดำเนินการ” ยังไม่นับในยอดสรุป/);
    assert.equal(await desk.locator('.list .item').count(), countBefore + 4);
    const rent = desk.locator('.list .item', { hasText: 'ค่าเช่าบ้าน' });
    assert.match(await rent.innerText(), /บ้านและสาธารณูปโภค · พ่อ · 5 ต\.ค\.[\s\S]*รอดำเนินการ[\s\S]*-8,000/);
    assert.match(await desk.locator('.list .item', { hasText: 'ค่าเช่าห้องแถว' }).first().innerText(), /24 ต\.ค\.[\s\S]*\+4,500/);
    assert.equal(await desk.locator('.list .item', { hasText: 'ค่าโทรศัพท์' }).count(), 0, 'the one left unticked was not copied');
    await shot(desk, 'desktop-import-done');
    await desk.locator('.pill', { hasText: 'ภาพรวม' }).click();
    assert.equal(await text(desk, '.kpis'), kpisBefore, 'pending copies are not in the totals');
    assert.match(await text(desk, '.scope'), /ไม่รวม \d+ รายการในเดือนนี้ \(รอดำเนินการ \d+/);
  });

  await step('desktop: importing again flags what was copied and leaves only the untouched one ticked; Escape returns focus', async () => {
    await desk.locator('.pill', { hasText: 'รายการ' }).click();
    await importBtn(desk).click();
    await desk.locator('.pick').first().waitFor();
    assert.equal(await checked(desk), 1);
    assert.equal(await desk.locator('.pick', { hasText: 'ค่าโทรศัพท์' }).locator('input').isChecked(), true);
    assert.equal(await desk.locator('.pick', { hasText: 'มีในเดือนนี้แล้ว' }).count(), 5);
    await desk.keyboard.press('Escape');
    await desk.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal(await desk.evaluate(() => document.activeElement.textContent), 'นำเข้าจากเดือนอื่น');
  });

  await step('desktop: an empty month offers the import next to "add", and starts from the nearest earlier month', async () => {
    await desk.getByRole('button', { name: 'เดือนถัดไป' }).click();
    await desk.waitForFunction(() => document.querySelector('.stepper b').textContent === 'พ.ย. 2569');
    assert.deepEqual(await desk.locator('.empty .btn').allInnerTexts(), ['+ เพิ่มรายการ', 'นำเข้าจากเดือนอื่น']);
    await desk.locator('.empty .btn.ghost').click();
    await desk.locator('.pick').first().waitFor();
    assert.match(await desk.locator('#f-month option:checked').innerText(), /^ต\.ค\. 2569 · \d+ รายการ$/);
    assert.match(await text(desk, '[role=dialog] .dlg-b > p'), /มาไว้ในเดือน พ\.ย\. 2569/);
    assert.match(await desk.locator('.pick', { hasText: 'ค่าเช่าบ้าน' }).first().innerText(), /5\sต\.ค\.\s→\s5\sพ\.ย\./);
    await shot(desk, 'desktop-import-empty-month');
    await desk.keyboard.press('Escape');
    await desk.locator('.pill', { hasText: 'ภาพรวม' }).click();
    assert.equal(await importBtn(desk).count(), 1, 'the dashboard of an empty month offers it too');
    await desk.getByRole('button', { name: 'เดือนก่อนหน้า' }).click();
    await desk.waitForFunction(() => document.querySelector('.stepper b').textContent === 'ต.ค. 2569');
  });

  await step('phone: the import dialog is a bottom sheet whose list scrolls on its own, with the button in reach', async () => {
    await phone.reload();
    await phone.waitForSelector('.main');
    await phone.locator('.tabs .tab', { hasText: 'รายการ' }).click();
    await importBtn(phone).click();
    const dlg = phone.getByRole('dialog');
    await dlg.waitFor();
    await phone.locator('.pick').first().waitFor();
    await phone.waitForTimeout(350);
    const b = await dlg.boundingBox();
    assert.ok(Math.abs(b.y + b.height - PHONE.height) < 2 && b.width === PHONE.width, 'docked to the bottom, full width ' + JSON.stringify(b));
    // the tick boxes are 24px but sit inside a whole-row label, which is the real target (checked below)
    const small = await phone.evaluate(() => Array.from(document.querySelectorAll('[role=dialog] button, [role=dialog] select'))
      .filter((n) => n.offsetParent !== null)
      .map((n) => ({ n: (n.getAttribute('aria-label') || n.textContent || n.id).trim().slice(0, 20), h: n.getBoundingClientRect().height }))
      .filter((x) => x.h < 43.5));
    assert.deepEqual(small, [], 'buttons and selects are at least 44px tall');
    const rows = await phone.locator('.pick').evaluateAll((n) => n.map((r) => r.getBoundingClientRect().height));
    assert.ok(rows.every((h) => h >= 56), 'every row is a comfortable tap target: ' + rows);
    const over = await phone.evaluate(() => { const d = document.querySelector('[role=dialog]'); return d.scrollWidth - d.clientWidth; });
    assert.ok(over <= 0, `dialog scrolls sideways by ${over}px`);
    await shot(phone, 'phone-import');
    await phone.keyboard.press('Escape');
  });


  /* ---------- swimlane board: drag a card to another lane to change its status ---------- */
  const board = await open(browser, url, 'por@gmail.com', DESKTOP);
  const laneNames = (p) => p.locator('.lane h2').allInnerTexts();
  const laneCards = (p) => p.locator('.lane').evaluateAll((l) => l.map((x) => [x.querySelector('h2').textContent, x.querySelectorAll('.kcard').length]));
  const cardsIn = (p, lane) => p.locator('.lane', { has: p.locator('h2', { hasText: lane }) }).locator('.kcard').allInnerTexts();
  const mine = () => gas.request('state', {}, 'por@gmail.com').data.state.family; // what the sheet holds now
  const statusOfItem = (name) => mine().items.find((i) => i.name === name).statusName;
  const settled = (p) => p.waitForFunction(() => !Object.keys(window.ZB.S.moving).length && document.getElementById('busy').className !== 'on');
  const clearToast = (p) => p.evaluate(() => document.getElementById('toast').replaceChildren());

  /** Presses on a card with the mouse and drags to the middle of a lane; returns what is needed to let go or look around. */
  async function mouseDrag(p, cardName, laneName, { release = true } = {}) {
    const from = await p.locator('.kcard', { hasText: cardName }).locator('.t').boundingBox();
    const to = await p.locator('.lane', { has: p.locator('h2', { hasText: laneName }) }).boundingBox();
    await p.mouse.move(from.x + 20, from.y + 10);
    await p.mouse.down();
    await p.mouse.move(from.x + 50, from.y + 30, { steps: 3 });
    await p.mouse.move(to.x + to.width / 2, to.y + 140, { steps: 8 });
    if (release) await p.mouse.up();
  }

  await step('board: "กระดาน" swaps the list for one lane per status; status chips make way, the other filters stay; the choice is remembered', async () => {
    await board.locator('.pill', { hasText: 'รายการ' }).click();
    assert.equal(await board.locator('.lane').count(), 0, 'the list is the default');
    await board.locator('.vt', { hasText: 'กระดาน' }).click();
    assert.deepEqual(await laneNames(board), ['รอดำเนินการ', 'ชำระแล้ว', 'ผ่อนชำระ']);
    assert.equal(await board.locator('.vt[aria-pressed="true"]').innerText(), 'กระดาน');
    assert.equal(await board.locator('.chips').count(), 0);
    assert.equal(await board.locator('[data-fk="filter:owner"]').count(), 1);
    const total = (await laneCards(board)).reduce((n, l) => n + l[1], 0);
    assert.equal(total, mine().items.length, 'every item of the month sits in exactly one lane');
    assert.match(await text(board, '.lane:nth-child(1) .tag'), /ยังไม่เสร็จ/);
    assert.match(await text(board, '.lane:nth-child(2) .tag'), /เสร็จแล้ว/);
    assert.match(await text(board, '.board-help'), /ลากการ์ดที่ไอคอนจับ/);
    await shot(board, 'desktop-board');
    // the owner filter narrows every lane; the status chips' choice is not applied here
    const owner = await board.locator('[data-fk="filter:owner"] option', { hasText: 'แม่' }).getAttribute('value');
    await board.locator('[data-fk="filter:owner"]').selectOption(owner);
    const own = await board.locator('.kcard').allInnerTexts();
    assert.ok(own.length > 0 && own.length < total && own.every((t) => t.includes('แม่')), 'only แม่ cards: ' + own.length);
    await board.getByRole('button', { name: 'ล้างตัวกรอง' }).click();
    assert.equal(await board.locator('.kcard').count(), total);
    await board.reload();
    await board.waitForSelector('.main');
    await board.locator('.pill', { hasText: 'รายการ' }).click();
    assert.equal(await board.locator('.lane').count(), 3, 'still the board after a reload');
  });

  await step('board: dragging with the mouse shows a ghost and the lane it would land in; dropping saves the new status and says what it does to the totals', async () => {
    assert.equal(await statusOfItem('จองโรงแรม'), 'รอดำเนินการ');
    const before = mine().dashboard.expense;
    const writes = statusWrites;
    await mouseDrag(board, 'จองโรงแรม', 'ชำระแล้ว', { release: false });
    assert.equal(await board.locator('.kcard.ghost').count(), 1, 'a ghost follows the pointer');
    assert.equal(await board.locator('.kcard.lifted').count(), 1, 'the card that was lifted stays visible, faded, in its lane');
    assert.deepEqual(await board.locator('.lane.over h2').allInnerTexts(), ['ชำระแล้ว']);
    await shot(board, 'desktop-board-dragging');
    await board.mouse.up();
    // the card is in its new lane at once, before the sheet answers
    assert.ok((await cardsIn(board, 'ชำระแล้ว')).some((t) => t.includes('จองโรงแรม')));
    await settled(board);
    assert.equal(await board.locator('.kcard.ghost').count(), 0);
    assert.equal(await board.evaluate(() => document.body.classList.contains('dragging')), false);
    assert.equal(statusWrites, writes + 1, 'one write for one drop');
    assert.match(await text(board, '#toast'), /ย้าย “จองโรงแรม” ไปสถานะ “ชำระแล้ว” แล้ว · นับรวมในยอดสรุป/);
    assert.equal(await statusOfItem('จองโรงแรม'), 'ชำระแล้ว', 'the sheet holds the new status');
    assert.equal(mine().dashboard.expense, before + 3200, 'and the dashboard now counts it');
    assert.equal(await board.locator('.kcard', { hasText: 'จองโรงแรม' }).locator('.amt.off, .amt.void').count(), 0, 'a counted amount is drawn in full colour');
  });

  await step('board: dragging back to a lane that does not count tells you the totals no longer include it', async () => {
    await clearToast(board);
    await mouseDrag(board, 'จองโรงแรม', 'รอดำเนินการ');
    await settled(board);
    assert.match(await text(board, '#toast'), /ย้าย “จองโรงแรม” ไปสถานะ “รอดำเนินการ” แล้ว · ไม่นับในยอดสรุป แต่นับในสัดส่วนทุกสถานะ/);
    assert.equal(await statusOfItem('จองโรงแรม'), 'รอดำเนินการ');
    assert.equal(await board.locator('.kcard', { hasText: 'จองโรงแรม' }).locator('.amt.off').count(), 1, 'muted, like a bill still to pay');
  });

  await step('board: dropping in the same lane, outside every lane, or pressing Escape changes nothing and saves nothing', async () => {
    const writes = statusWrites;
    const lanesBefore = JSON.stringify(await laneCards(board));
    await mouseDrag(board, 'จองโรงแรม', 'รอดำเนินการ'); // same lane
    const title = await board.locator('h1').boundingBox();
    const from = await board.locator('.kcard', { hasText: 'จองโรงแรม' }).locator('.t').boundingBox();
    await board.mouse.move(from.x + 20, from.y + 10);
    await board.mouse.down();
    await board.mouse.move(title.x + 30, title.y + 10, { steps: 8 });
    assert.equal(await board.locator('.lane.over').count(), 0, 'nothing is highlighted outside the lanes');
    await board.mouse.up(); // outside every lane
    await mouseDrag(board, 'จองโรงแรม', 'ชำระแล้ว', { release: false });
    await board.keyboard.press('Escape');
    assert.equal(await board.locator('.kcard.ghost').count(), 0);
    await board.mouse.up();
    await board.waitForTimeout(250);
    assert.equal(statusWrites, writes, 'no request reached the server');
    assert.equal(JSON.stringify(await laneCards(board)), lanesBefore);
    assert.equal(await board.locator('[role=dialog]').count(), 0, 'letting go after a drag does not open the status dialog');
  });

  await step('board: if the sheet refuses the move, the card goes back and the reason is shown', async () => {
    const f = mine();
    const view = { familyId: f.id };
    const made = gas.request('item.save', {
      familyId: f.id, name: 'ค่าน้ำประปา', amount: 180, date: '2026-10-10', view,
      categoryId: f.categories.find((c) => c.kind === 'EXPENSE').id, statusId: f.statuses.find((x) => x.name === 'รอดำเนินการ').id
    }, 'por@gmail.com');
    assert.equal(made.ok, true);
    await board.reload();
    await board.waitForSelector('.main');
    await board.locator('.pill', { hasText: 'รายการ' }).click();
    await board.locator('.kcard', { hasText: 'ค่าน้ำประปา' }).waitFor();
    gas.request('item.remove', { familyId: f.id, id: made.data.result.id, view }, 'por@gmail.com'); // someone else deletes it first
    const lanesBefore = JSON.stringify(await laneCards(board));
    await mouseDrag(board, 'ค่าน้ำประปา', 'ชำระแล้ว');
    await settled(board);
    assert.match(await text(board, '#toast'), /ไม่พบรายการนี้ อาจถูกลบไปแล้ว/);
    assert.equal(await board.locator('#toast p.err').count(), 1, 'shown as an error');
    assert.equal(JSON.stringify(await laneCards(board)), lanesBefore, 'back in the lane the sheet still has');
    await board.reload();
    await board.waitForSelector('.main');
    await board.locator('.pill', { hasText: 'รายการ' }).click();
  });

  await step('board: without dragging: arrow keys on the grip step one lane and keep the focus; the grip opens the status dialog', async () => {
    const id = await board.locator('.kcard', { hasText: 'จองโรงแรม' }).evaluate((n) => n.getAttribute('data-id'));
    const grip = board.locator('[data-fk="grip:' + id + '"]');
    assert.match(await grip.getAttribute('aria-label'), /^เปลี่ยนสถานะ จองโรงแรม \(ตอนนี้ รอดำเนินการ\)$/);
    await grip.focus();
    await board.keyboard.press('ArrowLeft');
    assert.match(await text(board, '#toast'), /อยู่สถานะแรกแล้ว/);
    await board.keyboard.press('ArrowRight');
    await settled(board);
    assert.equal(await statusOfItem('จองโรงแรม'), 'ชำระแล้ว');
    assert.equal(await board.evaluate(() => document.activeElement.getAttribute('data-fk')), 'grip:' + id, 'focus stayed on the same card');
    assert.match(await grip.getAttribute('aria-label'), /ตอนนี้ ชำระแล้ว/);
    await board.keyboard.press('ArrowLeft');
    await settled(board);
    assert.equal(await statusOfItem('จองโรงแรม'), 'รอดำเนินการ');
    await board.keyboard.press('Enter');
    const dlg = board.getByRole('dialog');
    await dlg.waitFor();
    assert.match(await dlg.innerText(), /เปลี่ยนสถานะ/);
    assert.equal(await board.locator('#f-statusId option:checked').innerText(), 'รอดำเนินการ (ไม่นับในยอดสรุป)');
    await board.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });
  });

  await step('board: moves made in quick succession reach the sheet one at a time, in order, and every card ends where it was dropped', async () => {
    await board.route('**/rpc/api', async (route) => { await new Promise((r) => setTimeout(r, 350)); await route.continue(); }); // a slow sheet
    const two = await board.locator('.lane').first().locator('.kcard').evaluateAll((n) => n.slice(0, 2).map((c) => ({ id: c.getAttribute('data-id'), name: c.querySelector('b').textContent })));
    assert.equal(two.length, 2);
    const writes = statusWrites;
    const press = async (key) => {
      for (const c of two) {
        await board.locator('[data-fk="grip:' + c.id + '"]').focus();
        await board.keyboard.press(key);
      }
    };
    await press('ArrowRight');
    // both cards are in the next lane already, although the sheet has answered neither
    assert.equal(await board.evaluate(() => Object.keys(window.ZB.S.moving).length), 2);
    const inLane = await cardsIn(board, 'ชำระแล้ว');
    assert.ok(two.every((c) => inLane.some((t) => t.includes(c.name))), 'both cards show in ชำระแล้ว at once');
    await settled(board);
    assert.equal(statusWrites, writes + 2);
    assert.ok(statusAt[statusAt.length - 1] - statusAt[statusAt.length - 2] >= 300, 'the second request waited for the first to be answered');
    assert.deepEqual(two.map((c) => statusOfItem(c.name)), ['ชำระแล้ว', 'ชำระแล้ว']);
    await press('ArrowLeft'); // and back, so what follows starts from the same board
    await settled(board);
    assert.deepEqual(two.map((c) => statusOfItem(c.name)), ['รอดำเนินการ', 'รอดำเนินการ']);
    await board.unroute('**/rpc/api');
  });

  /** One finger on a phone: Chromium turns these into touch pointer events, as a real screen does. */
  async function finger(p) {
    const cdp = await p.context().newCDPSession(p);
    const send = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((q) => ({ x: q.x, y: q.y, id: 1 })) });
    return {
      down: (q) => send('touchStart', [q]),
      move: async (q) => { await send('touchMove', [q]); await p.waitForTimeout(20); },
      up: () => send('touchEnd', []),
      cancel: () => send('touchCancel', [])
    };
  }

  await step('phone: the board is lanes you swipe sideways, with the next lane peeking in; the page itself does not scroll sideways', async () => {
    await phone.reload();
    await phone.waitForSelector('.main');
    await phone.locator('.tabs .tab', { hasText: 'รายการ' }).click();
    await phone.locator('.vt', { hasText: 'กระดาน' }).click();
    await phone.locator('.lane').first().waitFor();
    const lanes = await phone.locator('.lane').evaluateAll((l) => l.map((x) => x.getBoundingClientRect()).map((r) => ({ x: r.x, w: r.width })));
    assert.equal(lanes.length, 3);
    assert.ok(lanes[0].w > 280 && lanes[0].w < 340, 'first lane is wide enough to read: ' + lanes[0].w);
    assert.ok(lanes[1].x < PHONE.width - 12, 'the second lane peeks in so people know to swipe: ' + lanes[1].x);
    assert.ok(lanes[2].x > PHONE.width, 'the third is off-screen until the board scrolls');
    assert.ok(await phone.evaluate(() => document.querySelector('.lanes').scrollWidth > document.querySelector('.lanes').clientWidth));
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no sideways page scroll');
    const grip = await phone.locator('.grip').first().boundingBox();
    assert.ok(grip.width >= 44 && grip.height >= 44, 'the grip is a full-size touch target');
    await shot(phone, 'phone-board');
  });

  await step('phone: a finger on the grip drags the card; at the screen edge the board scrolls to the lane that is off-screen; letting go saves', async () => {
    const name = (await cardsIn(phone, 'รอดำเนินการ'))[0].split('\n')[0];
    const target = mine().statuses[2];
    assert.equal(target.name, 'ผ่อนชำระ');
    const grip = await phone.locator('.lane').first().locator('.grip').first().boundingBox();
    const start = { x: grip.x + 22, y: grip.y + 22 };
    const lanesBox = await phone.locator('.lanes').boundingBox();
    const f = await finger(phone);
    const scrollBefore = await phone.evaluate(() => window.scrollY);
    await f.down(start);
    for (let k = 1; k <= 6; k++) await f.move({ x: start.x + k * 8, y: start.y + k * 6 }); // past the slop: a drag has begun
    assert.equal(await phone.locator('.kcard.ghost').count(), 1);
    // to the right-hand edge of the board and hold there while it scrolls
    for (let x = start.x + 48; x < lanesBox.x + lanesBox.width - 12; x += 30) await f.move({ x, y: start.y + 40 });
    await f.move({ x: lanesBox.x + lanesBox.width - 12, y: start.y + 40 });
    await phone.waitForFunction(() => document.querySelector('.lanes').scrollLeft > 150);
    await phone.waitForFunction(() => document.querySelector('.lane.over')); // a lane the card is not in is now under the finger
    await shot(phone, 'phone-board-dragging');
    // keep going to the very end so the last lane is the one under the finger
    await phone.waitForFunction(() => { const l = document.querySelector('.lanes'); return l.scrollLeft + l.clientWidth >= l.scrollWidth - 1; });
    await f.up();
    await settled(phone);
    assert.equal(await phone.evaluate(() => window.scrollY), scrollBefore, 'the page did not scroll up or down');
    assert.equal(mine().items.find((i) => i.name === name).statusId, target.id, `“${name}” is now in ${target.name} in the sheet`);
    assert.match(await text(phone, '#toast'), new RegExp('ย้าย “' + name + '” ไปสถานะ “ผ่อนชำระ” แล้ว'));
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no sideways page scroll after the drop');
  });

  await step('phone: a tap on the grip opens the status dialog as a bottom sheet; touching the card elsewhere does not start a drag', async () => {
    await phone.locator('.lanes').evaluate((n) => { n.scrollLeft = 0; });
    const writes = statusWrites;
    const first = phone.locator('.lane').first().locator('.kcard').first();
    const box = await first.locator('.t').boundingBox();
    const f = await finger(phone);
    await f.down({ x: box.x + 20, y: box.y + 10 });
    for (let k = 1; k <= 4; k++) await f.move({ x: box.x + 20 + k * 20, y: box.y + 10 });
    assert.equal(await phone.locator('.kcard.ghost').count(), 0, 'only the grip starts a drag on a touch screen');
    await f.up();
    await phone.locator('.lane').first().locator('.grip').first().tap();
    const dlg = phone.getByRole('dialog');
    await dlg.waitFor();
    await phone.waitForTimeout(350);
    const b = await dlg.boundingBox();
    assert.ok(Math.abs(b.y + b.height - PHONE.height) < 2 && b.width === PHONE.width, 'bottom sheet');
    assert.equal(statusWrites, writes);
    await phone.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });
    await f.down({ x: 200, y: 400 });
    await f.cancel();
  });


  /* ---------- phones: tap the status on the item ---------- */
  const row = (p, name) => p.locator('.item.itm', { hasText: name });
  const sheetOptions = (p) => p.locator('[role=dialog] .sopt');

  await step('phone: in the list the status is a button; name and amount on top, then the chip with edit and delete on one line', async () => {
    await phone.reload();
    await phone.waitForSelector('.main');
    await phone.locator('.tabs .tab', { hasText: 'รายการ' }).click();
    await phone.locator('.vt', { hasText: 'รายการ' }).click();
    const rows = await phone.locator('.item.itm').count();
    assert.ok(rows > 5);
    assert.equal(await phone.locator('.stchip').count(), rows, 'an admin can change every row');
    assert.equal(await phone.getByRole('button', { name: /^สถานะ / }).count(), 0, 'the separate "สถานะ" button is gone on a phone');
    const r = row(phone, 'ค่าไฟ');
    assert.equal(await r.locator('.stchip').getAttribute('aria-label'), 'เปลี่ยนสถานะ ค่าไฟ (ตอนนี้ ชำระแล้ว)');
    const title = await r.locator('.t b').boundingBox();
    const amount = await r.locator('.amt').boundingBox();
    const chip = await r.locator('.stchip').boundingBox();
    const edit = await r.getByRole('button', { name: 'แก้ไข ค่าไฟ' }).boundingBox();
    assert.ok(chip.y > title.y + title.height - 2, 'the chip sits under the name');
    assert.ok(Math.abs(amount.y - title.y) < 8 && amount.x > title.x + 60, 'amount is on the name line, at the right');
    assert.ok(Math.abs((chip.y + chip.height / 2) - (edit.y + edit.height / 2)) < 6 && edit.x > chip.x + chip.width, 'edit and delete share the chip line');
    assert.ok(chip.height >= 44 && chip.width >= 44, 'a full-size touch target');
    assert.equal(await phone.locator('.item.itm .tag.exp, .item.itm .tag.inc').first().isVisible(), false, 'the sign and colour of the amount already say income or expense');
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no sideways page scroll');
    await shot(phone, 'phone-list-status-chip');
  });

  await step('phone: tapping the status opens every status as a big row; one tap on another saves at once, closes, and says what it does to the totals', async () => {
    await phone.route('**/rpc/api', async (route) => { await new Promise((r) => setTimeout(r, 400)); await route.continue(); }); // a slow sheet
    const r = row(phone, 'ค่าไฟ');
    await r.locator('.stchip').click();
    const dlg = phone.getByRole('dialog');
    await dlg.waitFor();
    await phone.waitForTimeout(350);
    const b = await dlg.boundingBox();
    assert.ok(Math.abs(b.y + b.height - PHONE.height) < 2 && b.width === PHONE.width, 'a bottom sheet');
    assert.match(await text(phone, '[role=dialog] h2'), /เปลี่ยนสถานะ/);
    assert.match(await text(phone, '[role=dialog] .dlg-b > p'), /“ค่าไฟ” -2,450 บาท/);
    assert.deepEqual(await sheetOptions(phone).locator('b').allInnerTexts(), ['รอดำเนินการ', 'ชำระแล้ว', 'ผ่อนชำระ']);
    assert.deepEqual(await sheetOptions(phone).evaluateAll((n) => n.map((x) => x.getAttribute('aria-checked'))), ['false', 'true', 'false']);
    assert.match(await sheetOptions(phone).nth(1).innerText(), /ตอนนี้/);
    assert.match(await sheetOptions(phone).first().innerText(), /ยังไม่เสร็จ[\s\S]*ไม่นับในยอดสรุป แต่นับในสัดส่วนทุกสถานะ/);
    assert.equal(await phone.evaluate(() => document.activeElement.getAttribute('aria-checked') + ':' + document.activeElement.querySelector('b').textContent), 'true:ชำระแล้ว', 'focus starts on the current status');
    assert.equal(await dlg.getByRole('button', { name: 'บันทึก' }).count(), 0, 'there is no save button to hunt for');
    const heights = await sheetOptions(phone).evaluateAll((n) => n.map((x) => x.getBoundingClientRect().height));
    assert.ok(heights.every((h) => h >= 56), 'every status is a comfortable tap target: ' + heights);
    await shot(phone, 'phone-status-sheet');
    const writes = statusWrites;
    await sheetOptions(phone).first().click(); // รอดำเนินการ
    await dlg.waitFor({ state: 'detached' });
    // the row already shows the new status although the sheet has not answered
    assert.equal(await phone.evaluate(() => Object.keys(window.ZB.S.moving).length), 1);
    assert.match(await r.locator('.stchip').innerText(), /รอดำเนินการ/);
    assert.equal(await r.locator('.stchip').getAttribute('aria-disabled'), 'true', 'locked while it is being saved');
    assert.equal(await r.locator('.amt.off').count(), 1, 'muted, like a bill still to pay');
    await settled(phone);
    assert.equal(statusWrites, writes + 1);
    assert.equal(await statusOfItem('ค่าไฟ'), 'รอดำเนินการ');
    assert.match(await text(phone, '#toast'), /ย้าย “ค่าไฟ” ไปสถานะ “รอดำเนินการ” แล้ว · ไม่นับในยอดสรุป แต่นับในสัดส่วนทุกสถานะ/);
    assert.equal(await phone.evaluate(() => document.activeElement.getAttribute('data-fk')), 'chip-st:' + (await r.locator('.stchip').evaluate((n) => n.getAttribute('data-fk').slice(8))), 'focus is back on the chip');
    assert.equal(await r.locator('.stchip').getAttribute('aria-disabled'), null);
  });

  await step('phone: choosing the status the item already has just closes the sheet; the status filter chips follow a change', async () => {
    const writes = statusWrites;
    const r = row(phone, 'ค่าไฟ');
    await r.locator('.stchip').click();
    await phone.getByRole('dialog').waitFor();
    await sheetOptions(phone).first().click(); // already รอดำเนินการ
    await phone.getByRole('dialog').waitFor({ state: 'detached' });
    await phone.waitForTimeout(300);
    assert.equal(statusWrites, writes, 'nothing to save');
    await r.locator('.stchip').click(); // and put it back
    await phone.getByRole('dialog').waitFor();
    await sheetOptions(phone).nth(1).click();
    await settled(phone);
    assert.equal(await statusOfItem('ค่าไฟ'), 'ชำระแล้ว');
    assert.match(await text(phone, '#toast'), /ไปสถานะ “ชำระแล้ว” แล้ว · นับรวมในยอดสรุป/);
    await phone.unroute('**/rpc/api');
  });

  await step('phone: on the board each card carries the same status button under its text; it moves the card without dragging', async () => {
    await phone.locator('.vt', { hasText: 'กระดาน' }).click();
    await phone.locator('.lane').first().waitFor();
    const card = phone.locator('.kcard', { hasText: 'ค่าไฟ' });
    const cb = await card.boundingBox();
    const chip = await card.locator('.stchip').boundingBox();
    const text = await card.locator('.t').boundingBox();
    assert.ok(chip.y > text.y + text.height - 2 && chip.x >= cb.x + 44, 'the chip sits under the text, clear of the grip');
    assert.ok(chip.x + chip.width <= cb.x + cb.width, 'and inside the card');
    assert.equal(await card.locator('.amt').evaluate((n) => n.getBoundingClientRect().right <= n.closest('.kcard').getBoundingClientRect().right), true);
    await clearToast(phone);
    await phone.evaluate(() => document.querySelector('.lanes').scrollIntoView({ block: 'start' }));
    await shot(phone, 'phone-board-status-chip');
    await card.locator('.stchip').click();
    await phone.getByRole('dialog').waitFor();
    await sheetOptions(phone).nth(2).click(); // ผ่อนชำระ, the lane that is off-screen
    await settled(phone);
    assert.equal(await statusOfItem('ค่าไฟ'), 'ผ่อนชำระ');
    assert.ok((await cardsIn(phone, 'ผ่อนชำระ')).some((t) => t.includes('ค่าไฟ')), 'the card is now in the third lane');
    assert.equal(await phone.locator('.lane').first().locator('.kcard', { hasText: 'ค่าไฟ' }).count(), 0);
    // a tap on the grip opens the same sheet on a phone
    await phone.locator('.kcard', { hasText: 'ค่าไฟ' }).locator('.grip').tap();
    await phone.getByRole('dialog').waitFor();
    assert.equal(await sheetOptions(phone).count(), 3);
    await sheetOptions(phone).nth(1).click(); // back to ชำระแล้ว
    await settled(phone);
    assert.equal(await statusOfItem('ค่าไฟ'), 'ชำระแล้ว');
  });

  await step('desktop: none of this shows on a wide screen: no status button on rows or cards, the "สถานะ" button stays', async () => {
    assert.equal(await board.locator('.stchip').first().isVisible(), false);
    assert.equal(await board.locator('.kchip').first().isVisible(), false);
    await board.locator('.vt', { hasText: 'รายการ' }).click();
    assert.equal(await board.locator('.stchip').first().isVisible(), false);
    assert.ok(await board.getByRole('button', { name: /^สถานะ / }).count() > 5, 'every editable row still has the "สถานะ" button');
    assert.equal(await board.locator('.item.itm .tag.exp, .item.itm .tag.inc').first().isVisible(), true, 'and the income / expense tag');
    await board.locator('.vt', { hasText: 'กระดาน' }).click();
  });

  /* ---------- roles and access ---------- */
  await step('viewer: reads everything, no add / edit / delete anywhere', async () => {
    for (const tab of ['รายการ', 'ประเภท', 'หมวดหมู่', 'สถานะ', 'ผู้ใช้']) {
      await viewer.locator('.pill', { hasText: tab }).click();
      assert.equal(await viewer.getByRole('button', { name: /^\+ เพิ่ม/ }).count(), 0, tab);
      assert.equal(await viewer.getByRole('button', { name: 'นำเข้าจากเดือนอื่น' }).count(), 0, tab + ' (nothing to import for a viewer)');
      assert.equal(await viewer.locator('.act').count(), tab === 'ผู้ใช้' ? 1 : 0, tab + ' (ผู้ใช้: only renaming yourself)');
    }
  });

  await step('member: owner field is fixed to themselves; cannot edit others\' rows', async () => {
    await member.getByRole('button', { name: 'เพิ่มรายการ' }).click();
    assert.equal(await member.locator('#f-ownerId').isDisabled(), true);
    await member.keyboard.press('Escape');
    await member.getByRole('button', { name: 'รายการ', exact: true }).click();
    const editable = await member.locator('.item', { has: member.locator('.act') }).allInnerTexts();
    assert.equal(editable.length, 2, 'only the two rows น้องมิว owns can be changed');
    assert.ok(editable.every((t) => t.includes('น้องมิว')));
    assert.equal(await member.locator('.stchip').count(), 2, 'the status is a button only on their own rows');
    assert.equal(await member.getByRole('button', { name: /^สถานะ / }).count(), 0, 'on a phone the chip replaces the "สถานะ" button');
    const others = await member.locator('.item.itm .tag.st').evaluateAll((n) => n.filter((x) => x.offsetParent !== null).length);
    assert.ok(others > 0, 'rows they cannot change still show their status as plain text');
  });

  await step('board, member: only the cards they own have a grip, and the page says so', async () => {
    await member.locator('.vt', { hasText: 'กระดาน' }).click();
    await member.locator('.lane').first().waitFor();
    const grips = await member.locator('.kcard.can').allInnerTexts();
    assert.equal(grips.length, 2, 'the two items น้องมิว owns');
    assert.ok(grips.every((t) => t.includes('น้องมิว')));
    assert.equal(await member.locator('.grip').count(), 2);
    assert.match(await text(member, '.board-help'), /ย้ายได้เฉพาะรายการของคุณ/);
    const others = await member.locator('.kcard:not(.can)').count();
    assert.ok(others > 0);
    // pressing on somebody else's card does nothing
    const writes = statusWrites;
    const other = await member.locator('.kcard:not(.can) .t').first().boundingBox();
    const f = await finger(member);
    await f.down({ x: other.x + 10, y: other.y + 10 });
    for (let k = 1; k <= 5; k++) await f.move({ x: other.x + 10 + k * 15, y: other.y + 10 });
    await f.up();
    assert.equal(await member.locator('.kcard.ghost').count(), 0);
    assert.equal(statusWrites, writes);
  });

  await step('board, viewer: sees every lane but has no grip and cannot move a card with the mouse either', async () => {
    await viewer.locator('.pill', { hasText: 'รายการ' }).click();
    await viewer.locator('.vt', { hasText: 'กระดาน' }).click();
    await viewer.locator('.lane').first().waitFor();
    assert.equal(await viewer.locator('.grip').count(), 0);
    assert.match(await text(viewer, '.board-help'), /ดูอย่างเดียว/);
    const writes = statusWrites;
    const lanesBefore = JSON.stringify(await laneCards(viewer));
    const name = (await viewer.locator('.lane').first().locator('.kcard .t b').first().innerText());
    await mouseDrag(viewer, name, 'ชำระแล้ว');
    assert.equal(await viewer.locator('.kcard.ghost').count(), 0);
    assert.equal(statusWrites, writes);
    assert.equal(JSON.stringify(await laneCards(viewer)), lanesBefore);
  });

  await step('stranger: told they are not invited, with the email shown and a retry', async () => {
    assert.match(await text(stranger, '.fatal h1'), /ยังไม่ได้รับเชิญ/);
    assert.match(await text(stranger, '.fatal'), /stranger@gmail\.com/);
    assert.equal(await stranger.getByRole('button', { name: 'ลองอีกครั้ง' }).count(), 1);
    await shot(stranger, 'phone-not-invited');
  });

  /* ---------- responsive sweep ---------- */
  await step('responsive: no sideways scrolling, 44px touch targets, from 320 to 1920 wide', async () => {
    const page = await open(browser, url, 'por@gmail.com', { width: 1280, height: 900 });
    let filtered = false;
    for (const width of [320, 360, 390, 414, 600, 720, 721, 768, 820, 1024, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      for (const tab of ['ภาพรวม', 'รายการ', 'ประเภท', 'หมวดหมู่', 'สถานะ', 'ผู้ใช้', 'ครอบครัว']) {
        const nav = width <= 720
          ? async () => {
            if (['ประเภท', 'สถานะ', 'ผู้ใช้', 'ครอบครัว'].includes(tab)) {
              await page.getByRole('button', { name: 'เพิ่มเติม' }).click();
              await page.locator('.more button', { hasText: tab }).click();
            } else {
              await page.locator('.tabs .tab', { hasText: tab }).click();
            }
          }
          : () => page.locator('.pill', { hasText: tab }).click();
        await nav();
        if (tab === 'รายการ' && !filtered) {
          await page.locator('[data-fk="filter:owner"]').selectOption({ index: 1 }); // keeps the "clear" button on screen too
          filtered = true;
        }
        const check = async (label) => {
          const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert.ok(over <= 0, `${label} @${width}: page is ${over}px wider than the screen`);
          const small = await page.evaluate(() => Array.from(document.querySelectorAll('button, a.skip, select, input'))
            .filter((n) => n.offsetParent !== null && !n.closest('.skip'))
            .map((n) => ({ n: (n.getAttribute('aria-label') || n.textContent || n.id).trim().slice(0, 20), h: n.getBoundingClientRect().height, w: n.getBoundingClientRect().width }))
            .filter((b) => b.h < 43.5 || b.w < 43.5));
          assert.deepEqual(small, [], `${label} @${width}: targets under 44px`);
        };
        await check(tab);
        if (tab === 'รายการ') { // the same page as swimlanes: wide lanes on a desktop, a swipeable row on a phone
          await page.locator('.vt', { hasText: 'กระดาน' }).click();
          await page.locator('.lane').first().waitFor();
          await check('กระดาน');
          if ([320, 768, 1920].includes(width)) await shot(page, `responsive-board-${width}`);
          await page.locator('.vt', { hasText: 'รายการ' }).click();
        }
      }
      if ([320, 768, 1920].includes(width)) await shot(page, `responsive-${width}`);
    }
  });

  await step('no script errors in any session', async () => {
    const all = [phone, desk, board, viewer, member, stranger].flatMap((p) => p.errors);
    assert.deepEqual(all.filter((e) => !/403|Failed to load resource/.test(e)), []);
  });

  await browser.close();
  server.close();
  for (const [status, name] of results) console.log(`${status === 'ok' ? '✓' : '✗'} ${name}`);
  console.log(`\n${results.filter((r) => r[0] === 'ok').length}/${results.length} passed · screenshots in ${path.relative(process.cwd(), SHOTS)}/`);
})();
