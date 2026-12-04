import { classifyError, embeddingsFailedAttempt, errorText } from './errors';

const apiError = (status: number, code?: string) =>
  Object.assign(new Error(`${status} provider says no`), { status, code });

describe('classifyError', () => {
  it.each([
    [apiError(429), 'rate-limit'],
    [
      Object.assign(new Error('x'), { lc_error_code: 'MODEL_RATE_LIMIT' }),
      'rate-limit',
    ],
    [apiError(422), 'rejected'],
    [apiError(413), 'rejected'],
    [apiError(400, 'content_filter'), 'rejected'],
    [apiError(400, 'content_policy_violation'), 'rejected'],
    [apiError(400), 'other'],
    [apiError(401), 'other'],
    [apiError(500), 'other'],
    [{ response: { status: 422 } }, 'rejected'],
    [new Error('connection reset'), 'other'],
    ['a string', 'other'],
  ])('%p is %s', (error, expected) => {
    expect(classifyError(error)).toBe(expected);
  });
});

describe('errorText', () => {
  it('leaves out the message of HTTP errors', () => {
    expect(errorText(apiError(422))).toBe('Error 422');
  });

  it('keeps the message of other errors', () => {
    expect(errorText(new Error('connection reset'))).toBe('connection reset');
  });
});

describe('embeddingsFailedAttempt', () => {
  it.each([
    apiError(400),
    apiError(401),
    apiError(404),
    apiError(413),
    apiError(422),
    apiError(429, 'insufficient_quota'),
  ])('does not retry %p', error => {
    const fallback = jest.fn();
    expect(() => embeddingsFailedAttempt(error, fallback)).toThrow(error);
    expect(fallback).not.toHaveBeenCalled();
  });

  it.each([
    apiError(408),
    apiError(429),
    apiError(500),
    apiError(503),
    new Error('socket hang up'),
  ])('leaves %p to the default handler', error => {
    const fallback = jest.fn();
    embeddingsFailedAttempt(error, fallback);
    expect(fallback).toHaveBeenCalledWith(error);
  });

  it("uses LangChain's default handler, which retries a 500", () => {
    expect(() => embeddingsFailedAttempt(apiError(500))).not.toThrow();
  });
});
