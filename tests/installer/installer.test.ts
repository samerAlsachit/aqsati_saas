import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ShopApp } from '../support/app.js';
import { StubServer } from '../support/stub-server.js';

// The computer of a shop over its life: install, sell offline, update, uninstall, install again.
if (!process.env.CI) throw new Error('This test installs and removes the real program. Run it only on a CI computer.');

const programs = path.join(process.env.LOCALAPPDATA!, 'Programs', 'aqsati-online');
const exe = path.join(programs, 'AqsatiOnline.exe');
const userData = path.join(process.env.APPDATA!, 'AqsatiOnline');
const { version } = JSON.parse(readFileSync('apps/shop/package.json', 'utf8')) as { version: string };
const server = new StubServer();
let app: ShopApp | null = null;

const install = (v: string) => execFileSync(path.resolve(`release/AqsatiOnline-Setup-${v}.exe`), ['/S'], { timeout: 120_000 });
const installedVersion = () => (JSON.parse(readFileSync(path.join(programs, 'resources/app/package.json'), 'utf8')) as { version: string }).version;
const start = async () => (app = await ShopApp.start(userData, { server: server.url, exe, ownFolder: true }));
const collect = (contractId: string) =>
  app!.page.evaluate((id) => (globalThis as never as { aqsati: { createPayment(i: object): Promise<{ value: { receiptNo: string } }> } }).aqsati.createPayment({ contractId: id, amount: '1000' }), contractId).then((a) => a.value.receiptNo);

beforeAll(async () => {
  expect(existsSync(userData)).toBe(false);
  await server.start();
});
afterAll(async () => {
  await app?.kill();
  await server.stop();
});

it('installs the older version, links and sells without internet', async () => {
  install('0.0.9');
  expect(installedVersion()).toBe('0.0.9');
  await start();
  await app!.link(server.linkCode);
  await app!.signIn('cashier');
  await app!.page.waitForSelector('.status[data-online=true]');
  await server.stop();
  expect(await collect(server.ids.contract)).toBe('B1-D1-000001');
  await app!.kill();
});

it('updates to the new version and keeps the operations that were not sent', async () => {
  install(version);
  expect(installedVersion()).toBe(version);
  await start();
  await app!.signIn('cashier');
  await app!.page.waitForSelector('.status[data-pending="1"]');
  expect(await collect(server.ids.contract)).toBe('B1-D1-000002');
  await app!.kill();
});

it('uninstalling removes the program but never the data', async () => {
  execFileSync(path.join(programs, readdirSync(programs).find((f) => /^Uninstall.*\.exe$/.test(f))!), ['/S']);
  await expect.poll(() => existsSync(exe), { timeout: 60_000 }).toBe(false);
  expect(existsSync(path.join(userData, 'data', 'shop.db'))).toBe(true);
  expect(existsSync(path.join(userData, 'device.json'))).toBe(true);
});

it('works again after a new installation, and the server gets every payment once', async () => {
  install(version);
  // The worst case for the key, in the folder of a real installation (ADR-0017).
  rmSync(path.join(userData, 'Local State'));
  await start();
  await app!.signIn('cashier');
  await app!.page.waitForSelector('.status[data-pending="2"]');
  expect(await collect(server.ids.contract)).toBe('B1-D1-000003');
  await server.start();
  await expect.poll(() => server.received.length, { timeout: 60_000 }).toBe(3);
  await app!.page.waitForSelector('.status[data-pending="0"]');
  expect(server.received.map((r) => [r.changes[0]!.data.receipt_no, r.app_version])).toEqual([['B1-D1-000001', '0.0.9'], ['B1-D1-000002', version], ['B1-D1-000003', version]]);
});
