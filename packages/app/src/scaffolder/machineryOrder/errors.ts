/**
 * Errors of the backend `orders` routes (#291) as the order fields show them.
 *
 * The routes (packages/backend/src/plugins/machinery-order/router.ts) pass
 * the order service's status and body through; the body of an error is
 * `{ error: string, fields?: { [parameter]: string } }`. Besides that the
 * router answers itself:
 *
 *   503 `the order service is not configured (machineryOrder.baseUrl)`
 *       ordering is off in this Backstage instance
 *   502 `the order service is not reachable`
 *   401 `no order token: ...`   no X-Order-Token sent
 *   400 `invalid name` / `invalid id`   a name that is not a plain name
 *
 * A 409 (approve/reject of an order that moved on) keeps the service's
 * message: it says what happened (approved by someone else, changed).
 *
 * The order service answers 503 only when the identity provider (the
 * token issuer) cannot be reached, 501 when its template catalog is not
 * configured, 502 when its own upstream fails. Its errors are JSON with a
 * string `error`; a 502, 503 or 504 without one comes from a proxy in
 * between (e.g. while Backstage restarts) and counts as unreachable.
 *
 * Every error becomes a {@link MachineryOrderError} with a message for the
 * form: the fields show it instead of an empty list.
 *
 * @packageDocumentation
 */

/** What went wrong, for the fields to decide what to offer (re-sign-in, retry). */
export type MachineryOrderErrorKind =
  /** 401: the token is missing, expired or not accepted. Offer sign-in. */
  | 'signInExpired'
  /** 503 from the order service: the identity provider is unreachable. */
  | 'identityUnavailable'
  /** 503 from Backstage or 501 from the service: ordering is off. */
  | 'notConfigured'
  /** 502, 504, a 503 that is not the service's, or no answer at all. */
  | 'unreachable'
  /** 403 */
  | 'forbidden'
  /** 404 */
  | 'notFound'
  /** 409: the order moved on (changed, decided, no longer PROpen). Reload. */
  | 'conflict'
  /** 400; per-parameter messages in `fields`. */
  | 'invalid'
  /** Anything else, including a 2xx that is not JSON. */
  | 'unknown';

/**
 * Message of the router's own 503 when `machineryOrder.baseUrl` is unset
 * (router.ts). The order service's 503 never says this.
 */
const NOT_CONFIGURED_PREFIX = 'the order service is not configured';

export const MESSAGES = {
  signInExpired: 'Your sign-in has expired. Sign in again to continue.',
  identityUnavailable: 'The identity service is unavailable. Try again later.',
  notConfigured: 'Ordering is not configured in this instance.',
  catalogNotConfigured:
    'Ordering from the catalog is not configured in the order service.',
  unreachable: 'The order service is not reachable. Try again later.',
  forbidden: 'You are not allowed to do this.',
  notFound: 'Not found.',
  conflict: 'The order has changed in the meantime. Reload it and try again.',
  invalid: 'Some values are invalid.',
  unexpectedAnswer: 'Unexpected answer from the order service.',
} as const;

export interface MachineryOrderErrorOptions {
  kind: MachineryOrderErrorKind;
  /** HTTP status; undefined when there was no answer. */
  status?: number;
  /** The `error` of the answer, as the service wrote it. */
  serviceMessage?: string;
  /** Per-parameter errors of a 400. */
  fields?: Record<string, string>;
}

/** An error of the `orders` routes with a message for the form. */
export class MachineryOrderError extends Error {
  readonly kind: MachineryOrderErrorKind;
  readonly status?: number;
  readonly serviceMessage?: string;
  readonly fields?: Record<string, string>;

  constructor(message: string, options: MachineryOrderErrorOptions) {
    super(message);
    this.name = 'MachineryOrderError';
    this.kind = options.kind;
    this.status = options.status;
    this.serviceMessage = options.serviceMessage;
    this.fields = options.fields;
  }

  /** Whether signing in again may help (offer "Sign in with ZITADEL"). */
  get canSignIn(): boolean {
    return this.kind === 'signInExpired';
  }

  /** Whether trying again later may help. */
  get canRetry(): boolean {
    return this.kind === 'identityUnavailable' || this.kind === 'unreachable';
  }
}

export function isMachineryOrderError(e: unknown): e is MachineryOrderError {
  return e instanceof MachineryOrderError;
}

