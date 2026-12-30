/**
 * MachineryOrderParameters (#291): the parameters of the chosen template as
 * a form, built from the user's effective schema
 * (`GET /api/orders/templates/:name`). The service already applied the
 * user's role profile; what depends on the values in the form (showWhen,
 * enumWhen, pattern and profilePattern, required, minLength/maxLength,
 * fixed) is evaluated by effectiveSchema.ts. The value is the parameter
 * object for the action `machinery-order:create`: fixed values forced in,
 * values of parameters that do not apply, empty values and keys that are
 * not parameters dropped.
 *
 * Validation is client-side: errors show on the inputs, and the field's
 * validator ({@link machineryOrderParametersValidation}) reads the schema
 * again and refuses the step while a parameter is invalid. The service
 * checks again when the order is placed; a 400 there ends the task with
 * its per-parameter message (the form is gone by then); showing those on
 * the inputs needs a validate endpoint of the order service.
 *
 * The field also puts the user's order token into the scaffolder secret
 * `orderToken`, which the action sends, and asks the auth API again on
 * every change so a refreshed token replaces it. The token is never in the
 * form data.
 *
 * ui:options:
 *   templateField: the form field that holds the template name.
 *                  Default: "template".
 *   clusterField:  the form field that holds the picked management
 *                  cluster; its value is what the parameter
 *                  `management_cluster` has for showWhen/enumWhen. When
 *                  the order service places the order (the field holds
 *                  the placement marker), the template's placement
 *                  cluster is used instead.
 *                  Default: "managementCluster".
 *
 * @packageDocumentation
 */
import {
  CustomFieldValidator,
  FieldExtensionComponentProps,
  useTemplateSecrets,
} from '@backstage/plugin-scaffolder-react';
import {
  Box,
  Checkbox,
  Chip,
  FormControl,
  FormControlLabel,
  FormHelperText,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  Typography,
} from '@material-ui/core';
import {
  ChangeEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  configApiRef,
  identityApiRef,
  useApi,
  useApiHolder,
} from '@backstage/core-plugin-api';
import { oidcAuthApiRef } from '../../apis';
import { machineryOrderApiRef } from './api';
import { MANAGEMENT_CLUSTER_PLACED_BY_SERVICE } from '@stuttgart-things/backstage-plugin-sthings-common';
import {
  CatalogTemplate,
  evaluateSchema,
  FieldState,
  isEmpty,
  SchemaEvaluation,
  TemplateParameter,
  Values,
} from './effectiveSchema';
import {
  isMachineryOrderError,
  MESSAGES,
  toMachineryOrderError,
} from './errors';
import { OrderFieldStatus } from './OrderFieldStatus';
import { rememberForReview } from './review';
import { useOrderData } from './useOrderData';
import {
  getOrderToken,
  projectIdOf,
  useOrderToken,
  ZITADEL_PROJECT_ID_CONFIG,
} from './useOrderToken';

export interface ParametersOptions {
  templateField?: string;
  clusterField?: string;
}

export const DEFAULT_TEMPLATE_FIELD = 'template';
export const DEFAULT_CLUSTER_FIELD = 'managementCluster';

/**
 * Parameters the order service sets from the order and its management
 * cluster; it refuses an order that sets one ("leave it out").
 */
export const SERVICE_PARAMETERS = [
  'order_id',
  'management_cluster',
  'source_path',
  'environment_config',
];

/** The parameter the service fills with the order's management cluster. */
export const MANAGEMENT_CLUSTER_PARAMETER = 'management_cluster';

/** What the form knows of the order besides the parameters. */
export interface OrderContext {
  /** The picked management cluster, if any. */
  managementCluster?: string;
}

