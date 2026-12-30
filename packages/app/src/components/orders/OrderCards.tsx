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
import { Fragment, useState } from 'react';
import {
  InfoCard,
  Link,
  LinkButton,
  Progress,
  StructuredMetadataTable,
} from '@backstage/core-components';
import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Grid,
  MenuItem,
  TextField,
  Typography,
} from '@material-ui/core';
import { alpha, darken, makeStyles } from '@material-ui/core/styles';
import { BackstageTheme } from '@backstage/theme';
import { configApiRef, useApi } from '@backstage/core-plugin-api';
import { useEntity } from '@backstage/plugin-catalog-react';
import {
  ChangeRun,
  MachineryOrder,
  machineryOrderApiRef,
  RebootMode,
} from '../../scaffolder/machineryOrder/api';
import { KEEP_LABELS } from '../catalog/keepLabels';
import { formatSize, SIZES } from '../../scaffolder/vmResize/resize';
import { isChange, isTeardown } from '../approvals/approvals';
import { TemplateParameter } from '../../scaffolder/machineryOrder/effectiveSchema';
import {
  canCancel,
  cancelAsked,
  canChange,
  canExtend,
  canTeardown,
  changeText,
  currentParameters,
  durationText,
  expiresAtOf,
  isPlatformPart,
  lifetimePaused,
  liveText,
  localTimes,
  orderIdOf,
  OrderSummary,
  historyTitle,
  pullRequestLinks,
  showUsage,
  summarize,
  teardownAsked,
  untilText,
  usageParts,
} from './orderStatus';
import {
  OrderState,
  UsageState,
  useMayApprove,
  useOrder,
  useOrderUsage,
} from './useOrder';
import { UsageMarkdown } from './UsageMarkdown';

const TONE_COLOR: Record<OrderSummary['tone'], string> = {
  progress: 'textPrimary',
  ok: 'primary',
  error: 'error',
  done: 'textSecondary',
};

const useStyles = makeStyles<BackstageTheme>(theme => {
  const ok = theme.palette.status.ok;
  const danger = theme.palette.error.main;
  return {
    chipOk: {
      color: theme.palette.type === 'dark' ? ok : darken(ok, 0.4),
      backgroundColor: alpha(ok, 0.14),
      border: `1px solid ${alpha(ok, 0.5)}`,
    },
    // The buttons in one row; what an action has to say goes below it.
    actions: {
      display: 'flex',
      flexWrap: 'wrap',
      gap: theme.spacing(1),
      marginTop: theme.spacing(1),
    },
    note: { order: 1, flexBasis: '100%' },
    danger: {
      color: danger,
      borderColor: alpha(danger, 0.5),
      '&:hover': {
        borderColor: danger,
        backgroundColor: alpha(danger, theme.palette.action.hoverOpacity),
      },
    },
    timeline: { listStyle: 'none', margin: theme.spacing(1, 0), padding: 0 },
    event: {
      position: 'relative',
      paddingLeft: theme.spacing(2.5),
      paddingBottom: theme.spacing(1),
      overflowWrap: 'anywhere',
      // The dot, and the line down to the next one.
      '&::before': {
        content: '""',
        position: 'absolute',
        left: 0,
        top: 6,
        width: 9,
        height: 9,
        borderRadius: '50%',
        backgroundColor: theme.palette.text.secondary,
      },
      '&:not(:last-child)::after': {
        content: '""',
        position: 'absolute',
        left: 4,
        top: 15,
        bottom: -6,
        width: 1,
        backgroundColor: theme.palette.divider,
      },
      '&:last-child::before': { backgroundColor: theme.palette.primary.main },
    },
  };
});

