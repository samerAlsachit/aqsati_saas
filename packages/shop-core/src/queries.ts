import { normalizeSearch } from '@aqsati/contracts';
import type { LocalDatabase } from './database.js';

export interface CustomerRow {
  id: string;
  full_name: string;
  address: string | null;
  phones: string | null;
}

/** Every word must match a part of the name or of a phone number. */
export async function searchCustomers(db: LocalDatabase, text: string, limit = 50): Promise<CustomerRow[]> {
  const words = normalizeSearch(text).split(' ').filter(Boolean).slice(0, 8);
  const params: unknown[] = [];
  const filters = words.map((word) => {
    // 0770... is stored as +964770...
    params.push(`%${(/^0\d{3,}$/.test(word) ? word.slice(1) : word).replace(/[\\%_]/g, '\\$&')}%`);
    return `c.id IN (SELECT customer_id FROM customer_search WHERE norm LIKE ? ESCAPE '\\')`;
  });
  return db.getAll<CustomerRow>(
    `SELECT c.id, c.full_name, c.address,
            (SELECT group_concat(p.phone_e164, ' ') FROM customer_phones p WHERE p.customer_id = c.id AND p.active = 1) AS phones
     FROM customers c WHERE c.archived = 0 ${filters.map((f) => `AND ${f}`).join(' ')} ORDER BY c.full_name, c.id LIMIT ?`, [...params, limit],
  );
}
