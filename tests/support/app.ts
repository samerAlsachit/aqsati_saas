import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';

export const executable = process.env.AQSATI_EXE ?? path.resolve('release/win-unpacked/AqsatiOnline.exe');

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs the packaged program and drives its real window. */
export class ShopApp {
  readonly process: ChildProcess;
  readonly page: Page;
  readonly userData: string;
  private readonly browser: Browser;

  private constructor(child: ChildProcess, browser: Browser, page: Page, userData: string) {
    this.process = child;
    this.browser = browser;
    this.page = page;
    this.userData = userData;
  }

  /** `ownFolder` lets the program use the folder it has on a real computer, which `userData` must then name. */
  static async start(userData: string, { server, exe = executable, ownFolder = false }: { server?: string; exe?: string; ownFolder?: boolean } = {}): Promise<ShopApp> {
    const portFile = path.join(userData, 'DevToolsActivePort');
    rmSync(portFile, { force: true });
    const child = spawn(exe, ['--remote-debugging-port=0', ...(ownFolder ? [] : [`--user-data-dir=${userData}`])], { env: { ...process.env, ...(server ? { AQSATI_SERVER: server } : {}) }, stdio: process.env.DEBUG_APP ? 'inherit' : 'ignore' });
    try {
      return await ShopApp.attach(child, portFile, userData);
    } catch (error) {
      child.kill('SIGKILL');
      throw error;
    }
  }

  private static async attach(child: ChildProcess, portFile: string, userData: string): Promise<ShopApp> {
    const deadline = Date.now() + 40_000;
    let address: string[] = [];
    while (address.length < 2) {
      if (child.exitCode !== null) throw new Error(`the program ended with ${child.exitCode}`);
      if (Date.now() > deadline) throw new Error('the program did not start');
      await wait(100);
      try {
        address = readFileSync(portFile, 'utf8').split('\n');
      } catch {
        // Not written yet, or being written now.
      }
    }
    const [port, socket] = address;
    const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`);
    const context = browser.contexts()[0]!;
    let page: Page | undefined;
    while (!(page = context.pages().find((p) => p.url().startsWith('app://')))) {
      if (Date.now() > deadline) throw new Error('the window did not open');
      await wait(100);
    }
    page.setDefaultTimeout(20_000);
    await page.waitForSelector('#root > *');
    return new ShopApp(child, browser, page, userData);
  }

  async link(code: string): Promise<void> {
    await this.page.locator('input').first().fill(code);
    await this.page.keyboard.press('Enter');
    // The first link waits until Windows' key is safely on the disk, about ten seconds after the first start.
    await this.page.waitForSelector('.people', { timeout: 45_000 });
  }

  /** By role, because the order of the list is owner, manager, cashier. */
  async signIn(role: 'owner' | 'manager' | 'cashier'): Promise<void> {
    await this.page.locator('.people button').nth(['owner', 'manager', 'cashier'].indexOf(role)).click();
    await this.page.waitForSelector('.split');
  }

  pending(): Promise<number> {
    return this.page.locator('.status').getAttribute('data-pending').then(Number);
  }

  /** Closes the window as a person does, and waits a moment for the program to end. */
  async close(waitMs: number): Promise<number | null> {
    const ended = new Promise<void>((resolve) => this.process.once('exit', () => resolve()));
    // Without /F, Windows sends the same message as the X button.
    execFile('taskkill', ['/PID', String(this.process.pid)], () => undefined);
    await Promise.race([ended, wait(waitMs)]);
    return this.process.exitCode;
  }

  /** Like pulling the plug on the program: no event, no cleanup. */
  async kill(): Promise<void> {
    const ended = new Promise((resolve) => this.process.once('exit', resolve));
    this.process.kill('SIGKILL');
    if (this.process.exitCode === null && this.process.signalCode === null) await ended;
    await this.browser.close().catch(() => undefined);
    await wait(300);
  }
}
