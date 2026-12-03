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
| Backend plugin `orders` (`/api/orders/*`) | Read routes for the scaffolder fields, forwarding the token |

Status: the backend side. The fields that fetch the token and build the form
from the service (`GET /api/v1/templates`), and the generic template "Order
from the catalog", follow with the New Frontend System (#284 phase 1).

## Configuration

```yaml
machineryOrder:
  baseUrl: ${MACHINERY_ORDER_URL}        # unset = off
  uiUrl: ${MACHINERY_ORDER_UI_URL}       # links to the order page; unset = no links
```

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
      managementCluster: ${{ parameters.managementCluster }}  # optional; unset = the service's default
      reason: ${{ parameters.reason }}
      # autoMerge: true          # only if a rule of the cluster allows it (403 otherwise)
      # waitSeconds: 60          # wait for the pull request; 0 = do not wait

output:
  links:
    - title: Order
      url: ${{ steps.order.output.orderUrl }}
    - title: Pull request
      url: ${{ steps.order.output.pullRequestUrl }}
```

| Output | |
|---|---|
| `orderId` | ID of the order |
| `orderUrl` | `<uiUrl>/ui/orders/<id>`; only with `uiUrl` (`baseUrl` is internal and never shown) |
| `phase` | Phase when the action ended (`PROpen` once the PR is open) |
| `pullRequestUrl` | The PR, once open within `waitSeconds` |

The token comes from the scaffolder secret **`orderToken`**. Secrets are not
stored with the task and never logged. A field of the template has to set it
(`useTemplateSecrets().setSecrets({ orderToken })`, the pattern of
`RepoUrlPicker` with `requestUserCredentials`); without it the action fails
before calling anything.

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
| `GET /api/orders/templates/:name` | `GET /api/v1/templates/{name}` (effective schema, management clusters) |
| `GET /api/orders/management-clusters` | `GET /api/v1/management-clusters` |
| `GET /api/orders/orders/:id` | `GET /api/v1/orders/{id}` |

Status and body of the service are passed through, so a field can show 400
field errors, "login expired" (401) and "identity provider unavailable"
(503) itself instead of an empty list. Without `X-Order-Token`: 401, the
service is not called. Service unreachable: 502 with a generic message; the
cause is only logged in the backend. A template name or order ID that is not a
plain name (e.g. `..`) gives 400; the service is not called.

This is option (i) of #291: no unauthenticated proxy route and no header the
order service would have to accept besides `Authorization`.
