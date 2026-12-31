# Ordering through machinery-order-service

Backstage places orders at
[machinery-order-service](https://github.com/stuttgart-things/machinery-order-service)
in the **signed-in user's name**: every call carries the user's own ZITADEL
access token, as with `claims login`. Backstage does not order as a machine
user, renders nothing and opens no pull request: the order service validates,
renders, opens the PR and records `requested-by` from the token (#291).

Code: `packages/backend/src/plugins/machinery-order/`.

| Part | What it does |
|---|---|
| Action `machinery-order:create` | `POST /api/v1/orders` with the token from the scaffolder secret `orderToken`, then waits for the pull request |
| Backend plugin `orders` (`/api/orders/*`) | Read routes for the scaffolder fields and the order cards, forwarding the token |
| Order cards (`/orders/:id`, entity pages) | "Order status" and "How to use" of one order ([Order cards](#order-cards-status-and-how-to-use)) |

Status: the backend side, and in the app the client for `/api/orders/*`, the
token hook and the error messages ([Frontend](#frontend-token-client-errors)),
the template and cluster pickers ([Fields](#fields-template-and-cluster)) and
the parameter field ([Parameters](#field-parameters)), the review step
([Review](#review-step-effective-values)), the generic template "Order
from catalog" ([Template](#template-order-from-catalog)), and the order cards
"Order status" and "How to use" ([Order cards](#order-cards-status-and-how-to-use)).

## Configuration

```yaml
machineryOrder:
  baseUrl: ${MACHINERY_ORDER_URL}        # unset = off
  uiUrl: ${MACHINERY_ORDER_UI_URL}       # links to the order page; unset = no links
  zitadelProjectId: ${MACHINERY_ORDER_ZITADEL_PROJECT_ID}  # frontend: token audience
  suggest:                               # both unset = no suggestions
    baseUrl: https://claim-machinery-api.example.com  # backend only
    orderTemplate: default/order-from-catalog         # frontend: the form it opens
```

`baseUrl` is backend-only. `zitadelProjectId` is visible to the frontend: the
ID of the ZITADEL project the order service accepts tokens for. Unset, the
fields say ordering is not configured. `uiUrl` is visible to the frontend
too (public, #368): the order status card links the order there.

TLS is always verified. A private CA goes in `NODE_EXTRA_CA_CERTS`.

Without `baseUrl` the action fails with a clear message and `/api/orders/*`
answers 503.

## Action `machinery-order:create`

```yaml
steps:
  - id: order
    name: Order
    action: machinery-order:create
    input:
      template: ${{ parameters.template }}
      parameters: ${{ parameters.params }}
      managementCluster: ${{ parameters.managementCluster }}  # optional; unset = the service places the order
      reason: ${{ parameters.reason }}
      # autoMerge: true          # only if a rule of the cluster allows it (403 otherwise)
      # waitSeconds: 60          # wait for the pull request; 0 = do not wait

output:
  links:
    - title: Order status
      url: ${{ steps.order.output.orderPageUrl }}
    # Only there when the user may approve the order themselves.
    - title: Approve this order
      url: ${{ steps.order.output.approvalUrl }}
    - title: Order
      url: ${{ steps.order.output.orderUrl }}
    - title: Pull request
      url: ${{ steps.order.output.pullRequestUrl }}
```

| Output | |
|---|---|
| `orderId` | ID of the order |
| `orderUrl` | `<uiUrl>/ui/orders/<id>`; only with `uiUrl` (`baseUrl` is internal and never shown) |
| `orderPageUrl` | `<app.baseUrl>/orders/<id>`: the order's status page in Backstage ([Order cards](#order-cards-status-and-how-to-use)) |
| `approvalUrl` | `<app.baseUrl>/approvals?order=<id>`, only when the user may approve the order themselves (the order service's `approvable` list, asked once the pull request is open) |
| `phase` | Phase when the action ended (`PROpen` once the PR is open) |
| `pullRequestUrl` | The PR, once open within `waitSeconds` |

`managementCluster` unset, empty or `placed by the order service` (the
value the cluster field sets for users who do not pick the cluster, see
[Placement](#placement-who-picks-the-cluster)): the request names no cluster
and the order service places the order. With no cluster that takes it for the
user the service answers 409 with its reason, and the task fails with it.

The token comes from the scaffolder secret **`orderToken`**. Secrets are not
stored with the task and never logged. The field `MachineryOrderParameters`
sets it ([Parameters](#field-parameters)); without it the action fails before
calling anything.

Failures end the task with the service's own message:

- **400**: what is wrong per parameter, e.g. `The order service refused the
  order (400): invalid parameters (size: must be one of S, M)`. A value the
  form does not offer but that is sent through the scaffolder API ends here.
- **401**: the login expired or the token is not accepted (audience); sign
  in again.
- **403**: the user's roles do not allow this template, or auto-merge is not
  allowed.
- **503**: the identity provider or the service is unavailable.
- The order reaches `Failed` or `Cancelled` before its PR, e.g. a name that
  is taken: the message of the order and the link to it.

The order itself continues when the action stops waiting: without a PR within
`waitSeconds` the task succeeds with `phase` and the order link. The same holds
when reading the order fails while waiting (network, 5xx, timeout): once the
service has answered 201 the order exists, so the task logs a warning and
succeeds with `orderId`, `orderUrl` and the phase known so far. A retry would
otherwise order twice. On 401 or 403 while waiting it stops at once. A 201
without an order ID also ends successfully, with a warning to look the order
up in "my orders".

If the order request itself gets no answer (timeout, dropped connection), the
task fails with "the order may have been placed: check your orders before
retrying".

Only a 400 fails as an input error; other refusals fail as a plain error. The
task log names the order and its UI link, never the internal service URL;
without `uiUrl` only the order ID.

## Backend plugin `orders`

For the scaffolder fields. Only for signed-in Backstage users (the frontend's
`fetchApi` sends the Backstage token in `Authorization`); the ZITADEL token
goes in **`X-Order-Token`** and is forwarded as `Authorization: Bearer`.
Backstage's own token never reaches the service.

| Route | Order service |
|---|---|
| `GET /api/orders/templates` | `GET /api/v1/templates` (the catalog the user may order from) |
| `GET /api/orders/templates/:name` | `GET /api/v1/templates/{name}` (effective schema, management clusters, placement) |
| `GET /api/orders/management-clusters` | `GET /api/v1/management-clusters` |
| `GET /api/orders/orders/:id` | `GET /api/v1/orders/{id}` |
| `GET /api/orders/orders/:id/usage` | `GET /api/v1/orders/{id}/usage` (404 while the order is not Ready) |
| `GET /api/orders/orders/:id/watch` | `GET /api/v1/orders/watch`, filtered to this order (server-sent events) |
| `GET /api/orders/orders` | `GET /api/v1/orders`; passes on `approvable`, `mine`, `team`, `phase`, `cluster`, `all` (#329) |
| `GET /api/orders/orders/watch` | `GET /api/v1/orders/watch` with the same filters, every visible order (server-sent events) |
| `POST /api/orders/orders/:id/approve` | `POST /api/v1/orders/{id}/approve`, body `{comment?, resourceVersion?}` |
| `POST /api/orders/orders/:id/reject` | `POST /api/v1/orders/{id}/reject`, body `{reason, resourceVersion?}` (reason required) |
| `POST /api/orders/orders/:id/cancel` | `POST /api/v1/orders/{id}/cancel`, body `{resourceVersion?}` |
| `POST /api/orders/orders/:id/dismiss` | `POST /api/v1/orders/{id}/dismiss`, body `{resourceVersion?}` (#368) |
| `POST /api/orders/suggest` | **claim-machinery-api** `POST /api/v1/claim-templates/suggest`, body `{intent}` (#264) |
| `POST /api/orders/orders/:id/teardown` | `POST /api/v1/orders/{id}/teardown`, body `{reason?, resourceVersion?}` |

Status and body of the service are passed through, so a field can show 400
field errors, "login expired" (401) and "identity provider unavailable"
(503) itself instead of an empty list. Without `X-Order-Token`: 401, the
service is not called. Service unreachable: 502 with a generic message; the
cause is only logged in the backend. A template name or order ID that is not a
plain name (e.g. `..`) gives 400; the service is not called.

The watch passes on only the `order` events of this order (the service's
REST watch has no order filter and streams every order the user may see) and
its keepalives. An error of the service (401, 403, 503) comes back as JSON
before the stream starts. The response carries `Cache-Control: no-cache,
no-transform`, so compression does not hold events back.

Approve and reject (#329) pass on only the text and `resourceVersion`;
`by` is never sent, the service takes the decider from the token. A reject
without reason, a text over 500 characters or a list filter with another
value is refused with 400 before the service is called. The service's 403
(own order, no approval rule) and 409 (approved by someone else, no longer
`PROpen`, changed since `resourceVersion`) come back unchanged.

This is option (i) of #291: no unauthenticated proxy route and no header the
order service would have to accept besides `Authorization`.

## Frontend: token, client, errors

Code: `packages/app/src/scaffolder/machineryOrder/`.

**Token** (`useOrderToken.ts`). The user's ZITADEL access token comes from
the app's OIDC auth API (`oidcAuthApiRef`) with the scopes

```
openid
urn:zitadel:iam:org:project:id:<zitadelProjectId>:aud
urn:zitadel:iam:org:project:roles
```

It is asked for without a popup. Without a ZITADEL session the hook reports
`signedOut` and offers `signIn()`, which a field calls from a "Sign in with
ZITADEL" button. There is no fallback to a service token. After a 401 the
field calls `rejectToken(token)` and offers `signIn()`: `refresh()` would only
return the same cached token, and a rejected token that comes back is reported
as `signedOut`, not `signedIn`. The token goes in
`X-Order-Token` and in the scaffolder secret `orderToken`, never in the form
data.

So that signing in once is enough, set the same scopes as
`additionalScopes` of the OIDC provider in the instance's auth config; the
token from sign-in then already carries them:

```yaml
auth:
  providers:
    oidc:
      production: # the instance's auth.environment
        additionalScopes:
          - urn:zitadel:iam:org:project:id:<zitadelProjectId>:aud
          - urn:zitadel:iam:org:project:roles
```

The order service verifies JWTs, so the Backstage application in ZITADEL
must issue JWT access tokens, not opaque ones.

**Client** (`api.ts`, `machineryOrderApiRef`). The read routes of the backend
plugin `orders`, with the token per call. Orders are placed by the action, not
by the client.

**Errors** (`errors.ts`). Every failure is a `MachineryOrderError` with a
message for the form, so a field never shows an empty list:

| Answer | Kind | Message |
|---|---|---|
| 401 | `signInExpired` | Your sign-in has expired. Sign in again to continue. (offers sign-in) |
| 503 from Backstage (`machineryOrder.baseUrl` unset) | `notConfigured` | Ordering is not configured in this instance. |
| 503 from the service (JSON `error`: issuer unreachable) | `identityUnavailable` | The identity service is unavailable. Try again later. |
| 501 from the service (no template catalog) | `notConfigured` | Ordering from the catalog is not configured in the order service. |
| 502, 504, 503 without a JSON `error` (a proxy), or no answer | `unreachable` | The order service is not reachable. Try again later. |
| 403, 404 | `forbidden`, `notFound` | The service's message |
| 400 | `invalid` | The service's message; per-parameter errors in `fields` |
| Other status | `unknown` | The order service answered with an unexpected error (HTTP n). |
| 2xx that is not JSON (e.g. 204) | `unknown` | Unexpected answer from the order service. |

The two 503s are told apart by the body: Backstage's own says `the order
service is not configured`. The service's message of a 502 or an unexpected
error is not shown, as it may name internal hosts; it stays in
`serviceMessage`. A name or ID of `''`, `.` or `..` is refused before the call.

## Describe what you need (`/offerings`, #264)

Code: `packages/app/src/components/offerings/SuggestOrder.tsx`. Shown when
`machineryOrder.suggest.orderTemplate` is set.

The user describes in their own words what they need. claim-machinery-api
(v0.54.0+, `SUGGEST_LLM_*` set) suggests a template and values, with the
user's own token and only from templates they may order. The box shows the
values and where each came from, what is still missing, open questions and
other templates that may fit. **Open the form** opens the order form with the
values filled in; the text goes into the reason. The user checks and submits as
always: a suggestion orders nothing.

"No field for" lists what the text asks for and the template has no parameter
for. It does not mean the platform cannot do it: databases are backed up
without a field for it.

The text goes to the language model that claim-machinery-api is set up with.
Neither Backstage nor the API logs it.

Without a suggestion (language model unavailable, busy) the box links to the
form.

## Approvals page (`/approvals`, #331)

For platform engineers (epic #328). The sidebar shows **Approvals** where
`machineryOrder.zitadelProjectId` is set, and only to platform users (#332):
members of `permission.templateAudience.platformGroups` (default
`group:default/platform-team`, filled from the ZITADEL roles by the sign-in
resolver). Anyone else who opens `/approvals` gets a note pointing to
**My orders**, and the page sends no request to the order service. This only
decides what is shown: who may approve what is still the order service's
answer (ADR 0007), and `claims orders approve` is unaffected. The page lists
`GET /api/orders/orders?approvable=true` (the orders in `PROpen` the user may
approve now, as the order service decides) and keeps it current: it follows
the watch of every visible order and reads the list again after a change
(the service's watch with `approvable=true` would not tell when someone else
approves an order). Without a stream it reads the list every 30 seconds.

`?order=<id>` selects an order (a notification can link there): template,
orderer, reason, management cluster, pull request, parameters (the
effective ones when the service has them) and the rendered files. **Approve**
takes an optional comment, **Reject** a required reason (both at most 500
characters); both send the order's `resourceVersion`. The service merges or
closes the pull request; its refusals (403, 409) are shown in its words.
Backstage keeps no state and makes no decision of its own.

## Order cards: status and "How to use"

Code: `packages/app/src/components/orders/` (#357, stuttgart-things#5205).

**Where.** On `/orders/<id>` (the action's `orderPageUrl`; the orderer lands
here right after ordering, before any catalog entity of the order exists),
and on the entity pages of orders (`type: machinery-order`) and VMs that
carry the annotation `stuttgart-things.com/order-id`. The sthings-vms
provider copies it from the claim: the order service writes it on every XR
it renders. Orders placed another way (create-vm) have none and show no
cards.

**Order status.** The phase in the orderer's words and who the order waits
on (stuttgart-things#5149, Baustein B):

| Phase | Shown as | Waiting on |
|---|---|---|
| Ordered, Placed | Order received | The order service |
| WaitingForCapacity | Waiting for capacity | Free capacity in its pool: what is missing and its position; goes on by itself (machinery-order-service ADR 0010, v0.43.0+) |
| PROpen | Waiting for approval | The platform team to merge the pull request (or the auto-merge rule), with the PR link |
| PROpen, approved | Approved, waiting for checks | The checks of the pull request, by name; then the order service merges it. If it cannot: "Approved, but not merged" with the reason, for the platform team |
| Merged, Applied | Approved, rolling out | Flux on `<management cluster>` |
| Building, Recovered | Being provisioned | Crossplane and its provider on `<management cluster>` |
| Ready | Ready, with a green badge | Nobody, so the line is left out |
| Failed | Failed, with the order's message and the next step (contact the platform team, dismiss) | The platform team |
| TeardownPROpen | Removal waiting for approval | The platform team, with the teardown PR |
| TearingDown | Being removed | Flux and Crossplane |
| Cancelled, Deleted, Dismissed | Cancelled, Removed, Closed | Nobody, so the line is left out |

Below: the link to the order in the order service UI (only with `uiUrl`),
pull request and its state, management cluster, the live message
(`status.live`; a message that only repeats the state is shown once), Flux
revision, template, the buttons in one row ("Change", "Extend", "Tear down",
"Cancel order", "Dismiss", each only when it applies), and the timeline from
`status.history`. Pull request URLs in its messages are short links (`#5982`).

**Approve it yourself.** While an order, its change or its teardown waits for
approval, the card asks for `GET /api/orders/orders?approvable=true`. If the
order is in it, the card says "You can approve this order yourself" and links
to `/approvals?order=<id>`. The order service decides: a platform engineer's
own order is in the list when the approval rule has `selfApproval`. The hint
goes away with the decision. The action `machinery-order:create` asks the same
once the pull request is open and then sets its output `approvalUrl`, so the
order template can show the link right after ordering.

**Right after ordering.** The result of the scaffolder task is a callout
(`packages/app/src/scaffolder/OrderOutputs.tsx`) instead of Backstage's links
and text: amber with a "Review and approve" button when the user may approve
the order, then blue, green or red with the order's state, which it follows
live. It shows for every task with a link to `/orders/<id>`, and replaces the
text titled "Order"; other texts and other tasks stay as Backstage shows them.
Without access to the order the usual result shows. It uses the scaffolder's
`EXPERIMENTAL_TemplateOutputsComponent`, so check it after a Backstage update.

**Waiting for capacity.** While an order waits, the card shows until when it
waits at most (`status.capacity.deadline`) and no expiry: its lifetime starts
after the wait. "Extend" is hidden until then.

**Cancel order.** An order that is not merged yet (Ordered, Placed,
WaitingForCapacity, PROpen) has a "Cancel order" button. After a confirmation
the card sends `POST /api/orders/orders/:id/cancel` with the `resourceVersion`
it shows; the order service closes the pull request, if there is one, and the
order ends `Cancelled`. Who may, and whether it still can, is its answer.

**Dismiss** (#368). A Failed or Cancelled order has a "Dismiss" button. After
a confirmation the card sends `POST /api/orders/orders/:id/dismiss` with the
`resourceVersion` it shows; the order service checks that nothing of the
order is left (pull request, file, resource) and closes it as `Dismissed`.
Its refusal (409, with the reason) or 403 (not your order) is shown as it is.

**Tear down.** An order that is built or being built has a "Tear down" button,
as long as no change or teardown runs. After a confirmation, with an optional
reason, the card sends `POST /api/orders/orders/:id/teardown`. The order service
opens a delete-claim pull request; nothing is removed before someone approves it
under `/approvals` or merges it. Same as `claims orders teardown`, without its
`--auto-merge`.

**How to use.** `GET /api/orders/orders/:id/usage`, the same text as the
claims CLI and the orders UI. Shown only while the order is Ready and has a
text; read again when the service renders it anew. The parts are shown with
their titles; platform parts reach only platform callers (the order service
drops them for everyone else). Markdown as GFM (tables) without raw HTML: HTML
in the text is shown as text. `UsageMarkdown.tsx` renders it with
`react-markdown` directly, because `MarkdownContent` of core-components renders
raw HTML for GFM. A table with an empty header row shows without one. Every code
block has a copy button; long lines scroll.

**Visibility.** Every read carries the user's own token, so the order
service decides: a 403 or 404 hides the cards on an entity page and says "no
order that you may see" on `/orders/<id>`. Without a ZITADEL session the
status card offers "Sign in with ZITADEL"; without `zitadelProjectId` there
are no cards.

**Live updates.** The card reads the order, then follows the watch (one
stream per page, through the backend). When the stream cannot be opened three
times in a row (a proxy that does not pass server-sent events, the service
down), the card reads the order every 15 seconds instead and says so. The
watch has no initial state, so the order is read once more when the stream
opens.

## Fields: template and cluster

Registered as scaffolder field extensions (legacy
`createScaffolderFieldExtension`, like the other fields of this app). Both
get the token from the token hook, never put it into the form data, and show
instead of a list:

| State | Shown |
|---|---|
| `machineryOrder.zitadelProjectId` unset | Ordering is not configured in this instance. |
| No ZITADEL session | "Sign in with ZITADEL" (disabled while the popup is open); signing in from one field signs in the others, too |
| Auth API error, sign-in closed or refused | Sign-in failed. Try again. (with "Retry" or the sign-in button) |
| 401 | The sign-in-expired message and "Sign in with ZITADEL"; the refused token is not sent again |
| 502, 504, 503 of the identity service | The message and "Retry" |
| Other errors | The message of the [error table](#frontend-token-client-errors) |

A field reads once per token and template; a new read needs a new token
(sign-in) or "Retry".

**`MachineryOrderTemplatePicker`** lists the templates of
`GET /api/orders/templates`, which the service already reduced to what the
user may order, with title and description. Value: the template name. A value
the list does not offer is dropped.

| `ui:options` | Default | |
|---|---|---|
| `tags` | all | Offer only templates with one of these tags (list or comma-separated) |

**`MachineryOrderClusterPicker`** lets platform users pick the management
cluster; everyone else sees where the order service places the order
([Placement](#placement-who-picks-the-cluster)). The picker lists the
management clusters of the chosen template: `managementClusters` of
`GET /api/orders/templates/:name`. The service filtered them for the template
and the user (cordoned, allowed kinds, the user's `management_cluster`
values, clusters open to the user); `/management-clusters` would list
clusters the order is refused on. A cluster with `ready: false` is shown
disabled with its `readyMessage`. Value: the cluster name. It belongs to the
template it was picked for: when the template changes or is emptied it is
dropped at once (also when the new template cannot be read), and when the
template's list no longer offers it as ready. While the same template loads
or its read fails, it stays.

| `ui:options` | Default | |
|---|---|---|
| `templateField` | `template` | The form field with the template name: on this or an earlier step, but a top-level key (no nested path) |

Both fields refuse an empty value in their validation; mark them `required`
as well, so an untouched field is refused, too.

### Placement: who picks the cluster

The order service places an order that names no management cluster (the
highest placement priority among the ready clusters open to the user that
take the template). For the calling user the template detail carries
`placement: {managementCluster, reason}`: where the order would go now, or,
without `managementCluster`, the reason why no cluster takes it.

| User | Cluster field | Value |
|---|---|---|
| Platform user | The picker, as above | The picked cluster |
| Everyone else, `placement` with a cluster | Read-only: the cluster and "Chosen by the order service: <reason>" | `placed by the order service` |
| Everyone else, `placement` without a cluster | The reason as an error; the step is refused with "No management cluster takes this order: <reason>" | `''` (not unset, so a template's `required` passes and this message shows; the field never accepts an empty value) |
| Anyone, order service without `placement` (older version) | The picker, as before | The picked cluster |

The placement shown is the service's answer when the form loaded the
template. On submit the service places the order again and checks it again,
so the order can go elsewhere or be refused (409 with the reason) if the
clusters changed in between, e.g. one was cordoned.

The picker refuses an empty value with "No management cluster selected.".

A **platform user** is a member of one of the permission policy's platform
groups (`permission.templateAudience.platformGroups`, default
`group:default/platform-team`; [permissions.md](permissions.md#configuration)):
one of the signed-in user's ownership refs is such a group. The key is visible
to the frontend for this; the default and the check live in
`plugins/sthings-common`, shared by the policy and the app. This is
convenience only: the order service decides who may order on which cluster
(a named cluster that is not open to a user who is no admin there: 403).

The value `placed by the order service` (`MANAGEMENT_CLUSTER_PLACED_BY_SERVICE`
in `plugins/sthings-common`) is no valid cluster name. It keeps a template
with `required: [template, managementCluster]` working unchanged and reads
as such on the review page; the action `machinery-order:create` sends no
`managementCluster` for it. A cluster picked before (e.g. a value given in the
URL) is replaced by it for users who do not pick.

```yaml
parameters:
  - title: What
    required: [template, managementCluster]
    properties:
      template:
        title: Template
        type: string
        ui:field: MachineryOrderTemplatePicker
      managementCluster:
        title: Management cluster
        type: string
        ui:field: MachineryOrderClusterPicker
        ui:options:
          templateField: template
```

## Field: parameters

**`MachineryOrderParameters`** builds the form for the chosen template from
the user's effective schema (`GET /api/orders/templates/:name`). The service
already applied the user's role profile (narrowed enums, fixed values,
`profilePattern`, stricter lengths); the field evaluates what depends on the
values in the form (`effectiveSchema.ts`):

| Schema | In the form |
|---|---|
| `showWhen` | The input is shown only while the condition matches; its value is not sent otherwise (it comes back while the field stays on screen) |
| `enumWhen` | The choices are narrowed by the controlling value; a value no longer allowed is replaced by the first allowed one (a list keeps its allowed items), with a note on the input when the user had picked it. A value filled in this way gives way to the default again when the controlling value (e.g. the cluster) changes |
| `enum` | A select; `multiselect` or `type: array` a multiple select; `allowRandom` adds "Random", which picks an allowed value at once. A single select whose only allowed value is the one it has (also after `enumWhen`) goes into the summary line instead (#337) |
| `fixed` | One summary line below the inputs for all of them, `Fixed for this order: Storage target: s3 · Region: eu` (#337), also when `hidden` is set as well: claim-machinery-api up to v0.45.0 marks every profile-fixed parameter hidden too, and a profile's `hidden` as fixed, so until claim-machinery-api#179 such a field is listed rather than sent unseen; the fixed value is sent, whatever the form held |
| `hidden` | Not shown, unless `fixed` as well (see `fixed`; once claim-machinery-api#179 emits the two separately, `hidden` wins again); its default applies |
| `identity: user` | Read-only ("Set from your sign-in"); no value is sent, the service sets it from the login |
| `identity: owner` | A select of "Yourself" (empty value: the service sets the orderer) and the other `allowedOwners`, groups by their name (`team-a`); free text with `anyOwner`. The orderer's own user ref (from the sign-in), which claim-machinery-api lists for everyone, is left out, as "Yourself" stands for it; "Yourself" itself is left out when `allowedOwners` does not contain the own ref (#343). Without a choice no picker but one line: `fixed` (also when `hidden`) gives `Visible to: you + team-a` with "team-a can also cancel and tear it down."; no owner besides the orderer gives `Visible to: you`, and no value is sent (while the own ref is not known, one `allowedOwners` entry counts as the orderer) |
| `management_cluster` | Takes the picked management cluster (see `clusterField`) for `showWhen`/`enumWhen`, as the service sets it from the order's cluster; never sent, also when fixed; if not hidden, shown read-only with the picked cluster (else its default) |
| `order_id`, `source_path`, `environment_config` | Set by the service; never sent, also when fixed (the service refuses an order that sets them); if not hidden, shown read-only without its value (a fixed one with its value, "Set by your role") |
| `type: boolean`, `number`, `array` | Checkbox, number input, comma-separated list; a number parameter is sent as a number, also from an enum |
| `required`, `minLength`/`maxLength`, `pattern`, `profilePattern` | Checked on the input; shown once the input was changed or the step was refused. A required text parameter without default whose `profilePattern` requires a literal start (`^dev-`, `^dev-[a-z0-9-]+$`) gets that start filled in, so the user completes the name instead of being refused (#337); a pattern with `|` or a class or group first gives no prefix |

Value: the parameter object for the action (`parameters`): the values given
for parameters of the template, fixed values forced in, values of inactive
parameters dropped. An empty value (an input left empty or cleared, an empty
list, "Not set") is not sent, so the service applies the default. Keys that
are not parameters of the template are dropped.

**Validation is client-side** (an order service validate endpoint is tracked
in machinery-order-service#64). The field's validator reads the template's
schema again and refuses the step with one message per invalid parameter
(`Name: does not match ^[a-z]+$`); a failing read (sign-in expired, identity
service unavailable, not configured) refuses it with that message. The
service checks again when the order is placed: a 400 then ends the task with
its per-parameter message (see the action above), as the form is gone by
then. Showing the service's 400 field errors on the inputs (the remaining part
of #263) needs that validate endpoint and stays open.

The field shows the same states as the pickers (not configured, sign-in,
loading, errors with retry), "Select a template first." without a template,
and drops its value when the template changes, also when the template was
changed on an earlier step and the field comes back. A step refused with
"sign-in expired" makes it check the session again and offer sign-in. It sets
the scaffolder secret `orderToken` to the user's token while signed in (empty
otherwise) and asks the auth API again when the template loads and on every
change, so a form left open sends a refreshed token; the token is never in
the form data.

| `ui:options` | Default | |
|---|---|---|
| `templateField` | `template` | The form field with the template name, as for the cluster picker |
| `clusterField` | `managementCluster` | The form field with the picked management cluster (`MachineryOrderClusterPicker`): on the same or an earlier step, a top-level key |

When the order service places the order (the cluster field holds `placed by
the order service`), the field uses the template's placement cluster
instead of a picked one, as the service will place the order there; the
validator does the same. Without a placement cluster `management_cluster`
keeps its default (the cluster field refuses the step anyway).

With a cluster picked, the parameters are judged as the service will judge
them on that cluster: an enum narrowed by `enumWhen` on `management_cluster`
offers only what the cluster allows, and a value or default it does not
allow is replaced by the first allowed one, also when the cluster changes.
Without a picked cluster, `management_cluster` keeps its default. The
validator uses the same cluster. The value compared is the cluster's name as
the picker offers it.

**The cluster picker must be on the same step as the parameters or an
earlier one.** On a later step the field and its validator do not know the
cluster: choices that depend on it are not narrowed, the form accepts a
value the cluster does not allow, and the order fails with a 400 at the
end. While a template that depends on the cluster (`showWhen` or `enumWhen`
on `management_cluster`) has no picked cluster, the field shows a warning
naming `clusterField`.

Mark the field `required`: its value is set only once the template's
parameters are loaded, so a step whose parameters never loaded is refused,
too.

```yaml
parameters:
  - title: What
    required: [template, managementCluster]
    properties:
      template:
        title: Template
        type: string
        ui:field: MachineryOrderTemplatePicker
      managementCluster:
        title: Management cluster
        type: string
        ui:field: MachineryOrderClusterPicker
  - title: Parameters
    required: [params]
    properties:
      params:
        title: Parameters
        type: object
        ui:field: MachineryOrderParameters
        ui:options:
          templateField: template
          clusterField: managementCluster # same or an earlier step

steps:
  - id: order
    name: Order
    action: machinery-order:create
    input:
      template: ${{ parameters.template }}
      parameters: ${{ parameters.params }}
      managementCluster: ${{ parameters.managementCluster }}
```

## Review step: effective values

The field sends only what was filled in, so the scaffolder's review page,
which renders the form data, would show nothing for a parameter left at its
default (#316). The app's review step (`OrderReviewStep`, registered as the
ScaffolderPage's `ReviewStepComponent`) shows the scaffolder's own review
table, but lists a `MachineryOrderParameters` field as one row per parameter
that takes effect:

| Parameter | Review shows |
|---|---|
| Value given | The value |
| Left empty, with a default | `<default> (default)` |
| Left empty, without a default | `Not set` (or `Set when the order is placed` with `valueFrom`) |
| `fixed` | `<value> (set by your role)` |
| `identity: user` | `Set from your sign-in` |
| `identity: owner` | Who sees the order: `you`, `you + team-a` for a group (with `(set by your role)` when fixed) |
| `management_cluster` | The picked (or placement) cluster, else its default |
| `order_id`, `source_path`, `environment_config` | `Set when the order is placed` |
| `hidden` without `fixed`, or `showWhen` not matching | Left out |

Rows are titled with the parameter's title; one whose title another row
already has is prefixed with the field's title (`Parameters: Name`).

Only what is shown changes: "Create" hands the scaffolder its own form state,
so the order sent is the same as before (no default is written into it, and
a later change of a template default still applies). The schema comes from
the parameter field, which records it when it loads the template; a field
whose template was not loaded is shown as form data, as before. Templates
without the field look as before.

## Template: Order from catalog

The generic order form: one template for everything in the order service's
catalog. It lives in
[backstage-resources](https://github.com/stuttgart-things/backstage-resources)
(`templates/order-from-catalog/template.yaml`) and is registered per lab
index once that lab has ordering configured (an image with the
`MachineryOrder*` fields and `machineryOrder.*` set); without them the form
would be broken. Once every lab has it, it moves to the index the labs
share.

One page, **Order**, plus the review:

| Property | Field | Value |
|---|---|---|
| `template` | `MachineryOrderTemplatePicker` | The template name |
| `managementCluster` | `MachineryOrderClusterPicker` (`templateField: template`) | The cluster name, or `placed by the order service` for users who do not pick it |
| `params` | `MachineryOrderParameters` (`templateField: template`) | The parameter object; sets the secret `orderToken` |
| `reason` | text | Optional, at most 500 characters |

**One page (#337).** The parameter field sits on the same page as the
template and cluster pickers (`templateField` and `clusterField` are read
from the form data of all steps, so it also works on a later page), so the
whole order fits on one page plus the review: template, management cluster
(a picker only for platform users), parameters and reason. For a developer
whose role fixes most values the page is then the template, the name and
the fields the profile leaves open.
The order-from-catalog template in backstage-resources is laid out this
way (backstage-resources#100); the copy below follows it.

The cluster picker sits next to the template picker, so it stays mounted
while the template changes and drops a cluster picked for another template.

**The management cluster is required** in this template, although the
action treats it as optional (unset: the service places the order): the
field refuses an empty value, and the user should see where the order goes.
Platform users pick it; everyone else sees the placement read-only and the
field holds `placed by the order service`, so the template needs no change
for [placement](#placement-who-picks-the-cluster).

The action gets no token input: it reads the secret `orderToken`, which the
parameter field sets, so the template never names the token. The output
shows the order and pull request links once they are known (a link without
a URL is not shown) and the order's ID and phase.

**Visibility:** `backstage.stuttgart-things.com/audience: developers` and
`backstage.stuttgart-things.com/order-role: "*"`. The template itself grants
nothing: the order service lists only the templates, parameters and clusters
the user's roles allow, and checks the order again. `audience: developers`
opens it to developers; `order-role: "*"` opens it to every unlock role, so a
user with only `order-*` groups and no developer group sees it too
([permissions.md](permissions.md#unlock-roles)).

A copy of the template, to be kept in step with backstage-resources:

```yaml
---
apiVersion: scaffolder.backstage.io/v1beta3
kind: Template
metadata:
  name: order-from-catalog
  title: Order from catalog
  description: >-
    Order anything from the machinery order service's catalog in your own
    name. You see only the templates and options your roles allow; the
    order service validates the order and opens its pull request.
  annotations:
    # Opens this template to every developer (sthings-backstage permission
    # policy: without it only platform-team, and holders of the order-role
    # named on a template, see it) and, with order-role "*", to every holder
    # of any order role, including users without a developer group. What a
    # user may actually order is decided by the order service from the
    # user's roles: the template list, the parameters and the clusters are
    # already reduced per caller.
    backstage.stuttgart-things.com/audience: developers
    backstage.stuttgart-things.com/order-role: "*"
  tags:
    - machinery
    - order
    - self-service

spec:
  owner: platform-team
  type: service

  # The generic order form of sthings-backstage#291 (docs/machinery-order.md).
  # Backstage renders nothing and opens no pull request: the action
  # machinery-order:create sends the order with the user's own ZITADEL token,
  # and the order service renders it, opens the pull request and records who
  # ordered it.
  #
  # The token never goes into the form data: the field
  # MachineryOrderParameters puts it into the scaffolder secret orderToken,
  # which the action reads by itself (it has no token input).
  #
  # Needs sthings-backstage with the MachineryOrder* fields and
  # machineryOrder.baseUrl / zitadelProjectId configured. With an older image
  # the form is broken; with the fields but without machineryOrder.* they say
  # that ordering is not configured.
  #
  # One page plus the review (sthings-backstage#337): template, management
  # cluster, parameters and reason together. The parameter field reads
  # templateField from the form data of all steps, so it works on the same
  # page as the pickers (sthings-backstage 1.55.0 or later); for a developer
  # whose role fixes most values the page is the template, the name and
  # the fields the profile leaves open.
  #
  # The management cluster is required here, although the action treats it
  # as optional (unset: the service's default cluster). The picker refuses an
  # empty value, and the user should see where the order goes; only platform
  # users pick it, everyone else sees the placement read-only. It sits next
  # to the template, so the picker stays mounted while the template changes
  # and drops a cluster picked for another template.
  parameters:
    - title: Order
      required:
        - template
        - managementCluster
        - params
      properties:
        template:
          title: Template
          type: string
          description: What to order. Only templates your roles allow are listed.
          ui:field: MachineryOrderTemplatePicker
        managementCluster:
          title: Management cluster
          type: string
          description: >-
            Where the order is delivered. Clusters that are not ready are
            shown but cannot be picked.
          ui:field: MachineryOrderClusterPicker
          ui:options:
            templateField: template
        params:
          title: Parameters
          type: object
          description: The template's parameters, as your roles allow them.
          ui:field: MachineryOrderParameters
          ui:options:
            templateField: template
        reason:
          title: Reason
          type: string
          description: Why you place this order (optional, shown on the order).
          maxLength: 500
          ui:widget: textarea
          ui:options:
            rows: 3

  steps:
    - id: order
      name: Order
      action: machinery-order:create
      input:
        template: ${{ parameters.template }}
        parameters: ${{ parameters.params }}
        managementCluster: ${{ parameters.managementCluster }}
        reason: ${{ parameters.reason }}

  output:
    # Links without a URL are not shown: orderUrl needs machineryOrder.uiUrl,
    # pullRequestUrl appears once the pull request is open.
    links:
      - title: Order
        url: ${{ steps.order.output.orderUrl }}
      - title: Pull request
        url: ${{ steps.order.output.pullRequestUrl }}
    text:
      - title: Order
        content: |
          Order **${{ steps.order.output.orderId }}** is
          **${{ steps.order.output.phase }}**. If no pull request link is
          shown, the order service opens it shortly; see your orders.
```
