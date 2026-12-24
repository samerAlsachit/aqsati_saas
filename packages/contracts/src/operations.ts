import { z } from 'zod';

/** Sent with every operation, so an old queue can still be read after an update. */
export const SCHEMA_VERSION = 1;

const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const MAX_AMOUNT = 10_000_000_000_000;
/** Money crosses JSON as an exact integer and becomes a bigint here, before any calculation. */
const money = z.number().int().min(-MAX_AMOUNT).max(MAX_AMOUNT).transform(BigInt);
const positiveMoney = z.number().int().min(1).max(MAX_AMOUNT).transform(BigInt);
const nonNegativeMoney = z.number().int().min(0).max(MAX_AMOUNT).transform(BigInt);
const currency = z.enum(['IQD', 'USD']);
/** SQLite has no booleans. */
const flag = z.union([z.literal(0), z.literal(1)]).transform((v) => v === 1);
const date = z.iso.date();
export const instant = z.iso.datetime({ offset: false });
const phone = z.string().regex(/^\+[1-9]\d{7,14}$/);
const nullable = <T extends z.ZodType>(type: T) => type.nullish().transform((v) => v ?? null);

/** A JSON value stored in a SQLite text column. */
const jsonText = <T extends z.ZodType>(type: T) =>
  z.string().max(200_000).transform((value, context): unknown => {
    try {
      return JSON.parse(value);
    } catch {
      context.addIssue({ code: 'custom', message: 'not JSON' });
      return z.NEVER;
    }
  }).pipe(type);

export const splitSchema = z.strictObject({
  parts: z.array(z.strictObject({ installment_id: uuid, amount_minor: money })).max(200),
  credit_minor: money,
});

/** Columns a device keeps on its own copy of a movement. The server compares them with the envelope. */
const localMovement = { actor_user_id: uuid.optional(), occurred_at: instant.optional() };

const customer = z.strictObject({
  full_name: text(200), mother_name: nullable(text(200)), address: nullable(text(500)), landmark: nullable(text(500)),
  archived: flag,
});
const customerPhone = z.strictObject({ customer_id: uuid, phone_e164: phone, label: nullable(text(50)), active: flag });
const product = z.strictObject({ name: text(200), is_serialized: flag, cash_price_minor: nonNegativeMoney, currency, active: flag });
const productUnit = z.strictObject({ product_id: uuid, serial: text(100) });
const purchase = z.strictObject({ branch_id: uuid, supplier_name: nullable(text(200)), ...localMovement });
const purchaseLine = z.strictObject({ purchase_id: uuid, product_id: uuid, qty: z.number().int().min(1).max(1_000_000) });
const purchaseLineCost = z.strictObject({ purchase_line_id: uuid, unit_cost_minor: nonNegativeMoney, currency });
const stockMovement = z.strictObject({
  branch_id: uuid, product_id: uuid, product_unit_id: nullable(uuid), qty_delta: z.number().int().min(-1_000_000).max(1_000_000),
  reason: z.enum(['purchase', 'sale']), ref_id: uuid, ...localMovement,
});
const contract = z.strictObject({
  customer_id: uuid, branch_id: uuid, contract_no: text(50), kind: z.enum(['installment', 'cash']), currency,
  cash_price_minor: positiveMoney, down_payment_minor: nonNegativeMoney, profit_mode: z.enum(['amount', 'percent']),
  profit_bps: nullable(z.number().int().min(0).max(1_000_000)), profit_minor: nonNegativeMoney, financed_total_minor: nonNegativeMoney,
  months: z.number().int().min(0).max(120), first_due_on: nullable(date),
  iqd_per_100_usd: nullable(z.number().int().min(1).max(MAX_AMOUNT).transform(BigInt)), ...localMovement,
});
const contractLine = z.strictObject({
  contract_id: uuid, customer_id: uuid, product_id: uuid, product_unit_id: nullable(uuid), product_name: text(200),
  qty: z.number().int().min(1).max(1_000_000), unit_price_minor: nonNegativeMoney,
});
const installment = z.strictObject({
  contract_id: uuid, customer_id: uuid, seq: z.number().int().min(0).max(120), kind: z.enum(['down_payment', 'regular']),
  due_on: date, amount_minor: positiveMoney, currency,
});
const payment = z.strictObject({
  customer_id: uuid, contract_id: uuid, branch_id: uuid, cash_box_id: uuid, collector_user_id: nullable(uuid), receipt_no: text(50),
  kind: z.literal('payment'), method: z.literal('cash'), amount_minor: positiveMoney, currency, applied_minor: positiveMoney,
  applied_currency: currency, provisional_split: jsonText(splitSchema), ...localMovement,
});
const reversal = z.strictObject({
  customer_id: uuid, contract_id: uuid, branch_id: uuid, cash_box_id: uuid, collector_user_id: nullable(uuid), receipt_no: text(50),
  kind: z.literal('reversal'), method: z.literal('cash'), amount_minor: money, currency, applied_minor: money, applied_currency: currency,
  provisional_split: jsonText(splitSchema), reverses_payment_id: uuid, reason: text(500), approved_by_user_id: nullable(uuid), ...localMovement,
});
const contractEvent = <T extends 'cancelled' | 'early_settled'>(type: T) => z.strictObject({
  contract_id: uuid, customer_id: uuid, type: z.literal(type), reason: text(500),
  seen_payment_ids: jsonText(z.array(uuid).max(5000)), approved_by_user_id: nullable(uuid), ...localMovement,
});
const adjustment = <T extends 'cancel' | 'early_discount'>(kind: T) => z.strictObject({
  contract_id: uuid, customer_id: uuid, event_id: uuid, kind: z.literal(kind), amount_minor: positiveMoney, currency, ...localMovement,
});
const resolution = z.strictObject({
  review_item_id: nullable(uuid), rejected_operation_id: nullable(uuid), decision: z.literal('acknowledged'), note: nullable(text(1000)), ...localMovement,
});

