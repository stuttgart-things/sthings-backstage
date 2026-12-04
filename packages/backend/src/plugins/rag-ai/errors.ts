import { AsyncCaller } from '@langchain/core/utils/async_caller';

/** How an embeddings call failed, see classifyError. */
export type ErrorClass = 'rate-limit' | 'rejected' | 'other';

/** 400 codes of OpenAI-compatible content filters. */
const CONTENT_FILTER_CODES = ['content_filter', 'content_policy_violation'];

/**
 * HTTP status of an error from the OpenAI client (also as wrapped by
 * LangChain), if it has one.
 */
export function errorStatus(e: unknown): number | undefined {
  if (!e || typeof e !== 'object') {
    return undefined;
  }
  const err = e as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
  };
  for (const status of [err.status, err.statusCode, err.response?.status]) {
    if (typeof status === 'number') {
      return status;
    }
  }
  return undefined;
}

/** The provider's error code (`code` of the OpenAI client's APIError). */
function errorCode(e: unknown): unknown {
  return e && typeof e === 'object'
    ? (e as { code?: unknown }).code
    : undefined;
}

/**
 * - `rate-limit` (429): LangChain has already retried with backoff, further
 *   requests of this run would fail as well.
 * - `rejected` (413, 422, 400 from a content filter): the provider refused
 *   this input; other inputs go through.
 * - `other`: anything else (network, 5xx, database, ...).
 */
export function classifyError(e: unknown): ErrorClass {
  const status = errorStatus(e);
  const lcCode = (e as { lc_error_code?: unknown } | undefined)?.lc_error_code;
  if (status === 429 || lcCode === 'MODEL_RATE_LIMIT') {
    return 'rate-limit';
  }
  if (
    status === 413 ||
    status === 422 ||
    (status === 400 && CONTENT_FILTER_CODES.includes(String(errorCode(e))))
  ) {
    return 'rejected';
  }
  return 'other';
}

/** Error name and HTTP status, without the message (may quote input). */
export function describeError(e: unknown): string {
  const status = errorStatus(e);
  const name = e instanceof Error ? e.constructor.name || e.name : typeof e;
  return status === undefined ? name : `${name} ${status}`;
}

/**
 * Text of an error for the log: the provider's message may quote the
 * input, so HTTP errors only by name and status; others (network,
 * database, ...) with their message.
 */
export function errorText(e: unknown): string {
  if (errorStatus(e) !== undefined) {
    return describeError(e);
  }
  return e instanceof Error ? e.message : String(e);
}

type FailedAttemptHandler = (error: unknown) => unknown;

// LangChain does not export its default handler; a fresh caller has it.
const langChainDefault = (
  new AsyncCaller({}) as unknown as { onFailedAttempt: FailedAttemptHandler }
).onFailedAttempt;

/**
 * `onFailedAttempt` for the embeddings client. LangChain retries every
 * error up to 6 times with backoff, except 400-409 and 413; a 422 from a
 * content filter would be sent 7 times. This rethrows (= no retry) every
 * 4xx except 408 and 429, and a used-up quota; everything else goes to
 * LangChain's default handler (backoff, Retry-After of a 429).
 */
export function embeddingsFailedAttempt(
  error: unknown,
  fallback: FailedAttemptHandler = langChainDefault,
): unknown {
  const status = errorStatus(error);
  if (
    status !== undefined &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    status !== 429
  ) {
    throw error;
  }
  if (errorCode(error) === 'insufficient_quota') {
    throw error;
  }
  return fallback(error);
}
