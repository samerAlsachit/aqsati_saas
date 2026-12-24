import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, protocol, session, type IpcMainInvokeEvent } from 'electron';
import { requestNames, type RequestName } from '../shared/api.js';
import ar from '../renderer/i18n/ar.json';
import ckb from '../renderer/i18n/ckb.json';
import { DeviceStore } from './device-store.js';
import { restoreWrappingKey } from './keyring.js';
import { requestSchemas } from './requests.js';
import { Settings } from './settings.js';
import { errorCode, Shop } from './shop.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const rendererDirectory = path.join(here, '../renderer');
const origin = 'app://shop';
const developmentUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;

const contentSecurityPolicy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'", "connect-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

const contentTypes: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);

// One known folder, whatever the package is called. Uninstalling never touches it.
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', path.join(app.getPath('appData'), 'AqsatiOnline'));

let window: BrowserWindow | null = null;

/** Two copies would share one receipt counter, so the second one only shows the first. */
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  restoreWrappingKey(app.getPath('userData'));
  void app.whenReady().then(run);
}

async function run(): Promise<void> {
  serveScreens();
  const settings = new Settings(app.getPath('userData'));
  const shop = new Shop(new DeviceStore(app.getPath('userData')), {
    appVersion: app.getVersion(),
    defaultServer: process.env.AQSATI_SERVER ?? 'http://127.0.0.1:56060',
    workerUrl: pathToFileURL(path.join(here, 'worker.js')),
    settings,
    changed: (kind) => window?.webContents.send('changed', kind),
  });
  await shop.start();
  for (const name of requestNames) ipcMain.handle(name, (event, input: unknown) => answer(shop, event, name, input));
  createWindow(shop, settings);
}

async function answer(shop: Shop, event: IpcMainInvokeEvent, name: RequestName, input: unknown): Promise<unknown> {
  const sender = event.senderFrame?.url ?? '';
  if (!sender.startsWith(`${origin}/`) && !(developmentUrl && sender.startsWith(developmentUrl))) return { ok: false, code: 'FORBIDDEN' };
  const parsed = requestSchemas[name].safeParse(input);
  if (!parsed.success) return { ok: false, code: 'INPUT_INVALID' };
  try {
    return { ok: true, value: await (shop.handlers[name] as (input: unknown) => Promise<unknown>)(parsed.data) };
  } catch (error) {
    return { ok: false, code: errorCode(error) };
  }
}

/** The screens come from the program's own folder, and they can load nothing from anywhere else. */
function serveScreens(): void {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    const file = path.normalize(path.join(rendererDirectory, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
    if (url.host !== 'shop' || !file.startsWith(rendererDirectory + path.sep)) return new Response(null, { status: 404 });
    const body = await readFile(file).catch(() => null);
    if (!body) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(body), {
      headers: { 'Content-Type': contentTypes[path.extname(file)] ?? 'application/octet-stream', 'Content-Security-Policy': contentSecurityPolicy, 'X-Content-Type-Options': 'nosniff' },
    });
  });
  const { defaultSession } = session;
  defaultSession.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
  defaultSession.setPermissionCheckHandler(() => false);
  if (!developmentUrl) defaultSession.webRequest.onBeforeRequest((details, done) => done({ cancel: !/^(app:\/\/shop\/|devtools:|data:)/.test(details.url) }));
}

function createWindow(shop: Shop, settings: Settings): void {
  window = new BrowserWindow({
    width: 1280, height: 820, minWidth: 960, minHeight: 640, show: false, autoHideMenuBar: true, backgroundColor: '#f3f5f4', title: ar['app.name'],
    webPreferences: { preload: path.join(here, '../preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false, devTools: !app.isPackaged },
  });
  window.removeMenu();
  window.once('ready-to-show', () => window?.show());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());

  let leaving = false;
  window.on('close', (event) => {
    if (leaving) return;
    event.preventDefault();
    void (async () => {
      const pending = await shop.pendingCount().catch(() => 0);
      if (pending > 0) {
        const words = settings.locale === 'ckb' ? ckb : ar;
        const { response } = await dialog.showMessageBox(window!, {
          type: 'warning', title: words['app.name'], message: words['exit.pending'].replace('{count}', String(pending)), detail: words['exit.detail'],
          buttons: [words['exit.stay'], words['exit.leave']], defaultId: 0, cancelId: 0, noLink: true,
        });
        if (response === 0) return;
      }
      leaving = true;
      await shop.close().catch((error: unknown) => console.error(error));
      window?.destroy();
      app.quit();
    })();
  });
  void window.loadURL(developmentUrl ?? `${origin}/index.html`);
}
