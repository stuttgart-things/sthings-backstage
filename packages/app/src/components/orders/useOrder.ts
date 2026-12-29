/**
 * One order of machinery-order-service, kept current for the order cards
 * (sthings-backstage#357, stuttgart-things#5205).
 *
 * Read with the user's own ZITADEL token through the backend plugin
 * `orders`, so the order service decides what the user may see: a 403 or
 * 404 makes the order `hidden`, never an error on the page.
 *
 * Live updates: the order is read once, then followed through
 * `GET /api/orders/orders/:id/watch` (server-sent events, filtered to this
 * order by the backend). When the stream cannot be opened or keeps
 * failing, the hook reads the order every {@link POLL_INTERVAL_MS} instead.
 *
 * @packageDocumentation
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '@backstage/core-plugin-api';
import {
  MachineryOrder,
  machineryOrderApiRef,
  OrderUsage,
} from '../../scaffolder/machineryOrder/api';
import {
  isMachineryOrderError,
  MachineryOrderError,
} from '../../scaffolder/machineryOrder/errors';
import { useOrderToken } from '../../scaffolder/machineryOrder/useOrderToken';
import { currentDecision } from '../approvals/approvals';
import { isSettled, waitsForApproval } from './orderStatus';

/** How often the order is read while the stream is not open. */
export const POLL_INTERVAL_MS = 15_000;
/** After this many failed stream attempts in a row the hook only polls. */
export const MAX_STREAM_FAILURES = 3;

export type OrderLoadStatus =
  /** Reading the token or the order. */
  | 'loading'
  /** `order` is set. */
  | 'loaded'
  /** 403 or 404: not there for this user. The cards show nothing. */
  | 'hidden'
  /** No ZITADEL session: offer `signIn()`. */
  | 'signedOut'
  /** `machineryOrder.zitadelProjectId` is not set: no cards. */
  | 'notConfigured'
  /** Anything else; `error` says what. */
  | 'error';

/** How the order is kept current. */
export type OrderUpdates = 'stream' | 'polling' | 'off';

export interface OrderState {
  status: OrderLoadStatus;
  order?: MachineryOrder;
  error?: Error;
  updates: OrderUpdates;
  /** The token while signed in, for the usage card. */
  token?: string;
  signIn: () => Promise<void>;
  signingIn: boolean;
  /**
   * Shows an order the service answered (dismiss, #368): a settled order is
   * no longer followed, so its answer would not arrive otherwise.
   */
  replace: (order: MachineryOrder) => void;
}

/** 403/404: the order service says the order is not there for this user. */
export function isHiddenError(e: unknown): boolean {
  return (
    isMachineryOrderError(e) &&
    (e.kind === 'notFound' || e.kind === 'forbidden')
  );
}

/** Resolves after ms, or at once when signal aborts. */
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

