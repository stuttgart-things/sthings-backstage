import { PropsWithChildren } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { MockConfigApi, TestApiProvider } from '@backstage/test-utils';
import { configApiRef, SessionState } from '@backstage/core-plugin-api';
import { oidcAuthApiRef } from '../../apis';
import {
  getOrderToken,
  orderTokenScopes,
  useOrderToken,
} from './useOrderToken';

const SCOPES = [
  'openid',
  'urn:zitadel:iam:org:project:id:123:aud',
  'urn:zitadel:iam:org:project:roles',
];

/** A minimal session observable whose state the test sets. */
function sessionStates() {
  const listeners = new Set<(s: SessionState) => void>();
  let current: SessionState = SessionState.SignedOut;
  return {
    sessionState$: () => ({
      subscribe: (fn: (s: SessionState) => void) => {
        listeners.add(fn);
        fn(current);
        return {
          unsubscribe: () => listeners.delete(fn),
          closed: false,
        };
      },
    }),
    listeners: () => listeners.size,
    set(s: SessionState) {
      current = s;
      listeners.forEach(fn => fn(s));
    },
  };
}

function setup(projectId: string | undefined, getAccessToken: jest.Mock) {
  const session = sessionStates();
  const authApi = { getAccessToken, sessionState$: session.sessionState$ };
  const config = new MockConfigApi(
    projectId === undefined
      ? {}
      : { machineryOrder: { zitadelProjectId: projectId } },
  );
  const wrapper = ({ children }: PropsWithChildren<{}>) => (
    <TestApiProvider
      apis={[
        [configApiRef, config],
        [oidcAuthApiRef, authApi as any],
      ]}
    >
      {children}
    </TestApiProvider>
  );
  return { session, ...renderHook(() => useOrderToken(), { wrapper }) };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('orderTokenScopes', () => {
  it('asks for the project audience and roles', () => {
    expect(orderTokenScopes('123')).toEqual(SCOPES);
  });
});

describe('getOrderToken', () => {
  it('asks without a popup by default', async () => {
    const getAccessToken = jest.fn(async () => '');
    await expect(getOrderToken({ getAccessToken }, '123')).resolves.toBe(
      undefined,
    );
    expect(getAccessToken).toHaveBeenCalledWith(SCOPES, { optional: true });
  });

  it('opens the popup directly on sign-in', async () => {
    const getAccessToken = jest.fn(async () => 'tok');
    await expect(
      getOrderToken({ getAccessToken }, '123', { signIn: true }),
    ).resolves.toBe('tok');
    expect(getAccessToken).toHaveBeenCalledWith(SCOPES, {
      instantPopup: true,
    });
  });
});

describe('useOrderToken', () => {
  it('is signed in with a session', async () => {
    const getAccessToken = jest.fn(async () => 'tok');
    const { result } = setup('123', getAccessToken);
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('signedIn'));
    expect(result.current.token).toBe('tok');
    expect(getAccessToken).toHaveBeenCalledWith(SCOPES, { optional: true });
  });

  it('is signed out without a session and never opens a popup itself', async () => {
    const getAccessToken = jest.fn(
      async (_s: string[], _o: { optional?: boolean }) => '',
    );
    const { result } = setup('123', getAccessToken);
    await waitFor(() => expect(result.current.status).toBe('signedOut'));
    expect(result.current.token).toBeUndefined();
    for (const call of getAccessToken.mock.calls) {
      expect(call[1]).toEqual({ optional: true });
    }
  });

  it('signs in on request', async () => {
    const getAccessToken = jest.fn(
      async (_s: string[], o: { instantPopup?: boolean }) =>
        o.instantPopup ? 'tok' : '',
    );
    const { result } = setup('123', getAccessToken);
    await waitFor(() => expect(result.current.status).toBe('signedOut'));
    await act(() => result.current.signIn());
    expect(result.current.status).toBe('signedIn');
    expect(result.current.token).toBe('tok');
  });

  it('stays signed out with the reason when sign-in fails', async () => {
    const getAccessToken = jest.fn(
      async (_s: string[], o: { instantPopup?: boolean }) => {
        if (o.instantPopup) throw new Error('Login failed, popup was closed');
        return '';
      },
    );
    const { result } = setup('123', getAccessToken);
    await waitFor(() => expect(result.current.status).toBe('signedOut'));
    await act(() => result.current.signIn());
    expect(result.current.status).toBe('signedOut');
    expect(result.current.error?.message).toMatch(/popup was closed/);
  });

  it('reports an auth API failure', async () => {
    const getAccessToken = jest.fn(async () => {
      throw new Error('boom');
    });
    const { result } = setup('123', getAccessToken);
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error?.message).toBe('boom');
  });

  it('follows a sign-in elsewhere in the app', async () => {
    let token = '';
    const getAccessToken = jest.fn(async () => token);
    const { result, session } = setup('123', getAccessToken);
    await waitFor(() => expect(result.current.status).toBe('signedOut'));
    token = 'tok';
    act(() => session.set(SessionState.SignedIn));
    await waitFor(() => expect(result.current.status).toBe('signedIn'));
  });

  it.each([undefined, '', '  '])(
    'is not configured without a project id (%j)',
    async projectId => {
      const getAccessToken = jest.fn(async () => 'tok');
      const { result } = setup(projectId, getAccessToken);
      expect(result.current.status).toBe('notConfigured');
      await act(() => result.current.signIn());
      expect(result.current.status).toBe('notConfigured');
      expect(getAccessToken).not.toHaveBeenCalled();
    },
  );

  it('reports a rejected token as signed out, also when it comes back', async () => {
    let token = 'tok';
    const getAccessToken = jest.fn(async () => token);
    const { result } = setup('123', getAccessToken);
    await waitFor(() => expect(result.current.status).toBe('signedIn'));

    act(() => result.current.rejectToken('tok'));
    expect(result.current.status).toBe('signedOut');
    expect(result.current.token).toBeUndefined();
    expect(result.current.error).toMatchObject({
      kind: 'signInExpired',
      canSignIn: true,
    });

    // The cached token comes back: still signed out, no 401 loop.
    await act(() => result.current.refresh());
    expect(result.current.status).toBe('signedOut');
    await act(() => result.current.signIn());
    expect(result.current.status).toBe('signedOut');

    token = 'tok2';
    await act(() => result.current.signIn());
    expect(result.current.status).toBe('signedIn');
    expect(result.current.token).toBe('tok2');
  });

  it('ignores a second signIn() while one runs', async () => {
    const popup = deferred<string>();
    const getAccessToken = jest.fn(
      (_s: string[], o: { instantPopup?: boolean }) =>
        o.instantPopup ? popup.promise : Promise.resolve(''),
    );
    const { result } = setup('123', getAccessToken);
    await waitFor(() => expect(result.current.status).toBe('signedOut'));

    let first!: Promise<void>;
    act(() => {
      first = result.current.signIn();
    });
    expect(result.current.signingIn).toBe(true);
    await act(() => result.current.signIn());
    const popups = getAccessToken.mock.calls.filter(c => c[1].instantPopup);
    expect(popups).toHaveLength(1);

    await act(async () => {
      popup.resolve('tok');
      await first;
    });
    expect(result.current.signingIn).toBe(false);
    expect(result.current.status).toBe('signedIn');
  });

  it('drops an older answer that arrives after a newer one', async () => {
    const answers = [deferred<string>(), deferred<string>()];
    let n = 0;
    const getAccessToken = jest.fn(() => answers[n++].promise);
    const { result } = setup('123', getAccessToken);
    // On mount: one call, and one more for the replayed session state.
    expect(getAccessToken).toHaveBeenCalledTimes(2);

    await act(async () => answers[1].resolve('new'));
    expect(result.current.token).toBe('new');
    await act(async () => answers[0].resolve('old'));
    expect(result.current.token).toBe('new');
  });

  it('drops answers after unmount and unsubscribes', async () => {
    const answer = deferred<string>();
    const getAccessToken = jest.fn(() => answer.promise);
    const { result, session, unmount } = setup('123', getAccessToken);
    expect(session.listeners()).toBe(1);
    unmount();
    expect(session.listeners()).toBe(0);
    await act(async () => answer.resolve('tok'));
    expect(result.current.status).toBe('loading');
  });
});
