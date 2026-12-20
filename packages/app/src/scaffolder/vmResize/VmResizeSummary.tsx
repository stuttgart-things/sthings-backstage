import { FieldExtensionComponentProps } from '@backstage/plugin-scaffolder-react';
import { Box, Typography, makeStyles } from '@material-ui/core';
import WarningIcon from '@material-ui/icons/Warning';
import InfoIcon from '@material-ui/icons/Info';
import { useEffect, useState } from 'react';
import { summarize } from './resize';

interface SummaryOptions {
  /** Form fields to read. Defaults: claim, size, reboot, reboot_at. */
  claimField?: string;
  sizeField?: string;
  rebootField?: string;
  rebootAtField?: string;
}

const useStyles = makeStyles(theme => ({
  warning: {
    display: 'flex',
    gap: theme.spacing(1.5),
    padding: theme.spacing(1.5, 2),
    borderRadius: theme.shape.borderRadius,
    border: `1px solid ${theme.palette.warning.main}`,
    backgroundColor:
      theme.palette.type === 'dark' ? 'rgba(255, 152, 0, 0.12)' : '#fff4e5',
    color:
      theme.palette.type === 'dark' ? theme.palette.warning.light : '#663c00',
  },
  info: {
    display: 'flex',
    gap: theme.spacing(1.5),
    padding: theme.spacing(1.5, 2),
    borderRadius: theme.shape.borderRadius,
    border: `1px solid ${theme.palette.info.main}`,
  },
  icon: { marginTop: 2 },
}));

/** Re-render every minute: the evening window moves on at 22:00. */
const useNow = () => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60 * 1000);
    return () => clearInterval(id);
  }, []);
  return now;
};

const parseClaim = (v: unknown): Record<string, any> | undefined => {
  if (v && typeof v === 'object') return v as Record<string, any>;
  if (typeof v === 'string' && v) {
    try {
      return JSON.parse(v);
    } catch {
      return undefined;
    }
  }
  return undefined;
};

/**
 * VmResizeSummary (#378) -- a yellow warning under the resize form: the
 * VM's current size → the new size, and the concrete date and time the
 * one-shot run restarts the VM. Reads the other fields of the form; stores
 * one line for the review page and nothing the steps use.
 */
export const VmResizeSummary = ({
  onChange,
  formData,
  formContext,
  uiSchema,
}: FieldExtensionComponentProps<string>) => {
  const classes = useStyles();
  const now = useNow();
  const o = (uiSchema?.['ui:options'] ?? {}) as SummaryOptions;
  const form = (formContext?.formData ?? {}) as Record<string, any>;
  const claim = parseClaim(form[o.claimField ?? 'claim']);
  const summary = summarize(
    {
      kind: claim?.kind,
      name: claim?.name,
      infoFields: claim?.infoFields,
      size: form[o.sizeField ?? 'size'],
      reboot: form[o.rebootField ?? 'reboot'],
      rebootAt: form[o.rebootAtField ?? 'reboot_at'],
    },
    now,
  );

  const line = summary?.line;
  useEffect(() => {
    if ((line ?? undefined) !== (formData || undefined)) onChange(line);
    // onChange is a new function on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line, formData]);

  if (!summary) {
    return (
      <Typography variant="body2" color="textSecondary">
        Pick a VM and a size to see what changes and when the VM is restarted.
      </Typography>
    );
  }

  const Icon = summary.unchanged ? InfoIcon : WarningIcon;
  return (
    <Box
      className={summary.unchanged ? classes.info : classes.warning}
      role={summary.unchanged ? 'status' : 'alert'}
    >
      <Icon className={classes.icon} fontSize="small" />
      <Box>
        <Typography variant="subtitle2" component="div">
          {summary.change}
        </Typography>
        {summary.notes.map(n => (
          <Typography key={n} variant="body2" component="div">
            {n}
          </Typography>
        ))}
        <Typography variant="body2" component="div" style={{ marginTop: 4 }}>
          <strong>{summary.restart}</strong>
        </Typography>
      </Box>
    </Box>
  );
};
