/**
 * What the order cards say about an order (sthings-backstage#357,
 * stuttgart-things#5205): the phase in the orderer's words, who the order
 * waits on (stuttgart-things#5149, Baustein B), and when the "How to use"
 * card shows. No React here, so the rules are tested on their own.
 *
 * @packageDocumentation
 */
import { Entity } from '@backstage/catalog-model';
import {
  MachineryOrder,
  OrderPullRequest,
  OrderUsage,
  OrderUsagePart,
} from '../../scaffolder/machineryOrder/api';
import { currentDecision } from '../approvals/approvals';

/**
 * The order ID on an entity. The sthings-vms provider copies it from the
 * claim (machinery-order-service writes it on the XRs of its orders) onto the
 * order entity (`type: machinery-order`) and the VM the claim built.
 */
export const ORDER_ID_ANNOTATION = 'stuttgart-things.com/order-id';

/** Order IDs are Kubernetes names without dots, e.g. ord-0123abcd. */
const ORDER_ID = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** The order ID of an entity, or undefined when it has none (or a bad one). */
export function orderIdOf(entity: Entity): string | undefined {
  const id = entity.metadata.annotations?.[ORDER_ID_ANNOTATION]?.trim();
  return id && ORDER_ID.test(id) ? id : undefined;
}

/** For EntitySwitch: the entity names an order of machinery-order-service. */
export function hasOrderId(entity: Entity): boolean {
  return orderIdOf(entity) !== undefined;
}

/** Who has to act next. */
export type WaitingOnWho =
  /** The order service itself (rendering, placing, opening the PR). */
  | 'service'
  /** A person of the platform team: merge the PR, or look into a failure. */
  | 'platform'
  /** The auto-merge rule: the PR merges once its checks pass. */
  | 'autoMerge'
  /** Flux on the management cluster applies the merge. */
  | 'flux'
  /** Crossplane and its provider build the resource. */
  | 'crossplane'
  /** Others' orders: the capacity pool is full. */
  | 'capacity'
  /** Nobody: the order is done (Ready, cancelled, removed, closed). */
  | 'nobody';

export interface WaitingOn {
  who: WaitingOnWho;
  /** One line for the orderer. */
  text: string;
  /** The pull request that waits for a merge, if any. */
  pullRequest?: OrderPullRequest;
}

export type PhaseTone = 'progress' | 'ok' | 'error' | 'done';

export interface OrderSummary {
  /** The phase as the service names it (`Ordered` when it has none yet). */
  phase: string;
  /** The phase in the orderer's words. */
  title: string;
  tone: PhaseTone;
  waitingOn: WaitingOn;
  /** Failed only: what the orderer can do now. */
  nextStep?: string;
  /** The management cluster the order goes to, once placed. */
  managementCluster?: string;
}

/** Phases in the orderer's words, for the headline and the timeline. */
const TITLES: Record<string, string> = {
  Ordered: 'Order received',
  Placed: 'Order received',
  WaitingForCapacity: 'Waiting for capacity',
  PROpen: 'Waiting for approval',
  Merged: 'Approved, rolling out',
  Applied: 'Approved, rolling out',
  Recovered: 'Restored from git, being provisioned',
  Building: 'Being provisioned',
  Ready: 'Ready',
  ChangePROpen: 'Change waiting for approval',
  Changing: 'Change being applied',
  TeardownPROpen: 'Removal waiting for approval',
  TearingDown: 'Being removed',
  Deleted: 'Removed',
  Cancelled: 'Cancelled',
  Failed: 'Failed',
  Dismissed: 'Closed',
};

/**
 * Events of a timeline entry in the orderer's words: a decision or note
 * within a phase reads as what happened, not as the phase it happened in
 * (an approved change is no longer waiting, machinery-order-service#122).
 */
