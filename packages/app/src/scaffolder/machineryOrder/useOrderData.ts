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
  const { token, rejectToken } = order;
  const loadRef = useRef(load);
  loadRef.current = load;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<OrderDataState<T>>({ state: 'idle' });

  useEffect(() => {
    if (!token || key === undefined) {
      setResult({ state: 'idle' });
      return undefined;
    }
    let current = true;
    setResult({ state: 'loading' });
    loadRef.current(token).then(
      data => {
        if (current) setResult({ state: 'ready', data });
      },
      e => {
        if (!current) return;
        const error = e instanceof Error ? e : new Error(String(e));
        setResult({ state: 'error', error });
        // The service refused this token: never send it again.
        if (isMachineryOrderError(e) && e.canSignIn) rejectToken(token);
      },
    );
    return () => {
      current = false;
    };
  }, [token, key, attempt, rejectToken]);

  const retry = useCallback(() => setAttempt(a => a + 1), []);
  return { result, retry };
}
