import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { ShopApp } from '../support/app.js';
import { StubServer } from '../support/stub-server.js';

// docs/testing.md section 4, the Electron table, against the packaged program.
let server: StubServer;
let userData: string;
let app: ShopApp;
let running = true;
const folders: string[] = [];

/** One program and its data for all tests, in order, like one shop computer over some days. */
beforeAll(async () => {
  server = new StubServer();
  await server.start();
  userData = mkdtempSync(path.join(tmpdir(), 'aqsati-app-'));
  folders.push(userData);
  app = await ShopApp.start(userData, { server: server.url });
});
afterAll(async () => {
  if (running) await app?.kill();
  await server?.stop().catch(() => undefined);
  for (const folder of folders) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
afterEach(async (context) => {
  if (context.task.result?.state === 'fail' && process.env.SHOTS) await app.page.screenshot({ path: path.join(process.env.SHOTS, `${context.task.id}.png`) }).catch(() => undefined);
});

const text = (selector: string) => app.page.locator(selector).innerText();
const collect = async () => {
  await app.page.keyboard.press('Escape');
  await app.page.keyboard.type('0770123');
  await app.page.waitForFunction(() => (globalThis as never as { document: { querySelectorAll(s: string): { length: number } } }).document.querySelectorAll('.rows li').length === 1);
  await app.page.keyboard.press('ArrowDown');
  await app.page.waitForSelector('.detail button.primary');
  await app.page.keyboard.press('Enter');
  await app.page.keyboard.press('Enter');
  await app.page.waitForSelector('dialog .amount');
  await app.page.keyboard.press('Enter');
  const receipt = await app.page.locator('[data-testid=receipt]').innerText();
  await app.page.keyboard.press('Enter');
  await app.page.waitForSelector('dialog', { state: 'detached' });
  return receipt;
};
/** The bridge as the screens see it. */
const ask = <T>(name: string, input?: unknown): Promise<T> =>
  app.page.evaluate(([n, i]) => (globalThis as never as { aqsati: Record<string, (input: unknown) => Promise<unknown>> }).aqsati[n as string]!(i), [name, input] as const) as Promise<T>;
/** The server has this many operations, and the program knows it. */
const uploaded = async (count: number, timeout = 20_000) => {
  await expect.poll(() => server.received.length, { timeout }).toBe(count);
  await app.page.waitForSelector('.status[data-pending="0"][data-online=true]', { timeout });
};
const restart = async () => {
  await app.kill();
  app = await ShopApp.start(userData, { server: server.url });
};

it('refuses a wrong link code, then links, downloads and lets an employee in', async () => {
  await app.page.locator('input').first().fill('WRONG');
  await app.page.keyboard.press('Enter');
  expect(await text('[role=alert]')).toBe('رمز الربط غير صحيح.');
  await app.link(server.linkCode);
  await app.signIn('cashier');
  expect(await app.page.locator('html').getAttribute('dir')).toBe('rtl');
  await app.page.waitForSelector('.status[data-online=true]');
});

it('collects a payment with the keyboard only, and the server receives it once', async () => {
  expect(await collect()).toBe('B1-D1-000001');
  await uploaded(1);
  const payment = server.received.filter((r) => r.op_type === 'payment.create');
  expect(payment).toHaveLength(1);
  expect(payment[0]!.changes[0]!.data).toMatchObject({ amount_minor: 83_250, currency: 'IQD', receipt_no: 'B1-D1-000001', actor_user_id: server.ids.cashier });
  expect(await text('.figures strong')).toContain('915,750');
});

it('does not collect while Enter is held down from the step before', async () => {
  await app.page.locator('.detail button.primary').click();
  await app.page.waitForSelector('dialog .amount');
  await app.page.keyboard.down('Enter');
  await app.page.keyboard.up('Enter');
  await app.page.waitForSelector('[data-testid=receipt]');
  await app.page.keyboard.press('Enter');
  await app.page.locator('.detail button.primary').focus();
  // The first press opens the dialog. The rest are repeats of the same key.
  for (let i = 0; i < 6; i++) await app.page.keyboard.down('Enter');
  await app.page.keyboard.up('Enter');
  await app.page.waitForSelector('dialog .amount');
  expect(await app.page.locator('[data-testid=receipt]').count()).toBe(0);
  await app.page.keyboard.press('Escape');
  expect((await ask<{ value: unknown[] }>('recentPayments')).value).toHaveLength(2);
});

it('starts and works completely without internet after a restart', async () => {
  await uploaded(2);
  await server.stop();
  await restart();
  await app.signIn('cashier');
  await app.page.keyboard.press('F2');
  await app.page.locator('dialog input').first().fill('زبون بدون إنترنت');
  await app.page.locator('dialog input[type=tel]').fill('07809998877');
  await app.page.keyboard.press('Enter');
  await app.page.waitForSelector('dialog', { state: 'detached' });
  expect(await text('.detail h1')).toBe('زبون بدون إنترنت');
  expect(await collect()).toBe('B1-D1-000003');
  await app.page.waitForSelector('.status[data-pending="2"][data-online=false]');
  expect(await text('.status')).toContain('بدون إنترنت');
});

it('asks before leaving while operations wait to be sent', async () => {
  expect(await app.close(2_000)).toBe(null);
  expect(await ask('appState')).toMatchObject({ ok: true, value: { status: { pending: 2 } } });
});

it('keeps the waiting operations after it is killed and opened again', async () => {
  await restart();
  await app.signIn('owner');
  await app.page.waitForSelector('.status[data-pending="2"]');
  await app.page.keyboard.type('بدون انترنت');
  await app.page.waitForSelector('.rows li');
  expect(await text('.rows')).toContain('زبون بدون إنترنت');
});

it('reverses a payment as the owner, and the list shows it at once', async () => {
  await app.page.keyboard.press('F3');
  await app.page.waitForSelector('.page tbody tr');
  expect(await app.page.locator('.page tbody tr').count()).toBe(3);
  await app.page.locator('.page tbody button').first().click();
  await app.page.keyboard.type('خطأ بالمبلغ');
  await app.page.keyboard.press('Enter');
  await app.page.waitForFunction(() => (globalThis as never as { document: { querySelectorAll(s: string): { length: number } } }).document.querySelectorAll('.page tbody tr').length === 4);
  expect(await text('.page tbody tr >> nth=0')).toContain('B1-D1-000004');
  expect(await app.page.locator('.page tbody tr.undone').count()).toBe(2);
});

it('leaves no readable data, key or link code on the disk', async () => {
  const marks = ['SQLite format 3', 'CREATE TABLE', 'زبون بدون إنترنت', '9647809998877', 'client_operations', server.linkCode, 'databaseKey'];
  const files = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(path.join(directory, f.name)) : [path.join(directory, f.name)]));
  let read = 0;
  for (const file of files(userData)) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(file);
    } catch {
      continue; // Chromium locks a few of its own files.
    }
    // Chromium has its own SQLite files. The business data must not be in them either.
    const looking = file.includes(`${path.sep}data${path.sep}`) || file.endsWith('device.json') ? marks : marks.slice(2);
    for (const mark of looking) expect([file, mark, bytes.includes(mark)]).toEqual([file, mark, false]);
    if (/shop\.db(-wal)?$|device\.json$/.test(file)) read++;
  }
  expect(read).toBe(3);
});