function time(value: string | undefined): string {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

/**
 * The order's page in the order service UI (`machineryOrder.uiUrl`), or
 * undefined without one (#368).
 */
export function orderUiLink(
  uiUrl: string | undefined,
  id: string,
): string | undefined {
  const base = uiUrl?.trim().replace(/\/+$/, '');
  if (!base) return undefined;
  return `${base}/ui/orders/${encodeURIComponent(id)}`;
}

/** Phases the orderer can close as Dismissed (the service checks the rest). */
export function canDismiss(phase: string | undefined): boolean {
  return phase === 'Failed' || phase === 'Cancelled';
}

/** Facts below the headline; absent ones are left out. */
export function statusRows(
  order: MachineryOrder,
  summary: OrderSummary,
  uiLink?: string,
): Record<string, string | JSX.Element> {
  const rows: Record<string, string | JSX.Element> = {};
  if (uiLink) {
    rows['Order service'] = <Link to={uiLink}>Open in the order service</Link>;
  }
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
    rows.Live = liveText(live.ready, live.statusMessage);
  }
  const flux = order.status?.flux?.lastAppliedRevision;
  if (flux) rows['Flux revision'] = flux;
  if (order.spec?.template) rows.Template = order.spec.template;
  const lifetime = order.spec?.lifetime;
  if (lifetime?.requested) {
    let text = durationText(lifetime.requested);
    text +=
      lifetime.source === 'default'
        ? " (the cluster's default)"
        : ' (as ordered)';
    const paused = lifetimePaused(order);
    if (paused) text += ', starts after the wait';
    if (lifetime.limit && !paused) {
      text += `, extendable until ${time(lifetime.limit)}`;
    }
    const n = lifetime.extensions?.length ?? 0;
    if (n) text += `, extended ${n}×`;
    rows.Lifetime = text;
  }
  const expires = expiresAtOf(order);
  if (expires) rows.Expires = `${time(expires)} (${untilText(expires)})`;
  const deadline = order.status?.capacity?.deadline;
  if (order.status?.phase === 'WaitingForCapacity' && deadline) {
    rows['Waits until'] =
      `${time(deadline)} (${untilText(deadline)}), then it is cancelled`;
  }
  const change = order.spec?.change;
  if (change?.parameters) {
    const st = order.status?.change;
    const done = st?.attempt === change.attempt ? st?.outcome : undefined;
    let text = Object.keys(change.parameters)
      .sort()
      .map(k => `${k} = ${paramValue(change.parameters![k])}`)
      .join(', ');
    if (change.requestedBy) text += `, requested by ${change.requestedBy}`;
    if (change.decision) {
      text += `, ${change.decision.decision.toLowerCase()} by ${change.decision.by}`;
    }
    text += done ? ` (${done.toLowerCase()})` : ' (running)';
    rows['Latest change'] = text;
    const run = runText(
      change.run,
      st?.attempt === change.attempt ? st : undefined,
    );
    if (run) rows['Resize run'] = run;
    const cpr = st?.delivery?.pullRequest;
    if (cpr?.url && cpr !== pr) {
      rows['Change pull request'] = (
        <Link to={cpr.url}>
          {cpr.number ? `#${cpr.number}` : cpr.url}
          {cpr.state ? ` (${cpr.state})` : ''}
        </Link>
      );
    }
  }
  return rows;
}

/** The VM resize run of a change: its window, or why there is none. */
export function runText(
  run: ChangeRun | undefined,
  st?: { run?: string; runNote?: string; outcome?: string },
): string | undefined {
  if (!run) return undefined;
  // A change that never got merged brings no run (machinery-order-service#122).
  if (st?.outcome === 'Withdrawn') return 'none: change withdrawn';
  if (st?.outcome === 'Failed') return 'none: change failed';
  if (st?.runNote) return `none: ${st.runNote}`;
  if (run.reboot === 'none' || !run.notBefore || !run.expires) {
    return 'none: restart the VM and grow its filesystems yourself';
  }
  return `${run.reboot}, ${time(run.notBefore)} – ${time(run.expires)}${st?.run ? ` (${st.run})` : ''}`;
}

/** Resizable: the order built a VM, whose resize brings a resize run. */
export function resizable(order: MachineryOrder): boolean {
  const k = order.status?.xrRef?.kind;
  return k === 'NativeProxmoxVM' || k === 'NativeVsphereVM';
}

function paramValue(v: unknown): string {
  if (v === undefined || v === null) return '';
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/** The template's parameters an order may change (not fixed, not hidden). */
export function changeableParameters(
  params: TemplateParameter[] | undefined,
): TemplateParameter[] {
  return (params ?? []).filter(p => p.changeable && !p.fixed && !p.hidden);
}

/**
 * The values that differ from the current ones, typed like the parameter
 * (number, boolean); a field left as it was is not sent.
 */
export function changedValues(
  params: TemplateParameter[],
  current: Record<string, unknown>,
  form: Record<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of params) {
    const raw = form[p.name];
    if (raw === undefined || raw === paramValue(current[p.name])) continue;
    let v: unknown = raw;
    if ((p.type === 'number' || p.type === 'integer') && raw.trim() !== '') {
      const n = Number(raw);
      if (Number.isFinite(n)) v = n;
    } else if (p.type === 'boolean') {
      v = raw === 'true';
    }
    out[p.name] = v;
  }
  return out;
}