const rows = <T extends z.ZodType>(data: T, min: number, max: number) => ({ data, min, max });
const one = <T extends z.ZodType>(data: T) => rows(data, 1, 1);
const maybe = <T extends z.ZodType>(data: T) => rows(data, 0, 1);

/** What each operation may touch. Any other table, column or kind of change is refused. */
export const operationSpecs = {
  'customer.create': { put: { customers: one(customer), customer_phones: rows(customerPhone, 0, 20) }, patch: {} },
  'customer.update': {
    put: { customer_phones: rows(customerPhone, 0, 20) },
    patch: {
      customers: maybe(z.strictObject({ full_name: text(200), mother_name: text(200).nullable(), address: text(500).nullable(), landmark: text(500).nullable(), archived: flag }).partial()),
      customer_phones: rows(z.strictObject({ phone_e164: phone, label: text(50).nullable(), active: flag }).partial(), 0, 20),
    },
  },
  'product.create': { put: { products: one(product) }, patch: {} },
  'purchase.create': {
    put: {
      purchases: one(purchase), purchase_lines: rows(purchaseLine, 1, 500), purchase_line_costs: rows(purchaseLineCost, 0, 500),
      product_units: rows(productUnit, 0, 5000), stock_movements: rows(stockMovement, 1, 5000),
    },
    patch: {},
  },
  'contract.create': {
    put: {
      contracts: one(contract), contract_lines: rows(contractLine, 1, 200), installments: rows(installment, 1, 121),
      stock_movements: rows(stockMovement, 1, 200), payments: maybe(payment),
    },
    patch: {},
  },
  'contract.cancel': { put: { contract_events: one(contractEvent('cancelled')), contract_adjustments: maybe(adjustment('cancel')) }, patch: {} },
  'contract.settle_early': {
    put: { contract_events: one(contractEvent('early_settled')), contract_adjustments: maybe(adjustment('early_discount')), payments: maybe(payment) },
    patch: {},
  },
  'payment.create': { put: { payments: one(payment) }, patch: {} },
  'payment.reverse': { put: { payments: one(reversal) }, patch: {} },
  'review.resolve': { put: { review_resolutions: one(resolution) }, patch: {} },
} as const;

export type OperationType = keyof typeof operationSpecs;

type Rows<S> = { [T in keyof S]: S[T] extends { data: infer D extends z.ZodType } ? { id: string; data: z.output<D> }[] : never };
export type ParsedChanges<O extends OperationType> = {
  put: Rows<(typeof operationSpecs)[O]['put']>;
  patch: Rows<(typeof operationSpecs)[O]['patch']>;
};

/**
 * The customer already holds paper for these. They are never refused because of who
 * did them: they are saved and marked for review. Everything else needs permission.
 */
export const printedOperations: ReadonlySet<string> = new Set<OperationType>(['contract.create', 'payment.create']);

