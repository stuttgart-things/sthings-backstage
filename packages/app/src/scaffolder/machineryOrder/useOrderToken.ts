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
  /** No ZITADEL session: offer `signIn()`. */
  | 'signedOut'
  /** `machineryOrder.zitadelProjectId` is not set in this instance. */
  | 'notConfigured'
  /** The auth API failed; `error` says why. */
  | 'error';

export interface OrderTokenState {
  status: OrderTokenStatus;
  /** The access token while `signedIn`. Never put it into form data. */
  token?: string;
  /** Why the last attempt failed (`error`, or a failed `signIn()`). */
  error?: Error;
  /** Opens the sign-in popup. Call it from a click handler only. */
  signIn: () => Promise<void>;
  /** Asks again without a popup, e.g. after a 401. */
  refresh: () => Promise<void>;
}

/** The order token of the signed-in user, see the module docs. */
export function useOrderToken(): OrderTokenState {
  const configApi = useApi(configApiRef);
  const authApi: OrderTokenAuthApi = useApi(oidcAuthApiRef);
  // getOptional, not getOptionalString: an empty value (an unset env var
  // in app-config) means not configured, not a config error.
  const configured = configApi.getOptional(ZITADEL_PROJECT_ID_CONFIG);
  const projectId = typeof configured === 'string' ? configured.trim() : '';

  const [state, setState] = useState<
    Pick<OrderTokenState, 'status' | 'token' | 'error'>
  >({ status: projectId ? 'loading' : 'notConfigured' });
  // Only the latest request may set the state.
  const request = useRef(0);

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
        setState(
          token ? { status: 'signedIn', token } : { status: 'signedOut' },
        );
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

  const signIn = useCallback(() => fetchToken(true), [fetchToken]);
  const refresh = useCallback(() => fetchToken(false), [fetchToken]);

  useEffect(() => {
    const requests = request;
    refresh();
    // Follow sign-in and sign-out elsewhere in the app. The first value is
    // the current state, which the call above already covers.
    let first = true;
    const sub = authApi.sessionState$?.().subscribe(s => {
      if (first) {
        first = false;
        return;
      }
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

  return { ...state, signIn, refresh };
}
