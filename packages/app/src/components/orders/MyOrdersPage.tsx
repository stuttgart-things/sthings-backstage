/**
 * `/orders`: the user's orders, or every order they may see, with phase
 * and expiry, each linked to its page `/orders/:id`
 * (machinery-order-service#117: there was no way to an order but a direct
 * link). The order service decides what is in the list; it is read with
 * the user's own ZITADEL token and kept live like `/approvals`.
 * `/orders?template=<name>` shows only the orders of one template, e.g. from
 * an offering card. Closed orders (cancelled, removed) are hidden until
 * "Show closed"; failed ones always show.
 *
 * @packageDocumentation
 */
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Content,
  Header,
  InfoCard,
  Link,
  Page,
  Progress,
} from '@backstage/core-components';
import {
  Button,
  Chip,
  FormControlLabel,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from '@material-ui/core';
import CancelIcon from '@material-ui/icons/Cancel';
import { OrderListQuery } from '../../scaffolder/machineryOrder/api';
import { clusterOf, shortRef } from '../approvals/approvals';
import { useOrderList } from '../approvals/useApprovals';
import {
  expiresAtOf,
  isClosed,
  orderName,
  orderTitle,
  untilText,
} from './orderStatus';

const UPDATES_TEXT: Record<string, string | undefined> = {
  stream: 'Updates live',
  polling: 'Live updates unavailable, refreshing every 30 seconds',
};

const MINE: OrderListQuery = { mine: true };
const ALL: OrderListQuery = {};

function time(value: string | undefined): string {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

export function MyOrdersPage() {
  const [all, setAll] = useState(false);
  const [closed, setClosed] = useState(false);
  const [params, setParams] = useSearchParams();
  const template = params.get('template') ?? '';
  const state = useOrderList(all ? ALL : MINE);
  const matching = template
    ? state.items.filter(o => o.spec?.template === template)
    : state.items;
  const closedCount = matching.filter(isClosed).length;
  const items = closed ? matching : matching.filter(o => !isClosed(o));
  const clearTemplate = () => {
    const next = new URLSearchParams(params);
    next.delete('template');
    setParams(next, { replace: true });
  };
  return (
    <Page themeId="tool">
      <Header
        title={all ? 'Orders' : 'My orders'}
        subtitle="Orders placed through the order service"
      />
      <Content>
        <InfoCard
          title={all ? 'Every order you may see' : 'Orders you placed or own'}
          subheader={UPDATES_TEXT[state.updates]}
          action={
            <>
              <FormControlLabel
                control={
                  <Switch
                    checked={closed}
                    onChange={e => setClosed(e.target.checked)}
                    color="primary"
                  />
                }
                label="Show closed"
              />
              <FormControlLabel
                control={
                  <Switch
                    checked={all}
                    onChange={e => setAll(e.target.checked)}
                    color="primary"
                  />
                }
                label="All I may see"
              />
            </>
          }
        >
          {template && (
            <Chip
              size="small"
              label={`Template: ${template}`}
              onDelete={clearTemplate}
              deleteIcon={
                <CancelIcon
                  role="button"
                  aria-label="Show orders of every template"
                />
              }
            />
          )}
          {state.status === 'loading' && <Progress />}
          {state.status === 'notConfigured' && (
            <Typography variant="body2">
              Ordering is not configured in this instance.
            </Typography>
          )}
          {state.status === 'signedOut' && (
            <>
              <Typography variant="body2" gutterBottom>
                Sign in with ZITADEL to see your orders.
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
              {state.error?.message ?? 'The orders could not be read.'}
            </Typography>
          )}
          {state.status === 'loaded' && !items.length && closedCount > 0 && (
            <Typography variant="body2">
              {`No active orders${template ? ` of ${template}` : ''}. Closed: ${closedCount}, see "Show closed".`}
            </Typography>
          )}
          {state.status === 'loaded' && !matching.length && (
            <Typography variant="body2">
              {template
                ? `No orders of ${template} yet.`
                : 'No orders yet. Order something under Offerings or Create.'}
            </Typography>
          )}
          {state.status === 'loaded' && items.length > 0 && (
            <Table size="small" aria-label="Orders">
              <TableHead>
                <TableRow>
                  <TableCell>Name</TableCell>
                  <TableCell>Order</TableCell>
                  <TableCell>Template</TableCell>
                  <TableCell>Cluster</TableCell>
                  <TableCell>Phase</TableCell>
                  <TableCell>Expires</TableCell>
                  <TableCell>Ordered</TableCell>
                  {all && <TableCell>By</TableCell>}
                </TableRow>
              </TableHead>
              <TableBody>
                {items.map(o => {
                  const expires = expiresAtOf(o);
                  const page = `/orders/${encodeURIComponent(o.metadata.name)}`;
                  const name = orderName(o);
                  return (
                    <TableRow key={o.metadata.name}>
                      <TableCell>
                        {name ? <Link to={page}>{name}</Link> : '–'}
                      </TableCell>
                      <TableCell>
                        <Link to={page}>{o.metadata.name}</Link>
                      </TableCell>
                      <TableCell>{o.spec?.template ?? ''}</TableCell>
                      <TableCell>{clusterOf(o)}</TableCell>
                      <TableCell>{orderTitle(o)}</TableCell>
                      <TableCell title={expires ? time(expires) : undefined}>
                        {expires ? untilText(expires) : '–'}
                      </TableCell>
                      <TableCell>
                        {time(o.metadata.creationTimestamp)}
                      </TableCell>
                      {all && (
                        <TableCell>{shortRef(o.spec?.requestedBy)}</TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </InfoCard>
      </Content>
    </Page>
  );
}