export const changeSchema = z.strictObject({
  table: z.string().max(60),
  op: z.enum(['PUT', 'PATCH', 'DELETE']),
  id: uuid,
  data: z.record(z.string().max(60), z.union([z.string(), z.number(), z.null()])).default({}),
});
export type Change = z.input<typeof changeSchema>;

export const envelopeSchema = z.strictObject({
  operation_id: uuid,
  op_type: z.string().min(1).max(60),
  device_seq: z.number().int().min(0),
  actor_user_id: uuid,
  actor_session_id: uuid,
  approved_by_user_id: nullable(uuid),
  occurred_at: instant,
  /** Device clock minus server clock is removed by adding this. Fixed when the operation is created. */
  clock_offset_ms: z.number().int(),
  clock_suspect: flag,
  app_version: text(50),
  schema_version: z.number().int().min(1),
  changes: z.array(changeSchema).min(1).max(12_000),
});
export type OperationEnvelope = z.output<typeof envelopeSchema>;
export type OperationInput = z.input<typeof envelopeSchema>;

export class MalformedOperation extends Error {}

/** Sorts the raw changes into the tables the operation allows, or throws. */
export function parseChanges<O extends OperationType>(type: O, changes: readonly z.output<typeof changeSchema>[]): ParsedChanges<O> {
  const spec = operationSpecs[type] as unknown as Record<'put' | 'patch', Record<string, { data: z.ZodType; min: number; max: number }>>;
  const result: Record<'put' | 'patch', Record<string, { id: string; data: unknown }[]>> = { put: {}, patch: {} };
  for (const kind of ['put', 'patch'] as const) for (const table of Object.keys(spec[kind])) result[kind][table] = [];
  changes.forEach((change, index) => {
    const kind = change.op === 'PUT' ? 'put' : change.op === 'PATCH' ? 'patch' : null;
    const rule = kind && Object.hasOwn(spec[kind], change.table) ? spec[kind][change.table] : undefined;
    if (!kind || !rule) throw new MalformedOperation(`${change.op} ${change.table} is not allowed in ${type}`);
    const parsed = rule.data.safeParse(change.data);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new MalformedOperation(`change ${index} (${change.table}): ${issue?.path.join('.')} ${issue?.message}`);
    }
    result[kind][change.table]!.push({ id: change.id, data: parsed.data });
  });
  for (const kind of ['put', 'patch'] as const) {
    for (const [table, rule] of Object.entries(spec[kind])) {
      const count = result[kind][table]!.length;
      if (count < rule.min || count > rule.max) throw new MalformedOperation(`${type} has ${count} rows for ${table}`);
    }
  }
  return result as unknown as ParsedChanges<O>;
}

export const rejectionCodes = [
  'MALFORMED', 'UNKNOWN_OPERATION', 'CROSS_TENANT', 'IDEMPOTENCY_MISMATCH', 'DUPLICATE_ID', 'PARENT_MISSING', 'ACTOR_UNKNOWN',
  'ACTOR_NOT_ENROLLED', 'FORBIDDEN', 'APPROVAL_REQUIRED', 'DEVICE_SUSPENDED', 'SERVER_ERROR',
] as const;
export type RejectionCode = (typeof rejectionCodes)[number];
export const reviewTypes = [
  'ALLOCATION_DIFFERS', 'NEGATIVE_STOCK', 'DUPLICATE_SERIAL_SALE', 'PAYMENT_ON_CANCELLED', 'PAYMENT_ON_RESCHEDULED',
  'UNSEEN_PAYMENT_ON_CLOSE', 'ADJUSTMENT_UNABSORBED', 'DOUBLE_CLOSE', 'DOUBLE_REVERSAL', 'DUPLICATE_RECEIPT_NO',
  'COLLECTOR_NOT_ASSIGNED', 'CASH_BOX_MISMATCH', 'SCHEDULE_MISMATCH', 'STOCK_MISMATCH', 'CREDIT_NEGATIVE', 'ACTOR_NOT_PERMITTED',
  'DEVICE_SEQ_GAP',
] as const;
export type ReviewType = (typeof reviewTypes)[number];
export interface OperationResponse {
  operation_id: string;
  result: 'applied' | 'applied_with_review' | 'rejected';
  code?: RejectionCode;
  reviews: ReviewType[];
  /** True when this operation had been processed before and nothing new happened. */
  duplicate: boolean;
}
