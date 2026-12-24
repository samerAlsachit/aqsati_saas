import { useState } from 'react';
import type { AttentionRow } from '../../shared/api.js';
import { shop, useAction, useLive } from '../bridge.js';
import { showInstant, useWords } from '../i18n/index.js';
import { ErrorNote, ListState, Money } from '../ui/controls.js';

export function AttentionScreen({ manages }: { manages: boolean }) {
  const { t } = useWords();
  const live = useLive<'attention.list'>(() => shop.listAttention(), []);
  const rows = live.data ?? [];
  return (
    <section className="page">
      <h1>{t('nav.attention')}</h1>
      {!manages && rows.length > 0 ? <p className="note">{t('attention.manager')}</p> : null}
      {rows.map((row) => <Item key={row.id} row={row} manages={manages} />)}
      <ListState loading={!live.data} error={live.error} retry={live.reload} empty={rows.length ? null : t('attention.empty')} />
    </section>
  );
}

type Payment = { receipt_no?: string; amount_minor?: number; currency?: 'IQD' | 'USD' };

/** The receipt and the amount, wherever they are in the saved data. */
function paymentIn(row: AttentionRow): Payment {
  const details = JSON.parse(row.details) as Payment & { changes?: { table: string; data?: Payment }[] };
  return row.subject === 'review' ? details : (details.changes?.find((c) => c.table === 'payments')?.data ?? {});
}

function Item({ row, manages }: { row: AttentionRow; manages: boolean }) {
  const words = useWords();
  const { t } = words;
  const [note, setNote] = useState('');
  const action = useAction();
  const payment = paymentIn(row);
  const rejected = row.subject === 'rejected';
  return (
    <article className={`item ${row.severity}`}>
      <div className="title">
        <h2>{rejected ? t('attention.rejected', { op: words.code('op', row.op_type ?? '') }) : words.code('review', row.code)} {row.severity === 'high' ? <span className="state cancelled">{t('attention.high')}</span> : null}</h2>
        <bdi className="number muted">{showInstant(row.received_at)}</bdi>
      </div>
      <p>{rejected ? words.code('rejection', row.code) : words.code('review', `${row.code}.help`)}</p>
      <p className="figures">
        {row.customer_name ? <span>{row.customer_name}</span> : null}
        {payment.receipt_no ? <span>{t('payment.receipt')} <bdi className="number">{payment.receipt_no}</bdi></span> : null}
        {payment.amount_minor !== undefined && payment.currency ? <strong><Money minor={payment.amount_minor} currency={payment.currency} /></strong> : null}
      </p>
      <details><summary>{t('attention.data')}</summary><pre dir="ltr">{JSON.stringify(JSON.parse(row.details), null, 2)}</pre></details>
      {manages ? (
        <form className="resolve" onSubmit={(event) => { event.preventDefault(); action.run<'attention.resolve'>(() => shop.resolveAttention({ subject: row.subject, id: row.id, note })); }}>
          <input value={note} maxLength={500} aria-label={t('attention.note')} placeholder={t('attention.note')} onChange={(e) => setNote(e.target.value)} />
          <button disabled={action.busy}>{t('attention.resolve')}</button>
        </form>
      ) : null}
      <ErrorNote code={action.error} />
    </article>
  );
}
