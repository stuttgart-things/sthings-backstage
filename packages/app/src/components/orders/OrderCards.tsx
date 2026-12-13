/**
 * The order cards (sthings-backstage#357, stuttgart-things#5205):
 *
 * - "Order status": the phase in the orderer's words, who the order waits on,
 *   pull request, live message, timeline, and for Failed the next step.
 * - "How to use": the order's usage text, only while it is Ready and has one.
 *
 * Both read the order with the user's own token through the backend plugin
 * `orders`; one {@link useOrder} feeds both, so there is one stream per order.
 *
 * @packageDocumentation
 */
import { Fragment } from 'react';
import {
  InfoCard,
  Link,
  MarkdownContent,
  Progress,
  StructuredMetadataTable,
} from '@backstage/core-components';
import {
  Box,
  Button,
  Chip,
  Grid,
  List,
  ListItem,
  ListItemText,
  Typography,
} from '@material-ui/core';
import { useEntity } from '@backstage/plugin-catalog-react';
import { MachineryOrder } from '../../scaffolder/machineryOrder/api';
import { KEEP_LABELS } from '../catalog/keepLabels';
import {
  isPlatformPart,
  orderIdOf,
  OrderSummary,
  phaseTitle,
  showUsage,
  summarize,
  usageParts,
} from './orderStatus';
import { OrderState, UsageState, useOrder, useOrderUsage } from './useOrder';

const TONE_COLOR: Record<OrderSummary['tone'], string> = {
  progress: 'textPrimary',
  ok: 'primary',
  error: 'error',
  done: 'textSecondary',
};

