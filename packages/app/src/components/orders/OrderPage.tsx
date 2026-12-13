import { Content, Header, Page } from '@backstage/core-components';
import { Grid, Typography } from '@material-ui/core';
import { useParams } from 'react-router-dom';
import { OrderCards } from './OrderCards';

/** Order IDs are Kubernetes names without dots, e.g. ord-0123abcd. */
const ORDER_ID = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * `/orders/:orderId`: the order's status and "How to use" cards by order ID
 * (sthings-backstage#357, stuttgart-things#5205). The action
 * `machinery-order:create` links here (output `orderPageUrl`), so the orderer
 * lands on the status right after ordering, before any catalog entity of the
 * order exists (that comes once its claim is on the management cluster).
 */
export function OrderPage() {
  const { orderId = '' } = useParams();
  const valid = ORDER_ID.test(orderId);
  return (
    <Page themeId="tool">
      <Header title="Order" subtitle={valid ? orderId : undefined} />
      <Content>
        <Grid container spacing={3} alignItems="stretch">
          {valid ? (
            <OrderCards orderId={orderId} />
          ) : (
            <Grid item xs={12}>
              <Typography variant="body1">
                Not an order ID: {orderId}
              </Typography>
            </Grid>
          )}
        </Grid>
      </Content>
    </Page>
  );
}
