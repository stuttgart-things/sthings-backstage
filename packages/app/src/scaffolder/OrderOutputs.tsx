/**
 * The result of a scaffolder task that placed an order: a callout that says
 * what happens next, with a button when the user has to approve the order.
 * It follows the order live, so it stops asking for an approval once there
 * is one. Every other task keeps Backstage's own result.
 *
 * Wired as `EXPERIMENTAL_TemplateOutputsComponent` in App.tsx.
 *
 * @packageDocumentation
 */
import { Link, LinkButton } from '@backstage/core-components';
import { DefaultTemplateOutputs } from '@backstage/plugin-scaffolder-react/alpha';
import { Box, Chip, makeStyles, Typography } from '@material-ui/core';
import { Theme } from '@material-ui/core/styles';
import AutorenewIcon from '@material-ui/icons/Autorenew';
import CheckCircleIcon from '@material-ui/icons/CheckCircle';
import ErrorIcon from '@material-ui/icons/Error';
import HourglassEmptyIcon from '@material-ui/icons/HourglassEmpty';
import InfoIcon from '@material-ui/icons/Info';
import { currentDecision } from '../components/approvals/approvals';
import {
  expiresAtOf,
  summarize,
  untilText,
  waitsForApproval,
} from '../components/orders/orderStatus';
import { useMayApprove, useOrder } from '../components/orders/useOrder';
import { MachineryOrder } from './machineryOrder/api';

type OutputsProps = Parameters<typeof DefaultTemplateOutputs>[0];
type Output = NonNullable<OutputsProps['output']>;

/** The title of the order template's text; the callout replaces it. */
const ORDER_TEXT_TITLE = 'Order';

