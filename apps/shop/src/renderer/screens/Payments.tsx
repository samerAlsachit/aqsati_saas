import { useState } from 'react';
import type { PaymentRow } from '../../shared/api.js';
import { shop, useAction, useLive } from '../bridge.js';
import { showInstant, useWords } from '../i18n/index.js';
import { Dialog, ErrorNote, Field, ListState, Money } from '../ui/controls.js';

export function PaymentsScreen({ manages }: { manages: boolean }) {
  const { t } = useWords();
  const live = useLive<'payments.recent'>(() => shop.recentPayments(), []);
  const rows = live.data ?? [];
  return (
    <section className="page">
      <h1>{t('nav.payments')}</h1>
      {rows.length > 0 ? <><PaymentTable rows={rows} manages={manages} withCustomer /><p className="hint">{t('payments.shown', { count: rows.length })}</p></> : null}
      <ListState loading={!live.data} error={live.error} retry={live.reload} empty={rows.length ? null : t('payments.empty')} />
    </section>
  );
}

export function PaymentTable({ rows, manages, withCustomer }: { rows: PaymentRow[]; manages: boolean; withCustomer: boolean }) {
  const { t } = useWords();
  const [reversing, setReversing] = useState<PaymentRow | null>(null);
  return (
    <>
      <table>
        <thead>
          <tr>
            <th>{t('payments.receipt')}</th>{withCustomer ? <th>{t('payments.customer')}</th> : null}<th>{t('payments.contract')}</th><th>{t('payments.amount')}</th>
            <th>{t('payments.employee')}</th><th>{t('payments.time')}</th><th>{t('payments.state')}</th>{manages ? <th /> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id} className={p.kind === 'reversal' || p.reversed ? 'undone' : undefined}>
              <td><bdi className="number">{p.receipt_no}</bdi></td>
              {withCustomer ? <td>{p.customer_name}</td> : null}
              <td><bdi className="number">{p.contract_no}</bdi></td>
              <td><Money minor={p.amount_minor} currency={p.currency} /></td>
              <td>{p.employee}</td>
              <td><bdi className="number">{showInstant(p.occurred_at)}</bdi></td>
              <td>
                <span className={p.pending ? 'state waiting' : 'state'}>{p.pending ? t('payments.pending') : t('payments.sent')}</span>
                {p.kind === 'reversal' ? <span className="state cancelled" title={p.reason ?? undefined}>{t('payments.reversal')}</span> : p.reversed ? <span className="state cancelled">{t('payments.reversed')}</span> : null}
              </td>
              {manages ? <td>{p.kind === 'payment' && !p.reversed ? <button className="quiet" onClick={() => setReversing(p)}>{t('payments.reverse')}</button> : null}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
      {reversing ? <ReverseDialog payment={reversing} onClose={() => setReversing(null)} /> : null}
    </>
  );
}

function ReverseDialog({ payment, onClose }: { payment: PaymentRow; onClose: () => void }) {
  const { t, money } = useWords();
  const [reason, setReason] = useState('');
  const action = useAction();
  return (
    <Dialog title={t('reverse.title', { receipt: payment.receipt_no })} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); action.run<'payments.reverse'>(() => shop.reversePayment({ paymentId: payment.id, reason }), onClose); }}>
        <p className="muted">{t('reverse.help')}</p>
        <Field label={t('reverse.reason')} autoFocus required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        <ErrorNote code={action.error} />
        <div className="actions">
          <button className="danger" disabled={action.busy || !reason.trim()}>{action.busy ? t('common.saving') : t('reverse.submit', { amount: money(payment.amount_minor, payment.currency) })}</button>
          <button type="button" onClick={onClose}>{t('common.cancel')}</button>
        </div>
      </form>
    </Dialog>
  );
}
