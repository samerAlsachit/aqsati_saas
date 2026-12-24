import { syncedTables, type SyncedTable } from '@aqsati/contracts';
import { column, Schema, Table, type ColumnsType } from '@powersync/node';

const indexes: Partial<Record<SyncedTable, Record<string, string[]>>> = {
  customer_phones: { customer: ['customer_id'] },
  contracts: { customer: ['customer_id'] },
  contract_lines: { contract: ['contract_id'] },
  installments: { contract: ['contract_id'] },
  contract_events: { contract: ['contract_id'] },
  contract_adjustments: { contract: ['contract_id'] },
  payments: { contract: ['contract_id'], customer: ['customer_id'], reverses: ['reverses_payment_id'], recent: ['occurred_at'] },
  payment_allocations: { payment: ['payment_id'], contract: ['contract_id'] },
  customer_credit_entries: { customer: ['customer_id'], payment: ['payment_id'] },
  installment_balances: { contract: ['contract_id'] },
  contract_balances: { customer: ['customer_id'] },
  product_units: { product: ['product_id'], serial: ['serial'] },
  stock_movements: { product: ['product_id'] },
  entity_changes: { entity: ['entity_id'] },
  review_resolutions: { item: ['review_item_id'], rejected: ['rejected_operation_id'] },
};

const tables = Object.fromEntries(
  Object.entries(syncedTables).map(([name, columns]) => [
    name,
    new Table(Object.fromEntries(Object.entries(columns).map(([c, type]) => [c, column[type]])) as ColumnsType, { indexes: indexes[name as SyncedTable] ?? {} }),
  ]),
);

export const shopSchema = new Schema({
  ...tables,
  /** One row for every local transaction. Uploaded, then gone (ADR-0005). */
  client_operations: new Table(
    {
      op_type: column.text, device_seq: column.integer, actor_user_id: column.text, actor_session_id: column.text, approved_by_user_id: column.text,
      occurred_at: column.text, clock_offset_ms: column.integer, clock_suspect: column.integer, app_version: column.text, schema_version: column.integer,
    },
    { insertOnly: true },
  ),
  /** Counters and clock state of this device. Never uploaded. */
  local_state: new Table({ value: column.integer }, { localOnly: true }),
});
