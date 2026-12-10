/**
 * The review step of an order (#316): every parameter that takes effect,
 * with its effective value.
 *
 * The parameter field sends only what was filled in (an empty value means
 * "the service applies the default"), so the scaffolder's review page, which
 * renders the form data, shows nothing for a parameter left at its default.
 * {@link orderReviewState} rewrites what the review page shows, never what
 * is sent: the form data of a `MachineryOrderParameters` field becomes one
 * row per parameter, defaults marked as such. The task is created from the
 * stepper's own state, not from what the review page shows.
 *
 * The schema comes from the parameter field, which records it here when it
 * loads a template ({@link rememberForReview}); the review step comes after
 * that field, so it is known. Without it (no template read) the review shows
 * the form data as before.
 *
 * @packageDocumentation
 */
import { ReviewStepProps } from '@backstage/plugin-scaffolder-react';
import {
  asText,
  DEFAULT_TEMPLATE_FIELD,
  evaluateOrder,
  isCollapsed,
  MANAGEMENT_CLUSTER_PARAMETER,
  OrderContext,
  orderContext,
  ownerText,
  ParametersOptions,
  SERVICE_PARAMETERS,
} from './MachineryOrderParameters';
import {
  CatalogTemplate,
  FieldState,
  isEmpty,
  TemplateParameter,
  Values,
} from './effectiveSchema';

/** A JSON object, as the scaffolder's form data. */
type JsonObject = ReviewStepProps['formData'];

/** The `ui:field` of the parameter field. */
export const PARAMETERS_FIELD = 'MachineryOrderParameters';

export const REVIEW_MESSAGES = {
  default: (v: string) => `${v} (default)`,
  fixed: (v: string) => `${v} (set by your role)`,
  onlyOption: (v: string) => `${v} (only option)`,
  fromLogin: 'Set from your sign-in',
  fromService: 'Set when the order is placed',
  notSet: 'Not set',
} as const;

/** Where a reviewed value comes from. */
export type ReviewSource =
  | 'given'
  | 'default'
  | 'fixed'
  | 'only'
  | 'login'
  | 'service'
  | 'cluster'
  | 'unset';

/** One parameter as the review page shows it. */
export interface ReviewRow {
  name: string;
  label: string;
  text: string;
  source: ReviewSource;
}

const hasDefault = (p: TemplateParameter) =>
  p.default !== undefined && p.default !== null;

/**
 * One reviewed parameter, given its field state (allowed values after
 * enumWhen, effective value) and its sent value (sent[p.name]).
 */
function reviewValue(
  f: FieldState,
  sent: Values,
  ctx: OrderContext,
): Pick<ReviewRow, 'text' | 'source'> {
  const p = f.parameter;
  if (p.fixed && hasDefault(p)) {
    const v = p.identity === 'owner' ? ownerText(p.default) : asText(p.default);
    return { text: REVIEW_MESSAGES.fixed(v), source: 'fixed' };
  }
  if (p.identity === 'user') {
    return { text: REVIEW_MESSAGES.fromLogin, source: 'login' };
  }
  if (p.name === MANAGEMENT_CLUSTER_PARAMETER && ctx.managementCluster) {
    return { text: ctx.managementCluster, source: 'cluster' };
  }
  if (SERVICE_PARAMETERS.includes(p.name)) {
    if (p.name === MANAGEMENT_CLUSTER_PARAMETER && hasDefault(p)) {
      return {
        text: REVIEW_MESSAGES.default(asText(p.default)),
        source: 'default',
      };
    }
    return { text: REVIEW_MESSAGES.fromService, source: 'service' };
  }
  // An enum that allows only the value it has: the form shows it in the
  // "Fixed for this order" line (#337), the review marks it the same way
  // (#350). Not "(default)": there was nothing else to choose.
  if (f.display === 'input' && isCollapsed(f, f.value)) {
    return {
      text: REVIEW_MESSAGES.onlyOption(asText(f.value)),
      source: 'only',
    };
  }
  const v = sent[p.name];
  if (p.identity === 'owner') {
    // Who sees the order: you, plus the group it is ordered for (#337).
    return { text: ownerText(v), source: isEmpty(v) ? 'default' : 'given' };
  }
  if (!isEmpty(v)) return { text: asText(v), source: 'given' };
  if (hasDefault(p)) {
    return {
      text: REVIEW_MESSAGES.default(asText(p.default)),
      source: 'default',
    };
  }
  if (p.valueFrom)
    return { text: REVIEW_MESSAGES.fromService, source: 'service' };
  return { text: REVIEW_MESSAGES.notSet, source: 'unset' };
}

