/**
 * Effective schema logic for machinery orders (#291).
 *
 * The order service's catalog (`GET /api/v1/templates[/{name}]`) serves each
 * template as claim-machinery-api's effective schema for the caller: the
 * caller's role profile is already applied (narrowed enums, `fixed` fields,
 * `profilePattern`, stricter lengths). What is left to the client are the
 * rules that depend on the values in the form. This module evaluates them,
 * as a port of the condition logic of the claims CLI
 * (stuttgart-things/claims `internal/conditions`) and of claim-machinery-api
 * (`CheckParams`, `CheckValue`), with the same test cases.
 *
 * Values are compared as strings, so a boolean parameter matches
 * `"true"` / `"false"`.
 *
 *     showWhen: {use_case: [dev]}
 *         The parameter applies only when use_case is dev. Several keys must
 *         all match (AND); the listed values are alternatives (OR). A
 *         multiselect controlling parameter matches when one of its
 *         selected values is listed.
 *
 *     enumWhen: {use_case: {dev: [large, xlarge], rke2: [medium, large]}}
 *         While use_case is dev, the parameter allows only large and
 *         xlarge. A value of use_case that is not listed leaves the enum as
 *         it is. Several controlling parameters narrow it further
 *         (intersection).
 *
 * A parameter whose showWhen does not match is inactive: it is hidden, its
 * value is not sent, it is not validated, and it has no value for the
 * conditions of other parameters. The value a condition looks at is the one
 * given, else the parameter's default.
 *
 * A `fixed` parameter (set by the caller's role profile) has its default as
 * its only value: whatever the form holds, the fixed value decides which
 * parameters are active and is what gets sent.
 *
 * Pure functions only: no React, no fetch. Entry point for the form field is
 * {@link evaluateSchema}.
 *
 * @packageDocumentation
 */

/* Catalog shapes, with the JSON field names the order service emits. */

/** A profile function that resolves a parameter's value. */
export interface ValueFromSpec {
  function: string;
  args?: Record<string, string>;
  condition?: string;
}

/**
 * One parameter of a template, as claim-machinery-api emits it in the
 * caller's effective schema.
 */
export interface TemplateParameter {
  name: string;
  title?: string;
  description?: string;
  /** string | boolean | array | number (others are treated as text). */
  type?: string;
  default?: unknown;
  required?: boolean;
  enum?: string[];
  /** Not shown in forms; uses its default. */
  hidden?: boolean;
  allowRandom?: boolean;
  multiselect?: boolean;
  valueFrom?: ValueFromSpec;
  /** "user" or "owner": bound to the orderer. */
  identity?: string;
  allowedOwners?: string[];
  anyOwner?: boolean;
  showWhen?: Record<string, string[]>;
  enumWhen?: Record<string, Record<string, string[]>>;
  /**
   * Set by the role profile: the default is the only accepted value. Shown
   * read-only, also when `hidden` is set as well, until
   * claim-machinery-api#179 emits the two separately (see FieldDisplay).
   */
  fixed?: boolean;
  /** A role profile's pattern that applies in addition to `pattern`. */
  profilePattern?: string;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
}

/** A Kubernetes Secret that accompanies a rendered template. */
export interface SecretTemplate {
  name: string;
  namespace: string;
  parameters: TemplateParameter[];
}

/** A management cluster a template can be ordered on. */
export interface CatalogCluster {
  name: string;
  lab?: string;
  /** false while the cluster's last health check says it is not ready. */
  ready: boolean;
  readyMessage?: string;
}

/** A template of the order service's catalog. */
export interface CatalogTemplate {
  apiVersion?: string;
  kind?: string;
  metadata: {
    name: string;
    title?: string;
    description?: string;
    tags?: string[];
    profile?: string;
  };
  spec: {
    type: string;
    source: string;
    tag?: string;
    parameters: TemplateParameter[];
    secrets?: SecretTemplate[];
    xr?: unknown;
    orderRoles?: string[];
  };
  /** Management clusters that take orders of it; never empty. */
  managementClusters: CatalogCluster[];
  /**
   * Where the order service would place an order of it for the caller now
   * (an order that names no cluster). Without a candidate
   * `managementCluster` is absent and `reason` says why. Absent altogether
   * with an order service that does not place orders yet.
   */
  placement?: Placement;
}

/** The order service's placement answer for a template and the caller. */
export interface Placement {
  managementCluster?: string;
  reason?: string;
}

