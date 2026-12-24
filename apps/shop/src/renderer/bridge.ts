import { useCallback, useEffect, useRef, useState } from 'react';
import type { Answer, Bridge, RequestName } from '../shared/api.js';

declare global {
  interface Window {
    aqsati: Bridge;
  }
}

export const shop = window.aqsati;

export interface Live<T> {
  data: T | undefined;
  /** An error code to translate. The last good data stays on the screen. */
  error: string | null;
  reload: () => void;
}

/** Reads local data, and reads it again whenever it changes: here, or by a sync from another device. */
export function useLive<N extends RequestName>(load: () => Promise<Answer<N>>, deps: unknown[], kinds: ('data' | 'state')[] = ['data']): Live<Extract<Answer<N>, { ok: true }>['value']> {
  type Value = Extract<Answer<N>, { ok: true }>['value'];
  const [result, setResult] = useState<{ data: Value | undefined; error: string | null }>({ data: undefined, error: null });
  const latest = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(() => {
    const run = ++latest.current;
    void load().then((answer) => {
      // An older answer must not replace a newer one.
      if (run !== latest.current) return;
      setResult((before) => (answer.ok ? { data: answer.value as Value, error: null } : { data: before.data, error: answer.code }));
    });
  }, deps);
  useEffect(() => {
    reload();
    return shop.onChange((kind) => {
      if (kinds.includes(kind)) reload();
    });
  }, [reload]);
  return { ...result, reload };
}

/** Runs one write at a time: a second click or Enter while saving does nothing. */
export function useAction(): { busy: boolean; error: string | null; run: <N extends RequestName>(work: () => Promise<Answer<N>>, done?: (value: Extract<Answer<N>, { ok: true }>['value']) => void) => void } {
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const running = useRef(false);
  return {
    ...state,
    run: (work, done) => {
      if (running.current) return;
      running.current = true;
      setState({ busy: true, error: null });
      void work().then((answer) => {
        running.current = false;
        setState({ busy: false, error: answer.ok ? null : answer.code });
        if (answer.ok) done?.(answer.value as never);
      });
    },
  };
}