/**
 * The parameters that take effect for the sent values, in template order,
 * with their effective values: what was given, else the default (marked),
 * else what sets it (role, sign-in, the service). A value that was the
 * only one allowed (after enumWhen) is marked as such, not as a default.
 * A parameter whose showWhen does not match, or that the template hides,
 * is left out.
 */
export function reviewRows(
  params: TemplateParameter[],
  sent: Values | undefined,
  ctx: OrderContext = {},
): ReviewRow[] {
  const values = sent && typeof sent === 'object' ? sent : {};
  return evaluateOrder(params, values, ctx)
    .fields.filter(f => f.display !== 'none')
    .map(f => ({
      name: f.parameter.name,
      label: f.parameter.title || f.parameter.name,
      ...reviewValue(f, values, ctx),
    }));
}

/** What the review needs of a template: its parameters and placement. */
type ReviewSchema = Pick<CatalogTemplate, 'placement'> & {
  params: TemplateParameter[];
};

/** The last schema the parameter field loaded, by template name. */
const schemas = new Map<string, ReviewSchema>();

/** Called by the parameter field when it has loaded a template. */
export function rememberForReview(
  templateName: string,
  template: Pick<CatalogTemplate, 'spec' | 'placement'>,
) {
  schemas.set(templateName, {
    params: template.spec?.parameters ?? [],
    placement: template.placement,
  });
}

/** For tests: forget every recorded schema. */
export function forgetReviewSchemas() {
  schemas.clear();
}

/** A step of the review, as the scaffolder passes it. */
export interface ReviewStepSchema {
  mergedSchema: JsonObject;
  schema?: JsonObject;
  uiSchema?: JsonObject;
  [key: string]: unknown;
}

const isObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The titles of the steps' top-level properties (what the review lists). */
function topLevelTitles(steps: ReviewStepSchema[]): Set<string> {
  const titles = new Set<string>();
  for (const step of steps) {
    const props = step.mergedSchema?.properties;
    if (!isObject(props)) continue;
    for (const [key, def] of Object.entries(props)) {
      const t =
        isObject(def) && typeof def.title === 'string' ? def.title : key;
      titles.add(t);
    }
  }
  return titles;
}

/**
 * What the review page shows: formData and steps with every
 * `MachineryOrderParameters` field replaced by one row per parameter that
 * takes effect (see {@link reviewRows}). A row is titled with the
 * parameter's title; one that would clash with another row is prefixed
 * with the field's title. Neither input is modified, and a field whose
 * template schema is not known stays as it is.
 */
export function orderReviewState<S extends ReviewStepSchema>(
  formData: JsonObject,
  steps: S[],
): { formData: JsonObject; steps: S[] } {
  let outData = formData;
  const taken = topLevelTitles(steps);
  const outSteps = steps.map(step => {
    const props = step.mergedSchema?.properties;
    if (!isObject(props)) return step;
    let outProps: JsonObject | undefined;
    for (const [key, def] of Object.entries(props)) {
      if (!isObject(def) || def['ui:field'] !== PARAMETERS_FIELD) continue;
      if (!(key in formData)) continue;
      const options = (
        isObject(def['ui:options'])
          ? def['ui:options']
          : ((step.uiSchema?.[key] as JsonObject | undefined)?.['ui:options'] ??
            {})
      ) as ParametersOptions;
      const picked = formData[options.templateField || DEFAULT_TEMPLATE_FIELD];
      const known =
        typeof picked === 'string' ? schemas.get(picked) : undefined;
      if (!known) continue;
      const rows = reviewRows(
        known.params,
        formData[key] as Values,
        orderContext(formData, options, known),
      );
      const fieldTitle = typeof def.title === 'string' ? def.title : key;
      const used = new Set<string>();
      const properties: JsonObject = {};
      const value: JsonObject = {};
      for (const r of rows) {
        let title = r.label;
        if (taken.has(title) || used.has(title)) {
          title = `${fieldTitle}: ${r.label}`;
        }
        if (used.has(title)) title = `${title} (${r.name})`;
        used.add(title);
        properties[r.name] = { type: 'string', title };
        value[r.name] = r.text;
      }
      outProps = { ...(outProps ?? props), [key]: { ...def, properties } };
      outData = { ...outData, [key]: value };
    }
    if (!outProps) return step;
    return {
      ...step,
      mergedSchema: { ...step.mergedSchema, properties: outProps },
    };
  });
  return { formData: outData, steps: outSteps };
}
