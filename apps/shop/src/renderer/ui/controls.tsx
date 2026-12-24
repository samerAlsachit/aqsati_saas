import { useEffect, useId, useRef, type InputHTMLAttributes, type ReactNode } from 'react';
import type { Currency } from '@aqsati/money-core';
import { useWords } from '../i18n/index.js';

export function Field({ label, error, ...input }: { label: string; error?: string | null } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} autoComplete="off" aria-invalid={error ? true : undefined} {...input} />
      {error ? <p className="field-error">{error}</p> : null}
    </div>
  );
}

/** Numbers keep their left-to-right order inside right-to-left text. */
export function Money({ minor, currency }: { minor: bigint | string | number; currency: Currency }) {
  return <bdi className="number">{useWords().money(minor, currency)}</bdi>;
}

export function ErrorNote({ code }: { code: string | null }) {
  const words = useWords();
  return code ? <p className="note bad" role="alert">{words.code('error', code)}</p> : null;
}

/** The states every list has: reading, failed, empty. */
export function ListState({ loading, error, empty, retry }: { loading: boolean; error: string | null; empty: string | null; retry: () => void }) {
  const { t, code } = useWords();
  if (error) return <div className="blank" role="alert"><p>{error === 'UNEXPECTED' ? t('common.readfailed') : code('error', error)}</p><button onClick={retry}>{t('common.retry')}</button></div>;
  if (loading) return <div className="blank" aria-busy="true"><p>{t('app.loading')}</p></div>;
  return empty ? <div className="blank"><p>{empty}</p></div> : null;
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); onClose(); }}
      // A key held down must not confirm anything: it may still be the Enter that opened the dialog.
      onKeyDown={(event) => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); }}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
    </dialog>
  );
}