const EVENT_TITLES: Record<string, string> = {
  AwaitingApproval: 'Waiting for approval',
  Approved: 'Approved',
  Rejected: 'Rejected',
  ChangeAwaitingApproval: 'Change waiting for approval',
  ChangeApproved: 'Change approved',
  ChangeRejected: 'Change rejected',
  ChangeWithdrawn: 'Change withdrawn',
  Changed: 'Change applied',
  TeardownAwaitingApproval: 'Removal waiting for approval',
  TeardownApproved: 'Removal approved',
  TeardownRejected: 'Removal rejected',
  Extended: 'Lifetime extended',
  ExpiryWarning: 'Lifetime runs out soon',
  ExpiryReminder: 'Lifetime ran out, removal waits for approval',
  ExpiryWithdrawn: 'Removal after expiry withdrawn',
  WaitingForCapacity: 'Waiting for capacity',
  CapacityAvailable: 'Capacity available',
};

/** A timeline entry's title: its event when it has a known one, else its phase. */
export function historyTitle(h: { phase?: string; event?: string }): string {
  return (h.event && EVENT_TITLES[h.event]) || phaseTitle(h.phase);
}

/** The phase in the orderer's words; an unknown phase as it is. */
export function phaseTitle(phase: string | undefined): string {
  if (!phase) return TITLES.Ordered;
  return TITLES[phase] ?? phase;
}

/** What waits in each approval phase, and the condition its decision sets. */
const DECIDED: Record<string, { subject: string; condition: string }> = {
  PROpen: { subject: '', condition: 'Approval' },
  ChangePROpen: { subject: 'Change ', condition: 'ChangeApproval' },
  TeardownPROpen: { subject: 'Removal ', condition: 'TeardownApproval' },
};

/**
 * The state between a decision and its effect: the order stays in its
 * approval phase until the service merged (once the checks pass) or closed
 * the pull request. Undefined while nobody decided.
 */
function decided(
  order: MachineryOrder,
): { title: string; waitingOn: WaitingOn } | undefined {
  const what = DECIDED[order.status?.phase ?? ''];
  const decision = currentDecision(order)?.decision;
  if (!what || !decision) return undefined;
  const title = (text: string) =>
    what.subject ? `${what.subject}${text.toLowerCase()}` : text;
  if (decision !== 'Approved') {
    return {
      title: title('Rejected, being closed'),
      waitingOn: {
        who: 'service',
        text: 'The order service: it closes the pull request',
      },
    };
  }
  const c = order.status?.conditions?.find(x => x.type === what.condition);
  if (c?.status === 'False') {
    return {
      title: title('Approved, but not merged'),
      waitingOn: {
        who: 'platform',
        text: `The platform team: ${c.message || 'the pull request cannot be merged'}`,
      },
    };
  }
  const checks = c?.reason === 'Waiting' && c.message ? ` (${c.message})` : '';
  return {
    title: title('Approved, waiting for checks'),
    waitingOn: {
      who: 'service',
      text: `Pull request checks${checks}: the order service merges it once they pass`,
    },
  };
}

/**
 * The order's phase in the orderer's words, with its decision: an approved
 * order whose pull request is still open no longer waits for approval.
 */
export function orderTitle(order: MachineryOrder): string {
  return decided(order)?.title ?? phaseTitle(order.status?.phase);
}

/** The management cluster of the order, once the service placed it. */
export function managementClusterOf(order: MachineryOrder): string | undefined {
  return (
    order.status?.placement?.managementCluster ||
    order.spec?.placement?.managementCluster ||
    undefined
  );
}

/** A merge by a person, or by the auto-merge rule when the order asked for it. */
function mergeWaitingOn(
  autoMerge: boolean,
  pullRequest: OrderPullRequest | undefined,
  what: string,
): WaitingOn {
  if (autoMerge) {
    return {
      who: 'autoMerge',
      text: `The auto-merge rule: the pull request ${what} merges once its checks pass`,
      pullRequest,
    };
  }
  return {
    who: 'platform',
    text: `The platform team to approve and merge the pull request ${what}`,
    pullRequest,
  };
}

const NEXT_STEP_FAILED =
  'Contact the platform team and give them the order ID. Once nothing of the ' +
  'order is left (no pull request, no file, no resource), it can be dismissed ' +
  'in the order service.';