/** The order `id`, kept current; see the module docs. */
export function useOrder(id: string): OrderState {
  const api = useApi(machineryOrderApiRef);
  const auth = useOrderToken();
  const { token, rejectToken } = auth;
  const [state, setState] = useState<{
    status: OrderLoadStatus;
    order?: MachineryOrder;
    error?: Error;
    updates: OrderUpdates;
  }>({ status: 'loading', updates: 'off' });
  const phase = useRef<string | undefined>(undefined);

  const fail = useCallback(
    (e: unknown) => {
      if (isHiddenError(e)) {
        setState({ status: 'hidden', updates: 'off' });
        return 'stop' as const;
      }
      if (isMachineryOrderError(e) && e.canSignIn && token) {
        rejectToken(token);
        return 'stop' as const;
      }
      setState(s => ({
        ...s,
        // Keep showing the order after a failed refresh.
        status: s.order ? s.status : 'error',
        error: e instanceof Error ? e : new Error(String(e)),
      }));
      return 'retry' as const;
    },
    [token, rejectToken],
  );

  const show = useCallback((order: MachineryOrder) => {
    phase.current = order.status?.phase;
    setState(s => ({ ...s, status: 'loaded', order, error: undefined }));
  }, []);

  useEffect(() => {
    if (!token) return undefined;
    const abort = new AbortController();
    const { signal } = abort;

    const load = async (): Promise<'ok' | 'stop' | 'retry'> => {
      try {
        const order = await api.getOrder(id, token);
        if (signal.aborted) return 'stop';
        show(order);
        return 'ok';
      } catch (e) {
        if (signal.aborted) return 'stop';
        return fail(e);
      }
    };

    (async () => {
      setState({ status: 'loading', updates: 'off' });
      if ((await load()) === 'stop') return;
      // An object, not a let: the stream callbacks in the loop reset it.
      const stream = { failures: 0 };
      while (!signal.aborted) {
        if (
          stream.failures < MAX_STREAM_FAILURES &&
          !isSettled(phase.current)
        ) {
          try {
            await api.watchOrder(id, token, {
              signal,
              // The stream has no initial state: read the order once more
              // so a change between the first read and now is not missed.
              onOpen: () => {
                stream.failures = 0;
                setState(s => ({ ...s, updates: 'stream' }));
                void load();
              },
              onEvent: e => {
                if (signal.aborted) return;
                if (e.type === 'DELETED') {
                  // Deleted, or no longer visible to this user.
                  setState({ status: 'hidden', updates: 'off' });
                  abort.abort();
                  return;
                }
                show(e.order);
              },
            });
            // The service ended the stream (restart, timeout): reconnect.
          } catch (e) {
            if (signal.aborted) return;
            if (isHiddenError(e) || (isMachineryOrderError(e) && e.canSignIn)) {
              fail(e);
              return;
            }
            stream.failures++;
          }
        }
        if (signal.aborted) return;
        const settled = isSettled(phase.current);
        setState(s => ({ ...s, updates: settled ? 'off' : 'polling' }));
        if (settled) return;
        await pause(POLL_INTERVAL_MS, signal);
        if (signal.aborted) return;
        if ((await load()) === 'stop') return;
      }
    })();
    return () => abort.abort();
  }, [api, id, token, fail, show]);

  let status = state.status;
  if (auth.status === 'notConfigured') status = 'notConfigured';
  else if (auth.status === 'signedOut') status = 'signedOut';
  else if (auth.status === 'error') status = 'error';
  else if (auth.status === 'loading') status = 'loading';

  return {
    status,
    order: status === 'loaded' ? state.order : undefined,
    error: auth.status === 'error' ? auth.error : state.error,
    updates: status === 'loaded' ? state.updates : 'off',
    token,
    signIn: auth.signIn,
    signingIn: auth.signingIn,
    replace: show,
  };
}

export type UsageState =
  | { status: 'none' }
  | { status: 'loaded'; usage: OrderUsage }
  | { status: 'error'; error: MachineryOrderError | Error };

/**
 * The usage text of a Ready order (`GET /api/orders/orders/:id/usage`). Read
 * again when the service renders it anew (`status.usage.renderedAt`).
 * Before Ready, and on 403/404, there is none.
 */
export function useOrderUsage(
  id: string,
  token: string | undefined,
  order: MachineryOrder | undefined,
): UsageState {
  const api = useApi(machineryOrderApiRef);
  const [state, setState] = useState<UsageState>({ status: 'none' });
  const ready = order?.status?.phase === 'Ready';
  const renderedAt = order?.status?.usage?.renderedAt;

  useEffect(() => {
    if (!token || !ready) {
      setState({ status: 'none' });
      return undefined;
    }
    let cancelled = false;
    api.getOrderUsage(id, token).then(
      usage => !cancelled && setState({ status: 'loaded', usage }),
      e => {
        if (cancelled) return;
        // 404: no usage text (yet); 403: not for this user.
        setState(
          isHiddenError(e)
            ? { status: 'none' }
            : { status: 'error', error: e as Error },
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, id, token, ready, renderedAt]);

  return state;
}

/**
 * Whether the user may approve what the order waits for now: the order, its
 * change or its teardown. The order service decides, through its
 * `approvable` list; with `selfApproval` in the rule that includes the
 * user's own order. Asked once per phase, and not after a decision. A
 * failed request means no hint, never an error on the card.
 */
export function useMayApprove(
  token: string | undefined,
  order: MachineryOrder,
): boolean {
  const api = useApi(machineryOrderApiRef);
  const id = order.metadata.name;
  const phase = order.status?.phase;
  const open = waitsForApproval(phase) && !currentDecision(order);
  const [may, setMay] = useState(false);

  useEffect(() => {
    setMay(false);
    if (!token || !open) return undefined;
    let cancelled = false;
    api.listOrders(token, { approvable: true }).then(
      list => {
        if (cancelled) return;
        setMay((list.items ?? []).some(o => o.metadata.name === id));
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [api, token, id, phase, open]);

  return may && open;
}
