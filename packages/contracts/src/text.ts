/**
 * Text used only for searching, never for display: one form for the letters that
 * people type in different ways, in Arabic and Kurdish.
 */
export function normalizeSearch(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u0610-\u061a\u064b-\u065f\u0670\u0640\u200c-\u200f]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ىیېۍێ]/g, 'ي')
    .replace(/ئ/g, 'ي')
    .replace(/[ؤۆۇ]/g, 'و')
    .replace(/[ةەہھ]/g, 'ه')
    .replace(/ء/g, '')
    .replace(/[کڪ]/g, 'ك')
    .replace(/ڕ/g, 'ر')
    .replace(/ڵ/g, 'ل')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Accepts an Iraqi mobile the way people write it, or any number in international form. */
export function normalizePhone(text: string): string | null {
  const plain = normalizeSearch(text).replace(/[\s()-]/g, '').replace(/^00/, '+');
  if (/^07\d{9}$/.test(plain)) return `+964${plain.slice(1)}`;
  if (/^7\d{9}$/.test(plain)) return `+964${plain}`;
  if (/^9647\d{9}$/.test(plain)) return `+${plain}`;
  return /^\+[1-9]\d{7,14}$/.test(plain) ? plain.replace(/^\+9640/, '+964') : null;
}