/** A form value that names something: a non-blank string. */
function nameIn(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

/**
 * The order context from the form data of all steps. When the order service
 * places the order (the cluster field holds
 * {@link MANAGEMENT_CLUSTER_PLACED_BY_SERVICE}), the cluster is the
 * template's placement for the caller, as far as it is known.
 */
export function orderContext(
  formData: Record<string, unknown> | undefined,
  options: ParametersOptions,
  template?: Pick<CatalogTemplate, 'placement'>,
): OrderContext {
  const picked = nameIn(
    formData?.[options.clusterField || DEFAULT_CLUSTER_FIELD],
  );
  if (picked === MANAGEMENT_CLUSTER_PLACED_BY_SERVICE) {
    return {
      managementCluster: nameIn(template?.placement?.managementCluster),
    };
  }
  return { managementCluster: picked };
}

/** The scaffolder secret the action reads the token from (action.ts). */
export const ORDER_TOKEN_SECRET = 'orderToken';

/** The menu value of "Random" for an enum with allowRandom. */
const RANDOM = '__random__';

export const PARAMETER_MESSAGES = {
  selectTemplate: 'Select a template first.',
  notLoaded: 'The parameters are not loaded yet.',
  none: 'This template has no parameters to fill in.',
  fixed: 'Set by your role.',
  fromLogin: 'Set from your sign-in.',
  fromService: 'Set when the order is placed.',
  fromCluster: 'The picked management cluster.',
  clusterMissing: (field: string) =>
    `Some choices depend on the management cluster, which is not picked yet (form field "${field}"). Pick it first, on this or an earlier step; otherwise the order may be refused.`,
  yourself: 'Yourself',
  notSet: 'Not set',
  random: 'Random',
  valueFrom: 'Leave empty to have it set when the order is placed.',
  number: 'must be a number',
  summary: 'Fixed for this order:',
  visibleTo: (who: string) => `Visible to: ${who}`,
  you: 'you',
  teamCanCancel: (team: string) => `${team} can also cancel and tear it down.`,
} as const;

const label = (p: TemplateParameter) => p.title || p.name;

const hasDefault = (p: TemplateParameter) =>
  p.default !== undefined && p.default !== null;

/** Upper-cases the first letter, for a message shown on its own. */
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The form values as the service judges them: a parameter bound to the
 * login (`identity: user`) or set by the service (SERVICE_PARAMETERS)
 * gets no value from the form. `management_cluster` gets the picked
 * cluster, as the service will set it, so showWhen and enumWhen on it
 * apply; without a picked cluster it keeps its default.
 */
export function orderInput(
  params: TemplateParameter[],
  values: Values,
  context: OrderContext = {},
): Values {
  const out: Values = { ...values };
  for (const p of params) {
    if (p.identity === 'user' || SERVICE_PARAMETERS.includes(p.name)) {
      delete out[p.name];
    }
    if (p.name === MANAGEMENT_CLUSTER_PARAMETER && context.managementCluster) {
      out[p.name] = context.managementCluster;
    }
  }
  return out;
}

/** A number parameter's value as a number where it reads as one. */
function toNumber(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(toNumber);
  if (typeof v !== 'string' || v.trim() === '') return v;
  const n = Number(v);
  return Number.isFinite(n) ? n : v;
}

/**
 * {@link evaluateSchema} with the service's identity rules: a parameter
 * bound to the orderer (`identity: user` or `owner`) is never missing, as
 * the service fills it from the login. A number parameter takes numbers.
 *
 * `values` (what is sent) holds only parameters of the template, never an
 * empty value (blank, empty list: the service applies the default), never
 * a parameter the service sets (SERVICE_PARAMETERS), and numbers for
 * number parameters. Fixed values stay forced in.
 */
export function evaluateOrder(
  params: TemplateParameter[],
  values: Values,
  context: OrderContext = {},
): SchemaEvaluation {
  const ev = evaluateSchema(params, orderInput(params, values, context));
  const errors = { ...ev.errors };
  for (const f of ev.fields) {
    const p = f.parameter;
    // Filled from the login or by the service: never missing.
    if (
      (p.identity || SERVICE_PARAMETERS.includes(p.name)) &&
      errors[p.name] === 'is required'
    ) {
      delete errors[p.name];
    }
    const v = ev.values[p.name];
    if (
      f.active &&
      p.type === 'number' &&
      !errors[p.name] &&
      typeof v === 'string' &&
      v.trim() !== '' &&
      !Number.isFinite(Number(v))
    ) {
      errors[p.name] = PARAMETER_MESSAGES.number;
    }
  }
  const byName = new Map(params.map(p => [p.name, p]));
  const send: Values = {};
  for (const [name, v] of Object.entries(ev.values)) {
    const p = byName.get(name);
    if (!p || SERVICE_PARAMETERS.includes(name)) continue;
    if (isEmpty(v) && !p.fixed) continue;
    send[name] = p.type === 'number' ? toNumber(v) : v;
  }
  return {
    fields: ev.fields.map(f => ({ ...f, error: errors[f.parameter.name] })),
    values: send,
    errors,
    valid: Object.keys(errors).length === 0,
  };
}

/**
 * values with every value an enum no longer allows replaced, as
 * claim-machinery-api's form and the claims CLI do: a single value by the
 * first allowed one, a list by its allowed items. The value looked at is
 * the one given, else the default. Only editable parameters change (not
 * fixed, hidden or inactive ones, nor those set from the login or by the
 * service). Conditions see the order context (the picked cluster as
 * `management_cluster`). Repeats until stable, as a replaced value can
 * narrow others. values is not modified.
 */
export function narrowToAllowed(
  params: TemplateParameter[],
  values: Values,
  context: OrderContext = {},
): Values {
  return narrowValues(params, values, context).values;
}

/** {@link narrowToAllowed}, with the names of the parameters it changed. */
export function narrowValues(
  params: TemplateParameter[],
  values: Values,
  context: OrderContext = {},
): { values: Values; changed: string[] } {
  let out = values;
  const changed = new Set<string>();
  for (let i = 0; i <= params.length; i++) {
    let next: Values | undefined;
    const input = orderInput(params, out, context);
    for (const f of evaluateSchema(params, input).fields) {
      const allowed = f.allowed;
      if (f.display !== 'input' || !allowed || allowed.length === 0) continue;
      // A value the form does not send (set from the login or by the
      // service) is left alone.
      if (!isEditable(f.parameter)) continue;
      const v = f.value;
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v)) {
        const kept = v.filter(x => allowed.includes(String(x)));
        if (kept.length !== v.length) {
          next = next ?? { ...out };
          next[f.parameter.name] = kept;
          changed.add(f.parameter.name);
        }
      } else if (!allowed.includes(String(v))) {
        next = next ?? { ...out };
        next[f.parameter.name] = allowed[0];
        changed.add(f.parameter.name);
      }
    }
    if (!next) break;
    out = next;
  }
  return { values: out, changed: [...changed] };
}

