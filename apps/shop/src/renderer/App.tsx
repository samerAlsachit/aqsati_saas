import { useEffect, useState } from 'react';
import type { AppState, Locale } from '../shared/api.js';
import { shop, useLive } from './bridge.js';
import { LocaleContext, useWords } from './i18n/index.js';
import { AttentionScreen } from './screens/Attention.js';
import { CustomersScreen } from './screens/Customers.js';
import { PaymentsScreen } from './screens/Payments.js';
import { BlockedScreen, EmployeeScreen, FirstSyncScreen, LinkScreen } from './screens/Start.js';
import { StatusBar } from './ui/StatusBar.js';

type Ready = Extract<AppState, { phase: 'choose-employee' | 'ready' }>;
export type Tab = 'customers' | 'payments' | 'attention';

export function App() {
  const { data: state } = useLive<'app.state'>(() => shop.appState(), [], ['data', 'state']);
  const locale = state?.locale ?? 'ar';
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return <LocaleContext value={locale}>{state ? <Phase state={state} /> : null}</LocaleContext>;
}

function Phase({ state }: { state: AppState }) {
  switch (state.phase) {
    case 'unlinked': return <Plain locale={state.locale}><LinkScreen defaultServer={state.defaultServer} /></Plain>;
    case 'blocked': return <Plain locale={state.locale}><BlockedScreen code={state.code} /></Plain>;
    case 'first-sync': return <Plain locale={state.locale}><FirstSyncScreen online={state.online} /></Plain>;
    case 'choose-employee': return <div className="shell"><Plain locale={state.locale}><EmployeeScreen employees={state.employees} /></Plain><StatusBar status={state.status} suspended={state.shop.suspended} /></div>;
    case 'ready': return <Shell state={state} />;
  }
}

function Plain({ locale, children }: { locale: Locale; children: React.ReactNode }) {
  return <main className="plain"><LanguageButton locale={locale} />{children}</main>;
}

/** Shows the name of the other language, written in that language. */
function LanguageButton({ locale }: { locale: Locale }) {
  const { t } = useWords();
  const other = locale === 'ar' ? 'ckb' : 'ar';
  return <button className="quiet language" lang={other} onClick={() => void shop.setLocale({ locale: other })}>{t(`language.${other}`)}</button>;
}

function Shell({ state }: { state: Ready }) {
  const { t, code } = useWords();
  const [tab, setTab] = useState<Tab>('customers');
  const employee = state.employee!;
  const manages = employee.role === 'owner' || employee.role === 'manager';
  const tabs: Tab[] = ['customers', 'payments', 'attention'];
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const index = ['F1', 'F3', 'F4'].indexOf(event.key);
      if (index < 0 || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      setTab(tabs[index]!);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="shell">
      <header>
        <strong className="shop-name">{state.shop.branch} <bdi className="tag">{state.shop.branchCode}-{state.shop.deviceCode}</bdi></strong>
        <nav>
          {tabs.map((name, i) => (
            <button key={name} aria-current={tab === name ? 'page' : undefined} onClick={() => setTab(name)}>
              {t(`nav.${name}`)}
              {name === 'attention' && state.status.attention > 0 ? <span className="count">{state.status.attention}</span> : null}
              <kbd>{['F1', 'F3', 'F4'][i]}</kbd>
            </button>
          ))}
        </nav>
        <span className="who">{employee.name} <small>{code('role', employee.role)}</small></span>
        <button className="quiet" onClick={() => void shop.endSession()}>{t('employee.switch')}</button>
        <LanguageButton locale={state.locale} />
      </header>
      <main className="content">
        {tab === 'customers' ? <CustomersScreen canWrite={!state.shop.suspended && employee.role !== 'accountant'} manages={manages} /> : null}
        {tab === 'payments' ? <PaymentsScreen manages={manages && !state.shop.suspended} /> : null}
        {tab === 'attention' ? <AttentionScreen manages={manages && !state.shop.suspended} /> : null}
      </main>
      <StatusBar status={state.status} suspended={state.shop.suspended} onAttention={() => setTab('attention')} />
    </div>
  );
}
