/**
 * The orders the user may approve now (sthings-backstage#331), kept live.
 *
 * The list comes from `GET /api/orders/orders?approvable=true` with the
 * user's ZITADEL token: the order service decides what is in it. The
 * service's watch cannot be filtered by `approvable` reliably (an order
 * that someone else approves stops matching, and the watch does not send
 * its change), so the hook follows every change of the orders the user
 * may see (`GET /api/orders/orders/watch`) and reads the list again after
 * one, at most every {@link RELOAD_DEBOUNCE_MS}. When the stream cannot be
 * opened or keeps failing, it reads the list every
 * {@link POLL_INTERVAL_MS} instead.
 *
 * @packageDocumentation
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '@backstage/core-plugin-api';
import {
  MachineryOrder,
  machineryOrderApiRef,
  OrderListQuery,
} from '../../scaffolder/machineryOrder/api';
import { isMachineryOrderError } from '../../scaffolder/machineryOrder/errors';
import { useOrderToken } from '../../scaffolder/machineryOrder/useOrderToken';
import { byCreation } from './approvals';

export const POLL_INTERVAL_MS = 30_000;
export const RELOAD_DEBOUNCE_MS = 500;
export const MAX_STREAM_FAILURES = 3;

export type ApprovalsStatus =
  'loading' | 'loaded' | 'signedOut' | 'notConfigured' | 'error';

export interface ApprovalsState {
  status: ApprovalsStatus;
  items: MachineryOrder[];
  error?: Error;
  updates: 'stream' | 'polling' | 'off';
  token?: string;
  /** Reads the list again now (e.g. after a decision). */
  reload: () => void;
  signIn: () => Promise<void>;
  signingIn: boolean;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}

const APPROVABLE: OrderListQuery = { approvable: true };

/** The orders the user may approve now. */
export function useApprovals(): ApprovalsState {
  return useOrderList(APPROVABLE);
}

/**
 * The orders of `query`, kept live as described above; `/orders` (My
 * orders, machinery-order-service#117) reads `{ mine: true }` or all the
 * user may see. Pass a stable query object (a constant or a memo).
 */
export function useOrderList(query: OrderListQuery): ApprovalsState {
  const api = useApi(machineryOrderApiRef);
  const auth = useOrderToken();
  const { token, rejectToken } = auth;
  const [state, setState] = useState<{
    status: ApprovalsStatus;
    items: MachineryOrder[];
    error?: Error;
    updates: 'stream' | 'polling' | 'off';
  }>({ status: 'loading', items: [], updates: 'off' });
  const reloadRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!token) return undefined;
    const abort = new AbortController();
    const { signal } = abort;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const load = async (): Promise<'ok' | 'stop' | 'retry'> => {
      try {
        const list = await api.listOrders(token, query);
        if (signal.aborted) return 'stop';
        setState(s => ({
          ...s,
          status: 'loaded',
          items: [...(list.items ?? [])].sort(byCreation),
          error: undefined,
        }));
        return 'ok';
      } catch (e) {
        if (signal.aborted) return 'stop';
        if (isMachineryOrderError(e) && e.canSignIn) {
          rejectToken(token);
          return 'stop';
        }
        setState(s => ({
          ...s,
          status: s.status === 'loaded' ? 'loaded' : 'error',
          error: e instanceof Error ? e : new Error(String(e)),
        }));
        return 'retry';
      }
    };

    const scheduleLoad = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        if (!signal.aborted) void load();
      }, RELOAD_DEBOUNCE_MS);
    };
    reloadRef.current = () => void load();

    (async () => {
      setState({ status: 'loading', items: [], updates: 'off' });
      if ((await load()) === 'stop') return;
      const stream = { failures: 0 };
      while (!signal.aborted) {
        if (stream.failures < MAX_STREAM_FAILURES) {
          try {
            await api.watchOrders(token, {
              signal,
              onOpen: () => {
                stream.failures = 0;
                setState(s => ({ ...s, updates: 'stream' }));
                // Changes between the first read and now.
                scheduleLoad();
              },
              onEvent: () => scheduleLoad(),
            });
          } catch (e) {
            if (signal.aborted) return;
            if (isMachineryOrderError(e) && e.canSignIn) {
              rejectToken(token);
              return;
            }
            stream.failures++;
          }
        }
        if (signal.aborted) return;
        setState(s => ({ ...s, updates: 'polling' }));
        await pause(POLL_INTERVAL_MS, signal);
        if (signal.aborted) return;
        if ((await load()) === 'stop') return;
      }
    })();
    return () => {
      if (timer) clearTimeout(timer);
      abort.abort();
      reloadRef.current = () => {};
    };
  }, [api, token, rejectToken, query]);

  const reload = useCallback(() => reloadRef.current(), []);

  let status = state.status;
  if (auth.status === 'notConfigured') status = 'notConfigured';
  else if (auth.status === 'signedOut') status = 'signedOut';
  else if (auth.status === 'error') status = 'error';
  else if (auth.status === 'loading') status = 'loading';

  return {
    status,
    items: status === 'loaded' ? state.items : [],
    error: auth.status === 'error' ? auth.error : state.error,
    updates: status === 'loaded' ? state.updates : 'off',
    token,
    reload,
    signIn: auth.signIn,
    signingIn: auth.signingIn,
  };
}
