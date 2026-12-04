/**
 * MachineryOrderTemplatePicker (#291): picks a template of the order
 * service's catalog. The service lists only what the signed-in user may
 * order. The value is the template name.
 *
 * ui:options:
 *   tags: offer only templates with one of these tags (list or
 *         comma-separated). Default: all.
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
import { ChangeEvent, useEffect, useMemo } from 'react';
import { useApi } from '@backstage/core-plugin-api';
import { machineryOrderApiRef } from './api';
import { CatalogTemplate } from './effectiveSchema';
import { OrderFieldStatus } from './OrderFieldStatus';
import { useOrderData } from './useOrderData';
import { useOrderToken } from './useOrderToken';

export interface TemplatePickerOptions {
  tags?: string[] | string;
}

const asList = (v?: string[] | string): string[] =>
  (Array.isArray(v) ? v : (v ?? '').split(','))
    .map(s => s.trim())
    .filter(Boolean);

/** The templates to offer: those with one of `tags`, all without tags. */
export function offeredTemplates(
  items: CatalogTemplate[],
  tags?: string[] | string,
): CatalogTemplate[] {
  const wanted = asList(tags);
  if (wanted.length === 0) return items;
  return items.filter(t => t.metadata.tags?.some(tag => wanted.includes(tag)));
}

const titleOf = (t: CatalogTemplate) => t.metadata.title || t.metadata.name;

export const machineryOrderTemplateValidation: CustomFieldValidator<string> = (
  value,
  validation,
) => {
  if (typeof value !== 'string' || !value.trim()) {
    validation.addError('Select a template.');
  }
};

export const MachineryOrderTemplatePicker = ({
  onChange,
  formData,
  idSchema,
  schema,
  uiSchema,
  required,
  rawErrors,
}: FieldExtensionComponentProps<string, TemplatePickerOptions>) => {
  const api = useApi(machineryOrderApiRef);
  const order = useOrderToken();
  const { result, retry } = useOrderData(order, 'templates', token =>
    api.listTemplates(token),
  );
  const options = (uiSchema?.['ui:options'] ?? {}) as TemplatePickerOptions;
  const tagsKey = asList(options.tags).join(',');

  const templates = useMemo(
    () =>
      result.state === 'ready'
        ? offeredTemplates(result.data.items ?? [], tagsKey)
        : [],
    [result, tagsKey],
  );

  // A value the catalog no longer offers (e.g. from a link) is dropped.
  useEffect(() => {
    if (
      result.state === 'ready' &&
      formData &&
      !templates.some(t => t.metadata.name === formData)
    ) {
      onChange(undefined as unknown as string);
    }
  }, [result.state, templates, formData, onChange]);

  const label = schema.title || 'Template';
  const id = idSchema?.$id;
  const status = (
    <OrderFieldStatus
      order={order}
      result={result}
      retry={retry}
      loadingText="Loading templates..."
    />
  );
  if (order.status !== 'signedIn' || result.state !== 'ready') {
    return (
      <FormControl fullWidth margin="normal">
        <Typography variant="body2" color="textSecondary" gutterBottom>
          {label}
        </Typography>
        {status}
      </FormControl>
    );
  }

  if (templates.length === 0) {
    return (
      <FormControl fullWidth margin="normal" error>
        <Typography variant="body2" color="textSecondary" gutterBottom>
          {label}
        </Typography>
        <Typography>There is no template you can order.</Typography>
      </FormControl>
    );
  }

  const selected = templates.find(t => t.metadata.name === formData);
  const hasError = (rawErrors?.length ?? 0) > 0;
  return (
    <FormControl fullWidth margin="normal" required={required} error={hasError}>
      <InputLabel id={`${id}-label`}>{label}</InputLabel>
      <Select
        labelId={`${id}-label`}
        id={id}
        value={selected ? selected.metadata.name : ''}
        renderValue={v => {
          const t = templates.find(x => x.metadata.name === v);
          return t ? titleOf(t) : '';
        }}
        onChange={(e: ChangeEvent<{ value: unknown }>) =>
          onChange(e.target.value as string)
        }
      >
        {templates.map(t => (
          <MenuItem key={t.metadata.name} value={t.metadata.name}>
            <ListItemText
              primary={titleOf(t)}
              secondary={t.metadata.description}
            />
          </MenuItem>
        ))}
      </Select>
      {selected?.metadata.description ? (
        <FormHelperText>{selected.metadata.description}</FormHelperText>
      ) : (
        schema.description && (
          <FormHelperText>{schema.description}</FormHelperText>
        )
      )}
    </FormControl>
  );
};
