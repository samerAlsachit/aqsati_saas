import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { executable, ShopApp } from '../support/app.js';
import { StubServer } from '../support/stub-server.js';

// docs/testing.md section 4, the Electron table: what protects the data of one computer.
const server = new StubServer();
const userData = mkdtempSync(path.join(tmpdir(), 'aqsati-app-'));
let app: ShopApp;

beforeAll(async () => {
  await server.start();
  app = await ShopApp.start(userData, { server: server.url });
  await app.link(server.linkCode);
});
afterAll(async () => {
  await app?.kill();
  await server.stop();
  rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** The bridge as the screens see it. */
const ask = <T>(name: string, input?: unknown): Promise<T> =>
  app.page.evaluate(([n, i]) => (globalThis as never as { aqsati: Record<string, (input: unknown) => Promise<unknown>> }).aqsati[n as string]!(i), [name, input] as const) as Promise<T>;

/** What a power cut or a damaged profile does to Chromium's own file, which holds the key that protects ours. */
it.each([
  ['is killed at once after linking', () => undefined],
  ['loses the "Local State" file', (folder: string) => rmSync(path.join(folder, 'Local State'))],
  ['finds a damaged "Local State" file', (folder: string) => writeFileSync(path.join(folder, 'Local State'), '{"os_cry')],
  ['finds another key in "Local State"', (folder: string) => writeFileSync(path.join(folder, 'Local State'), '{"os_crypt":{"encrypted_key":"RFBBUEkBAAAA"}}')],
])('opens its data again when it %s', async (_name, damage) => {
  await app.kill();
  damage(userData);
  app = await ShopApp.start(userData, { server: server.url });
  await app.page.waitForSelector('.people');
});

it('gives the window no Node, no other request and no internet', async () => {
  const seen = await app.page.evaluate(async () => {
    const w = globalThis as never as Record<string, unknown> & { open(url: string): unknown; aqsati: object };
    const attempt = async (work: () => unknown) => {
      try {
        await work();
        return 'worked';
      } catch {
        return 'refused';
      }
    };
    return {
      node: [typeof w.require, typeof w.process, typeof w.module, typeof w.Buffer], bridge: Object.keys(w.aqsati).sort(),
      // In a timer, because the test tool switches the policy off for the code it injects.
      evaluated: await new Promise((resolve) => setTimeout(() => void attempt(() => (0, eval)('1 + 1')).then(resolve))), fetched: await attempt(() => fetch('https://example.com/')), stub: await attempt(() => fetch('http://127.0.0.1:1/')), opened: w.open('https://example.com/') === null,
    };
  });
  expect(seen).toEqual({
    node: ['undefined', 'undefined', 'undefined', 'undefined'],
    bridge: ['appState', 'createCustomer', 'createPayment', 'endSession', 'getCustomer', 'linkDevice', 'listAttention', 'onChange', 'recentPayments', 'resolveAttention', 'reversePayment', 'searchCustomers', 'setLocale', 'startSession', 'updateCustomer'],
    evaluated: 'refused', fetched: 'refused', stub: 'refused', opened: true,
  });
  const contract = server.ids.contract;
  for (const [name, input] of [['getCustomer', { id: "' OR 1=1 --" }], ['getCustomer', {}], ['createPayment', { contractId: contract, amount: 83_250 }], ['createPayment', { contractId: contract, amount: '1', userId: server.ids.owner }], ['searchCustomers', undefined], ['setLocale', { locale: 'en' }]] as const) {
    expect([name, input, await ask(name, input)]).toEqual([name, input, { ok: false, code: 'INPUT_INVALID' }]);
  }
  for (const amount of ['0', '-5', '12.5', '1e6', 'abc', '']) expect([amount, await ask('createPayment', { contractId: contract, amount })]).toEqual([amount, { ok: false, code: 'AMOUNT_INVALID' }]);
  await app.page.evaluate(() => void ((globalThis as never as { location: { href: string } }).location.href = 'https://example.com/'));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(app.page.url()).toBe('app://shop/index.html');
});

it('lets a cashier collect but not reverse, and nobody without choosing an employee', async () => {
  await ask('startSession', { userId: server.ids.owner });
  await ask('createPayment', { contractId: server.ids.contract, amount: '1000' });
  const { value } = await ask<{ value: { id: string; kind: string; reversed: number }[] }>('recentPayments');
  const paymentId = value.find((p) => p.kind === 'payment' && !p.reversed)!.id;
  await ask('startSession', { userId: server.ids.cashier });
  expect(await ask('reversePayment', { paymentId, reason: 'x' })).toEqual({ ok: false, code: 'MANAGER_ONLY' });
  await ask('endSession');
  expect(await ask('createPayment', { contractId: server.ids.contract, amount: '1000' })).toEqual({ ok: false, code: 'NO_EMPLOYEE' });
  await ask('startSession', { userId: server.ids.cashier });
});

it('runs once: a second start leaves and the first keeps working', async () => {
  const second = spawn(executable, [`--user-data-dir=${userData}`], { stdio: 'ignore' });
  const code = await new Promise((resolve) => second.once('exit', resolve));
  expect(code).toBe(0);
  expect((await ask<{ ok: boolean }>('appState')).ok).toBe(true);
});