function time(value: string | undefined): string {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

/** Facts below the headline; absent ones are left out. */
export function statusRows(
  order: MachineryOrder,
  summary: OrderSummary,
): Record<string, string | JSX.Element> {
  const rows: Record<string, string | JSX.Element> = {};
  const pr =
    summary.waitingOn.pullRequest ?? order.status?.delivery?.pullRequest;
  if (pr?.url) {
    rows['Pull request'] = (
      <Link to={pr.url}>
        {pr.number ? `#${pr.number}` : pr.url}
        {pr.state ? ` (${pr.state})` : ''}
      </Link>
    );
  }
  if (summary.managementCluster) {
    rows['Management cluster'] = summary.managementCluster;
  }
  const live = order.status?.live;
  if (live?.statusMessage) {
    rows.Live = `${live.ready ? 'Ready' : 'Not ready'}: ${live.statusMessage}`;
  }
  const flux = order.status?.flux?.lastAppliedRevision;
  if (flux) rows['Flux revision'] = flux;
  if (order.spec?.template) rows.Template = order.spec.template;
  return rows;
}

function Timeline({ order }: { order: MachineryOrder }) {
  const history = order.status?.history ?? [];
  if (!history.length) return null;
  return (
    <>
      <Typography variant="subtitle2" style={{ marginTop: 16 }}>
        Timeline
      </Typography>
      <List dense disablePadding aria-label="Timeline">
        {history.map((h, i) => (
          <ListItem key={`${h.phase}-${h.time}-${i}`} disableGutters>
            <ListItemText
              primary={`${time(h.time)} · ${phaseTitle(h.phase)}`}
              secondary={h.message}
            />
          </ListItem>
        ))}
      </List>
    </>
  );
}

function UpdatesHint({ state }: { state: OrderState }) {
  if (state.updates === 'off') return null;
  return (
    <Typography variant="caption" color="textSecondary">
      {state.updates === 'stream'
        ? 'Updates live'
        : 'Live updates unavailable, refreshing every 15 seconds'}
    </Typography>
  );
}

/** The status card's body for a loaded order. */
function OrderStatusContent({ order }: { order: MachineryOrder }) {
  const summary = summarize(order);
  return (
    <>
      <Box display="flex" alignItems="center" mb={1}>
        <Typography
          variant="h6"
          color={TONE_COLOR[summary.tone] as any}
          style={{ marginRight: 8 }}
        >
          {summary.title}
        </Typography>
        <Chip size="small" label={summary.phase} />
      </Box>
      <Typography variant="body1" gutterBottom>
        <strong>Waiting on:</strong> {summary.waitingOn.text}
        {summary.waitingOn.pullRequest?.url && (
          <>
            {' '}
            (<Link to={summary.waitingOn.pullRequest.url}>pull request</Link>)
          </>
        )}
      </Typography>
      {summary.tone === 'error' && (
        <Box my={1}>
          {order.status?.message && (
            <Typography variant="body2" color="error" gutterBottom>
              {order.status.message}
            </Typography>
          )}
          <Typography variant="body2">
            <strong>Next step:</strong> {summary.nextStep}
          </Typography>
        </Box>
      )}
      <StructuredMetadataTable
        metadata={statusRows(order, summary)}
        options={KEEP_LABELS}
      />
      <Timeline order={order} />
    </>
  );
}

export interface OrderStatusCardProps {
  orderId: string;
  state: OrderState;
  /**
   * What to show when the order is not there for the user (403/404) or
   * ordering is not configured: nothing on an entity page, a note on the
   * order page.
   */
  quiet?: boolean;
}

/** "Order status" for an order whose state comes from {@link useOrder}. */
export function OrderStatusCard({
  orderId,
  state,
  quiet,
}: OrderStatusCardProps) {
  if (
    quiet &&
    (state.status === 'hidden' || state.status === 'notConfigured')
  ) {
    return null;
  }
  return (
    <InfoCard
      title="Order status"
      subheader={`Order ${orderId}`}
      deepLink={
        quiet
          ? { title: 'Open order page', link: `/orders/${orderId}` }
          : undefined
      }
    >
      {state.status === 'loading' && <Progress />}
      {state.status === 'hidden' && (
        <Typography variant="body2">
          No order {orderId} that you may see.
        </Typography>
      )}
      {state.status === 'notConfigured' && (
        <Typography variant="body2">
          Ordering is not configured in this instance.
        </Typography>
      )}
      {state.status === 'signedOut' && (
        <>
          <Typography variant="body2" gutterBottom>
            Sign in with ZITADEL to see the status of this order.
          </Typography>
          <Button
            variant="outlined"
            color="primary"
            onClick={() => state.signIn()}
            disabled={state.signingIn}
          >
            Sign in with ZITADEL
          </Button>
        </>
      )}
      {state.status === 'error' && (
        <Typography variant="body2" color="error">
          {state.error?.message ?? 'The order could not be read.'}
        </Typography>
      )}
      {state.status === 'loaded' && state.order && (
        <>
          <OrderStatusContent order={state.order} />
          <UpdatesHint state={state} />
        </>
      )}
    </InfoCard>
  );
}

/**
 * "How to use": the order's usage text as Markdown. CommonMark without raw
 * HTML: HTML in the text is shown as text, not rendered. Hidden unless the
 * order is Ready and has a text.
 */
export function OrderUsageCard({
  phase,
  usage,
}: {
  phase: string | undefined;
  usage: UsageState;
}) {
  if (usage.status !== 'loaded' || !showUsage(phase, usage.usage)) {
    return null;
  }
  const parts = usageParts(usage.usage);
  return (
    <InfoCard title="How to use">
      {parts.map((part, i) => (
        <Fragment key={`${part.kind}-${i}`}>
          {(part.title || isPlatformPart(part)) && (
            <Typography variant="subtitle2" style={{ marginTop: i ? 16 : 0 }}>
              {part.title ?? ''}
              {isPlatformPart(part) && ' (platform team)'}
            </Typography>
          )}
          {/* common-mark: core-components renders raw HTML only for gfm. */}
          <MarkdownContent content={part.text} dialect="common-mark" />
        </Fragment>
      ))}
      {usage.usage.error && (
        <Typography variant="caption" color="textSecondary">
          Part of the text could not be rendered: {usage.usage.error}
        </Typography>
      )}
    </InfoCard>
  );
}

/**
 * Both cards of order `orderId` as grid items: status, and "How to use"
 * while the order is Ready. `quiet`: render nothing when the order is not
 * there for the user (403/404) or ordering is off.
 */
export function OrderCards({
  orderId,
  quiet,
}: {
  orderId: string;
  quiet?: boolean;
}) {
  const state = useOrder(orderId);
  const usage = useOrderUsage(orderId, state.token, state.order);
  const phase = state.order?.status?.phase;
  if (
    quiet &&
    (state.status === 'hidden' || state.status === 'notConfigured')
  ) {
    return null;
  }
  return (
    <>
      <Grid item md={6} xs={12}>
        <OrderStatusCard orderId={orderId} state={state} quiet={quiet} />
      </Grid>
      {usage.status === 'loaded' && showUsage(phase, usage.usage) && (
        <Grid item md={6} xs={12}>
          <OrderUsageCard phase={phase} usage={usage} />
        </Grid>
      )}
    </>
  );
}

/**
 * The order cards on an entity page, for entities with the order ID
 * annotation (use with `EntitySwitch` and `hasOrderId`).
 */
export function EntityOrderCards() {
  const { entity } = useEntity();
  const id = orderIdOf(entity);
  return id ? <OrderCards orderId={id} quiet /> : null;
}
