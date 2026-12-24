import { Injectable } from '@nestjs/common';
import type { Currency, InstallmentState } from '@aqsati/money-core';
import type { Tx } from '../db/database.js';

export interface ContractState {
  id: string;
  customerId: string;
  currency: Currency;
  status: 'active' | 'completed' | 'cancelled' | 'rescheduled';
  installments: InstallmentState[];
}

@Injectable()
export class BalancesService {
  async load(tx: Tx, contractId: string): Promise<ContractState | undefined> {
    const contract = await tx.maybeOne<{ customer_id: string; currency: Currency; base_status: ContractState['status'] }>(
      `SELECT c.customer_id, c.currency, b.base_status FROM contracts c JOIN contract_balances b USING (tenant_id, id) WHERE c.id = $1`, [contractId],
    );
    if (!contract) return undefined;
    const rows = await tx.rows<{ id: string; seq: number; amount_minor: bigint; allocated_minor: bigint; adjusted_minor: bigint }>(
      `SELECT i.id, i.seq, i.amount_minor, b.allocated_minor, b.adjusted_minor
       FROM installments i JOIN installment_balances b USING (tenant_id, id) WHERE i.contract_id = $1 ORDER BY i.seq`, [contractId],
    );
    return {
      id: contractId, customerId: contract.customer_id, currency: contract.currency, status: contract.base_status,
      installments: rows.map((r) => ({ id: r.id, seq: r.seq, amount: r.amount_minor, allocated: r.allocated_minor, adjusted: r.adjusted_minor })),
    };
  }

  /** The only writer of contract and installment summaries. */
  async refresh(tx: Tx, contractId: string): Promise<void> {
    await tx.rows('SELECT refresh_contract_balances($1)', [contractId]);
  }
}