/**
 * The order as the status card shows it: phase title, who it waits on
 * (stuttgart-things#5149, Baustein B), and for Failed the next step.
 */
export function summarize(order: MachineryOrder): OrderSummary {
  const summary = summarizePhase(order);
  const d = decided(order);
  if (!d) return summary;
  return {
    ...summary,
    title: d.title,
    waitingOn: { ...d.waitingOn, pullRequest: summary.waitingOn.pullRequest },
  };
}

function summarizePhase(order: MachineryOrder): OrderSummary {
  const phase = order.status?.phase || 'Ordered';
  const cluster = managementClusterOf(order);
  const onCluster = cluster ? ` on ${cluster}` : ' on the management cluster';
  const pr = order.status?.delivery?.pullRequest;
  const base = {
    phase,
    title: phaseTitle(phase),
    ...(cluster ? { managementCluster: cluster } : {}),
  };
  switch (phase) {
    case 'Ordered':
    case 'Placed':
      return {
        ...base,
        tone: 'progress',
        waitingOn: {
          who: 'service',
          text: 'The order service: it renders the order and opens its pull request',
        },
      };
    case 'WaitingForCapacity':
      return {
        ...base,
        tone: 'progress',
        waitingOn: { who: 'capacity', text: capacityText(order) },
      };
    case 'PROpen':
      return {
        ...base,
        tone: 'progress',
        waitingOn: mergeWaitingOn(
          !!order.spec?.autoMerge?.rule,
          pr,
          'of this order',
        ),
      };
    case 'Merged':
    case 'Applied':
      return {
        ...base,
        tone: 'progress',
        waitingOn: {
          who: 'flux',
          text: `Flux${onCluster}: it applies the merged order`,
        },
      };
    case 'Recovered':
    case 'Building':
      return {
        ...base,
        tone: 'progress',
        waitingOn: {
          who: 'crossplane',
          text: `Crossplane and its provider${onCluster}: they build the resource`,
        },
      };
    case 'Ready':
      return {
        ...base,
        tone: 'ok',
        waitingOn: { who: 'nobody', text: 'Nobody: the order is ready' },
      };
    case 'ChangePROpen':
      return {
        ...base,
        tone: 'progress',
        waitingOn: mergeWaitingOn(
          !!order.spec?.change?.autoMerge?.rule,
          order.status?.change?.delivery?.pullRequest,
          'that changes this order',
        ),
      };
    case 'Changing':
      return {
        ...base,
        tone: 'progress',
        waitingOn: {
          who: 'flux',
          text: `Flux and Crossplane${onCluster}: they apply the change`,
        },
      };
    case 'TeardownPROpen':
      return {
        ...base,
        tone: 'progress',
        waitingOn: mergeWaitingOn(
          !!order.spec?.teardown?.autoMerge?.rule,
          order.status?.teardown?.delivery?.pullRequest,
          'that removes this order',
        ),
      };
    case 'TearingDown':
      return {
        ...base,
        tone: 'progress',
        waitingOn: {
          who: 'flux',
          text: `Flux and Crossplane${onCluster}: they delete the resource`,
        },
      };
    case 'Failed':
      return {
        ...base,
        tone: 'error',
        waitingOn: {
          who: 'platform',
          text: 'The platform team: the order failed and needs a look',
        },
        nextStep: NEXT_STEP_FAILED,
      };
    case 'Deleted':
    case 'Cancelled':
    case 'Dismissed':
      return {
        ...base,
        tone: 'done',
        waitingOn: { who: 'nobody', text: 'Nobody: the order is closed' },
      };
    default:
      // A phase newer than this card: say what the service says.
      return {
        ...base,
        tone: 'progress',
        waitingOn: { who: 'service', text: 'The order service' },
      };
  }
}

/** What a waiting order waits for: "Free capacity in kata-labul: needs …". */
function capacityText(order: MachineryOrder): string {
  const c = order.status?.capacity;
  const where = c?.pool ? ` in ${c.pool}` : '';
  const why = c?.reason ? `: ${c.reason}` : '';
  const place = c?.position ? `. Position ${c.position} in the queue` : '';
  return `Free capacity${where}${why}${place}. It goes on by itself once it fits`;
}

