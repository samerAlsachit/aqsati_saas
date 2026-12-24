import { normalizeSearch, syncedTables } from '@aqsati/contracts';
import type { LocalDatabase } from './database.js';

/** Calls `listener` after local writes, downloads and finished uploads. The SDK reports nothing unless the tables are named. */
export function watchChanges(db: LocalDatabase, listener: () => void): () => void {
  return db.onChange({ onChange: listener }, { tables: [...Object.keys(syncedTables), 'ps_crud'], throttleMs: 100 });
}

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

export interface Employee {
  id: string;
  name: string;
  role: 'owner' | 'manager' | 'cashier' | 'collector' | 'accountant';
}

/** Employees who may use this device. */
export function employees(db: LocalDatabase, deviceId: string): Promise<Employee[]> {
  return db.getAll<Employee>(
    `SELECT u.id, u.display_name AS name, u.role FROM device_users d JOIN users u ON u.id = d.user_id
     WHERE d.device_id = ? AND d.revoked_at IS NULL AND u.active = 1 ORDER BY CASE u.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 WHEN 'cashier' THEN 2 ELSE 3 END, u.display_name`, [deviceId],
  );
}

export interface PaymentRow {
  id: string;
  receipt_no: string;
  kind: 'payment' | 'reversal';
  amount_minor: number;
  currency: 'IQD' | 'USD';
  occurred_at: string;
  customer_id: string;
  customer_name: string | null;
  contract_no: string | null;
  employee: string | null;
  reason: string | null;
  reversed: 0 | 1;
  /** The server has not confirmed it yet. */
  pending: 0 | 1;
}

const paymentRows = `SELECT p.id, p.receipt_no, p.kind, p.amount_minor, p.currency, p.occurred_at, p.customer_id, c.full_name AS customer_name, k.contract_no, u.display_name AS employee, p.reason,
    EXISTS (SELECT 1 FROM payments r WHERE r.reverses_payment_id = p.id) AS reversed, p.received_at IS NULL AS pending
  FROM payments p LEFT JOIN customers c ON c.id = p.customer_id LEFT JOIN contracts k ON k.id = p.contract_id LEFT JOIN users u ON u.id = p.actor_user_id`;

export function recentPayments(db: LocalDatabase, limit = 100): Promise<PaymentRow[]> {
  return db.getAll<PaymentRow>(`${paymentRows} ORDER BY p.occurred_at DESC, p.id DESC LIMIT ?`, [limit]);
}

export function customerPayments(db: LocalDatabase, customerId: string): Promise<PaymentRow[]> {
  return db.getAll<PaymentRow>(`${paymentRows} WHERE p.customer_id = ? ORDER BY p.occurred_at DESC, p.id DESC`, [customerId]);
}

export interface CustomerDetail {
  id: string;
  full_name: string;
  mother_name: string | null;
  address: string | null;
  landmark: string | null;
  phones: { id: string; phone_e164: string }[];
  contracts: { id: string; contract_no: string }[];
}

export async function customerDetail(db: LocalDatabase, id: string): Promise<CustomerDetail | null> {
  const customer = await db.getOptional<Omit<CustomerDetail, 'phones' | 'contracts'>>('SELECT id, full_name, mother_name, address, landmark FROM customers WHERE id = ?', [id]);
  if (!customer) return null;
  return {
    ...customer,
    phones: await db.getAll('SELECT id, phone_e164 FROM customer_phones WHERE customer_id = ? AND active = 1 ORDER BY id', [id]),
    contracts: await db.getAll('SELECT id, contract_no FROM contracts WHERE customer_id = ? ORDER BY id DESC', [id]),
  };
}

export interface AttentionRow {
  subject: 'review' | 'rejected';
  id: string;
  code: string;
  severity: 'normal' | 'high';
  received_at: string;
  op_type: string | null;
  customer_id: string | null;
  customer_name: string | null;
  /** JSON: the review's details, or the whole refused operation. */
  details: string;
}

/** What a person has to look at: reviews and refused operations that nobody has closed. */
export function attention(db: LocalDatabase): Promise<AttentionRow[]> {
  return db.getAll<AttentionRow>(
    // The outer SELECT is needed: SQLite sorts a UNION only by plain columns.
    `SELECT * FROM (SELECT 'rejected' AS subject, r.id, r.code, CASE r.has_money WHEN 1 THEN 'high' ELSE 'normal' END AS severity, r.received_at, r.op_type, NULL AS customer_id, NULL AS customer_name, r.payload AS details, r.server_seq
       FROM rejected_operations r WHERE NOT EXISTS (SELECT 1 FROM review_resolutions x WHERE x.rejected_operation_id = r.id)
     UNION ALL SELECT 'review', i.id, i.type, i.severity, i.received_at, NULL, i.customer_id, c.full_name, i.details, i.server_seq
       FROM review_items i LEFT JOIN customers c ON c.id = i.customer_id WHERE NOT EXISTS (SELECT 1 FROM review_resolutions x WHERE x.review_item_id = i.id))
     ORDER BY severity = 'high' DESC, server_seq DESC`,
  );
}

export interface QueueState {
  pending: number;
  /** When the oldest waiting operation was saved. */
  oldest: string | null;
  attention: number;
}

export async function queueState(db: LocalDatabase): Promise<QueueState> {
  const queue = await db.get<{ pending: number; oldest: string | null }>(
    `SELECT count(*) AS pending, min(json_extract(data, '$.data.occurred_at')) AS oldest FROM ps_crud WHERE json_extract(data, '$.type') = 'client_operations'`);
  const open = await db.get<{ n: number }>(
    `SELECT (SELECT count(*) FROM rejected_operations r WHERE NOT EXISTS (SELECT 1 FROM review_resolutions x WHERE x.rejected_operation_id = r.id))
          + (SELECT count(*) FROM review_items i WHERE NOT EXISTS (SELECT 1 FROM review_resolutions x WHERE x.review_item_id = i.id)) AS n`);
  return { ...queue, attention: open.n };
}
