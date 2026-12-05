/**
 * The user's ZITADEL access token for the order service (#291).
 *
 * The token comes from the app's OIDC auth API with the order service's
 * project audience and the project roles. It is asked for without a
 * sign-in popup: without a session the hook says `signedOut` and offers
 * `signIn()`, which the field calls from a button ("Sign in with
 * ZITADEL"). There is no fallback to a service token: Backstage never
 * orders in its own name.
 *
 * The token is for the `X-Order-Token` header and the scaffolder secret
 * `orderToken` only; it must never go into form data.
 *
 * After a 401 (a `MachineryOrderError` with `canSignIn`) the field calls
 * `rejectToken(token)` with the token it sent and offers `signIn()`.
 * `refresh()` would only return the same cached token: a rejected token
 * that comes back is reported as `signedOut` with a sign-in-expired error,
 * never as `signedIn`, so a field cannot loop 401 -> refresh -> 401.
 *
 * @packageDocumentation
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  configApiRef,
  OAuthApi,
  SessionApi,
  SessionState,
  useApi,
} from '@backstage/core-plugin-api';
import { oidcAuthApiRef } from '../../apis';
import { MachineryOrderError, toMachineryOrderError } from './errors';

/** Config key of the ZITADEL project the order service accepts tokens for. */
export const ZITADEL_PROJECT_ID_CONFIG = 'machineryOrder.zitadelProjectId';

/** The scopes for a token the order service accepts. */
export function orderTokenScopes(projectId: string): string[] {
  return [
    'openid',
    `urn:zitadel:iam:org:project:id:${projectId}:aud`,
    'urn:zitadel:iam:org:project:roles',
  ];
}

/** What {@link getOrderToken} needs of the OIDC auth API. */
export type OrderTokenAuthApi = Pick<OAuthApi, 'getAccessToken'> &
  Partial<Pick<SessionApi, 'sessionState$'>>;

/** The configured ZITADEL project ID, trimmed; '' when unset. */
export function projectIdOf(configured: unknown): string {
  return typeof configured === 'string' ? configured.trim() : '';
}

/**
 * The order token, or undefined without a session. With `signIn: true` it
 * opens the sign-in popup directly when there is no session; call it that
 * way only from a user action (click), as browsers block other popups.
 */
export async function getOrderToken(
  authApi: OrderTokenAuthApi,
  projectId: string,
  options: { signIn?: boolean } = {},
): Promise<string | undefined> {
  const token = await authApi.getAccessToken(
    orderTokenScopes(projectId),
    options.signIn ? { instantPopup: true } : { optional: true },
  );
  return token || undefined;
}

export type OrderTokenStatus =
  /** Asking the auth API. */
  | 'loading'
  /** `token` is set. */
  | 'signedIn'
  /**
   * No ZITADEL session, or only a token the service rejected (then `error`
   * is a sign-in-expired MachineryOrderError): offer `signIn()`.
   */
  | 'signedOut'
  /** `machineryOrder.zitadelProjectId` is not set in this instance. */
  | 'notConfigured'
  /** The auth API failed; `error` says why. */
  | 'error';

export interface OrderTokenState {
  status: OrderTokenStatus;
  /** The access token while `signedIn`. Never put it into form data. */
  token?: string;
  /** Why the last attempt failed (`error`, a rejected token, a failed `signIn()`). */
  error?: Error;
  /** A `signIn()` is running; a second call is ignored meanwhile. */
  signingIn: boolean;
  /** Opens the sign-in popup. Call it from a click handler only. */
  signIn: () => Promise<void>;
  /**
   * Asks again without a popup, e.g. after a sign-in elsewhere. It returns
   * the cached token: after a 401 use `rejectToken()` and `signIn()`.
   */
  refresh: () => Promise<void>;
  /**
   * Marks token as refused by the order service (401). The state becomes
   * `signedOut` and stays so for as long as the auth API returns this token.
   */
  rejectToken: (token: string) => void;
}

/** The error for a token the order service refused. */
function rejectedError(): MachineryOrderError {
  return toMachineryOrderError(401, undefined);
}

type TokenState = Pick<OrderTokenState, 'status' | 'token' | 'error'>;

/** The order token of the signed-in user, see the module docs. */
export function useOrderToken(): OrderTokenState {
  const configApi = useApi(configApiRef);
  const authApi: OrderTokenAuthApi = useApi(oidcAuthApiRef);
  // getOptional, not getOptionalString: an empty value (an unset env var
  // in app-config) means not configured, not a config error.
  const configured = configApi.getOptional(ZITADEL_PROJECT_ID_CONFIG);
  const projectId = typeof configured === 'string' ? configured.trim() : '';

  const [state, setState] = useState<TokenState>({
    status: projectId ? 'loading' : 'notConfigured',
  });
  const [signingIn, setSigningIn] = useState(false);
  // Only the latest request may set the state.
  const request = useRef(0);
  const signInRunning = useRef(false);
  const rejected = useRef(new Set<string>());

  const fetchToken = useCallback(
    async (signIn: boolean) => {
      if (!projectId) {
        setState({ status: 'notConfigured' });
        return;
      }
      const id = ++request.current;
      try {
        const token = await getOrderToken(authApi, projectId, { signIn });
        if (id !== request.current) return;
        if (!token) {
          setState({ status: 'signedOut' });
        } else if (rejected.current.has(token)) {
          setState({ status: 'signedOut', error: rejectedError() });
        } else {
          setState({ status: 'signedIn', token });
        }
      } catch (e) {
        if (id !== request.current) return;
        const error = e instanceof Error ? e : new Error(String(e));
        // A sign-in the user closed or that was refused leaves them
        // signed out, with the reason.
        setState(
          signIn ? { status: 'signedOut', error } : { status: 'error', error },
        );
      }
    },
    [authApi, projectId],
  );

  const signIn = useCallback(async () => {
    if (signInRunning.current) return;
    signInRunning.current = true;
    setSigningIn(true);
    try {
      await fetchToken(true);
    } finally {
      signInRunning.current = false;
      setSigningIn(false);
    }
  }, [fetchToken]);

  const refresh = useCallback(() => fetchToken(false), [fetchToken]);

  const rejectToken = useCallback((token: string) => {
    if (!token) return;
    rejected.current.add(token);
    setState(prev =>
      prev.token === token
        ? { status: 'signedOut', error: rejectedError() }
        : prev,
    );
  }, []);

  useEffect(() => {
    const requests = request;
    refresh();
    // Follow sign-in and sign-out elsewhere in the app. The subject may
    // replay the current state at once; that costs one more optional call.
    const sub = authApi.sessionState$?.().subscribe(s => {
      if (s === SessionState.SignedIn || s === SessionState.SignedOut) {
        refresh();
      }
    });
    return () => {
      sub?.unsubscribe();
      // Drop answers that arrive after unmount.
      requests.current++;
    };
  }, [authApi, refresh]);

  return { ...state, signingIn, signIn, refresh, rejectToken };
}