/** Whether p's conditions look at the management cluster. */
function dependsOnCluster(p: TemplateParameter): boolean {
  return (
    Object.prototype.hasOwnProperty.call(
      p.showWhen ?? {},
      MANAGEMENT_CLUSTER_PARAMETER,
    ) ||
    Object.prototype.hasOwnProperty.call(
      p.enumWhen ?? {},
      MANAGEMENT_CLUSTER_PARAMETER,
    )
  );
}

/** Whether the form sends a value for p (not set from login or service). */
function isEditable(p: TemplateParameter): boolean {
  return p.identity !== 'user' && !SERVICE_PARAMETERS.includes(p.name);
}

/** The value as an input shows it. */
export function asText(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return v.map(String).join(', ');
  return String(v);
}

/** `group:default/team-a` -> `team-a`; other refs unchanged. */
export function shortRef(ref: string): string {
  return ref.replace(/^[a-z]+:default\//i, '');
}

/**
 * Who sees an order with this owner value: "you" (the orderer), plus the
 * group it is ordered for. A user ref other than the orderer is named.
 */
export function ownerText(value: unknown): string {
  const v = asText(value).trim();
  if (!v) return PARAMETER_MESSAGES.you;
  if (/^group:/i.test(v)) return `${PARAMETER_MESSAGES.you} + ${shortRef(v)}`;
  return shortRef(v);
}

/**
 * The literal text a pattern requires at the start, e.g. `team-` of
 * `^team-[a-z0-9-]+$`; '' when it requires none or it cannot be told
 * (no `^`, an alternative `|`, a class or group first). A character with
 * `?`, `*` or `{n}` after it ends the prefix before it; one with `+` after
 * it is the last one.
 */
export function requiredPrefix(pattern: string | undefined): string {
  if (!pattern || !pattern.startsWith('^') || pattern.includes('|')) {
    return '';
  }
  let out = '';
  let i = 1;
  while (i < pattern.length) {
    const c = pattern[i];
    let lit: string;
    let len = 1;
    if (c === '\\') {
      const n = pattern[i + 1];
      if (!n || /[A-Za-z0-9]/.test(n)) break; // \d, \w, \z ...: not literal
      lit = n;
      len = 2;
    } else if (/[A-Za-z0-9_\-:/@=,]/.test(c)) {
      lit = c;
    } else {
      break;
    }
    const q = pattern[i + len];
    if (q === '?' || q === '*' || q === '{') break;
    out += lit;
    if (q === '+') break;
    i += len;
  }
  return out;
}

/**
 * values with the required name prefix of the caller's role profile filled
 * in (#337): a required text parameter without default whose
 * `profilePattern` requires a literal start (see {@link requiredPrefix})
 * gets that start while it is empty, so the user completes it instead of
 * being refused. values is not modified.
 */
export function withRequiredPrefixes(
  params: TemplateParameter[],
  values: Values,
  context: OrderContext = {},
): Values {
  let out = values;
  for (const f of evaluateOrder(params, values, context).fields) {
    const p = f.parameter;
    if (f.display !== 'input' || !isEditable(p) || p.identity) continue;
    if (f.allowed || (p.type && p.type !== 'string')) continue;
    if (!p.required || hasDefault(p) || p.valueFrom) continue;
    if (!isEmpty(values[p.name])) continue;
    const prefix = requiredPrefix(p.profilePattern);
    if (!prefix) continue;
    if (out === values) out = { ...values };
    out[p.name] = prefix;
  }
  return out;
}

/** Whether two entity refs name the same entity (refs ignore case). */
const sameRef = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The owners the picker offers besides "Yourself" (#343): `allowedOwners`
 * without the orderer's own user ref, which claim-machinery-api lists for
 * everyone and "Yourself" already stands for. Unfiltered while the own
 * ref is not known.
 */
export function otherOwners(p: TemplateParameter, ownRef?: string): string[] {
  const all = p.allowedOwners ?? [];
  return ownRef ? all.filter(o => !sameRef(o, ownRef)) : all;
}

/**
 * Whether the picker offers "Yourself" (an empty value: the service sets
 * the orderer): unless the own ref is known and `allowedOwners` leaves it
 * out (a role profile that allows only groups).
 */
export function offersYourself(p: TemplateParameter, ownRef?: string): boolean {
  const all = p.allowedOwners ?? [];
  return !ownRef || all.length === 0 || all.some(o => sameRef(o, ownRef));
}

/**
 * How the form shows an owner parameter (identity: owner) without a
 * choice: fixed by the role (see evaluateSchema), or no
 * owner besides the orderer and no anyOwner (claim-machinery-api lists the
 * caller's own user ref for everyone; the value stays empty and the
 * service sets it). While the own ref (ownRef) is not known, one entry is
 * taken for the orderer. Undefined when the user picks the owner.
 */
export function ownerLine(
  f: Pick<FieldState, 'parameter' | 'display'>,
  ownRef?: string,
): { text: string; note?: string } | undefined {
  const p = f.parameter;
  if (p.identity !== 'owner' || f.display === 'none') return undefined;
  let value: unknown;
  if (f.display === 'readonly') value = p.default;
  else if (p.anyOwner) return undefined;
  else if (
    ownRef
      ? otherOwners(p, ownRef).length > 0
      : (p.allowedOwners?.length ?? 0) > 1
  ) {
    return undefined;
  }
  const v = asText(value).trim();
  return {
    text: PARAMETER_MESSAGES.visibleTo(ownerText(v)),
    note: /^group:/i.test(v)
      ? PARAMETER_MESSAGES.teamCanCancel(shortRef(v))
      : undefined,
  };
}

/**
 * Whether the form shows f in the summary line instead of an input: fixed
 * by the role, or an enum that allows only the value it has (#337).
 */
export function isCollapsed(f: FieldState, value: unknown): boolean {
  if (f.display === 'readonly') return true;
  const p = f.parameter;
  if (f.display !== 'input' || !isEditable(p) || p.identity) return false;
  if (p.multiselect || p.type === 'array') return false;
  return f.allowed?.length === 1 && asText(value) === f.allowed[0];
}

/** A comma-separated list as typed into the input of an array parameter. */
const splitList = (text: string) =>
  text
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

/** A number as typed; what cannot be read as one stays text (an error). */
function parseNumber(text: string): unknown {
  if (text.trim() === '') return '';
  const n = Number(text);
  return Number.isFinite(n) ? n : text;
}

/**
 * What a field's value was made for, by the field's id: the template, and
 * the parameters narrowing filled in (not picked by the user). A field on
 * a later step is mounted again after going back; its value must not be
 * carried over to another template picked meanwhile, and a filled-in
 * value must give way to the default when the cluster changed.
 */
const valueOwners = new Map<string, { template: string; filled: string[] }>();

/**
 * Forgets what earlier values were made for. Call it before opening the
 * form with prefilled values in the same session: otherwise values for
 * another template than the last one count as left over and are dropped.
 */
export function forgetValueOwners() {
  valueOwners.clear();
}

/**
 * Refuses the step while a parameter is invalid. Reads the template's
 * effective schema again (the validator cannot see the field's state) and
 * judges the value as the field does; a read that fails refuses the step
 * with its message, as the order would fail too.
 */
export const machineryOrderParametersValidation: CustomFieldValidator<
  Values,
  ParametersOptions
> = async (value, validation, context) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    validation.addError(PARAMETER_MESSAGES.notLoaded);
    return;
  }
  const options = (context.uiSchema?.['ui:options'] ?? {}) as ParametersOptions;
  const field = options.templateField || DEFAULT_TEMPLATE_FIELD;
  // The scaffolder passes the values of all steps, so the template field
  // is here also when it is on an earlier step.
  const picked = context.formData?.[field];
  const templateName =
    typeof picked === 'string' && picked.trim() ? picked : undefined;
  if (!templateName) {
    validation.addError(PARAMETER_MESSAGES.selectTemplate);
    return;
  }
  const api = context.apiHolder.get(machineryOrderApiRef);
  const authApi = context.apiHolder.get(oidcAuthApiRef);
  const projectId = projectIdOf(
    context.apiHolder.get(configApiRef)?.getOptional(ZITADEL_PROJECT_ID_CONFIG),
  );
  if (!api || !authApi || !projectId) {
    validation.addError(MESSAGES.notConfigured);
    return;
  }
  try {
    const token = await getOrderToken(authApi, projectId);
    if (!token) throw toMachineryOrderError(401, undefined);
    const template = await api.getTemplate(templateName, token);
    const params = template.spec?.parameters ?? [];
    const { errors } = evaluateOrder(
      params,
      value,
      orderContext(context.formData, options, template),
    );
    for (const p of params) {
      if (errors[p.name]) validation.addError(`${label(p)}: ${errors[p.name]}`);
    }
  } catch (e) {
    validation.addError(
      isMachineryOrderError(e) ? e.message : MESSAGES.unexpectedAnswer,
    );
  }
};

