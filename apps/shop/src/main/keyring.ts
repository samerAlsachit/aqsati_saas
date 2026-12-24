import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import path from 'node:path';

/**
 * On Windows safeStorage encrypts with a key that Chromium keeps in "Local State",
 * itself protected by Windows (DPAPI). Chromium writes that file about ten seconds
 * after the first start, and replaces a damaged one with a new key. Either would
 * leave the shop's database closed for ever, so we keep our own copy of that key,
 * still protected by Windows.
 */
const localState = (userData: string) => path.join(userData, 'Local State');

function read(file: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function keyIn(state: Record<string, unknown>): string | null {
  const key = (state.os_crypt as { encrypted_key?: unknown } | undefined)?.encrypted_key;
  return typeof key === 'string' && key.length > 0 ? key : null;
}

/** The whole file reaches the disk, or the old one stays. */
export function writeDurably(file: string, text: string): void {
  const temporary = `${file}.new`;
  const handle = openSync(temporary, 'w');
  try {
    writeSync(handle, text);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  renameSync(temporary, file);
}

/** Waits until Chromium has written its key. Null when it does not. */
export async function readWrappingKey(userData: string, timeoutMs = 30_000): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const key = keyIn(read(localState(userData)));
    if (key || Date.now() > deadline) return key;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Must run before Chromium reads "Local State", so before the app is ready. */
export function restoreWrappingKey(userData: string): void {
  const kept = read(path.join(userData, 'device.json')).wrappingKey;
  if (typeof kept !== 'string') return;
  const state = read(localState(userData));
  if (keyIn(state) === kept) return;
  writeDurably(localState(userData), JSON.stringify({ ...state, os_crypt: { ...(state.os_crypt as object | undefined), encrypted_key: kept } }));
}
