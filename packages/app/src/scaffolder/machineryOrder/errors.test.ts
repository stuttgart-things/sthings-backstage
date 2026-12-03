import {
  MESSAGES,
  MachineryOrderError,
  isMachineryOrderError,
  networkError,
  toMachineryOrderError,
} from './errors';

describe('toMachineryOrderError', () => {
  it.each([
    // [status, body, kind, message]
    [401, { error: 'token expired' }, 'signInExpired', MESSAGES.signInExpired],
    [
      401,
      {
        error: 'no order token: send the ZITADEL access token in x-order-token',
      },
      'signInExpired',
      MESSAGES.signInExpired,
    ],
    [
      503,
      { error: 'the order service is not configured (machineryOrder.baseUrl)' },
      'notConfigured',
      MESSAGES.notConfigured,
    ],
    [
      503,
      { error: 'issuer: connection refused' },
      'identityUnavailable',
      MESSAGES.identityUnavailable,
    ],
    [503, undefined, 'identityUnavailable', MESSAGES.identityUnavailable],
    [
      501,
      { error: 'the template catalog is not configured' },
      'notConfigured',
      MESSAGES.catalogNotConfigured,
    ],
    [
      502,
      { error: 'the order service is not reachable' },
      'unreachable',
      MESSAGES.unreachable,
    ],
    [
      502,
      { error: 'claim-machinery-api: dial tcp internal-host:443' },
      'unreachable',
      MESSAGES.unreachable,
    ],
    [
      403,
      { error: 'auto-merge not allowed on cluster-a' },
      'forbidden',
      'Auto-merge not allowed on cluster-a.',
    ],
    [403, {}, 'forbidden', MESSAGES.forbidden],
    [404, { error: 'order not found' }, 'notFound', 'Order not found.'],
    [
      404,
      { error: 'template "vm": you may not order it' },
      'notFound',
      'Template "vm": you may not order it.',
    ],
    [404, undefined, 'notFound', MESSAGES.notFound],
    [400, { error: 'invalid name' }, 'invalid', 'Invalid name.'],
    [
      500,
      { error: 'boom' },
      'unknown',
      'The order service answered with HTTP 500: boom',
    ],
    [418, undefined, 'unknown', 'The order service answered with HTTP 418'],
  ])('%i %j -> %s', (status, body, kind, message) => {
    const err = toMachineryOrderError(status, body);
    expect(err).toBeInstanceOf(MachineryOrderError);
    expect(isMachineryOrderError(err)).toBe(true);
    expect(err.kind).toBe(kind);
    expect(err.status).toBe(status);
    expect(err.message).toBe(message);
  });

  it('keeps the per-parameter errors of a 400', () => {
    const err = toMachineryOrderError(400, {
      error: 'invalid parameters',
      fields: { size: 'must be one of S, M', name: 'is required', bad: 1 },
    });
    expect(err.kind).toBe('invalid');
    expect(err.message).toBe(MESSAGES.invalid);
    expect(err.serviceMessage).toBe('invalid parameters');
    expect(err.fields).toEqual({
      size: 'must be one of S, M',
      name: 'is required',
    });
  });

  it('ignores fields that are not an object', () => {
    expect(
      toMachineryOrderError(400, { error: 'x', fields: ['a'] }).fields,
    ).toBeUndefined();
    expect(
      toMachineryOrderError(400, { error: 'x', fields: 'a' }).fields,
    ).toBeUndefined();
  });

  it('says what may help', () => {
    expect(toMachineryOrderError(401, {}).canSignIn).toBe(true);
    expect(toMachineryOrderError(401, {}).canRetry).toBe(false);
    expect(toMachineryOrderError(503, {}).canRetry).toBe(true);
    expect(toMachineryOrderError(502, {}).canRetry).toBe(true);
    expect(
      toMachineryOrderError(503, {
        error: 'the order service is not configured (machineryOrder.baseUrl)',
      }).canRetry,
    ).toBe(false);
    expect(toMachineryOrderError(403, {}).canSignIn).toBe(false);
  });
});

describe('networkError', () => {
  it('is unreachable and keeps the cause', () => {
    const cause = new TypeError('Failed to fetch');
    const err = networkError(cause);
    expect(err.kind).toBe('unreachable');
    expect(err.status).toBeUndefined();
    expect(err.message).toBe(MESSAGES.unreachable);
    expect((err as Error & { cause?: unknown }).cause).toBe(cause);
  });
});