/**
 * Whether the lifetime does not count now (machinery-order-service ADR
 * 0010): the order waits for capacity, or got its place and the service has
 * not started the lifetime anew yet. As the service's `LifetimePaused`.
 */
export function lifetimePaused(order: MachineryOrder): boolean {
  if (!order.spec?.lifetime) return false;
  if (order.status?.phase === 'WaitingForCapacity') return true;
  const c = order.status?.capacity;
  if (!c?.waitingSince || !c.admittedAt) return false;
  const started = order.spec.lifetime.startedAt;
  return !started || Date.parse(started) < Date.parse(c.admittedAt);
}

/** The phases before the merge, in which an order can be cancelled. */
const CANCEL_PHASES = ['Ordered', 'Placed', 'WaitingForCapacity', 'PROpen'];

/**
 * Whether to offer "Cancel order": it is not merged and nobody cancelled it
 * yet. As the service decides (BeforeMerge); who may is its answer.
 */
export function canCancel(order: MachineryOrder): boolean {
  return (
    !order.spec?.cancel &&
    CANCEL_PHASES.includes(order.status?.phase || 'Ordered')
  );
}

/** Whether a cancel was asked for and the phase does not show it yet. */
export function cancelAsked(order: MachineryOrder): boolean {
  return (
    !!order.spec?.cancel &&
    CANCEL_PHASES.includes(order.status?.phase || 'Ordered')
  );
}

/**
 * Whether the order is over: cancelled, removed or dismissed. A failed one
 * is not; someone still has to look into it or dismiss it.
 */
export function isClosed(order: MachineryOrder): boolean {
  return summarizePhase(order).tone === 'done';
}

/**
 * What the orderer called it: the `name` parameter, else the name of what
 * was built. Undefined for an order without either.
 */
export function orderName(order: MachineryOrder): string | undefined {
  const name = currentParameters(order).name;
  if (typeof name === 'string' && name.trim()) return name.trim();
  return order.status?.xrRef?.name || undefined;
}

/**
 * Who the order is for: `Team <name>` for a group, else the user. The
 * `owner` parameter, else the owner of what was built, else the orderer (as
 * the service decides who sees it).
 */
export function orderedFor(order: MachineryOrder): string {
  const param = currentParameters(order).owner;
  const owner =
    (typeof param === 'string' && param.trim()) ||
    order.status?.owner ||
    order.spec?.requestedBy ||
    '';
  const m = /^(group|user):(?:[^/]+\/)?(.+)$/i.exec(owner);
  if (!m) return owner;
  return m[1].toLowerCase() === 'group' ? `Team ${m[2]}` : m[2];
}

/** Whether an open pull request of the order waits for a decision. */
export function waitsForApproval(phase: string | undefined): boolean {
  return (
    phase === 'PROpen' || phase === 'ChangePROpen' || phase === 'TeardownPROpen'
  );
}

/**
 * Phases after which nothing changes any more: the card stops polling.
 * (Deleted after a teardown is final; Failed can still become Dismissed.)
 */
export function isSettled(phase: string | undefined): boolean {
  return phase === 'Cancelled' || phase === 'Dismissed';
}

/** The parts the "How to use" card shows, in the service's order. */
export function usageParts(usage: OrderUsage | undefined): OrderUsagePart[] {
  if (!usage) return [];
  const parts = (usage.parts ?? []).filter(p => p.text?.trim());
  if (parts.length) return parts;
  // A service without parts: the joined text as one part.
  return usage.text?.trim() ? [{ kind: 'text', text: usage.text }] : [];
}

/**
 * Whether the "How to use" card shows: only for a Ready order with text
 * (sthings-backstage#357). The service keeps the usage only while Ready;
 * the phase check also hides a stale answer once the order moves on.
 */
