import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Locale } from '../shared/api.js';

/** Preferences only. Business data belongs to the encrypted database. */
export class Settings {
  private readonly file: string;
  private current: Locale = 'ar';

  constructor(userData: string) {
    this.file = path.join(userData, 'settings.json');
    try {
      if ((JSON.parse(readFileSync(this.file, 'utf8')) as { locale?: unknown }).locale === 'ckb') this.current = 'ckb';
    } catch {
      // The first start, or a damaged file: the defaults are fine.
    }
  }

  get locale(): Locale {
    return this.current;
  }

  set locale(value: Locale) {
    this.current = value;
    writeFileSync(this.file, JSON.stringify({ locale: value }));
  }
}