/** The `error` string of a body, if it has one. */
function bodyMessage(body: unknown): string | undefined {
  const msg = (body as { error?: unknown } | undefined)?.error;
  return typeof msg === 'string' && msg.trim() ? msg.trim() : undefined;
}

/** The string entries of a body's `fields`, if any. */
function bodyFields(body: unknown): Record<string, string> | undefined {
  const fields = (body as { fields?: unknown } | undefined)?.fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v === 'string') out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Upper-cases the first letter and ends with a full stop. */
function sentence(s: string): string {
  const t = s.charAt(0).toUpperCase() + s.slice(1);
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/**
 * The error for an answer that is not 2xx. `body` is the parsed JSON, or
 * undefined when the answer was empty or not JSON.
 */
export function toMachineryOrderError(
  status: number,
  body: unknown,
): MachineryOrderError {
  // Only a string `error` counts: Backstage's own auth answers a 401 with
  // an object `error` ({ name, message }), which still maps to
  // signInExpired below.
  const serviceMessage = bodyMessage(body);
  const fields = bodyFields(body);
  const opts = { status, serviceMessage, fields };
  switch (status) {
    case 400:
      return new MachineryOrderError(
        fields
          ? MESSAGES.invalid
          : sentence(serviceMessage ?? MESSAGES.invalid),
        { ...opts, kind: 'invalid' },
      );
    case 401:
      return new MachineryOrderError(MESSAGES.signInExpired, {
        ...opts,
        kind: 'signInExpired',
      });
    case 403:
      return new MachineryOrderError(
        serviceMessage ? sentence(serviceMessage) : MESSAGES.forbidden,
        { ...opts, kind: 'forbidden' },
      );
    case 404:
      return new MachineryOrderError(
        serviceMessage ? sentence(serviceMessage) : MESSAGES.notFound,
        { ...opts, kind: 'notFound' },
      );
    case 409:
      // The service's 409s say what happened to the order (approved by
      // someone else, no longer PROpen, changed): shown as they are.
      return new MachineryOrderError(
        serviceMessage ? sentence(serviceMessage) : MESSAGES.conflict,
        { ...opts, kind: 'conflict' },
      );
    case 501:
      return new MachineryOrderError(MESSAGES.catalogNotConfigured, {
        ...opts,
        kind: 'notConfigured',
      });
    case 502:
    case 504:
      // The service's own 502 may name internal hosts: not shown.
      return new MachineryOrderError(MESSAGES.unreachable, {
        ...opts,
        kind: 'unreachable',
      });
    case 503:
      if (serviceMessage === undefined) {
        // Not the service's or the router's answer (no JSON `error`): a
        // proxy in between, e.g. while Backstage restarts.
        return new MachineryOrderError(MESSAGES.unreachable, {
          ...opts,
          kind: 'unreachable',
        });
      }
      if (serviceMessage.startsWith(NOT_CONFIGURED_PREFIX)) {
        return new MachineryOrderError(MESSAGES.notConfigured, {
          ...opts,
          kind: 'notConfigured',
        });
      }
      return new MachineryOrderError(MESSAGES.identityUnavailable, {
        ...opts,
        kind: 'identityUnavailable',
      });
    default:
      // serviceMessage may name internal hosts (e.g. a 500 "dial tcp
      // host:443"): kept on the error, not shown.
      return new MachineryOrderError(
        `The order service answered with an unexpected error (HTTP ${status}).`,
        { ...opts, kind: 'unknown' },
      );
  }
}

/** The error for a 2xx that is not a JSON object (e.g. 204, an HTML page). */
export function unexpectedAnswer(status: number): MachineryOrderError {
  return new MachineryOrderError(MESSAGES.unexpectedAnswer, {
    kind: 'unknown',
    status,
  });
}

/** The error for a name or ID the routes cannot take (``, `.`, `..`). */
export function invalidName(what: string): MachineryOrderError {
  return new MachineryOrderError(`Invalid ${what}.`, { kind: 'invalid' });
}

/** The error when the request got no answer (network error, aborted). */
export function networkError(cause: unknown): MachineryOrderError {
  const err = new MachineryOrderError(MESSAGES.unreachable, {
    kind: 'unreachable',
  });
  (err as Error & { cause?: unknown }).cause = cause;
  return err;
}
