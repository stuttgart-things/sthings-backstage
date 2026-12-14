/**
 * `/approvals`: orders the platform engineer may approve now, their
 * details, and Approve / Reject (sthings-backstage#331, epic #328).
 *
 * Backstage only shows and passes on: the list, who may decide and
 * whether an order still can be decided are the order service's answers
 * (machinery-order-service ADR 0007), read and sent with the user's own
 * ZITADEL token through the backend plugin `orders` (#329). Its refusals
 * (403 own order / no rule, 409 order moved on) are shown as they come.
 *
 * `?order=<id>` selects an order, so a notification can link to it.
 *
 * @packageDocumentation
 */
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Content,
  Header,
  InfoCard,
  Link,
  Page,
  Progress,
  StructuredMetadataTable,
} from '@backstage/core-components';
import { useApi } from '@backstage/core-plugin-api';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Grid,
  List,
  ListItem,
  ListItemText,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@material-ui/core';
import ExpandMoreIcon from '@material-ui/icons/ExpandMore';
import {
  MachineryOrder,
  machineryOrderApiRef,
} from '../../scaffolder/machineryOrder/api';
import { KEEP_LABELS } from '../catalog/keepLabels';
import { phaseTitle } from '../orders/orderStatus';
import {
  clusterOf,
  decisionProblem,
  MAX_DECISION_TEXT,
  parameterRows,
  shortRef,
} from './approvals';
import { ApprovalsState, useApprovals } from './useApprovals';

