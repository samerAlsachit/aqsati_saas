/**
 * Every table a device may receive, with the SQLite type of each column.
 * `id` is implicit. The client schema is generated from this list, and a check
 * compares it with the database and with sync-config.yaml.
 */
type ColumnType = 'text' | 'integer';

const movement = {
  operation_id: 'text', device_id: 'text', actor_user_id: 'text',
  occurred_at: 'text', received_at: 'text', server_seq: 'integer',
} as const;

export const syncedTables = {
  branches: { tenant_id: 'text', code: 'text', name: 'text' },
  devices: { tenant_id: 'text', branch_id: 'text', code: 'text', profile: 'text', status: 'text' },
  users: { tenant_id: 'text', display_name: 'text', role: 'text', active: 'integer' },
  device_users: { tenant_id: 'text', device_id: 'text', user_id: 'text', pin_verifier: 'text', revoked_at: 'text' },
  cash_boxes: { tenant_id: 'text', branch_id: 'text', kind: 'text', collector_user_id: 'text' },
  customers: { tenant_id: 'text', full_name: 'text', mother_name: 'text', address: 'text', landmark: 'text', archived: 'integer' },
  customer_phones: { tenant_id: 'text', customer_id: 'text', phone_e164: 'text', label: 'text', active: 'integer' },
  collector_assignments: { tenant_id: 'text', customer_id: 'text', collector_user_id: 'text', active: 'integer' },
  entity_changes: {
    tenant_id: 'text', entity_table: 'text', entity_id: 'text', field: 'text', old_value: 'text', new_value: 'text',
    applied: 'integer', effective_at: 'text', ...movement,
  },
  products: { tenant_id: 'text', name: 'text', is_serialized: 'integer', cash_price_minor: 'integer', currency: 'text', active: 'integer' },
  product_units: { tenant_id: 'text', product_id: 'text', serial: 'text' },
  purchases: { tenant_id: 'text', branch_id: 'text', supplier_name: 'text', ...movement },
  purchase_lines: { tenant_id: 'text', purchase_id: 'text', product_id: 'text', qty: 'integer' },
  purchase_line_costs: { tenant_id: 'text', purchase_line_id: 'text', unit_cost_minor: 'integer', currency: 'text' },
  stock_movements: {
    tenant_id: 'text', branch_id: 'text', product_id: 'text', product_unit_id: 'text', qty_delta: 'integer',
    reason: 'text', ref_id: 'text', reverses_movement_id: 'text', ...movement,
  },
  stock_snapshots: { tenant_id: 'text', branch_id: 'text', product_id: 'text', qty: 'integer', upto_server_seq: 'integer' },
  contracts: {
    tenant_id: 'text', customer_id: 'text', branch_id: 'text', contract_no: 'text', kind: 'text', currency: 'text',
    cash_price_minor: 'integer', down_payment_minor: 'integer', profit_mode: 'text', profit_bps: 'integer', profit_minor: 'integer',
    financed_total_minor: 'integer', months: 'integer', first_due_on: 'text', iqd_per_100_usd: 'integer', ...movement,
  },
  contract_lines: {
    tenant_id: 'text', contract_id: 'text', customer_id: 'text', product_id: 'text', product_unit_id: 'text',
    product_name: 'text', qty: 'integer', unit_price_minor: 'integer',
  },
  installments: {
    tenant_id: 'text', contract_id: 'text', customer_id: 'text', seq: 'integer', kind: 'text', due_on: 'text',
    amount_minor: 'integer', currency: 'text',
  },
  contract_events: {
    tenant_id: 'text', contract_id: 'text', customer_id: 'text', type: 'text', reason: 'text', seen_payment_ids: 'text',
    approved_by_user_id: 'text', ...movement,
  },
  contract_adjustments: {
    tenant_id: 'text', contract_id: 'text', customer_id: 'text', event_id: 'text', kind: 'text', amount_minor: 'integer',
    currency: 'text', ...movement,
  },
  adjustment_allocations: {
    tenant_id: 'text', adjustment_id: 'text', installment_id: 'text', contract_id: 'text', customer_id: 'text',
    amount_minor: 'integer', currency: 'text',
  },
  payments: {
    tenant_id: 'text', customer_id: 'text', contract_id: 'text', branch_id: 'text', cash_box_id: 'text', collector_user_id: 'text',
    receipt_no: 'text', kind: 'text', method: 'text', amount_minor: 'integer', currency: 'text', applied_minor: 'integer',
    applied_currency: 'text', provisional_split: 'text', reverses_payment_id: 'text', reason: 'text', approved_by_user_id: 'text',
    ...movement,
  },
  payment_allocations: {
    tenant_id: 'text', payment_id: 'text', installment_id: 'text', contract_id: 'text', customer_id: 'text',
    amount_minor: 'integer', currency: 'text',
  },
  customer_credit_entries: { tenant_id: 'text', customer_id: 'text', payment_id: 'text', amount_minor: 'integer', currency: 'text' },
  installment_balances: {
    tenant_id: 'text', installment_id: 'text', contract_id: 'text', customer_id: 'text', allocated_minor: 'integer', adjusted_minor: 'integer',
  },
  contract_balances: {
    tenant_id: 'text', contract_id: 'text', customer_id: 'text', allocated_minor: 'integer', adjusted_minor: 'integer',
    outstanding_minor: 'integer', base_status: 'text',
  },
  rejected_operations: {
    tenant_id: 'text', operation_id: 'text', device_id: 'text', actor_user_id: 'text', collector_user_id: 'text', op_type: 'text',
    code: 'text', payload: 'text', has_money: 'integer', occurred_at: 'text', received_at: 'text', server_seq: 'integer',
  },
  review_items: {
    tenant_id: 'text', operation_id: 'text', device_id: 'text', collector_user_id: 'text', type: 'text', severity: 'text',
    entity_table: 'text', entity_id: 'text', customer_id: 'text', details: 'text', received_at: 'text', server_seq: 'integer',
  },
  review_resolutions: {
    tenant_id: 'text', review_item_id: 'text', rejected_operation_id: 'text', decision: 'text', note: 'text',
    collector_user_id: 'text', ...movement,
  },
} as const satisfies Record<string, Record<string, ColumnType>>;

export type SyncedTable = keyof typeof syncedTables;

/** Written by the server only, or added by it. A device that sends one of these is refused. */
export const serverColumns = ['received_at', 'server_seq', 'device_id', 'operation_id'] as const;
