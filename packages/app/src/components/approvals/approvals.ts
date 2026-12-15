/**
 * Pure helpers of the approvals view (sthings-backstage#331): what the
 * detail shows of an order, and the checks of the decision dialog. The
 * order service decides who may approve; these only shape its answers.
 *
 * @packageDocumentation
 */
import {
  MachineryOrder,
  OrderDecision,
} from '../../scaffolder/machineryOrder/api';

/** The service's limit for a comment or reason (ADR 0007). */
export const MAX_DECISION_TEXT = 500;

/** `user:default/jane` -> `jane`; other refs stay as they are. */
export function shortRef(ref: string | undefined): string {
  if (!ref) return '';
  const m = /^user:[^/]+\/(.+)$/.exec(ref);
  return m ? m[1] : ref;
}

/** A parameter value as one line of text. */
export function paramText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

/**
 * The order's parameters as rows: the ones it was rendered with
 * (defaults included) when the service has them, else the ones the
 * orderer sent. Sorted by name.
 */
export function parameterRows(
  order: MachineryOrder,
): Array<{ name: string; value: string }> {
  const params =
    order.spec?.rendered?.effectiveParameters ?? order.spec?.parameters ?? {};
  return Object.keys(params)
    .sort()
    .map(name => ({ name, value: paramText(params[name]) }));
}

/** The management cluster the order goes to. */
export function clusterOf(order: MachineryOrder): string {
  return (
    order.status?.placement?.managementCluster ??
    order.spec?.placement?.managementCluster ??
    ''
  );
}

/**
 * Whether the approval is about the order's teardown: its delete-claim
 * pull request is open (`TeardownPROpen`, machinery-order-service#101).
 * The service's `approvable` list holds both; the phase tells them apart.
 */
export function isTeardown(order: MachineryOrder): boolean {
  return order.status?.phase === 'TeardownPROpen';
}

/** The decision the approver would make: the teardown's or the order's. */
export function currentDecision(
  order: MachineryOrder,
): OrderDecision | undefined {
  return isTeardown(order)
    ? order.spec?.teardown?.decision
    : order.spec?.decision;
}

/** `Kind name` (with namespace) of what the order built, or ''. */
export function xrText(order: MachineryOrder): string {
  const x = order.status?.xrRef;
  if (!x?.kind || !x.name) return '';
  return `${x.kind} ${x.namespace ? `${x.namespace}/` : ''}${x.name}`;
}

/**
 * Why the decision dialog cannot be sent yet, or undefined: a reject needs
 * a reason, both at most {@link MAX_DECISION_TEXT} characters.
 */
export function decisionProblem(
  kind: 'approve' | 'reject',
  text: string,
  teardown = false,
): string | undefined {
  const t = text.trim();
  if (kind === 'reject' && !t)
    return teardown
      ? 'A reason is required: whoever asked for the deletion reads it.'
      : 'A reason is required: the orderer reads it.';
  if (t.length > MAX_DECISION_TEXT) {
    return `At most ${MAX_DECISION_TEXT} characters.`;
  }
  return undefined;
}

/** Newest first, like the service's list. */
export function byCreation(a: MachineryOrder, b: MachineryOrder): number {
  return (b.metadata.creationTimestamp ?? '').localeCompare(
    a.metadata.creationTimestamp ?? '',
  );
}
