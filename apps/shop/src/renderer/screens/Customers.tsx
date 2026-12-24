import { useEffect, useRef, useState } from 'react';
import type { ContractView, CustomerFields, CustomerView } from '../../shared/api.js';
import { shop, useAction, useLive } from '../bridge.js';
import { showDate, useWords } from '../i18n/index.js';
import { Dialog, ErrorNote, Field, ListState, Money } from '../ui/controls.js';
import { CollectDialog } from './Collect.js';
import { PaymentTable } from './Payments.js';

const SHOWN = 50;

export function CustomersScreen({ canWrite, manages }: { canWrite: boolean; manages: boolean }) {
  const { t } = useWords();
  const [text, setText] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const list = useLive<'customers.search'>(() => shop.searchCustomers({ text }), [text]);
  const rows = list.data ?? [];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (event.key === 'F2' && canWrite) setAdding(true);
      else if (event.key === 'Escape' || (event.ctrlKey && event.code === 'KeyF')) search.current?.select();
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canWrite]);

  /** The arrows move through the results while the cursor stays in the search box. */
  const move = (step: number) => {
    if (rows.length === 0) return;
    const at = rows.findIndex((r) => r.id === selected);
    const next = rows[at < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, at + step))]!;
    setSelected(next.id);
    document.getElementById(`c-${next.id}`)?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <div className="split">
      <section className="side">
        <div className="toolbar">
          <input
            ref={search} type="search" autoFocus value={text} placeholder={t('customers.search')} aria-label={t('customers.search')} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
              if (e.key === 'Enter') { e.preventDefault(); if (!rows.some((r) => r.id === selected)) move(0); document.querySelector<HTMLElement>('.detail button.primary')?.focus(); }
            }}
          />
          {canWrite ? <button className="primary" onClick={() => setAdding(true)}>{t('customers.add')} <kbd>F2</kbd></button> : null}
        </div>
        <ul className="rows" role="listbox" aria-label={t('nav.customers')}>
          {rows.map((c) => (
            <li key={c.id} id={`c-${c.id}`} role="option" aria-selected={c.id === selected} onClick={() => setSelected(c.id)}>
              <span>{c.full_name}</span>
              <small>{c.phones ? <bdi className="number">{c.phones.split(' ')[0]}</bdi> : t('customer.phone.none')}</small>
            </li>
          ))}
        </ul>
        {rows.length === SHOWN ? <p className="hint">{t('customers.more', { count: SHOWN })}</p> : null}
        <ListState loading={!list.data} error={list.error} retry={list.reload} empty={rows.length ? null : text.trim() ? t('customers.nomatch') : t('customers.empty')} />
      </section>
      <section className="detail">
        {selected ? <CustomerDetail key={selected} id={selected} canWrite={canWrite} manages={manages} /> : <div className="blank"><p>{t('customers.pick')}</p></div>}
      </section>
      {adding ? <CustomerDialog onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); if (id) setSelected(id); }} /> : null}
    </div>
  );
}

function CustomerDetail({ id, canWrite, manages }: { id: string; canWrite: boolean; manages: boolean }) {
  const { t } = useWords();
  const live = useLive<'customers.get'>(() => shop.getCustomer({ id }), [id]);
  const [editing, setEditing] = useState(false);
  const [collecting, setCollecting] = useState<string | null>(null);
  const customer = live.data;
  if (!customer) return <ListState loading={live.data === undefined} error={live.error} retry={live.reload} empty={customer === null ? t('customers.gone') : null} />;
  const facts = [['customer.mother', customer.mother_name], ['customer.address', customer.address], ['customer.landmark', customer.landmark]] as const;
  return (
    <>
      <div className="title">
        <h1>{customer.full_name}</h1>
        {canWrite ? <button onClick={() => setEditing(true)}>{t('customer.edit')}</button> : null}
      </div>
      <p className="phones">{customer.phones.length ? customer.phones.map((p) => <bdi key={p.id} className="number">{p.phone_e164}</bdi>) : t('customer.phone.none')}</p>
      <dl>{facts.filter(([, value]) => value).map(([key, value]) => <div key={key}><dt>{t(key)}</dt><dd>{value}</dd></div>)}</dl>
      <h2>{t('customer.contracts')}</h2>
      {customer.contracts.length === 0 ? <p className="muted">{t('customer.contracts.none')}</p> : null}
      {customer.contracts.map((c) => <ContractCard key={c.id} contract={c} onCollect={canWrite ? () => setCollecting(c.id) : undefined} />)}
      {customer.payments.length > 0 ? <><h2>{t('customer.payments')}</h2><PaymentTable rows={customer.payments} manages={manages && canWrite} withCustomer={false} /></> : null}
      {editing ? <CustomerDialog customer={customer} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} /> : null}
      {collecting ? <CollectDialog customerName={customer.full_name} contract={customer.contracts.find((c) => c.id === collecting)!} onClose={() => setCollecting(null)} /> : null}
    </>
  );
}

