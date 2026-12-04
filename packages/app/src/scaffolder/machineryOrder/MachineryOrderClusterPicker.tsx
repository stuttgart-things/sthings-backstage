/**
 * MachineryOrderClusterPicker (#291): picks the management cluster an order
 * goes to, among those the chosen template can be ordered on. The value is
 * the cluster name.
 *
 * The clusters come from the template (`GET /api/orders/templates/:name`,
 * `managementClusters`), not from `/management-clusters`: the service
 * already reduced them for the template and the caller (cordoned clusters,
 * allowed kinds, capabilities, the caller's management_cluster values). A
 * cluster that is not ready stays in the list with `ready: false`; it is
 * shown disabled with the reason, as the service would refuse the order.
 *
 * ui:options:
 *   templateField: the form field that holds the template name.
 *                  Default: "template".
 *
 * @packageDocumentation
 */
import {
  FieldExtensionComponentProps,
  CustomFieldValidator,
} from '@backstage/plugin-scaffolder-react';
import {
  FormControl,
  FormHelperText,
  InputLabel,
  ListItemText,
  MenuItem,
  Select,
  Typography,
} from '@material-ui/core';
import { ChangeEvent, useEffect, useMemo, useRef } from 'react';
import { useApi } from '@backstage/core-plugin-api';
import { machineryOrderApiRef } from './api';
import { CatalogCluster } from './effectiveSchema';
import { OrderFieldStatus } from './OrderFieldStatus';
import { useOrderData } from './useOrderData';
import { useOrderToken } from './useOrderToken';

export interface ClusterPickerOptions {
  templateField?: string;
}

export const DEFAULT_TEMPLATE_FIELD = 'template';

export const machineryOrderClusterValidation: CustomFieldValidator<string> = (
  value,
  validation,
) => {
  if (typeof value !== 'string' || !value.trim()) {
    validation.addError('Select a management cluster.');
  }
};

/** The cluster as the list shows it. */
export const clusterLabel = (c: CatalogCluster) =>
  c.lab ? `${c.name} (${c.lab})` : c.name;

/** Why a cluster cannot be picked, or undefined when it can. */
export function clusterUnavailable(c: CatalogCluster): string | undefined {
  if (c.ready) return undefined;
  return c.readyMessage ? `Not ready: ${c.readyMessage}` : 'Not ready';
}

export const MachineryOrderClusterPicker = ({
  onChange,
  formData,
  formContext,
  idSchema,
  schema,
  uiSchema,
  required,
  rawErrors,
}: FieldExtensionComponentProps<string, ClusterPickerOptions>) => {
  const api = useApi(machineryOrderApiRef);
  const order = useOrderToken();
  const options = (uiSchema?.['ui:options'] ?? {}) as ClusterPickerOptions;
  const templateField = options.templateField || DEFAULT_TEMPLATE_FIELD;
  const picked = formContext?.formData?.[templateField];
  const templateName =
    typeof picked === 'string' && picked.trim() ? picked : undefined;

  const { result, retry } = useOrderData(order, templateName, token =>
    api.getTemplate(templateName as string, token),
  );
  const clusters: CatalogCluster[] = useMemo(
    () =>
      result.state === 'ready' ? (result.data.managementClusters ?? []) : [],
    [result],
  );

  // The template the value was picked (or loaded with the form) for. A
  // value is only valid for that template: when the template changes, it
  // is dropped at once, also when the read for the new template fails, so
  // the form cannot go on with a cluster of another template. While the
  // same template is loading or its read failed, the value stays.
  const valueTemplate = useRef(templateName);
  useEffect(() => {
    if (!formData) {
      valueTemplate.current = templateName;
      return;
    }
    const clear = () => {
      valueTemplate.current = templateName;
      onChange(undefined as unknown as string);
    };
    if (!templateName || valueTemplate.current !== templateName) {
      clear();
    } else if (result.state === 'ready') {
      // The template's list, as useOrderData returns results of the
      // current template only.
      const c = clusters.find(x => x.name === formData);
      if (!c || clusterUnavailable(c)) clear();
    }
  }, [templateName, result.state, clusters, formData, onChange]);

  const label = schema.title || 'Management cluster';
  const id = idSchema?.$id;
  const frame = (body: JSX.Element, error = false) => (
    <FormControl fullWidth margin="normal" error={error}>
      <Typography variant="body2" color="textSecondary" gutterBottom>
        {label}
      </Typography>
      {body}
    </FormControl>
  );

  if (order.status === 'signedIn' && !templateName) {
    return frame(<Typography>Select a template first.</Typography>);
  }
  if (order.status !== 'signedIn' || result.state !== 'ready') {
    return frame(
      <OrderFieldStatus
        order={order}
        result={result}
        retry={retry}
        loadingText="Loading management clusters..."
      />,
    );
  }
  if (clusters.length === 0) {
    return frame(
      <Typography>
        No management cluster takes orders of this template.
      </Typography>,
      true,
    );
  }

  const selected = clusters.find(
    c => c.name === formData && !clusterUnavailable(c),
  );
  const hasError = (rawErrors?.length ?? 0) > 0;
  return (
    <FormControl fullWidth margin="normal" required={required} error={hasError}>
      <InputLabel id={`${id}-label`}>{label}</InputLabel>
      <Select
        labelId={`${id}-label`}
        id={id}
        value={selected ? selected.name : ''}
        renderValue={v => {
          const c = clusters.find(x => x.name === v);
          return c ? clusterLabel(c) : '';
        }}
        onChange={(e: ChangeEvent<{ value: unknown }>) => {
          valueTemplate.current = templateName;
          onChange(e.target.value as string);
        }}
      >
        {clusters.map(c => {
          const why = clusterUnavailable(c);
          return (
            <MenuItem key={c.name} value={c.name} disabled={!!why}>
              <ListItemText primary={clusterLabel(c)} secondary={why} />
            </MenuItem>
          );
        })}
      </Select>
      {schema.description && (
        <FormHelperText>{schema.description}</FormHelperText>
      )}
    </FormControl>
  );
};
