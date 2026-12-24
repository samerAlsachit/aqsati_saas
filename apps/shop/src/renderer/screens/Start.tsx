import { useState } from 'react';
import type { Employee } from '../../shared/api.js';
import { shop, useAction } from '../bridge.js';
import { useWords } from '../i18n/index.js';
import { ErrorNote, Field } from '../ui/controls.js';

export function LinkScreen({ defaultServer }: { defaultServer: string }) {
  const { t } = useWords();
  const [code, setCode] = useState('');
  const [server, setServer] = useState(defaultServer);
  const action = useAction();
  return (
    <form className="card" onSubmit={(event) => { event.preventDefault(); action.run<'device.link'>(() => shop.linkDevice({ server: server.trim(), code: code.trim().toUpperCase() })); }}>
      <h1>{t('link.title')}</h1>
      <p className="muted">{t('link.intro')}</p>
      <Field label={t('link.code')} value={code} onChange={(e) => setCode(e.target.value)} dir="ltr" autoFocus required />
      <Field label={t('link.server')} value={server} onChange={(e) => setServer(e.target.value)} dir="ltr" required />
      <ErrorNote code={action.error} />
      <button className="primary" disabled={action.busy}>{action.busy ? t('app.loading') : t('link.submit')}</button>
    </form>
  );
}

export function FirstSyncScreen({ online }: { online: boolean }) {
  const { t } = useWords();
  return <section className="card" aria-busy="true"><h1>{t('sync.first')}</h1><p className="muted">{online ? t('app.loading') : t('sync.first.offline')}</p></section>;
}

export function BlockedScreen({ code }: { code: string }) {
  const words = useWords();
  return <section className="card" role="alert"><h1>{words.t('blocked.title')}</h1><p>{words.code('error', code)}</p><p className="muted">{words.t('blocked.help')}</p></section>;
}

export function EmployeeScreen({ employees }: { employees: Employee[] }) {
  const { t, code } = useWords();
  const action = useAction();
  return (
    <section className="card">
      <h1>{t('employee.title')}</h1>
      <p className="muted">{t('employee.help')}</p>
      {employees.length === 0 ? <p className="note">{t('employee.none')}</p> : null}
      <ul className="people">
        {employees.map((e, i) => (
          <li key={e.id}><button autoFocus={i === 0} onClick={() => action.run<'session.start'>(() => shop.startSession({ userId: e.id }))}><span>{e.name}</span><small>{code('role', e.role)}</small></button></li>
        ))}
      </ul>
      <ErrorNote code={action.error} />
      <p className="note">{t('employee.nopin')}</p>
    </section>
  );
}