/** "4 CPU / 8 GiB / 64 GB → 8 CPU / 16 GiB / 100 GB" for a VM's size. */
export function sizeHint(current: unknown, next: unknown): string | undefined {
  if (typeof current !== 'string' || typeof next !== 'string') return undefined;
  const a = SIZES[current];
  const b = SIZES[next];
  if (!a || !b) return undefined;
  return `${formatSize(a)} → ${formatSize(b)}`;
}

/**
 * "Change" for a Ready order (machinery-order-service#67, ADR 0009): the
 * template's changeable parameters at their current values; only what
 * differs is sent to `POST /api/orders/orders/:id/change`. The service
 * opens a change-claim pull request that an approver or a person merges.
 * Its refusals (400 field, 403, 409) are shown as they are.
 */
const REBOOT_OPTIONS: Array<[RebootMode, string]> = [
  ['evening', 'This evening, 19:00–22:00 Europe/Berlin'],
  ['now', 'Right after the merge'],
  ['at', 'At a time I choose'],
  ['none', 'Not at all: I restart the VM myself'],
];

export function ChangeAction({
  order,
  state,
}: {
  order: MachineryOrder;
  state: OrderState;
}) {
  const api = useApi(machineryOrderApiRef);
  const classes = useStyles();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [params, setParams] = useState<TemplateParameter[] | undefined>();
  const [form, setForm] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [reboot, setReboot] = useState<RebootMode>('evening');
  const [rebootAt, setRebootAt] = useState('');
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [done, setDone] = useState<string | undefined>(undefined);
  const id = order.metadata.name;
  const template = order.spec?.template;
  const allowed = canChange(order) && !!state.token && !!template;
  // The answer of a change is an order with a running change: the button
  // goes, the note about the request stays.
  if (!allowed && !done && !problem) return null;
  const token = state.token ?? '';
  const current = currentParameters(order);

  const start = async () => {
    setProblem(undefined);
    setDone(undefined);
    setBusy(true);
    try {
      const t = await api.getTemplate(template!, token);
      const cs = changeableParameters(t.spec?.parameters);
      if (!cs.length) {
        setProblem(
          `Template ${template} has no changeable parameters: this order cannot be changed.`,
        );
        return;
      }
      setParams(cs);
      setForm(
        Object.fromEntries(cs.map(p => [p.name, paramValue(current[p.name])])),
      );
      setReason('');
      setReboot('evening');
      setRebootAt('');
      setOpen(true);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const changed = params ? changedValues(params, current, form) : {};
  const vm = resizable(order);
  const nothing =
    Object.keys(changed).length === 0 || (vm && reboot === 'at' && !rebootAt);
  const hint = sizeHint(current.size, changed.size);

  const submit = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const updated = await api.changeOrder(id, token, {
        parameters: changed,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        resourceVersion: order.metadata.resourceVersion,
        ...(vm ? { reboot } : {}),
        ...(vm && reboot === 'at' && rebootAt
          ? { rebootAt: new Date(rebootAt).toISOString() }
          : {}),
      });
      if (updated?.metadata?.name) state.replace(updated);
      setDone(
        `Change requested (${changeText(current, changed)}). A change-claim pull request follows; it is applied once it is approved and merged.`,
      );
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  return (
    <>
      {allowed && (
        <Button variant="outlined" onClick={start} disabled={busy}>
          Change
        </Button>
      )}
      {problem && (
        <Typography
          variant="body2"
          color="error"
          role="alert"
          className={classes.note}
        >
          {problem}
        </Typography>
      )}
      {done && (
        <Typography
          variant="body2"
          color="primary"
          role="status"
          className={classes.note}
        >
          {done}
        </Typography>
      )}
      <Dialog
        open={open}
        onClose={() => !busy && setOpen(false)}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>Change order {id}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            Only what you change is sent. The order service opens a change-claim
            pull request; once it is approved and merged, the change is applied.
            A VM may restart.
          </DialogContentText>
          {(params ?? []).map(p => {
            const label = p.title || p.name;
            const helper = `Now: ${paramValue(current[p.name]) || '(default)'}`;
            const value = form[p.name] ?? '';
            const set = (v: string) => setForm({ ...form, [p.name]: v });
            const options =
              p.type === 'boolean' ? ['true', 'false'] : (p.enum ?? []);
            return (
              <TextField
                key={p.name}
                id={`change-${id}-${p.name}`}
                label={label}
                value={value}
                onChange={e => set(e.target.value)}
                helperText={
                  p.description ? `${helper}. ${p.description}` : helper
                }
                select={options.length > 0}
                fullWidth
                margin="dense"
              >
                {options.map(o => (
                  <MenuItem key={o} value={o}>
                    {o}
                  </MenuItem>
                ))}
              </TextField>
            );
          })}
          {hint && (
            <Typography variant="body2" style={{ marginTop: 8 }}>
              Size: {hint}
            </Typography>
          )}
          {vm && (
            <TextField
              id={`change-${id}-reboot`}
              label="When should a new size reach the VM?"
              value={reboot}
              onChange={e => setReboot(e.target.value as RebootMode)}
              helperText="The resize run restarts the VM and grows its filesystems once the change is applied."
              select
              fullWidth
              margin="dense"
            >
              {REBOOT_OPTIONS.map(([v, text]) => (
                <MenuItem key={v} value={v}>
                  {text}
                </MenuItem>
              ))}
            </TextField>
          )}
          {vm && reboot === 'at' && (
            <TextField
              id={`change-${id}-reboot-at`}
              label="Restart from (your time)"
              type="datetime-local"
              value={rebootAt}
              onChange={e => setRebootAt(e.target.value)}
              InputLabelProps={{ shrink: true }}
              fullWidth
              margin="dense"
            />
          )}
          <TextField
            id={`change-${id}-reason`}
            label="Reason (shown in the pull request)"
            value={reason}
            onChange={e => setReason(e.target.value)}
            fullWidth
            margin="dense"
            inputProps={{ maxLength: 500 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button color="primary" onClick={submit} disabled={busy || nothing}>
            Change order
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

/** A message of the service, its pull requests as short links (#5982). */
function Message({ text }: { text: string }) {
  return (
    <>
      {pullRequestLinks(text).map((p, i) =>
        p.url ? (
          <Link key={i} to={p.url}>
            {p.text}
          </Link>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </>
  );
}

function Timeline({ order }: { order: MachineryOrder }) {
  const classes = useStyles();
  const history = order.status?.history ?? [];
  if (!history.length) return null;
  return (
    <>
      <Typography variant="subtitle2" style={{ marginTop: 16 }}>
        Timeline
      </Typography>
      <ul className={classes.timeline} aria-label="Timeline">
        {history.map((h, i) => (
          <li key={`${h.phase}-${h.time}-${i}`} className={classes.event}>
            <Typography variant="body2">
              {`${time(h.time)} · ${historyTitle(h)}`}
            </Typography>
            {h.message && (
              <Typography variant="body2" color="textSecondary">
                <Message text={localTimes(h.message)} />
              </Typography>
            )}
          </li>
        ))}
      </ul>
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

/**
 * "Cancel order" for an order before its merge: after a confirmation,
 * `POST /api/orders/orders/:id/cancel`. The service closes the pull request,
 * if there is one; its refusal (404, 409 once merged) is shown as it is.
 */
export function CancelAction({
  order,
  state,
}: {
  order: MachineryOrder;
  state: OrderState;
}) {
  const api = useApi(machineryOrderApiRef);
  const classes = useStyles();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const id = order.metadata.name;
  if (cancelAsked(order)) {
    return (
      <Typography variant="body2" role="status" className={classes.note}>
        Cancel requested; the order service ends the order.
      </Typography>
    );
  }
  if (!canCancel(order) || !state.token) return null;
  const token = state.token;

  const cancel = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const updated = await api.cancelOrder(id, token, {
        resourceVersion: order.metadata.resourceVersion,
      });
      if (updated?.metadata?.name) state.replace(updated);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  return (
    <>
      <Button
        variant="outlined"
        className={classes.danger}
        onClick={() => setOpen(true)}
        disabled={busy}
      >
        Cancel order
      </Button>
      {problem && (
        <Typography
          variant="body2"
          color="error"
          role="alert"
          className={classes.note}
        >
          {problem}
        </Typography>
      )}
      <Dialog open={open} onClose={() => !busy && setOpen(false)}>
        <DialogTitle>Cancel order {id}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {order.status?.delivery?.pullRequest
              ? 'Its pull request is closed and nothing is built.'
              : 'Nothing is built.'}{' '}
            This cannot be undone; you can order again.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)} disabled={busy}>
            Keep order
          </Button>
          <Button color="primary" onClick={cancel} disabled={busy}>
            Cancel order
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

/**
 * "Dismiss" for a Failed or Cancelled order (#368): after a confirmation,
 * `POST /api/orders/orders/:id/dismiss`. The order service checks that
 * nothing of the order is left; its refusal (409) or 403 is shown as it is.
 */
export function DismissAction({
  order,
  state,
}: {
  order: MachineryOrder;
  state: OrderState;
}) {
  const api = useApi(machineryOrderApiRef);
  const classes = useStyles();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const id = order.metadata.name;
  if (!canDismiss(order.status?.phase) || !state.token) return null;
  const token = state.token;

  const dismiss = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const updated = await api.dismissOrder(id, token, {
        resourceVersion: order.metadata.resourceVersion,
      });
      if (updated?.metadata?.name) state.replace(updated);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  return (
    <>
      <Button variant="outlined" onClick={() => setOpen(true)} disabled={busy}>
        Dismiss
      </Button>
      {problem && (
        <Typography
          variant="body2"
          color="error"
          role="alert"
          className={classes.note}
        >
          {problem}
        </Typography>
      )}
      <Dialog open={open} onClose={() => !busy && setOpen(false)}>
        <DialogTitle>Dismiss order {id}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            The order is closed and hidden from the lists. The order service
            first checks that nothing of it is left: no pull request, no file in
            the repository, no resource.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button color="primary" onClick={dismiss} disabled={busy}>
            Dismiss order
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

/**
 * "Extend" for an order with a lifetime (machinery-order-service#30):
 * `POST /api/orders/orders/:id/extend`, empty = by the lifetime it was
 * ordered with. How far, and whether the user may, is the service's answer
 * (400, 404, 409), shown as it is.
 */
export function ExtendAction({
  order,
  state,
}: {
  order: MachineryOrder;
  state: OrderState;
}) {
  const api = useApi(machineryOrderApiRef);
  const classes = useStyles();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lifetime, setLifetime] = useState('');
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const id = order.metadata.name;
  if (!canExtend(order) || !state.token) return null;
  const token = state.token;
  const requested = durationText(order.spec?.lifetime?.requested);
  const limit = order.spec?.lifetime?.limit;
  const expiring = order.status?.phase === 'TeardownPROpen';

  const extend = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const updated = await api.extendOrder(id, token, {
        ...(lifetime.trim() ? { lifetime: lifetime.trim() } : {}),
        resourceVersion: order.metadata.resourceVersion,
      });
      if (updated?.metadata?.name) state.replace(updated);
      setLifetime('');
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  return (
    <>
      <Button variant="outlined" onClick={() => setOpen(true)} disabled={busy}>
        Extend
      </Button>
      {problem && (
        <Typography
          variant="body2"
          color="error"
          role="alert"
          className={classes.note}
        >
          {problem}
        </Typography>
      )}
      <Dialog open={open} onClose={() => !busy && setOpen(false)}>
        <DialogTitle>Extend order {id}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            The new lifetime counts from now
            {limit ? `, up to ${time(limit)} at the latest` : ''}. Empty: by{' '}
            {requested || 'the lifetime it was ordered with'}.
            {expiring &&
              ' The order ran out: the order service closes its teardown pull request, and the order stays.'}
          </DialogContentText>
          <TextField
            id={`extend-lifetime-${id}`}
            label="Lifetime (e.g. 7d, 36h)"
            value={lifetime}
            onChange={e => setLifetime(e.target.value)}
            fullWidth
            margin="dense"
            inputProps={{ maxLength: 20 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button color="primary" onClick={extend} disabled={busy}>
            Extend order
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

/**
 * "Tear down" for an order that is built or being built: after a
 * confirmation, `POST /api/orders/orders/:id/teardown`. The service opens a
 * delete-claim pull request; nothing is removed before someone approves it
 * under /approvals or merges it. Its refusals (404, 409) are shown as they
 * are.
 */
export function TeardownAction({
  order,
  state,
}: {
  order: MachineryOrder;
  state: OrderState;
}) {
  const api = useApi(machineryOrderApiRef);
  const classes = useStyles();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const id = order.metadata.name;
  if (teardownAsked(order)) {
    return (
      <Typography variant="body2" role="status" className={classes.note}>
        Removal requested. Its pull request follows, then someone approves it.
      </Typography>
    );
  }
  if (!canTeardown(order) || !state.token) return null;
  const token = state.token;
  const xr = order.status?.xrRef;
  const what = xr?.kind && xr.name ? `${xr.kind} ${xr.name}` : 'the resource';

  const teardown = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const updated = await api.teardownOrder(id, token, {
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        resourceVersion: order.metadata.resourceVersion,
      });
      if (updated?.metadata?.name) state.replace(updated);
      setReason('');
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  return (
    <>
      <Button
        variant="outlined"
        className={classes.danger}
        onClick={() => setOpen(true)}
        disabled={busy}
      >
        Tear down
      </Button>
      {problem && (
        <Typography
          variant="body2"
          color="error"
          role="alert"
          className={classes.note}
        >
          {problem}
        </Typography>
      )}
      <Dialog open={open} onClose={() => !busy && setOpen(false)}>
        <DialogTitle>Tear down order {id}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            This asks for the removal of {what} with everything in it. The order
            service opens a pull request; once it is approved, the removal
            cannot be undone.
          </DialogContentText>
          <TextField
            id={`teardown-reason-${id}`}
            label="Reason (shown in the pull request)"
            value={reason}
            onChange={e => setReason(e.target.value)}
            fullWidth
            margin="dense"
            inputProps={{ maxLength: 500 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button color="primary" onClick={teardown} disabled={busy}>
            Tear down order
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

/** The status card's body for a loaded order. */
/** What the user would approve, in the hint of {@link ApproveHint}. */
function approvalSubject(order: MachineryOrder): string {
  if (isTeardown(order)) return 'the removal of this order';
  if (isChange(order)) return 'the change of this order';
  return 'this order';
}

/**
 * Tells a user who may approve the waiting order, change or teardown (their
 * own included, with `selfApproval`) that they can, with the way there.
 * Nothing for everyone else.
 */
export function ApproveHint({
  order,
  state,
}: {
  order: MachineryOrder;
  state: OrderState;
}) {
  if (!useMayApprove(state.token, order)) return null;
  return (
    <Box
      role="status"
      my={2}
      p={2}
      border={1}
      borderColor="primary.main"
      borderRadius="borderRadius"
    >
      <Typography variant="body1" gutterBottom>
        <strong>You can approve {approvalSubject(order)} yourself.</strong>{' '}
        Nothing happens until someone does.
      </Typography>
      <LinkButton
        variant="contained"
        color="primary"
        to={`/approvals?order=${encodeURIComponent(order.metadata.name)}`}
      >
        Review and approve
      </LinkButton>
    </Box>
  );
}

function OrderStatusContent({
  order,
  state,
}: {
  order: MachineryOrder;
  state: OrderState;
}) {
  const config = useApi(configApiRef);
  const classes = useStyles();
  const uiLink = orderUiLink(
    config.getOptionalString('machineryOrder.uiUrl'),
    order.metadata.name,
  );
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
        <Chip
          size="small"
          label={summary.phase}
          className={summary.tone === 'ok' ? classes.chipOk : undefined}
        />
      </Box>
      {summary.waitingOn.who !== 'nobody' && (
        <Typography variant="body1" gutterBottom>
          <strong>Waiting on:</strong> {summary.waitingOn.text}
          {summary.waitingOn.pullRequest?.url && (
            <>
              {' '}
              (<Link to={summary.waitingOn.pullRequest.url}>pull request</Link>)
            </>
          )}
        </Typography>
      )}
      <ApproveHint order={order} state={state} />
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
        metadata={statusRows(order, summary, uiLink)}
        options={KEEP_LABELS}
      />
      <div className={classes.actions}>
        <ChangeAction order={order} state={state} />
        <ExtendAction order={order} state={state} />
        <TeardownAction order={order} state={state} />
        <CancelAction order={order} state={state} />
        <DismissAction order={order} state={state} />
      </div>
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
          <OrderStatusContent order={state.order} state={state} />
          <UpdatesHint state={state} />
        </>
      )}
    </InfoCard>
  );
}

/**
 * "How to use": the order's usage text as Markdown (GFM) without raw HTML:
 * HTML in the text is shown as text, not rendered. Hidden unless the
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
          <UsageMarkdown content={part.text} />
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
