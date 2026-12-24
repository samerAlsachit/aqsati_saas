import { useEffect, useState } from 'react';
import type { SyncStatus } from '../../shared/api.js';
import { showInstant, useWords } from '../i18n/index.js';

const DAY = 24 * 3_600_000;

/** Always visible (architecture.md section 4): the shop must know what has not reached the server. */
export function StatusBar({ status, suspended, onAttention }: { status: SyncStatus; suspended: boolean; onAttention?: () => void }) {
  const { t } = useWords();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const old = status.oldestPending !== null && now - new Date(status.oldestPending).getTime() > DAY;
  const connection = status.uploadFailing ? 'failing' : status.online ? 'online' : 'offline';
  return (
    <footer className={old || suspended ? 'status warn' : 'status'} data-pending={status.pending} data-online={status.online}>
      <span className={`connection ${connection}`}>{t(`status.${connection}`)}</span>
      <span>{status.pending > 0 ? t('status.pending', { count: status.pending }) : t('status.allsent')}</span>
      <span>{status.lastSyncedAt ? t('status.last', { time: showInstant(status.lastSyncedAt) }) : t('status.never')}</span>
      {suspended ? <strong role="alert">{t('status.suspended')}</strong> : old ? <strong role="alert">{t('status.old')}</strong> : null}
      {status.attention > 0 && onAttention ? <button className="quiet end" onClick={onAttention}>{t('status.attention', { count: status.attention })}</button> : null}
    </footer>
  );
}