/** `GET /api/v1/templates`. */
export interface CatalogTemplateList {
  kind: string;
  items: CatalogTemplate[];
}

/** Form values by parameter name. */
export type Values = Record<string, unknown>;

/** What is wrong with a value, by parameter name. */
export type FieldErrors = Record<string, string>;

/* Helpers that mirror Go's semantics. */

/** Go's `fmt.Sprint` for JSON values. */
function sprint(v: unknown): string {
  if (v === null || v === undefined) return '<nil>';
  if (Array.isArray(v)) return `[${v.map(sprint).join(' ')}]`;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** Go's `p.Default != nil`. */
function hasDefault(p: TemplateParameter): boolean {
  return p.default !== undefined && p.default !== null;
}

function sortedKeys(m: Record<string, unknown> | undefined): string[] {
  return Object.keys(m ?? {}).sort();
}

function has(values: Values, name: string): boolean {
  return Object.prototype.hasOwnProperty.call(values, name);
}

/** The strings conditions compare: one per item of a list, else one. */
function valueStrings(v: unknown): string[] {
  if (v === null || v === undefined) return [];
  if (Array.isArray(v)) return v.map(sprint);
  return [sprint(v)];
}

/** Whether v counts as not set: missing, null, blank string or empty list. */
export function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

/** Whether any parameter carries showWhen or enumWhen. */
export function hasConditions(params: TemplateParameter[]): boolean {
  return params.some(
    p =>
      Object.keys(p.showWhen ?? {}).length > 0 ||
      Object.keys(p.enumWhen ?? {}).length > 0,
  );
}

/**
 * Whether p's showWhen matches values (the effective values of the active
 * parameters, see {@link activeParameters}).
 */
export function isShown(p: TemplateParameter, values: Values): boolean {
  return Object.entries(p.showWhen ?? {}).every(([ctrl, want]) =>
    valueStrings(values[ctrl]).some(s => want.includes(s)),
  );
}

/**
 * The values p allows given values: its enum narrowed by enumWhen.
 * `undefined` means no restriction (no enum and no matching enumWhen).
 */
export function allowedValues(
  p: TemplateParameter,
  values: Values | undefined,
): string[] | undefined {
  let allowed: string[] = p.enum ?? [];
  let restricted = allowed.length > 0;
  for (const ctrl of sortedKeys(p.enumWhen)) {
    const byValue = p.enumWhen![ctrl] ?? {};
    for (const v of valueStrings(values?.[ctrl])) {
      if (!has(byValue, v)) continue;
      const list = byValue[v] ?? [];
      if (!restricted) {
        allowed = list;
        restricted = true;
        continue;
      }
      allowed = allowed.filter(a => list.includes(a));
    }
  }
  return restricted ? [...allowed] : undefined;
}

/** The value a condition sees for p: the one given, else its default. */
function effectiveValue(
  p: TemplateParameter,
  input: Values,
): { value: unknown } | undefined {
  if (has(input, p.name) && !isEmpty(input[p.name])) {
    return { value: input[p.name] };
  }
  if (hasDefault(p)) return { value: p.default };
  return undefined;
}

/** Result of {@link activeParameters}. */
export interface ActiveResult {
  /** Whether each parameter applies (showWhen matches). */
  active: Record<string, boolean>;
  /** Effective values (given, else default) of the active parameters. */
  values: Values;
}

/**
 * Evaluates the showWhen conditions of params against input (the values
 * given; defaults fill the rest). An inactive parameter has no value, so a
 * condition on it does not match; this repeats until stable, so chains
 * (A hides B, B shows C) resolve.
 */
export function activeParameters(
  params: TemplateParameter[],
  input: Values,
): ActiveResult {
  const active: Record<string, boolean> = {};
  for (const p of params) active[p.name] = true;
  let values: Values = {};
  for (let i = 0; i <= params.length; i++) {
    values = {};
    for (const p of params) {
      if (!active[p.name]) continue;
      const e = effectiveValue(p, input);
      if (e) values[p.name] = e.value;
    }
    let changed = false;
    for (const p of params) {
      if (Object.keys(p.showWhen ?? {}).length === 0) continue;
      const shown = isShown(p, values);
      if (shown !== active[p.name]) {
        active[p.name] = shown;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return { active, values };
}

/**
 * input as the service sees it: a fixed parameter has its fixed value
 * (its default), whatever was given. Which parameters are active and
 * required follows from this. input is not modified.
 */
export function withFixed(params: TemplateParameter[], input: Values): Values {
  const out: Values = { ...input };
  for (const p of params) {
    if (p.fixed && hasDefault(p)) out[p.name] = p.default;
  }
  return out;
}

/**
 * A copy of input without the values of inactive parameters, and the names
 * dropped, in template order. Keys that are not parameters are kept. Fixed
 * values are not applied: pass withFixed(params, input) when they should
 * decide showWhen (evaluateSchema does).
 */
export function dropInactive(
  params: TemplateParameter[],
  input: Values,
): { values: Values; dropped: string[] } {
  const { active } = activeParameters(params, input);
  const values: Values = { ...input };
  const dropped: string[] = [];
  for (const p of params) {
    if (active[p.name]) continue;
    if (has(values, p.name)) {
      delete values[p.name];
      dropped.push(p.name);
    }
  }
  return { values, dropped };
}

function joinOr(list: string[]): string {
  if (list.length === 0) return 'no value';
  if (list.length === 1) return `only ${list[0]}`;
  return `${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}`;
}

/** The controlling values that narrow the enum, e.g. "use_case dev". */
function enumWhenReason(p: TemplateParameter, values: Values | undefined) {
  const why: string[] = [];
  for (const ctrl of sortedKeys(p.enumWhen)) {
    for (const v of valueStrings(values?.[ctrl])) {
      if (has(p.enumWhen![ctrl] ?? {}, v)) why.push(`${ctrl} ${v}`);
    }
  }
  return why.join(' and ');
}

/** Checks every value of v (one, or each of a list) against the allowed. */
function checkAllowed(
  p: TemplateParameter,
  v: unknown,
  values: Values | undefined,
): string {
  const allowed = allowedValues(p, values);
  if (allowed === undefined) return '';
  for (const s of valueStrings(v)) {
    if (allowed.includes(s)) continue;
    const why = enumWhenReason(p, values);
    if (why !== '') return `${why} allows ${joinOr(allowed)}, got ${s}`;
    return `must be one of ${allowed.join(', ')}, got ${s}`;
  }
  return '';
}

/**
 * Compiles a server-side (RE2) pattern. A pattern JavaScript cannot compile
 * is skipped, as the server skips a pattern it cannot compile; the server
 * still checks it on order. Only the 'u' flag is tried: without it,
 * RE2-only escapes such as \z, \A or \Q would compile as literal letters
 * and reject values the server accepts.
 */
function compile(pattern: string): RegExp | undefined {
  try {
    return new RegExp(pattern, 'u');
  } catch {
    return undefined;
  }
}

/**
 * Checks one value given for p: fixed value, allowed values (given the
 * effective values of the others), type boolean, length, pattern and
 * profilePattern. Returns what is wrong, or "".
 */
export function checkValue(
  p: TemplateParameter,
  v: unknown,
  values?: Values,
): string {
  if (p.fixed && sprint(v) !== sprint(p.default)) {
    return `is fixed to ${sprint(p.default)}`;
  }
  const notAllowed = checkAllowed(p, v, values);
  if (notAllowed !== '') return notAllowed;
  if (p.type === 'boolean') {
    if (typeof v !== 'boolean' && v !== 'true' && v !== 'false') {
      return 'must be true or false';
    }
    return '';
  }
  if (typeof v !== 'string') return '';
  const n = [...v].length;
  if (p.minLength !== undefined && p.minLength !== null && n < p.minLength) {
    return `needs at least ${p.minLength} characters`;
  }
  if (p.maxLength !== undefined && p.maxLength !== null && n > p.maxLength) {
    return `allows at most ${p.maxLength} characters`;
  }
  for (const pattern of [p.pattern, p.profilePattern]) {
    if (!pattern) continue;
    const re = compile(pattern);
    if (re && !re.test(v)) return `does not match ${pattern}`;
  }
  return '';
}

/** Result of {@link checkParameters}. */
export interface CheckResult {
  /** input without inactive values; fixed values filled in. */
  values: Values;
  /** Empty when valid. */
  errors: FieldErrors;
}

/**
 * Validates input against params as the service does before rendering:
 *   - a value for an inactive parameter is dropped and not checked;
 *   - a fixed parameter without a value gets its fixed value;
 *   - a required active parameter needs a value, unless it has a default or
 *     a valueFrom function;
 *   - a value given must be one of the allowed values (enum narrowed by
 *     enumWhen), match minLength/maxLength, pattern and profilePattern; a
 *     boolean parameter takes true/false;
 *   - the default of a parameter with enumWhen must be allowed too when no
 *     value is given.
 *
 * Empty strings are left alone (the default decides). input is not
 * modified. Call it on {@link withFixed}(params, input) to judge the input
 * as the service will.
 */
export function checkParameters(
  params: TemplateParameter[],
  input: Values,
): CheckResult {
  const { active, values } = activeParameters(params, input);
  const out: Values = { ...input };
  const errors: FieldErrors = {};
  for (const p of params) {
    if (!active[p.name]) {
      delete out[p.name];
      continue;
    }
    const v = input[p.name];
    if (!has(input, p.name) || isEmpty(v)) {
      if (p.fixed && hasDefault(p)) {
        out[p.name] = p.default;
        continue;
      }
      if (p.required && !hasDefault(p) && !p.valueFrom) {
        errors[p.name] = 'is required';
        continue;
      }
      if (Object.keys(p.enumWhen ?? {}).length > 0 && hasDefault(p)) {
        const msg = checkAllowed(p, p.default, values);
        if (msg !== '') errors[p.name] = `${msg} (default)`;
      }
      continue;
    }
    const msg = checkValue(p, v, values);
    if (msg !== '') errors[p.name] = msg;
  }
  return { values: out, errors };
}

/** Describes p's showWhen, controllers sorted, e.g. "size is large and use_case is dev or rke2". */
export function showWhenText(p: TemplateParameter): string {
  return sortedKeys(p.showWhen)
    .map(ctrl => `${ctrl} is ${p.showWhen![ctrl].join(' or ')}`)
    .join(' and ');
}

/** The parameters p's conditions look at (showWhen and enumWhen), sorted. */
export function controllers(p: TemplateParameter): string[] {
  return [
    ...new Set([
      ...Object.keys(p.showWhen ?? {}),
      ...Object.keys(p.enumWhen ?? {}),
    ]),
  ].sort();
}

/* The form field's view. */

/**
 * How the form shows a parameter:
 *   - `input`: editable;
 *   - `readonly`: fixed by the caller's role profile, shown with its value;
 *   - `none`: not shown (inactive, or hidden without fixed).
 *
 * fixed wins over hidden for now: claim-machinery-api (up to v0.45.0)
 * marks every profile-fixed parameter hidden as well, and a profile's
 * hidden as fixed, so the two cannot be told apart; a fixed value the
 * orderer cannot see would be sent unseen. Once claim-machinery-api#179
 * emits hidden separately from fixed, hidden wins again (#337).
 */
export type FieldDisplay = 'input' | 'readonly' | 'none';

/** One parameter as the form shows it. */
export interface FieldState {
  parameter: TemplateParameter;
  /** showWhen matches (judged with fixed values applied). */
  active: boolean;
  display: FieldDisplay;
  /** The allowed values (enum narrowed by enumWhen); undefined: free. */
  allowed?: string[];
  /** The value conditions see: the one given, else the default. */
  value?: unknown;
  error?: string;
}

/** Result of {@link evaluateSchema}. */
export interface SchemaEvaluation {
  /** Per parameter, in template order. */
  fields: FieldState[];
  /**
   * The parameters to send: the form values with fixed values forced in and
   * inactive values dropped. Keys that are not parameters are kept.
   */
  values: Values;
  /**
   * Every field error, including ones on parameters the form does not show
   * (e.g. a hidden required parameter without default).
   */
  errors: FieldErrors;
  valid: boolean;
}

/**
 * Evaluates the effective schema against the form values: which parameters
 * are shown, their allowed values, their errors, and the parameters to
 * send. formValues is not modified.
 */
export function evaluateSchema(
  params: TemplateParameter[],
  formValues: Values,
): SchemaEvaluation {
  const input = withFixed(params, formValues);
  const { active, values: effective } = activeParameters(params, input);
  const { values, errors } = checkParameters(params, input);
  const fields = params.map((p): FieldState => {
    const isActive = active[p.name];
    let display: FieldDisplay = 'none';
    // fixed before hidden until claim-machinery-api#179 (see FieldDisplay).
    if (isActive && p.fixed) display = 'readonly';
    else if (isActive && !p.hidden) display = 'input';
    return {
      parameter: p,
      active: isActive,
      display,
      allowed: isActive ? allowedValues(p, effective) : undefined,
      value: isActive ? effective[p.name] : undefined,
      error: errors[p.name],
    };
  });
  return {
    fields,
    values,
    errors,
    valid: Object.keys(errors).length === 0,
  };
}
