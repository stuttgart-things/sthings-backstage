/**
 * `/approvals`: orders the platform engineer may approve now, their
 * details, and Approve / Reject (sthings-backstage#331, epic #328).
 * Teardowns waiting for approval (phase `TeardownPROpen`,
 * machinery-order-service#101, sthings-backstage#372) are in the same list,
 * marked "Delete": approving one deletes the resource. Changes waiting for
 * approval (phase `ChangePROpen`, machinery-order-service#67) are marked
 * "Change" and show what changes.
 *
 * Backstage only shows and passes on: the list, who may decide and
 * whether an order still can be decided are the order service's answers
 * (machinery-order-service ADR 0007), read and sent with the user's own
 * ZITADEL token through the backend plugin `orders` (#329). Its refusals
 * (403 own order / no rule, 409 order moved on) are shown as they come.
 *
 * `?order=<id>` selects an order, so a notification can link to it.
 *
 * The page is for platform users only (#332): members of
 * `permission.templateAudience.platformGroups` (fed by the ZITADEL roles).
 * Everyone else gets a note and no request to the order service. That is
 * a matter of what is shown, not a permission: who may decide stays the
 * order service's answer.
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
  Chip,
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
  changeRows,
  changeSummary,
  clusterOf,
  currentDecision,
  decisionProblem,
  isChange,
  isTeardown,
  MAX_DECISION_TEXT,
  parameterRows,
  shortRef,
  xrText,
} from './approvals';
import { ApprovalsState, useApprovals } from './useApprovals';
import { usePlatformUser } from '../../scaffolder/machineryOrder/usePlatformUser';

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
          {state.items.map(o => {
            const teardown = isTeardown(o);
            const change = isChange(o);
            return (
              <ListItem
                key={o.metadata.name}
                button
                selected={o.metadata.name === selected}
                onClick={() => onSelect(o.metadata.name)}
              >
                <ListItemText
                  primary={
                    <>
                      {teardown && (
                        <Chip
                          label="Delete"
                          size="small"
                          color="secondary"
                          style={{ marginRight: 8 }}
                        />
                      )}
                      {change && (
                        <Chip
                          label="Change"
                          size="small"
                          color="primary"
                          style={{ marginRight: 8 }}
                        />
                      )}
                      {`${
                        ((teardown || change) && xrText(o)) ||
                        o.spec?.template ||
                        'order'
                      } · ${o.metadata.name}`}
                    </>
                  }
                  secondary={[
                    change ? changeSummary(o) : '',
                    shortRef(
                      (teardown && o.spec?.teardown?.requestedBy) ||
                        (change && o.spec?.change?.requestedBy) ||
                        o.spec?.requestedBy,
                    ),
                    clusterOf(o),
                    time(
                      (teardown && o.spec?.teardown?.requestedAt) ||
                        (change && o.spec?.change?.requestedAt) ||
                        o.metadata.creationTimestamp,
                    ),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                />
              </ListItem>
            );
          })}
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
  teardown = false,
  change = false,
  what,
  busy,
  onCancel,
  onSubmit,
}: {
  kind: Decision | undefined;
  orderId: string;
  /** The decision is about the order's teardown: approving deletes. */
  teardown?: boolean;
  /** The decision is about a change of the order. */
  change?: boolean;
  /** What a teardown deletes, e.g. `VM vm-a on machinery-hv`. */
  what?: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (text: string) => void;
}) {
  const [text, setText] = useState('');
  useEffect(() => setText(''), [kind]);
  const problem = kind
    ? decisionProblem(kind, text, teardown, change)
    : undefined;
  const approve = kind === 'approve';
  let explanation: string;
  if (teardown) {
    explanation = approve
      ? `The order service merges the delete-claim pull request once its checks pass. This DELETES ${
          what || 'the resource'
        }; it cannot be undone.`
      : 'The order service closes the delete-claim pull request; the resource stays and whoever asked for the deletion reads your reason.';
  } else if (change) {
    explanation = approve
      ? `The order service merges the change-claim pull request once its checks pass; then the change is applied to ${
          what || 'the resource'
        } (a VM may restart).`
      : 'The order service closes the change-claim pull request; the order stays as it is and whoever asked for the change reads your reason.';
  } else {
    explanation = approve
      ? 'The order service merges the pull request once its checks pass.'
      : 'The order service closes the pull request; the order ends cancelled and the orderer reads your reason.';
  }
  let title = `${approve ? 'Approve' : 'Reject'} order ${orderId}`;
  if (teardown) {
    title = `${approve ? 'Approve' : 'Reject'} deletion of order ${orderId}`;
  } else if (change) {
    title = `${approve ? 'Approve' : 'Reject'} change of order ${orderId}`;
  }
  return (
    <Dialog open={!!kind} onClose={onCancel} fullWidth maxWidth="sm">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Typography
          variant="body2"
          gutterBottom
          color={teardown && approve ? 'error' : 'initial'}
        >
          {explanation}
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
          {approve && teardown && 'Approve deletion'}
          {approve && change && 'Approve change'}
          {approve && !teardown && !change && 'Approve'}
          {!approve && 'Reject'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Facts of the order for the approver; a teardown's come first. */
export function detailRows(
  order: MachineryOrder,
): Record<string, string | JSX.Element> {
  const rows: Record<string, string | JSX.Element> = {};
  if (isTeardown(order)) {
    const t = order.spec?.teardown;
    const cluster = clusterOf(order);
    rows.Action = `Delete ${xrText(order) || 'the resource'}${
      cluster ? ` on ${cluster}` : ''
    }`;
    if (t?.requestedBy) rows['Deletion requested by'] = t.requestedBy;
    if (t?.requestedAt) rows['Deletion requested'] = time(t.requestedAt);
    if (t?.reason) rows['Deletion reason'] = t.reason;
    const tpr = order.status?.teardown?.delivery?.pullRequest;
    if (tpr?.url) {
      rows['Delete-claim pull request'] = (
        <Link to={tpr.url}>{tpr.number ? `#${tpr.number}` : tpr.url}</Link>
      );
    }
  }
  if (isChange(order)) {
    const c = order.spec?.change;
    const cluster = clusterOf(order);
    rows.Action = `Change ${xrText(order) || 'the resource'}${
      cluster ? ` on ${cluster}` : ''
    }: ${changeSummary(order)}`;
    if (c?.requestedBy) rows['Change requested by'] = c.requestedBy;
    if (c?.requestedAt) rows['Change requested'] = time(c.requestedAt);
    if (c?.reason) rows['Change reason'] = c.reason;
    const cpr = order.status?.change?.delivery?.pullRequest;
    if (cpr?.url) {
      rows['Change-claim pull request'] = (
        <Link to={cpr.url}>{cpr.number ? `#${cpr.number}` : cpr.url}</Link>
      );
    }
  }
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
  const d = currentDecision(order);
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

  const teardown = !!order && isTeardown(order);
  const change = !!order && isChange(order);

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
      let done =
        dialog === 'approve'
          ? 'Approved. The order service merges the pull request once its checks pass.'
          : 'Rejected. The order service closes the pull request.';
      if (change) {
        done =
          dialog === 'approve'
            ? 'Change approved. The order service merges the change-claim pull request once its checks pass; then the change is applied.'
            : 'Change rejected. The order service closes the change-claim pull request; the order stays as it is.';
      }
      if (teardown) {
        done =
          dialog === 'approve'
            ? 'Deletion approved. The order service merges the delete-claim pull request once its checks pass; then the resource is deleted.'
            : 'Deletion rejected. The order service closes the delete-claim pull request; the resource stays.';
      }
      setResult({ severity: 'success', text: done });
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
  // A teardown deletes what the order built: its files are not news.
  // A change shows the files as they will be after it (its revision).
  let files = teardown ? [] : (order?.spec?.rendered?.files ?? []);
  if (change) {
    const attempt = order?.spec?.change?.attempt;
    files =
      order?.spec?.revisions?.find(r => r.attempt === attempt)?.rendered
        ?.files ?? [];
  }
  const cluster = order ? clusterOf(order) : '';
  const what = order
    ? `${xrText(order) || 'the resource'}${cluster ? ` on ${cluster}` : ''}`
    : undefined;
  const paramTable = (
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
            <TableCell style={{ wordBreak: 'break-all' }}>{p.value}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
  return (
    <InfoCard
      title={
        (teardown && `Deletion of order ${orderId}`) ||
        (change && `Change of order ${orderId}`) ||
        `Order ${orderId}`
      }
    >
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
          {approvable && !currentDecision(order) && (
            <Box mt={2} display="flex" style={{ gap: 8 }}>
              <Button
                variant="contained"
                color={teardown ? 'secondary' : 'primary'}
                disabled={busy}
                onClick={() => setDialog('approve')}
              >
                {(teardown && 'Approve deletion') ||
                  (change && 'Approve change') ||
                  'Approve'}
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
          {change && (
            <>
              <Typography variant="subtitle2" style={{ marginTop: 24 }}>
                What changes
              </Typography>
              <Table size="small" aria-label="What changes">
                <TableHead>
                  <TableRow>
                    <TableCell>Name</TableCell>
                    <TableCell>Now</TableCell>
                    <TableCell>After the change</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {changeRows(order).map(r => (
                    <TableRow key={r.name}>
                      <TableCell>{r.name}</TableCell>
                      <TableCell style={{ wordBreak: 'break-all' }}>
                        {r.current}
                      </TableCell>
                      <TableCell style={{ wordBreak: 'break-all' }}>
                        {r.next}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}
          {params.length > 0 && !teardown && !change && (
            <>
              <Typography variant="subtitle2" style={{ marginTop: 24 }}>
                Parameters
              </Typography>
              {paramTable}
            </>
          )}
          {params.length > 0 && (teardown || change) && (
            <Box mt={3}>
              <Accordion>
                <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                  <Typography variant="body2">
                    Parameters the order was placed with
                  </Typography>
                </AccordionSummary>
                <AccordionDetails>{paramTable}</AccordionDetails>
              </Accordion>
            </Box>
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
        teardown={teardown}
        change={change}
        what={what}
        busy={busy}
        onCancel={() => setDialog(undefined)}
        onSubmit={decide}
      />
    </InfoCard>
  );
}

/** Shown instead of the approvals to users outside the platform groups. */
export function NotForPlatformUsers() {
  return (
    <InfoCard title="Platform team only">
      <Typography variant="body2">
        Approvals are decided by the platform team. Your own orders and their
        status are under <Link to="/orders">My orders</Link>.
      </Typography>
    </InfoCard>
  );
}

export function ApprovalsPage() {
  const platform = usePlatformUser();
  return (
    <Page themeId="tool">
      <Header
        title="Approvals"
        subtitle="Orders, changes and deletions waiting for a platform engineer"
      />
      <Content>
        {platform === undefined && <Progress />}
        {platform === false && <NotForPlatformUsers />}
        {platform && <PlatformApprovals />}
      </Content>
    </Page>
  );
}

/** The list and detail; only mounted for platform users, so nobody else
 * reads or watches the order service from here. */
function PlatformApprovals() {
  const state = useApprovals();
  const [params, setParams] = useSearchParams();
  const raw = params.get('order') ?? '';
  const selected = ORDER_ID.test(raw) ? raw : undefined;
  const select = (id: string) => setParams({ order: id });
  return (
    <Grid container spacing={3} alignItems="flex-start">
      <Grid item md={5} xs={12}>
        <ApprovalsList state={state} selected={selected} onSelect={select} />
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
  );
}
