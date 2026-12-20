/**
 * `/orders`: the user's orders, or every order they may see, with phase
 * and expiry, each linked to its page `/orders/:id`
 * (machinery-order-service#117: there was no way to an order but a direct
 * link). The order service decides what is in the list; it is read with
 * the user's own ZITADEL token and kept live like `/approvals`.
 *
 * @packageDocumentation
 */
import { useState } from 'react';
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
  FormControlLabel,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from '@material-ui/core';
import { OrderListQuery } from '../../scaffolder/machineryOrder/api';
import { clusterOf, shortRef } from '../approvals/approvals';
import { useOrderList } from '../approvals/useApprovals';
import { expiresAtOf, phaseTitle, untilText } from './orderStatus';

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
  const state = useOrderList(all ? ALL : MINE);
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
          }
        >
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
          {state.status === 'loaded' && !state.items.length && (
            <Typography variant="body2">
              No orders yet. Order something under Offerings or Create.
            </Typography>
          )}
          {state.status === 'loaded' && state.items.length > 0 && (
            <Table size="small" aria-label="Orders">
              <TableHead>
                <TableRow>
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
                {state.items.map(o => {
                  const expires = expiresAtOf(o);
                  return (
                    <TableRow key={o.metadata.name}>
                      <TableCell>
                        <Link
                          to={`/orders/${encodeURIComponent(o.metadata.name)}`}
                        >
                          {o.metadata.name}
                        </Link>
                      </TableCell>
                      <TableCell>{o.spec?.template ?? ''}</TableCell>
                      <TableCell>{clusterOf(o)}</TableCell>
                      <TableCell>{phaseTitle(o.status?.phase)}</TableCell>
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