it('keeps every confirmed payment when it is killed again and again while saving', async () => {
  const confirmed: string[] = [];
  for (let round = 0; round < 4; round++) {
    await ask('startSession', { userId: server.ids.cashier });
    await app.page.exposeFunction('confirmed', (receipt: string) => void confirmed.push(receipt));
    await app.page.evaluate((contractId) => {
      const w = globalThis as never as { confirmed(r: string): Promise<void>; aqsati: { createPayment(i: object): Promise<{ ok: true; value: { receiptNo: string } }> } };
      void (async () => {
        for (;;) await w.confirmed((await w.aqsati.createPayment({ contractId, amount: '250' })).value.receiptNo);
      })();
    }, server.ids.contract);
    await new Promise((resolve) => setTimeout(resolve, 700 + round * 83));
    await restart();
  }
  expect(confirmed.length).toBeGreaterThan(20);
  await ask('startSession', { userId: server.ids.cashier });
  const status = (await ask<{ value: { status: { pending: number } } }>('appState')).value.status;

  // The internet comes back: everything is sent, in order, and nothing twice.
  await server.start();
  await uploaded(2 + status.pending, 60_000);
  const receipts = server.received.flatMap((r) => r.changes.filter((c) => c.table === 'payments').map((c) => c.data.receipt_no as string));
  expect(receipts).toEqual(receipts.map((_, i) => `B1-D1-${String(i + 1).padStart(6, '0')}`));
  expect(receipts).toEqual(expect.arrayContaining(confirmed));
  expect(server.received.map((r) => r.device_seq)).toEqual(server.received.map((_, i) => i + 1));
});

it('shows a review from the server and lets a manager close it', async () => {
  server.add('review_items', server.ids.box, { operation_id: server.ids.box, device_id: server.ids.device, collector_user_id: null, type: 'NEGATIVE_STOCK', severity: 'normal', entity_table: 'products', entity_id: server.ids.box, customer_id: null, details: '{"qty":-1}', received_at: new Date().toISOString(), server_seq: 1 });
  server.publish();
  await ask('startSession', { userId: server.ids.manager });
  await app.page.locator('.status button.end').click();
  expect(await text('.item h2')).toContain('بيعت كمية أكثر من الموجود');
  await app.page.locator('.item form button').click();
  await app.page.waitForSelector('.item', { state: 'detached' });
  await expect.poll(() => server.received.at(-1)!.op_type).toBe('review.resolve');
  expect(await text('.page')).toContain('لا يوجد ما يحتاج مراجعة.');
});

it('changes to Kurdish and remembers it', async () => {
  await app.page.locator('.language').click();
  await app.page.waitForSelector('html[lang=ckb]');
  await restart();
  await app.page.waitForSelector('html[lang=ckb]');
  expect(await text('h1')).toBe('ئێستا کێ کار دەکات؟');
  // Nothing is waiting, so it closes without a question.
  expect(await app.close(10_000)).toBe(0);
  running = false;
});
