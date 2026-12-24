import { Injectable } from '@nestjs/common';
import type { ParsedChanges } from '@aqsati/contracts';
import { movement, Reject, withoutLocal, type OpContext } from '../sync/context.js';

type Purchase = ParsedChanges<'purchase.create'>['put'];
type Sale = ParsedChanges<'contract.create'>['put'];
type Movement = Sale['stock_movements'][number];

@Injectable()
export class InventoryService {
  async createProduct(ctx: OpContext, { put }: ParsedChanges<'product.create'>): Promise<void> {
    await ctx.tx.insert('products', put.products.map(({ id, data }) => ({ tenant_id: ctx.tenantId, id, ...data })));
  }

  async purchase(ctx: OpContext, put: Purchase): Promise<void> {
    const purchase = put.purchases[0]!;
    const lines = new Map(put.purchase_lines.map((l) => [l.id, l.data]));
    if (put.purchase_lines.some((l) => l.data.purchase_id !== purchase.id) || put.purchase_line_costs.some((c) => !lines.has(c.data.purchase_line_id))) {
      throw new Reject('MALFORMED', 'a line does not belong to this purchase');
    }
    if (put.stock_movements.some((m) => m.data.reason !== 'purchase' || m.data.qty_delta < 1 || m.data.ref_id !== purchase.id || m.data.branch_id !== purchase.data.branch_id)) {
      throw new Reject('MALFORMED', 'a purchase only adds stock to its own branch');
    }
    if (!sameTotals(put.purchase_lines.map((l) => [l.data.product_id, l.data.qty]), put.stock_movements.map((m) => [m.data.product_id, m.data.qty_delta]))) {
      throw new Reject('MALFORMED', 'the stock does not match the purchase lines');
    }
    const row = <T extends object>({ id, data }: { id: string; data: T }) => ({ tenant_id: ctx.tenantId, id, ...data });
    await ctx.tx.insert('purchases', [{ ...row({ id: purchase.id, data: withoutLocal(purchase.data) }), ...movement(ctx) }]);
    await ctx.tx.insert('purchase_lines', put.purchase_lines.map(row));
    await ctx.tx.insert('purchase_line_costs', put.purchase_line_costs.map(row));
    await ctx.tx.insert('product_units', put.product_units.map(row));
    await this.move(ctx, put.stock_movements);
  }

  /** The goods are already with the customer, so a sale is saved even when the stock says it is impossible. */
  async sell(ctx: OpContext, put: Sale): Promise<void> {
    const contract = put.contracts[0]!;
    const { customer_id: customerId, contract_no: contractNo, branch_id: branchId } = contract.data;
    const common = { entityTable: 'contracts', entityId: contract.id, customerId };
    const key = (productId: string, unitId: string | null) => `${productId}|${unitId ?? ''}`;
    const consistent = put.stock_movements.every((m) => m.data.reason === 'sale' && m.data.qty_delta < 0 && m.data.ref_id === contract.id && m.data.branch_id === branchId);
    if (!consistent) throw new Reject('MALFORMED', 'a sale only takes stock from its own branch');
    if (!sameTotals(put.contract_lines.map((l) => [key(l.data.product_id, l.data.product_unit_id), l.data.qty]), put.stock_movements.map((m) => [key(m.data.product_id, m.data.product_unit_id), -m.data.qty_delta]))) {
      ctx.review({ type: 'STOCK_MISMATCH', severity: 'high', ...common, details: { contract_no: contractNo } });
    }

    const duplicated = new Set<string>();
    for (const { data } of put.stock_movements) {
      if (!data.product_unit_id) continue;
      const earlier = await ctx.tx.maybeOne<{ contract_no: string; contract_id: string; occurred_at: Date; serial: string }>(
        `SELECT c.contract_no, c.id AS contract_id, m.occurred_at, u.serial
         FROM product_units mine JOIN product_units u ON u.tenant_id = mine.tenant_id AND u.product_id = mine.product_id AND u.serial = mine.serial
         JOIN stock_movements m ON m.tenant_id = u.tenant_id AND m.product_unit_id = u.id AND m.reason = 'sale'
         JOIN contracts c ON c.tenant_id = m.tenant_id AND c.id = m.ref_id
         WHERE mine.id = $1 AND NOT EXISTS (SELECT 1 FROM stock_movements r WHERE r.reverses_movement_id = m.id)
         ORDER BY m.server_seq LIMIT 1`, [data.product_unit_id],
      );
      if (!earlier) continue;
      duplicated.add(data.product_id);
      ctx.review({
        type: 'DUPLICATE_SERIAL_SALE', severity: 'high', ...common,
        details: { contract_no: contractNo, occurred_at: ctx.occurredAt, serial: earlier.serial, other_contract_id: earlier.contract_id, other_contract_no: earlier.contract_no, other_occurred_at: earlier.occurred_at },
      });
    }
    for (const { productId, qty } of await this.move(ctx, put.stock_movements)) {
      if (qty < 0n && !duplicated.has(productId)) {
        ctx.review({ type: 'NEGATIVE_STOCK', severity: 'normal', ...common, details: { contract_no: contractNo, product_id: productId, branch_id: branchId, qty } });
      }
    }
  }

  private async move(ctx: OpContext, movements: readonly Movement[]): Promise<{ productId: string; qty: bigint }[]> {
    await ctx.tx.insert('stock_movements', movements.map(({ id, data }) => ({ tenant_id: ctx.tenantId, id, ...withoutLocal(data), ...movement(ctx) })));
    const result = [];
    for (const productId of new Set(movements.map((m) => m.data.product_id))) {
      const row = await ctx.tx.maybeOne<{ qty: bigint }>('SELECT refresh_stock_snapshot($1, $2) AS qty', [movements[0]!.data.branch_id, productId]);
      result.push({ productId, qty: row!.qty });
    }
    return result;
  }
}

function sameTotals(a: [string, number][], b: [string, number][]): boolean {
  const totals = new Map<string, number>();
  for (const [key, n] of a) totals.set(key, (totals.get(key) ?? 0) + n);
  for (const [key, n] of b) totals.set(key, (totals.get(key) ?? 0) - n);
  return [...totals.values()].every((n) => n === 0);
}