const ORDER_PAGE = /^\/orders\/([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)$/;

function parse(url: string | undefined): URL | undefined {
  if (!url) return undefined;
  try {
    return new URL(url, window.location.origin);
  } catch {
    return undefined;
  }
}

/** The order a task placed: from its link to `/orders/<id>`. */
export function orderIdOfOutput(output?: Output): string | undefined {
  for (const { url } of output?.links ?? []) {
    const id = ORDER_PAGE.exec(parse(url)?.pathname ?? '')?.[1];
    if (id) return id;
  }
  return undefined;
}

const isApprovalLink = (url?: string) => parse(url)?.pathname === '/approvals';
const isOrderPage = (url?: string) =>
  ORDER_PAGE.test(parse(url)?.pathname ?? '');

export type CalloutTone = 'action' | 'progress' | 'ok' | 'error' | 'neutral';

export interface Callout {
  tone: CalloutTone;
  title: string;
  text: string;
  badges: string[];
}

const ICONS: Record<CalloutTone, typeof InfoIcon> = {
  action: HourglassEmptyIcon,
  progress: AutorenewIcon,
  ok: CheckCircleIcon,
  error: ErrorIcon,
  neutral: InfoIcon,
};

const APPROVE_TEXT: Record<string, string> = {
  ChangePROpen: 'Nothing changes until you approve it.',
  TeardownPROpen: 'Nothing is removed until you approve it.',
};

/**
 * "Flux on mc-a: it applies the order" as a sentence: "Waiting on Flux on
 * mc-a — it applies the order." A colon in brackets stays.
 */
export function waitingText(text: string): string {
  const sentence = text
    .replace(/^(The|Pull) /, m => m.toLowerCase())
    .replace(/^([^:(]*(?:\([^)]*\))?): /, '$1 — ');
  return `Waiting on ${sentence}.`;
}

/** What the callout says about the order. */
export function calloutOf(order: MachineryOrder, mayApprove: boolean): Callout {
  const { phase, title, tone, waitingOn, nextStep } = summarize(order);
  const make = (
    t: CalloutTone,
    heading: string,
    text: string,
    badges: string[] = [],
  ): Callout => ({ tone: t, title: heading, text, badges });

  if (waitsForApproval(phase)) {
    const decision = currentDecision(order)?.decision;
    if (!decision) {
      const badges = ['PR open', 'Approval required'];
      return mayApprove
        ? make(
            'action',
            'Your approval is needed',
            APPROVE_TEXT[phase] ?? 'Nothing is built until you approve it.',
            badges,
          )
        : make('neutral', title, waitingText(waitingOn.text), badges);
    }
    const stuck = waitingOn.who === 'platform';
    return make(
      stuck ? 'error' : 'progress',
      title,
      waitingText(waitingOn.text),
      ['PR open', decision],
    );
  }
  if (tone === 'ok') {
    return make('ok', title, 'Usage instructions are on the order page.');
  }
  if (tone === 'error') {
    return make('error', title, nextStep ?? waitingOn.text);
  }
  if (tone === 'done') return make('neutral', title, 'The order is closed.');
  return make('progress', title, waitingText(waitingOn.text));
}

/** Accent bar, border, background and button, light and dark. */
const COLORS: Record<
  CalloutTone,
  { bar: string; border: string; light: string; dark: string }
> = {
  action: {
    bar: '#d97706',
    border: '#f59e0b',
    light: '#fffbeb',
    dark: 'rgba(245, 158, 11, 0.14)',
  },
  progress: {
    bar: '#2563eb',
    border: '#93c5fd',
    light: '#eff6ff',
    dark: 'rgba(59, 130, 246, 0.14)',
  },
  ok: {
    bar: '#16a34a',
    border: '#86efac',
    light: '#f0fdf4',
    dark: 'rgba(34, 197, 94, 0.14)',
  },
  error: {
    bar: '#dc2626',
    border: '#fca5a5',
    light: '#fef2f2',
    dark: 'rgba(239, 68, 68, 0.14)',
  },
  neutral: {
    bar: '#64748b',
    border: '#cbd5e1',
    light: '#f8fafc',
    dark: 'rgba(148, 163, 184, 0.12)',
  },
};

const useStyles = makeStyles<Theme, { tone: CalloutTone }>(theme => {
  const dark = theme.palette.type === 'dark';
  return {
    root: {
      padding: theme.spacing(2.5, 3),
      marginBottom: theme.spacing(2),
      borderRadius: 12,
      border: ({ tone }) =>
        `1px solid ${COLORS[tone][dark ? 'bar' : 'border']}`,
      borderLeft: ({ tone }) => `6px solid ${COLORS[tone].bar}`,
      backgroundColor: ({ tone }) => COLORS[tone][dark ? 'dark' : 'light'],
      color: theme.palette.text.primary,
    },
    head: {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: theme.spacing(1),
      marginBottom: theme.spacing(0.5),
    },
    icon: { color: ({ tone }) => COLORS[tone].bar },
    title: { fontWeight: 700, marginRight: 'auto' },
    badge: {
      margin: 0,
      fontWeight: 700,
      letterSpacing: '0.04em',
      textTransform: 'uppercase',
      color: theme.palette.text.primary,
      backgroundColor: 'transparent',
      border: ({ tone }) => `1px solid ${COLORS[tone].bar}`,
    },
    actions: {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: theme.spacing(1, 3),
      marginTop: theme.spacing(2),
    },
    // White on #d97706 is hard to read, so the button is a step darker.
    approve: {
      color: dark ? '#1c1917' : '#fff',
      backgroundColor: dark ? '#f59e0b' : '#b45309',
      '&:hover': { backgroundColor: dark ? '#fbbf24' : '#92400e' },
    },
  };
});

function OrderCallout({ id, output }: { id: string; output: Output }) {
  const { status, order: loaded, token } = useOrder(id);
  const links = (output.links ?? []).filter(l => l.url || l.entityRef);
  // Until the order is read: what the task knew when it ended.
  const approvable = links.some(l => isApprovalLink(l.url));
  const order: MachineryOrder = loaded ?? {
    metadata: { name: id },
    status: { phase: approvable ? 'PROpen' : 'Ordered' },
  };
  const listed = useMayApprove(token, order);
  const mayApprove =
    listed ||
    (approvable && order.status?.phase === 'PROpen' && !currentDecision(order));
  const callout = calloutOf(order, mayApprove);
  const classes = useStyles({ tone: callout.tone });
  const Icon = ICONS[callout.tone];

  if (status !== 'loaded' && status !== 'loading') {
    return <DefaultTemplateOutputs output={output} />;
  }

  const expires = expiresAtOf(order);
  const pullRequest = order.status?.delivery?.pullRequest?.url;
  const others = links.filter(
    l => l.url && !isApprovalLink(l.url) && !isOrderPage(l.url),
  );
  if (pullRequest && !others.some(l => l.url === pullRequest)) {
    others.push({ title: 'Pull request', url: pullRequest });
  }
  const texts = (output.text ?? []).filter(t => t.title !== ORDER_TEXT_TITLE);
  const entities = links.filter(l => l.entityRef);

  return (
    <>
      <Box className={classes.root} role="status" data-testid="order-callout">
        <div className={classes.head}>
          <Icon className={classes.icon} aria-hidden="true" />
          <Typography variant="h5" component="h2" className={classes.title}>
            {callout.title}
          </Typography>
          {callout.badges.map(b => (
            <Chip key={b} size="small" label={b} className={classes.badge} />
          ))}
        </div>
        <Typography variant="body2" gutterBottom>
          Order <strong>{id}</strong>
          {order.spec?.template && ` · ${order.spec.template}`}
          {expires && (
            <span title={new Date(expires).toLocaleString()}>
              {Date.parse(expires) > Date.now()
                ? ` · expires ${untilText(expires)}`
                : ' · lifetime ran out'}
            </span>
          )}
        </Typography>
        <Typography variant="body1">{callout.text}</Typography>
        <div className={classes.actions}>
          {callout.tone === 'action' && (
            <LinkButton
              variant="contained"
              size="large"
              className={classes.approve}
              to={`/approvals?order=${encodeURIComponent(id)}`}
            >
              Review and approve
            </LinkButton>
          )}
          <Link to={`/orders/${encodeURIComponent(id)}`}>Order status</Link>
          {others.map(l => (
            <Link key={l.url} to={l.url!}>
              {l.title ?? l.url}
            </Link>
          ))}
        </div>
      </Box>
      {(texts.length > 0 || entities.length > 0) && (
        <DefaultTemplateOutputs
          output={{ ...output, links: entities, text: texts }}
        />
      )}
    </>
  );
}

/** The result of a task: the callout for an order, else Backstage's own. */
export function OrderOutputs({ output }: OutputsProps) {
  const id = orderIdOfOutput(output);
  if (!output || !id) return <DefaultTemplateOutputs output={output} />;
  return <OrderCallout key={id} id={id} output={output} />;
}