export const MachineryOrderParameters = ({
  onChange,
  formData,
  formContext,
  idSchema,
  schema,
  uiSchema,
  rawErrors,
}: FieldExtensionComponentProps<Values, ParametersOptions>) => {
  const api = useApi(machineryOrderApiRef);
  const identityApi = useApiHolder().get(identityApiRef);
  const order = useOrderToken();
  // The orderer's own user ref, left out of the owner picker (#343).
  const [ownRef, setOwnRef] = useState<string>();
  useEffect(() => {
    if (!identityApi) return undefined;
    let live = true;
    identityApi
      .getBackstageIdentity()
      .then(i => {
        if (live) setOwnRef(i.userEntityRef);
      })
      .catch(() => {}); // unknown: the picker stays unfiltered
    return () => {
      live = false;
    };
  }, [identityApi]);
  const { setSecrets } = useTemplateSecrets();
  const options = (uiSchema?.['ui:options'] ?? {}) as ParametersOptions;
  const templateField = options.templateField || DEFAULT_TEMPLATE_FIELD;
  const picked = formContext?.formData?.[templateField];
  const templateName =
    typeof picked === 'string' && picked.trim() ? picked : undefined;
  const { result, retry } = useOrderData(order, templateName, token =>
    api.getTemplate(templateName as string, token),
  );
  const clusterName = orderContext(
    formContext?.formData,
    options,
    result.state === 'ready' ? result.data : undefined,
  ).managementCluster;
  const ctx: OrderContext = useMemo(
    () => ({ managementCluster: clusterName }),
    [clusterName],
  );
  const params: TemplateParameter[] =
    result.state === 'ready' ? (result.data.spec?.parameters ?? []) : [];

  // The schema the review step needs to show the effective values (#316).
  useEffect(() => {
    if (result.state === 'ready' && templateName) {
      rememberForReview(templateName, result.data);
    }
  }, [result, templateName]);

  // The values as entered, also those of parameters that do not apply at
  // the moment (formData has only what is sent); kept in a ref as well,
  // so the effects below see the latest without running again.
  const [raw, setRawState] = useState<Values>(() =>
    formData && typeof formData === 'object' ? formData : {},
  );
  const rawRef = useRef(raw);
  const setRaw = useCallback((v: Values) => {
    rawRef.current = v;
    setRawState(v);
  }, []);
  // Text as typed into list and number inputs, by parameter.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});

  const id = idSchema?.$id ?? 'parameters';
  // Parameters narrowing filled in, not picked by the user: they give way
  // to the default before narrowing again (another cluster).
  const owner = valueOwners.get(id);
  const [initialFilled] = useState(
    () =>
      new Set(
        formData !== undefined && owner && owner.template === templateName
          ? owner.filled
          : [],
      ),
  );
  const filled = useRef(initialFilled);
  // Values narrowing replaced although the user picked them, by parameter.
  const [notes, setNotes] = useState<Record<string, string>>({});
  // Sets the value and records what it was made for.
  const emit = useCallback(
    (v: Values | undefined, template?: string) => {
      if (v === undefined || !template) valueOwners.delete(id);
      else valueOwners.set(id, { template, filled: [...filled.current] });
      onChange(v as Values);
    },
    [id, onChange],
  );
  /**
   * Narrows base; records what it filled in, and a note for each value
   * the user had picked that is replaced.
   */
  const narrow = useCallback(
    (all: TemplateParameter[], base: Values, chosen?: string) => {
      const { values, changed } = narrowValues(all, base, ctx);
      const replaced: Record<string, string> = {};
      for (const name of changed) {
        if (name === chosen) continue;
        const was = base[name];
        if (!filled.current.has(name) && !isEmpty(was)) {
          replaced[name] =
            `${asText(was)} is not allowed here any more; changed to ${asText(values[name])}.`;
        }
        filled.current.add(name);
      }
      if (Object.keys(replaced).length > 0) {
        setNotes(n => ({ ...n, ...replaced }));
      }
      return values;
    },
    [ctx],
  );

  // The token for the action, set only when it changed: setSecrets
  // re-renders the form.
  const authApi = useApi(oidcAuthApiRef);
  const projectId = projectIdOf(
    useApi(configApiRef).getOptional(ZITADEL_PROJECT_ID_CONFIG),
  );
  const secretToken = useRef<string>();
  const putToken = useCallback(
    (t: string) => {
      if (secretToken.current === t) return;
      secretToken.current = t;
      setSecrets({ [ORDER_TOKEN_SECRET]: t });
    },
    [setSecrets],
  );
  const { status: tokenStatus, token: orderToken } = order;
  useEffect(() => {
    if (tokenStatus === 'signedIn' && orderToken) putToken(orderToken);
    else if (tokenStatus !== 'loading') putToken('');
  }, [tokenStatus, orderToken, putToken]);
  // The auth API refreshes its token silently; a form left open would
  // otherwise send an expired one. Asked again (no popup, cached by the
  // auth API) when the template loads and on every change.
  const freshToken = useCallback(() => {
    if (!projectId) return;
    getOrderToken(authApi, projectId).then(
      t => {
        if (t) putToken(t);
      },
      () => {},
    );
  }, [authApi, projectId, putToken]);

  // A step refused with "sign-in expired" by the validator (which reads on
  // its own): ask the session again, so the field offers sign-in.
  const expired = (rawErrors ?? []).includes(MESSAGES.signInExpired);
  const refreshRef = useRef(order.refresh);
  refreshRef.current = order.refresh;
  useEffect(() => {
    if (expired) refreshRef.current();
  }, [expired]);

  // Values belong to the template they were entered (or loaded with the
  // form) for: on another template they are dropped at once, also when
  // the read of the new one fails, and when the field comes back on a
  // later step after the template was changed.
  const valueTemplate = useRef(
    formData !== undefined && owner ? owner.template : templateName,
  );
  const loadedFor = useRef<string>();
  useEffect(() => {
    if (valueTemplate.current === templateName) return;
    valueTemplate.current = templateName;
    loadedFor.current = undefined;
    setRaw({});
    setDrafts({});
    setTouched({});
    setNotes({});
    filled.current = new Set();
    emit(undefined);
  }, [templateName, emit, setRaw]);

  // Once per template, and again when the picked cluster changes: narrow
  // the values to what the schema allows and put the parameters to send
  // into the form.
  const narrowedFor = useRef<string>();
  useEffect(() => {
    if (result.state !== 'ready' || !templateName) return;
    const first = loadedFor.current !== templateName;
    if (!first && narrowedFor.current === ctx.managementCluster) return;
    loadedFor.current = templateName;
    narrowedFor.current = ctx.managementCluster;
    const all = result.data.spec?.parameters ?? [];
    // Filled-in values give way to the defaults; narrowing fills in again
    // what the current cluster does not allow.
    const base: Values = { ...rawRef.current };
    for (const name of filled.current) delete base[name];
    filled.current = new Set();
    const next = withRequiredPrefixes(all, narrow(all, base), ctx);
    setRaw(next);
    emit(evaluateOrder(all, next, ctx).values, templateName);
    if (first) freshToken();
  }, [result, templateName, ctx, narrow, emit, setRaw, freshToken]);

  const title = schema.title || 'Parameters';
  const frame = (body: JSX.Element) => (
    <FormControl fullWidth margin="normal">
      <Typography variant="body2" color="textSecondary" gutterBottom>
        {title}
      </Typography>
      {body}
    </FormControl>
  );

  if (order.status === 'signedIn' && !templateName) {
    return frame(<Typography>{PARAMETER_MESSAGES.selectTemplate}</Typography>);
  }
  if (order.status !== 'signedIn' || result.state !== 'ready') {
    return frame(
      <OrderFieldStatus
        order={order}
        result={result}
        retry={retry}
        loadingText="Loading parameters..."
      />,
    );
  }

  const evaluation = evaluateOrder(params, raw, ctx);
  const submitted = (rawErrors?.length ?? 0) > 0;

  const set = (name: string, value: unknown) => {
    filled.current.delete(name);
    setNotes(n => {
      if (!(name in n)) return n;
      const { [name]: _, ...rest } = n;
      return rest;
    });
    const next = narrow(params, { ...rawRef.current, [name]: value }, name);
    setRaw(next);
    setTouched(t => (t[name] ? t : { ...t, [name]: true }));
    emit(evaluateOrder(params, next, ctx).values, templateName);
    freshToken();
  };
  const setDraft = (name: string, text: string, value: unknown) => {
    setDrafts(d => ({ ...d, [name]: text }));
    set(name, value);
  };

  const shown = evaluation.fields.filter(f => f.display !== 'none');
  if (shown.length === 0) {
    return frame(<Typography>{PARAMETER_MESSAGES.none}</Typography>);
  }

  const valueOf = (f: FieldState) =>
    Object.prototype.hasOwnProperty.call(raw, f.parameter.name)
      ? raw[f.parameter.name]
      : f.value;
  // Owners without a choice as one line, fixed values and enums with one
  // allowed value as one summary line, the rest as inputs (#337).
  const owners = shown.filter(f => ownerLine(f, ownRef));
  const collapsed = shown.filter(
    f => !owners.includes(f) && isCollapsed(f, valueOf(f)),
  );
  const inputs = shown.filter(
    f => !owners.includes(f) && !collapsed.includes(f),
  );

  const renderField = (f: FieldState) => {
    const p = f.parameter;
    const name = p.name;
    const fid = `${id}_${name}`;
    const given = Object.prototype.hasOwnProperty.call(raw, name);
    const value = given ? raw[name] : f.value;
    const error =
      f.error && (touched[name] || submitted) ? capitalize(f.error) : undefined;
    const required = !!p.required && !hasDefault(p) && !p.valueFrom;
    const help = error ?? notes[name] ?? p.description;

    if (!isEditable(p)) {
      // Not sent: the login or the service sets it. Only the picked cluster
      // is known here; the others are shown without their value.
      const isCluster = p.name === MANAGEMENT_CLUSTER_PARAMETER;
      let text = '';
      if (isCluster) text = ctx.managementCluster ?? asText(p.default);
      let note: string = PARAMETER_MESSAGES.fromService;
      if (p.identity === 'user') note = PARAMETER_MESSAGES.fromLogin;
      else if (isCluster && ctx.managementCluster) {
        note = PARAMETER_MESSAGES.fromCluster;
      }
      return (
        <TextField
          key={name}
          id={fid}
          label={label(p)}
          value={text}
          disabled
          fullWidth
          margin="normal"
          helperText={note}
        />
      );
    }
    if (p.type === 'boolean') {
      return (
        <FormControl key={name} fullWidth margin="normal" error={!!error}>
          <FormControlLabel
            control={
              <Checkbox
                id={fid}
                color="primary"
                checked={value === true || value === 'true'}
                onChange={e => set(name, e.target.checked)}
              />
            }
            label={label(p)}
          />
          {help && <FormHelperText>{help}</FormHelperText>}
        </FormControl>
      );
    }

    const selectOf = (
      choices: { value: string; text: string }[],
      multiple: boolean,
    ) => {
      const known = (v: string) => choices.some(c => c.value === v);
      // A value the choices lack (before it is narrowed) shows as unset.
      const current = multiple
        ? (Array.isArray(value) ? value : [value]).map(asText).filter(known)
        : ([asText(value)].filter(known)[0] ?? '');
      // A choice with the empty value ("Yourself", "Not set") is a real
      // choice: MUI renders an empty value as blank unless told otherwise.
      const showsEmpty = !multiple && choices.some(c => c.value === '');
      return (
        <FormControl
          key={name}
          fullWidth
          margin="normal"
          required={required}
          error={!!error}
        >
          <InputLabel id={`${fid}-label`} shrink={showsEmpty || undefined}>
            {label(p)}
          </InputLabel>
          <Select
            labelId={`${fid}-label`}
            id={fid}
            multiple={multiple}
            displayEmpty={showsEmpty}
            value={current}
            renderValue={
              multiple
                ? sel => (
                    <Box display="flex" flexWrap="wrap" style={{ gap: 4 }}>
                      {(sel as string[]).map(v => (
                        <Chip key={v} label={v} size="small" />
                      ))}
                    </Box>
                  )
                : sel => choices.find(c => c.value === sel)?.text ?? String(sel)
            }
            onChange={(e: ChangeEvent<{ value: unknown }>) => {
              const v = e.target.value;
              if (v === RANDOM && f.allowed?.length) {
                const a = f.allowed;
                set(name, a[Math.floor(Math.random() * a.length)]);
              } else {
                set(name, v);
              }
            }}
          >
            {choices.map(c => (
              <MenuItem key={c.value} value={c.value}>
                {c.text}
              </MenuItem>
            ))}
          </Select>
          {help && <FormHelperText>{help}</FormHelperText>}
        </FormControl>
      );
    };

    if (p.identity === 'owner' && !p.anyOwner && p.allowedOwners?.length) {
      // Groups by their name, as in the owner line; the own ref is
      // "Yourself" (#343).
      return selectOf(
        [
          ...(offersYourself(p, ownRef)
            ? [{ value: '', text: PARAMETER_MESSAGES.yourself }]
            : []),
          ...otherOwners(p, ownRef).map(o => ({
            value: o,
            text: /^group:/i.test(o) ? shortRef(o) : o,
          })),
        ],
        false,
      );
    }
    if (f.allowed) {
      const multiple = !!p.multiselect || p.type === 'array';
      const choices = f.allowed.map(a => ({ value: a, text: a }));
      if (!multiple && p.allowRandom && f.allowed.length > 0) {
        choices.push({ value: RANDOM, text: PARAMETER_MESSAGES.random });
      }
      if (!multiple && !required) {
        choices.unshift({ value: '', text: PARAMETER_MESSAGES.notSet });
      }
      return selectOf(choices, multiple);
    }

    const textInput = (
      text: string,
      onText: (t: string) => void,
      type = 'text',
    ) => (
      <TextField
        key={name}
        id={fid}
        label={label(p)}
        type={type}
        value={text}
        required={required}
        error={!!error}
        helperText={
          help ?? (p.valueFrom ? PARAMETER_MESSAGES.valueFrom : undefined)
        }
        onChange={e => onText(e.target.value)}
        onBlur={() => setTouched(t => ({ ...t, [name]: true }))}
        fullWidth
        margin="normal"
        variant="outlined"
      />
    );
    if (p.type === 'array') {
      return textInput(drafts[name] ?? asText(value), t =>
        setDraft(name, t, splitList(t)),
      );
    }
    if (p.type === 'number') {
      return textInput(
        drafts[name] ?? asText(value),
        t => setDraft(name, t, parseNumber(t)),
        'number',
      );
    }
    return textInput(asText(value), t => set(name, t));
  };

  return (
    <Box mt={2} mb={1}>
      <Typography variant="body2" color="textSecondary">
        {title}
      </Typography>
      {!ctx.managementCluster && params.some(dependsOnCluster) && (
        <Typography color="error" variant="body2">
          {PARAMETER_MESSAGES.clusterMissing(
            options.clusterField || DEFAULT_CLUSTER_FIELD,
          )}
        </Typography>
      )}
      {inputs.map(renderField)}
      {collapsed.length > 0 && (
        <Box mt={2} id={`${id}-fixed`}>
          <Typography variant="body2">
            {PARAMETER_MESSAGES.summary}{' '}
            {collapsed
              .map(f => {
                const v =
                  f.display === 'readonly' ? f.parameter.default : valueOf(f);
                return `${label(f.parameter)}: ${asText(v)}`;
              })
              .join(' · ')}
          </Typography>
          {collapsed
            .filter(f => notes[f.parameter.name])
            .map(f => (
              <FormHelperText key={f.parameter.name}>
                {notes[f.parameter.name]}
              </FormHelperText>
            ))}
        </Box>
      )}
      {owners.map(f => {
        const line = ownerLine(f, ownRef)!;
        return (
          <Box mt={2} key={f.parameter.name} id={`${id}_${f.parameter.name}`}>
            <Typography variant="body2">{line.text}</Typography>
            {line.note && (
              <Typography variant="caption" color="textSecondary">
                {line.note}
              </Typography>
            )}
          </Box>
        );
      })}
    </Box>
  );
};
