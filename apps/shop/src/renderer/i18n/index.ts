import { createContext, useContext } from 'react';
import { formatMinor, type Currency } from '@aqsati/money-core';
import type { Locale } from '../../shared/api.js';
import ar from './ar.json';
import ckb from './ckb.json';

export type Key = keyof typeof ar;
const words: Record<Locale, Record<Key, string>> = { ar, ckb };

export const LocaleContext = createContext<Locale>('ar');

export interface Words {
  t: (key: Key, values?: Record<string, string | number>) => string;
  /** Text for a code from the server or the main process. */
  code: (group: 'error' | 'rejection' | 'review' | 'op' | 'role', code: string) => string;
  money: (minor: bigint | string | number, currency: Currency) => string;
}

export function wordsOf(locale: Locale): Words {
  const list = words[locale];
  const t: Words['t'] = (key, values = {}) => list[key].replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));
  return {
    t,
    code: (group, code) => (list as Record<string, string>)[`${group}.${code}`] ?? (group === 'op' ? t('op.unknown') : group === 'error' ? t('error.UNEXPECTED') : code),
    // The isolate keeps the minus sign on the left of the number.
    money: (minor, currency) => `\u2066${formatMinor(BigInt(minor), currency)}\u2069 ${t(`currency.${currency}`)}`,
  };
}

export const useWords = (): Words => wordsOf(useContext(LocaleContext));

const instant = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Stored in UTC, shown in Baghdad time. */
export const showInstant = (iso: string): string => instant.format(new Date(iso)).replace(',', '');
export const showDate = (day: string): string => day.split('-').reverse().join('/');
