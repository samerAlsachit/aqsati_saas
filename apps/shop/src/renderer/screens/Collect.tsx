import { useState } from 'react';
import { formatMinor, parseTypedAmount } from '@aqsati/money-core';
import type { ContractView } from '../../shared/api.js';
import { shop, useAction } from '../bridge.js';
import { useWords } from '../i18n/index.js';
import { Dialog, ErrorNote, Field } from '../ui/controls.js';

/** Collection in three steps: the customer, the amount, and Enter. */
export function CollectDialog({ customerName, contract, onClose }: { customerName: string; contract: ContractView; onClose: () => void }) {
  const { t, money } = useWords();
  const { currency } = contract;
  // The contract changes on the screen once the payment is saved. The dialog keeps what it started with.
  const [{ left, next }] = useState(() => {
    const open = contract.installments.map((i) => BigInt(i.amount) - BigInt(i.paid) - BigInt(i.discounted)).filter((n) => n > 0n);
    return { left: BigInt(contract.outstanding), next: open[0] ?? 0n };
  });
  const [text, setText] = useState(() => formatMinor(next, currency));
  const [receipt, setReceipt] = useState<{ number: string; amount: bigint } | null>(null);
  const action = useAction();
  const amount = parseTypedAmount(text, currency);

  if (receipt) {
    return (
      <Dialog title={t('payment.done')} onClose={onClose}>
        <p className="receipt"><small>{t('payment.receipt')}</small><bdi className="number" data-testid="receipt">{receipt.number}</bdi><strong><bdi className="number">{money(receipt.amount, currency)}</bdi></strong></p>
        <p className="note">{t('payment.noprint')}</p>
        <div className="actions"><button className="primary" autoFocus onClick={onClose}>{t('common.close')}</button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title={t('payment.title', { name: customerName })} onClose={onClose}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (amount !== null) action.run<'payments.create'>(() => shop.createPayment({ contractId: contract.id, amount: text }), ({ receiptNo }) => setReceipt({ number: receiptNo, amount }));
      }}>
        <Field label={t('payment.amount')} className="amount" dir="ltr" inputMode="decimal" autoFocus value={text} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} />
        <div className="choices">
          <button type="button" onClick={() => setText(formatMinor(next, currency))}>{t('payment.next')} <bdi className="number">{money(next, currency)}</bdi></button>
          <button type="button" onClick={() => setText(formatMinor(left, currency))}>{t('payment.all')} <bdi className="number">{money(left, currency)}</bdi></button>
        </div>
        {amount !== null && amount > left ? <p className="note">{t('payment.credit', { amount: money(amount - left, currency) })}</p> : null}
        <ErrorNote code={action.error} />
        <div className="actions">
          <button className="primary" disabled={action.busy || amount === null}>{action.busy ? t('common.saving') : amount === null ? t('payment.enter') : t('payment.confirm', { amount: money(amount, currency) })}</button>
          <button type="button" onClick={onClose}>{t('common.cancel')}</button>
        </div>
      </form>
    </Dialog>
  );
}