export function showUsage(
  phase: string | undefined,
  usage: OrderUsage | undefined,
): boolean {
  return phase === 'Ready' && usageParts(usage).length > 0;
}

/** A platform part (shown to platform callers only, labelled as such). */
export function isPlatformPart(part: OrderUsagePart): boolean {
  return part.audience === 'platform';
}

/**
 * A Go duration as the service writes it (168h0m0s) in days where it can:
 * 7d, 1d12h, 1h30m. Anything else as it is.
 */
export function durationText(goDuration: string | undefined): string {
  if (!goDuration) return '';
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(goDuration);
  if (!m || goDuration === '') return goDuration;
  const hours = Number(m[1] ?? 0);
  const minutes = Number(m[2] ?? 0);
  const seconds = Number(m[3] ?? 0);
  const days = Math.floor(hours / 24);
  const h = hours % 24;
  let out = days ? `${days}d` : '';
  if (h) out += `${h}h`;
  if (minutes) out += `${minutes}m`;
  if (seconds) out += `${seconds}s`;
  return out || goDuration;
}

/**
 * When the order runs out (machinery-order-service#30): the earlier of its
 * lifetime and its auto-merge rule's maxLifetime, as the service computes
 * it; `status.expiresAt` only without either. Both are in the spec, so an
 * extension shows at once, before the controller updates the status
 * (machinery-order-service#117). Undefined when it does not run out, or no
 * longer can.
 */
export function expiresAtOf(order: MachineryOrder): string | undefined {
  const phase = order.status?.phase;
  if (
    phase === 'Cancelled' ||
    phase === 'Failed' ||
    phase === 'Dismissed' ||
    order.status?.teardown?.outcome === 'Deleted'
  ) {
    return undefined;
  }
  const paused = lifetimePaused(order);
  const candidates = [
    paused ? undefined : order.spec?.lifetime?.expiresAt,
    order.spec?.autoMerge?.expiresAt,
  ].filter((v): v is string => !!v && !Number.isNaN(Date.parse(v)));
  if (!candidates.length) return paused ? undefined : order.status?.expiresAt;
  return candidates.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
}

/**
 * "in 7d", "in 5h", "in 12m", or "ran out", relative to now; rounded to the
 * nearest unit, so a 7d order reads "in 7d" right after the order.
 */
export function untilText(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const d = t - now;
  if (d <= 0) return 'ran out';
  if (d < 3_600_000) return `in ${Math.max(1, Math.round(d / 60_000))}m`;
  if (d < 48 * 3_600_000) return `in ${Math.round(d / 3_600_000)}h`;
  return `in ${Math.round(d / 86_400_000)}d`;
}

const RFC3339_UTC = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g;

/**
 * The service writes times into its messages as RFC 3339 UTC
 * (`…extended to 2026-12-20T20:06:37Z`). Shown next to local times they read
 * like an hour's difference (machinery-order-service#117), so they are shown
 * in the same local format. `format` is `toLocaleString` unless a test
 * passes another.
 */
export function localTimes(
  text: string,
  format: (d: Date) => string = d => d.toLocaleString(),
): string {
  return text.replace(RFC3339_UTC, iso => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : format(d);
  });
}

