import { Injectable } from '@nestjs/common';
import type { ParsedChanges } from '@aqsati/contracts';
import { uuidv7 } from 'uuidv7';
import { movement, Reject, type OpContext } from '../sync/context.js';

type Patch = { id: string; data: Record<string, unknown> };

@Injectable()
export class CustomersService {
  async create(ctx: OpContext, { put }: ParsedChanges<'customer.create'>): Promise<void> {
    const customer = put.customers[0]!;
    if (put.customer_phones.some((p) => p.data.customer_id !== customer.id)) throw new Reject('MALFORMED', 'a phone belongs to another customer');
    await ctx.tx.insert('customers', [{ tenant_id: ctx.tenantId, id: customer.id, ...customer.data }]);
    await ctx.tx.insert('customer_phones', put.customer_phones.map((p) => ({ tenant_id: ctx.tenantId, id: p.id, ...p.data })));
  }

  async update(ctx: OpContext, { put, patch }: ParsedChanges<'customer.update'>): Promise<void> {
    if (put.customer_phones.length + patch.customers.length + patch.customer_phones.length === 0) throw new Reject('MALFORMED', 'nothing to change');
    for (const row of patch.customers) await this.merge(ctx, 'customers', row);
    for (const row of patch.customer_phones) await this.merge(ctx, 'customer_phones', row);
    await ctx.tx.insert('customer_phones', put.customer_phones.map((p) => ({ tenant_id: ctx.tenantId, id: p.id, ...p.data })));
  }

  /** The latest change of each field wins, whatever order the changes arrive in (ADR-0015). */
  private async merge(ctx: OpContext, table: 'customers' | 'customer_phones', { id, data }: Patch): Promise<void> {
    const current = await ctx.tx.maybeOne<Record<string, unknown>>(`SELECT * FROM ${table} WHERE id = $1`, [id]);
    if (!current) throw new Reject('PARENT_MISSING', `the ${table} row does not exist`);
    const asText = (value: unknown) => (value === null || value === undefined ? null : String(value));
    for (const [field, value] of Object.entries(data)) {
      if (value === undefined) continue;
      const latest = await ctx.tx.maybeOne<{ effective_at: Date; operation_id: string }>(
        `SELECT effective_at, operation_id FROM entity_changes
         WHERE entity_table = $1 AND entity_id = $2 AND field = $3 AND applied ORDER BY effective_at DESC, operation_id DESC LIMIT 1`, [table, id, field],
      );
      const wins = !latest || ctx.effectiveAt > latest.effective_at || (ctx.effectiveAt.getTime() === latest.effective_at.getTime() && ctx.operationId > latest.operation_id);
      // `field` comes from the strict operation schema, never from free text.
      if (wins) await ctx.tx.rows(`UPDATE ${table} SET ${field} = $2 WHERE id = $1`, [id, value]);
      await ctx.tx.insert('entity_changes', [{
        tenant_id: ctx.tenantId, id: uuidv7(), entity_table: table, entity_id: id, field, old_value: asText(current[field]), new_value: asText(value),
        applied: wins, effective_at: ctx.effectiveAt, ...movement(ctx),
      }]);
    }
  }
}
