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
 * Only platform users (the permission policy's platform groups,
 * usePlatformUser) pick the cluster. Everyone else sees where the order
 * service would place the order (the template's `placement`), read-only;
 * the value is then {@link MANAGEMENT_CLUSTER_PLACED_BY_SERVICE}, for which
 * the action `machinery-order:create` sends no cluster. Without a candidate
 * the field shows the service's reason and its value is '' (not unset:
 * `required` passes), so the validator refuses the step with that reason;
 * an empty value is never accepted. An order service without `placement` (older versions): the
 * picker for everyone, as before.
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
import {
  configApiRef,
  identityApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import { MANAGEMENT_CLUSTER_PLACED_BY_SERVICE } from '@stuttgart-things/backstage-plugin-sthings-common';
import { machineryOrderApiRef } from './api';
import { CatalogCluster, CatalogTemplate } from './effectiveSchema';
import { OrderFieldStatus } from './OrderFieldStatus';
import { useOrderData } from './useOrderData';
import { oidcAuthApiRef } from '../../apis';
import {
  getOrderToken,
  projectIdOf,
  useOrderToken,
  ZITADEL_PROJECT_ID_CONFIG,
} from './useOrderToken';
import { readPlatformUser, usePlatformUser } from './usePlatformUser';

export { MANAGEMENT_CLUSTER_PLACED_BY_SERVICE };

export interface ClusterPickerOptions {
  templateField?: string;
}

export const DEFAULT_TEMPLATE_FIELD = 'template';

export const CLUSTER_MESSAGES = {
  required: 'No management cluster selected.',
  noCluster: 'No management cluster takes orders of this template.',
  noCandidate: (reason?: string) =>
    reason
      ? `No management cluster takes this order: ${reason}`
      : 'No management cluster takes this order.',
  placedBy: (reason?: string) =>
    reason
      ? `Chosen by the order service: ${reason}`
      : 'Chosen by the order service.',
};

/**
 * Refuses an empty value. For a user the order service places orders for,
 * the message is the service's reason why no cluster takes the order (read
 * again: the validator cannot see the field's state); for the picker, or
 * when that read fails, "No management cluster selected."
 */
export const machineryOrderClusterValidation: CustomFieldValidator<
  string,
  ClusterPickerOptions
> = async (value, validation, context) => {
  if (typeof value === 'string' && value.trim()) return;
  validation.addError(
    (await noClusterMessage(context)) ?? CLUSTER_MESSAGES.required,
  );
};

/** The placement reason for a user without picker, else undefined. */
async function noClusterMessage(
  context: Parameters<CustomFieldValidator<string, ClusterPickerOptions>>[2],
): Promise<string | undefined> {
  try {
    const apis = context?.apiHolder;
    if (!apis) return undefined;
    const options = (context.uiSchema?.['ui:options'] ??
      {}) as ClusterPickerOptions;
    const picked =
      context.formData?.[options.templateField || DEFAULT_TEMPLATE_FIELD];
    if (typeof picked !== 'string' || !picked.trim()) return undefined;
    const api = apis.get(machineryOrderApiRef);
    const authApi = apis.get(oidcAuthApiRef);
    const configApi = apis.get(configApiRef);
    const projectId = projectIdOf(
      configApi?.getOptional(ZITADEL_PROJECT_ID_CONFIG),
    );
    if (!api || !authApi || !projectId) return undefined;
    if (await readPlatformUser(apis.get(identityApiRef), configApi)) {
      return undefined;
    }
    const token = await getOrderToken(authApi, projectId);
    if (!token) return undefined;
    const template = await api.getTemplate(picked, token);
    if (!template.placement || template.placement.managementCluster) {
      return undefined;
    }
    return CLUSTER_MESSAGES.noCandidate(template.placement.reason);
  } catch {
    return undefined;
  }
}

/**
 * How the field works for a template: `pick` (the picker), `placed` (the
 * service places the order) or undefined while the identity is read.
 * Without `placement` (an older order service) everyone picks.
 */
export function clusterMode(
  template: Pick<CatalogTemplate, 'placement'>,
  platformUser: boolean | undefined,
): 'pick' | 'placed' | undefined {
  if (!template.placement) return 'pick';
  if (platformUser === undefined) return undefined;
  return platformUser ? 'pick' : 'placed';
}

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

  const platformUser = usePlatformUser();

  const { result, retry } = useOrderData(order, templateName, token =>
    api.getTemplate(templateName as string, token),
  );
  const clusters: CatalogCluster[] = useMemo(
    () =>
      result.state === 'ready' ? (result.data.managementClusters ?? []) : [],
    [result],
  );
  const mode =
    result.state === 'ready'
      ? clusterMode(result.data, platformUser)
      : undefined;
  const placement =
    result.state === 'ready' ? result.data.placement : undefined;
  const placedOn = placement?.managementCluster || undefined;

  // The template the value was picked (or loaded with the form) for. A
  // value is only valid for that template: when the template changes, it
  // is dropped at once, also when the read for the new template fails, so
  // the form cannot go on with a cluster of another template. While the
  // same template is loading or its read failed, the value stays.
  // When the service places the order, the value is the placement marker
  // while the template has a placement cluster, else ''.
  const valueTemplate = useRef(templateName);
  useEffect(() => {
    const set = (v: string | undefined) => {
      valueTemplate.current = templateName;
      if (v !== formData) onChange(v as unknown as string);
    };
    if (!formData) {
      valueTemplate.current = templateName;
    } else if (!templateName || valueTemplate.current !== templateName) {
      set(undefined);
      return;
    }
    // Results are of the current template only (useOrderData).
    if (!templateName || result.state !== 'ready' || !mode) return;
    if (mode === 'placed') {
      // No candidate: '' rather than unset, so a template's `required`
      // passes and the validator refuses the step with the service's
      // reason (an unset value would stop at `required` first).
      set(placedOn ? MANAGEMENT_CLUSTER_PLACED_BY_SERVICE : '');
    } else if (formData) {
      const c = clusters.find(x => x.name === formData);
      if (!c || clusterUnavailable(c)) set(undefined);
    }
  }, [
    templateName,
    result.state,
    mode,
    placedOn,
    clusters,
    formData,
    onChange,
  ]);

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
  if (order.status !== 'signedIn' || result.state !== 'ready' || !mode) {
    return frame(
      <OrderFieldStatus
        order={order}
        result={result.state === 'ready' ? { state: 'loading' } : result}
        retry={retry}
        loadingText="Loading management clusters..."
      />,
    );
  }
  if (mode === 'placed') {
    if (!placedOn) {
      return frame(
        <Typography color="error">
          {placement?.reason || CLUSTER_MESSAGES.noCluster}
        </Typography>,
        true,
      );
    }
    const c = clusters.find(x => x.name === placedOn);
    return frame(
      <>
        <Typography id={id}>{c ? clusterLabel(c) : placedOn}</Typography>
        <FormHelperText>
          {CLUSTER_MESSAGES.placedBy(placement?.reason)}
        </FormHelperText>
      </>,
    );
  }
  if (clusters.length === 0) {
    return frame(<Typography>{CLUSTER_MESSAGES.noCluster}</Typography>, true);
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