/** A pull request URL and nothing longer (`/files`, `#comment`, `.patch`). */
const PULL_REQUEST_URL =
  /(https?:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/pull\/(\d+))(?![\w/?#-]|\.\w)/;

/**
 * A message in pieces: plain text, and its pull request URLs with the short
 * label (`#5982`) to link them by. Other URLs stay in the text.
 */
export function pullRequestLinks(
  text: string,
): Array<{ text: string; url?: string }> {
  // split() with two groups: text, URL, number, text, …
  const pieces = text.split(PULL_REQUEST_URL);
  const out: Array<{ text: string; url?: string }> = [];
  for (let i = 0; i < pieces.length; i += 3) {
    if (pieces[i]) out.push({ text: pieces[i] });
    if (pieces[i + 1]) {
      out.push({ text: `#${pieces[i + 2]}`, url: pieces[i + 1] });
    }
  }
  return out;
}

/**
 * The live state with its message: "Not ready: Creating". A message that
 * only repeats the state ("Ready"), or starts with it, is not said twice.
 */
export function liveText(ready: boolean | undefined, message: string): string {
  const state = ready ? 'Ready' : 'Not ready';
  const m = message.trim();
  const lower = m.toLowerCase();
  if (lower.replace(/\.$/, '') === state.toLowerCase()) return state;
  if (lower.startsWith(`${state.toLowerCase()}:`)) return m;
  return `${state}: ${m}`;
}

/** Who asks for the teardown of an expired order. */
export const EXPIRY_REQUESTER = 'service:machinery-order-service';

/**
 * Whether the user may try to extend the order: it has a lifetime, is not
 * over or being torn down by a person. The service decides the rest (who,
 * how far).
 */
export function canExtend(order: MachineryOrder): boolean {
  if (!order.spec?.lifetime || !expiresAtOf(order)) return false;
  if (lifetimePaused(order)) return false;
  const phase = order.status?.phase;
  if (phase === 'TearingDown') return false;
  if (phase === 'TeardownPROpen') {
    return order.spec?.teardown?.requestedBy === EXPIRY_REQUESTER;
  }
  return true;
}

/** The phases a teardown may start from while the order still stands. */
const TEARDOWN_PHASES = ['Merged', 'Applied', 'Recovered', 'Building', 'Ready'];

/**
 * Whether to offer "Tear down": the order's files are merged, and neither a
 * change nor a teardown runs. As the service decides (Teardownable), except
 * Deleted: there is nothing left to remove for the orderer.
 */
export function canTeardown(order: MachineryOrder): boolean {
  return (
    TEARDOWN_PHASES.includes(order.status?.phase ?? '') &&
    isOver(order.spec?.change, order.status?.change) &&
    isOver(order.spec?.teardown, order.status?.teardown)
  );
}

/** Whether a teardown was asked for and the phase does not show it yet. */
export function teardownAsked(order: MachineryOrder): boolean {
  return (
    TEARDOWN_PHASES.includes(order.status?.phase ?? '') &&
    !isOver(order.spec?.teardown, order.status?.teardown)
  );
}

/** Whether a change or teardown was never asked for, or has its outcome. */
function isOver(
  asked?: { attempt?: number },
  st?: { attempt?: number; outcome?: string },
): boolean {
  return !asked || (!!st && st.attempt === asked.attempt && !!st.outcome);
}

/**
 * The parameters the order is built with now: the render of the change in
 * effect (`status.revision`), else the intake's, with the values the
 * service rendered with (defaults included) over the ones it sent.
 */
export function currentParameters(
  order: MachineryOrder,
): Record<string, unknown> {
  const revision = order.status?.revision;
  const rendered =
    (revision &&
      order.spec?.revisions?.find(r => r.attempt === revision)?.rendered) ||
    order.spec?.rendered;
  return {
    ...(order.spec?.parameters ?? {}),
    ...(rendered?.parameters ?? {}),
    ...(rendered?.effectiveParameters ?? {}),
  };
}

/**
 * Whether the user may try to change the order: it is Ready and no change
 * or teardown runs. Which parameters may change and who may is the
 * service's answer (machinery-order-service ADR 0009).
 */
export function canChange(order: MachineryOrder): boolean {
  if (order.status?.phase !== 'Ready') return false;
  const c = order.spec?.change;
  const st = order.status?.change;
  return !c || (!!st && st.attempt === c.attempt && !!st.outcome);
}

/** `size: small → large, cpu: 2 → 4`; an absent value reads (default). */
export function changeText(
  current: Record<string, unknown>,
  changed: Record<string, unknown>,
): string {
  const text = (v: unknown): string => {
    if (v === undefined || v === null) return '(default)';
    return typeof v === 'string' ? v : JSON.stringify(v);
  };
  return Object.keys(changed)
    .sort()
    .map(k => `${k}: ${text(current[k])} → ${text(changed[k])}`)
    .join(', ');
}