function ContractCard({ contract, onCollect }: { contract: ContractView; onCollect: (() => void) | undefined }) {
  const { t } = useWords();
  const { currency } = contract;
  const next = contract.installments.find((i) => BigInt(i.paid) + BigInt(i.discounted) < BigInt(i.amount));
  return (
    <article className="contract">
      <div className="title">
        <h3><bdi className="number">{contract.contractNo}</bdi> <span className={`state ${contract.status}`}>{t(`contract.status.${contract.status}`)}</span></h3>
        {contract.status === 'active' && onCollect ? <button className="primary" onClick={onCollect}>{t('contract.collect')}</button> : null}
      </div>
      <p className="figures">
        <span>{t('contract.outstanding')} <strong><Money minor={contract.outstanding} currency={currency} /></strong></span>
        {next && contract.status === 'active' ? <span>{t('contract.next')} <bdi className="number">{showDate(next.dueOn)}</bdi></span> : null}
      </p>
      <details>
        <summary>{t('contract.schedule')}</summary>
        <table>
          <thead><tr><th>{t('contract.seq')}</th><th>{t('contract.due')}</th><th>{t('contract.amount')}</th><th>{t('contract.paid')}</th><th>{t('contract.discounted')}</th></tr></thead>
          <tbody>
            {contract.installments.map((i) => (
              <tr key={i.seq} className={BigInt(i.paid) + BigInt(i.discounted) === BigInt(i.amount) ? 'settled' : undefined}>
                <td>{i.seq === 0 ? t('contract.down') : i.seq}</td><td><bdi className="number">{showDate(i.dueOn)}</bdi></td>
                <td><Money minor={i.amount} currency={currency} /></td><td><Money minor={i.paid} currency={currency} /></td><td>{i.discounted === '0' ? '' : <Money minor={i.discounted} currency={currency} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </article>
  );
}

function CustomerDialog({ customer, onClose, onSaved }: { customer?: CustomerView; onClose: () => void; onSaved: (id: string | null) => void }) {
  const { t } = useWords();
  const action = useAction();
  const [fields, setFields] = useState<CustomerFields>({ fullName: customer?.full_name ?? '', motherName: customer?.mother_name ?? '', address: customer?.address ?? '', landmark: customer?.landmark ?? '' });
  const [removed, setRemoved] = useState<string[]>([]);
  const [phones, setPhones] = useState<string[]>(customer?.phones.length ? [] : ['']);
  const field = (name: keyof CustomerFields) => ({ value: fields[name], onChange: (e: React.ChangeEvent<HTMLInputElement>) => setFields({ ...fields, [name]: e.target.value }) });
  const save = () => {
    const typed = phones.filter((p) => p.trim());
    if (!customer) return action.run<'customers.create'>(() => shop.createCustomer({ ...fields, phones: typed }), ({ id }) => onSaved(id));
    action.run<'customers.update'>(() => shop.updateCustomer({ id: customer.id, changes: fields, addPhones: typed, removePhoneIds: removed }), () => onSaved(null));
  };
  return (
    <Dialog title={customer ? t('customer.edit') : t('customers.add')} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); save(); }}>
        <Field label={t('customer.name')} autoFocus required maxLength={200} {...field('fullName')} />
        <Field label={t('customer.mother')} maxLength={200} {...field('motherName')} />
        <Field label={t('customer.address')} maxLength={500} {...field('address')} />
        <Field label={t('customer.landmark')} maxLength={500} {...field('landmark')} />
        <fieldset>
          <legend>{t('customer.phones')}</legend>
          {customer?.phones.filter((p) => !removed.includes(p.id)).map((p) => (
            <p key={p.id} className="saved-phone"><bdi className="number">{p.phone_e164}</bdi><button type="button" className="quiet" aria-label={t('customer.phone.remove', { phone: p.phone_e164 })} onClick={() => setRemoved([...removed, p.id])}>×</button></p>
          ))}
          {phones.map((phone, i) => (
            <input key={i} type="tel" dir="ltr" inputMode="tel" value={phone} aria-label={t('customer.phone')} placeholder="0770 000 0000" onChange={(e) => setPhones(phones.map((p, at) => (at === i ? e.target.value : p)))} />
          ))}
          <button type="button" className="quiet" onClick={() => setPhones([...phones, ''])}>{t('customer.phone.add')}</button>
        </fieldset>
        <ErrorNote code={action.error} />
        <div className="actions">
          <button className="primary" disabled={action.busy}>{action.busy ? t('common.saving') : t('common.save')}</button>
          <button type="button" onClick={onClose}>{t('common.cancel')}</button>
        </div>
      </form>
    </Dialog>
  );
}