/** Order IDs are Kubernetes names without dots, e.g. ord-0123abcd. */
const ORDER_ID = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function time(value: string | undefined): string {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

const UPDATES_TEXT: Record<ApprovalsState['updates'], string | undefined> = {
  stream: 'Updates live',
  polling: 'Live updates unavailable, refreshing every 30 seconds',
  off: undefined,
};

/** The list of approvable orders. */
export function ApprovalsList({
  state,
  selected,
  onSelect,
}: {
  state: ApprovalsState;
  selected?: string;
  onSelect: (id: string) => void;
}) {
  return (
    <InfoCard
      title="Waiting for your approval"
      subheader={UPDATES_TEXT[state.updates]}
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
            Sign in with ZITADEL to see the orders you may approve.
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
          Nothing to approve. Orders that wait for you show up here.
        </Typography>
      )}
      {state.status === 'loaded' && state.items.length > 0 && (
        <List aria-label="Orders to approve">
          {state.items.map(o => (
            <ListItem
              key={o.metadata.name}
              button
              selected={o.metadata.name === selected}
              onClick={() => onSelect(o.metadata.name)}
            >
              <ListItemText
                primary={`${o.spec?.template ?? 'order'} · ${o.metadata.name}`}
                secondary={[
                  shortRef(o.spec?.requestedBy),
                  clusterOf(o),
                  time(o.metadata.creationTimestamp),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              />
            </ListItem>
          ))}
        </List>
      )}
    </InfoCard>
  );
}

type Decision = 'approve' | 'reject';

/** Dialog for a comment (approve, optional) or a reason (reject, required). */
export function DecisionDialog({
  kind,
  orderId,
  busy,
  onCancel,
  onSubmit,
}: {
  kind: Decision | undefined;
  orderId: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (text: string) => void;
}) {
  const [text, setText] = useState('');
  useEffect(() => setText(''), [kind]);
  const problem = kind ? decisionProblem(kind, text) : undefined;
  const approve = kind === 'approve';
  return (
    <Dialog open={!!kind} onClose={onCancel} fullWidth maxWidth="sm">
      <DialogTitle>
        {approve ? 'Approve' : 'Reject'} order {orderId}
      </DialogTitle>
      <DialogContent>
        <Typography variant="body2" gutterBottom>
          {approve
            ? 'The order service merges the pull request once its checks pass.'
            : 'The order service closes the pull request; the order ends cancelled and the orderer reads your reason.'}
        </Typography>
        <TextField
          id="approval-decision-text"
          fullWidth
          multiline
          minRows={3}
          label={approve ? 'Comment (optional)' : 'Reason'}
          required={!approve}
          value={text}
          onChange={e => setText(e.target.value)}
          inputProps={{ maxLength: MAX_DECISION_TEXT + 50 }}
          error={!!problem && (text.length > 0 || !approve)}
          helperText={
            problem && text.length > 0
              ? problem
              : `${text.trim().length}/${MAX_DECISION_TEXT}`
          }
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button
          color={approve ? 'primary' : 'secondary'}
          variant="contained"
          disabled={busy || !!problem}
          onClick={() => onSubmit(text.trim())}
        >
          {approve ? 'Approve' : 'Reject'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Facts of the order for the approver. */
export function detailRows(
  order: MachineryOrder,
): Record<string, string | JSX.Element> {
  const rows: Record<string, string | JSX.Element> = {};
  if (order.spec?.template) rows.Template = order.spec.template;
  if (order.spec?.requestedBy) rows['Requested by'] = order.spec.requestedBy;
  if (order.spec?.reason) rows.Reason = order.spec.reason;
  const cluster = clusterOf(order);
  if (cluster) rows['Management cluster'] = cluster;
  if (order.status?.phase) rows.Phase = phaseTitle(order.status.phase);
  if (order.metadata.creationTimestamp) {
    rows.Ordered = time(order.metadata.creationTimestamp);
  }
  const pr = order.status?.delivery?.pullRequest;
  if (pr?.url) {
    rows['Pull request'] = (
      <Link to={pr.url}>{pr.number ? `#${pr.number}` : pr.url}</Link>
    );
  }
  const d = order.spec?.decision;
  if (d) {
    rows.Decision = `${d.decision} by ${d.by}${
      d.at ? ` (${time(d.at)})` : ''
    }${d.comment ? `: ${d.comment}` : ''}`;
  }
  return rows;
}

/** One order with its parameters and rendered files, and the buttons. */
export function ApprovalDetail({
  orderId,
  token,
  approvable,
  onDecided,
}: {
  orderId: string;
  token: string;
  /** In the approvable list: the buttons are offered. */
  approvable: boolean;
  onDecided: () => void;
}) {
  const api = useApi(machineryOrderApiRef);
  const [order, setOrder] = useState<MachineryOrder>();
  const [loadError, setLoadError] = useState<Error>();
  const [dialog, setDialog] = useState<Decision>();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<
    { severity: 'success' | 'error'; text: string } | undefined
  >();

  const load = useCallback(async () => {
    try {
      setOrder(await api.getOrder(orderId, token));
      setLoadError(undefined);
    } catch (e) {
      setLoadError(e as Error);
    }
  }, [api, orderId, token]);

  useEffect(() => {
    setOrder(undefined);
    setResult(undefined);
    void load();
  }, [load]);

  const decide = async (text: string) => {
    if (!dialog || !order) return;
    setBusy(true);
    const resourceVersion = order.metadata.resourceVersion;
    try {
      const updated =
        dialog === 'approve'
          ? await api.approveOrder(orderId, token, {
              comment: text || undefined,
              resourceVersion,
            })
          : await api.rejectOrder(orderId, token, {
              reason: text,
              resourceVersion,
            });
      if (updated?.metadata?.name) setOrder(updated);
      setResult({
        severity: 'success',
        text:
          dialog === 'approve'
            ? 'Approved. The order service merges the pull request once its checks pass.'
            : 'Rejected. The order service closes the pull request.',
      });
      onDecided();
    } catch (e) {
      // 403 (own order, no rule) and 409 (moved on) carry the service's words.
      setResult({ severity: 'error', text: (e as Error).message });
      void load();
      onDecided();
    } finally {
      setBusy(false);
      setDialog(undefined);
    }
  };

  const params = order ? parameterRows(order) : [];
  const files = order?.spec?.rendered?.files ?? [];
  return (
    <InfoCard title={`Order ${orderId}`}>
      {!order && !loadError && <Progress />}
      {loadError && (
        <Typography variant="body2" color="error">
          {loadError.message}
        </Typography>
      )}
      {result && (
        <Box mb={2}>
          <Typography
            variant="body2"
            role={result.severity === 'error' ? 'alert' : 'status'}
            color={result.severity === 'error' ? 'error' : 'primary'}
          >
            {result.text}
          </Typography>
        </Box>
      )}
      {order && (
        <>
          <StructuredMetadataTable
            metadata={detailRows(order)}
            options={KEEP_LABELS}
          />
          {approvable && !order.spec?.decision && (
            <Box mt={2} display="flex" style={{ gap: 8 }}>
              <Button
                variant="contained"
                color="primary"
                disabled={busy}
                onClick={() => setDialog('approve')}
              >
                Approve
              </Button>
              <Button
                variant="outlined"
                color="secondary"
                disabled={busy}
                onClick={() => setDialog('reject')}
              >
                Reject
              </Button>
            </Box>
          )}
          {params.length > 0 && (
            <>
              <Typography variant="subtitle2" style={{ marginTop: 24 }}>
                Parameters
              </Typography>
              <Table size="small" aria-label="Parameters">
                <TableHead>
                  <TableRow>
                    <TableCell>Name</TableCell>
                    <TableCell>Value</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {params.map(p => (
                    <TableRow key={p.name}>
                      <TableCell>{p.name}</TableCell>
                      <TableCell style={{ wordBreak: 'break-all' }}>
                        {p.value}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}
          {files.length > 0 && (
            <>
              <Typography variant="subtitle2" style={{ marginTop: 24 }}>
                Rendered files
              </Typography>
              {files.map(f => (
                <Accordion key={f.path}>
                  <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                    <Typography variant="body2">{f.path}</Typography>
                  </AccordionSummary>
                  <AccordionDetails>
                    <pre
                      style={{ margin: 0, overflowX: 'auto', width: '100%' }}
                    >
                      {f.content}
                    </pre>
                  </AccordionDetails>
                </Accordion>
              ))}
            </>
          )}
        </>
      )}
      <DecisionDialog
        kind={dialog}
        orderId={orderId}
        busy={busy}
        onCancel={() => setDialog(undefined)}
        onSubmit={decide}
      />
    </InfoCard>
  );
}

export function ApprovalsPage() {
  const state = useApprovals();
  const [params, setParams] = useSearchParams();
  const raw = params.get('order') ?? '';
  const selected = ORDER_ID.test(raw) ? raw : undefined;
  const select = (id: string) => setParams({ order: id });
  return (
    <Page themeId="tool">
      <Header
        title="Approvals"
        subtitle="Orders waiting for a platform engineer"
      />
      <Content>
        <Grid container spacing={3} alignItems="flex-start">
          <Grid item md={5} xs={12}>
            <ApprovalsList
              state={state}
              selected={selected}
              onSelect={select}
            />
          </Grid>
          {selected && state.token && (
            <Grid item md={7} xs={12}>
              <ApprovalDetail
                key={selected}
                orderId={selected}
                token={state.token}
                approvable={state.items.some(o => o.metadata.name === selected)}
                onDecided={state.reload}
              />
            </Grid>
          )}
        </Grid>
      </Content>
    </Page>
  );
}
