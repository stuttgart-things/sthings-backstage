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

/**
 * Whether the approval is about a change of the order: its change-claim
 * pull request is open (`ChangePROpen`, machinery-order-service#67).
 */
export function isChange(order: MachineryOrder): boolean {
  return order.status?.phase === 'ChangePROpen';
}

/** The decision the approver would make: the teardown's, the change's or the order's. */
export function currentDecision(
  order: MachineryOrder,
): OrderDecision | undefined {
  if (isTeardown(order)) return order.spec?.teardown?.decision;
  if (isChange(order)) return order.spec?.change?.decision;
  return order.spec?.decision;
}

/**
 * The parameters a change asks for, each with the value the order is
 * built with now (the change in effect, else the intake) and the asked
 * one. Sorted by name. Only these are news to the approver
 * (machinery-order-service#122).
 */
export function changeRows(
  order: MachineryOrder,
): Array<{ name: string; current: string; next: string }> {
  const asked = order.spec?.change?.parameters ?? {};
  const revision = order.status?.revision;
  const rendered =
    (revision &&
      order.spec?.revisions?.find(r => r.attempt === revision)?.rendered) ||
    order.spec?.rendered;
  const now: Record<string, unknown> = {
    ...(order.spec?.parameters ?? {}),
    ...(rendered?.parameters ?? {}),
    ...(rendered?.effectiveParameters ?? {}),
  };
  return Object.keys(asked)
    .sort()
    .map(name => ({
      name,
      current: now[name] === undefined ? '(default)' : paramText(now[name]),
      next: paramText(asked[name]),
    }));
}

/** `size: small → large` for a change, see {@link changeRows}. */
export function changeSummary(order: MachineryOrder): string {
  return changeRows(order)
    .map(r => `${r.name}: ${r.current} → ${r.next}`)
    .join(', ');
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
  change = false,
): string | undefined {
  const t = text.trim();
  if (kind === 'reject' && !t) {
    if (teardown)
      return 'A reason is required: whoever asked for the deletion reads it.';
    if (change)
      return 'A reason is required: whoever asked for the change reads it.';
    return 'A reason is required: the orderer reads it.';
  }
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
