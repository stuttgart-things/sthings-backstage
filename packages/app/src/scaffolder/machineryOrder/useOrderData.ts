/**
 * One read of the order service for a field (#291), with the user's order
 * token from {@link useOrderToken}.
 *
 * The read runs when the token or the key changes, and on `retry()`; never
 * because a render happened. A 401 (an error with `canSignIn`) marks the
 * sent token as rejected (`rejectToken`): the token state becomes
 * `signedOut` and the field offers sign-in. Only a new token reads again,
 * so 401 -> refresh -> 401 cannot loop.
 *
 * @packageDocumentation
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { isMachineryOrderError } from './errors';
import { OrderTokenState } from './useOrderToken';

export type OrderDataState<T> =
  /** No token, or nothing to read (key undefined). */
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'ready'; data: T }
  /** Usually a MachineryOrderError; its message is for the form. */
  | { state: 'error'; error: Error };

interface Stored<T> {
  token: string;
  key: string;
  result: OrderDataState<T>;
}

const IDLE = { state: 'idle' } as const;
const LOADING = { state: 'loading' } as const;

export interface OrderData<T> {
  result: OrderDataState<T>;
  /** Reads again with the same token (for errors with `canRetry`). */
  retry: () => void;
}

/**
 * Reads `load(token)` while the user is signed in and `key` is set. `key`
 * names what is read (e.g. the template name): a new key reads again.
 * `load` may change on every render; only token, key and retry trigger.
 */
export function useOrderData<T>(
  order: Pick<OrderTokenState, 'token' | 'rejectToken'>,
  key: string | undefined,
  load: (token: string) => Promise<T>,
): OrderData<T> {
  const { token } = order;
  const loadRef = useRef(load);
  loadRef.current = load;
  // Read through a ref: the effect must not run again because the caller
  // passes a new function.
  const rejectRef = useRef(order.rejectToken);
  rejectRef.current = order.rejectToken;
  const [attempt, setAttempt] = useState(0);
  // The result with the token and key it was read for: a result of an
  // earlier token or key is never returned, not even for one render.
  const [stored, setStored] = useState<Stored<T>>();

  useEffect(() => {
    if (!token || key === undefined) return undefined;
    let current = true;
    const set = (result: OrderDataState<T>) => {
      if (current) setStored({ token, key, result });
    };
    set({ state: 'loading' });
    loadRef.current(token).then(
      data => set({ state: 'ready', data }),
      e => {
        if (!current) return;
        set({
          state: 'error',
          error: e instanceof Error ? e : new Error(String(e)),
        });
        // The service refused this token: never send it again.
        if (isMachineryOrderError(e) && e.canSignIn) rejectRef.current(token);
      },
    );
    return () => {
      current = false;
    };
  }, [token, key, attempt]);

  const retry = useCallback(() => setAttempt(a => a + 1), []);
  let result: OrderDataState<T>;
  if (!token || key === undefined) {
    result = IDLE;
  } else if (!stored || stored.token !== token || stored.key !== key) {
    result = LOADING;
  } else {
    result = stored.result;
  }
  return { result, retry };
}
