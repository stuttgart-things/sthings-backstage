import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import {
  AuthenticationError,
  ConflictError,
  InputError,
  NotAllowedError,
} from '@backstage/errors';
import { MANAGEMENT_CLUSTER_PLACED_BY_SERVICE } from '@stuttgart-things/backstage-plugin-sthings-common';
import { errorMessage, ORDER_TOKEN_SECRET, OrderServiceClient } from './client';

export interface MachineryOrderActionOptions {
  /** Undefined when machineryOrder.baseUrl is not configured. */
  client?: OrderServiceClient;
  /** Pause between status reads while waiting for the pull request. */
  pollIntervalMs?: number;
  /**
   * Base URL of this Backstage app (app.baseUrl), for the link to the
   * order's status page `/orders/<id>` (#357). Unset: no link.
   */
  appBaseUrl?: string;
}

/** Link to the order's status page in this Backstage app. */
export function orderPageUrl(
  appBaseUrl: string | undefined,
  id: string,
): string | undefined {
  const base = appBaseUrl?.trim().replace(/\/+$/, '');
  return base ? `${base}/orders/${encodeURIComponent(id)}` : undefined;
}

/**
 * The error for an order the service refused (#375). 400, 401, 403 and 409
 * are answers about this order, not faults of Backstage: they get their
 * @backstage/errors type and a stack of only `<name>: <message>`, because the
 * scaffolder writes `err.stack` of a failed step into the task log, which the
 * orderer reads. 5xx and others stay a plain Error with its stack.
 */
export function refusalError(status: number, message: string): Error {
  let err: Error;
  switch (status) {
    case 400:
      err = new InputError(message);
      break;
    case 401:
      err = new AuthenticationError(message);
      break;
    case 403:
      err = new NotAllowedError(message);
      break;
    case 409:
      err = new ConflictError(message);
      break;
    default:
      return new Error(message);
  }
  err.stack = `${err.name}: ${err.message}`;
  return err;
}

/** The approvals page with the order selected, or undefined without appBaseUrl. */
export function approvalPageUrl(
  appBaseUrl: string | undefined,
  id: string,
): string | undefined {
  const base = appBaseUrl?.trim().replace(/\/+$/, '');
  return base ? `${base}/approvals?order=${encodeURIComponent(id)}` : undefined;
}

/**
 * Whether the user of `token` may approve order `id` now, e.g. a platform
 * engineer their own order (`selfApproval`). The order service decides: its
 * `approvable` list has the order, or not.
 */
async function mayApprove(
  client: OrderServiceClient,
  token: string,
  id: string,
): Promise<boolean> {
  const r = await client.call('/api/v1/orders?approvable=true', token);
  if (r.status !== 200) throw new Error(errorMessage(r));
  const items: any[] = r.body?.items ?? [];
  return items.some(o => o?.metadata?.name === id);
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * `machinery-order:create` (#291): places an order at machinery-order-service
 * with the user's own ZITADEL token, taken from the scaffolder secret
 * `orderToken` (secrets are not stored in the task log). The service renders,
 * validates and opens the pull request; Backstage writes no files and no PR.
 * The order's requested-by is the login in the token.
 */
export function createMachineryOrderAction(
  options: MachineryOrderActionOptions,
) {
  const { client, pollIntervalMs = 3000, appBaseUrl } = options;

  return createTemplateAction({
    id: 'machinery-order:create',
    description:
      "Places an order at machinery-order-service with the signed-in user's token and waits for its pull request",
    schema: {
      input: {
        template: z => z.string().min(1).describe('Claim template to order'),
        parameters: z =>
          z.record(z.any()).optional().describe('Template parameters'),
        // No minLength: an empty value (a template passing an unset form
        // field) means "the service places the order", like an unset one.
        // The scaffolder checks the JSON schema made from this, so a zod
        // preprocess would not run; the handler normalizes instead.
        managementCluster: z =>
          z
            .string()
            .optional()
            .describe(
              `Management cluster the order goes to; unset or "${MANAGEMENT_CLUSTER_PLACED_BY_SERVICE}": the order service places the order`,
            ),
        reason: z =>
          z.string().max(500).optional().describe('Why the order is placed'),
        autoMerge: z =>
          z
            .boolean()
            .optional()
            .describe(
              'Merge the pull request once its checks pass, if a rule of the cluster allows it',
            ),
        lifetime: z =>
          z
            .string()
            .max(20)
            .optional()
            .describe(
              "How long the order lives, e.g. 7d or 36h; empty: the cluster's default, if any (machinery-order-service#30)",
            ),
        waitSeconds: z =>
          z
            .number()
            .int()
            .min(0)
            .max(600)
            .optional()
            .describe(
              'How long to wait for the pull request (default 60; 0 = do not wait)',
            ),
      },
      output: {
        orderId: z => z.string().describe('ID of the order'),
        orderUrl: z =>
          z
            .string()
            .optional()
            .describe(
              'Page of the order in the order service UI (only with machineryOrder.uiUrl)',
            ),
        orderPageUrl: z =>
          z
            .string()
            .optional()
            .describe(
              "The order's status page in Backstage (phase, who it waits on, how to use it)",
            ),
        phase: z =>
          z.string().describe('Phase of the order when the action ended'),
        pullRequestUrl: z =>
          z
            .string()
            .optional()
            .describe('URL of the pull request, once it is open'),
        approvalUrl: z =>
          z
            .string()
            .optional()
            .describe(
              'Approvals page with the order, only when the user may approve it themselves',
            ),
        expiresAt: z =>
          z
            .string()
            .optional()
            .describe(
              'When the order runs out (RFC 3339), if it has a lifetime (machinery-order-service#30)',
            ),
      },
    },

    async handler(ctx) {
      if (!client) {
        throw new Error(
          'The order service is not configured (machineryOrder.baseUrl)',
        );
      }
      const token = ctx.secrets?.[ORDER_TOKEN_SECRET];
      if (!token) {
        throw new InputError(
          `No order token: the template must put the user's ZITADEL access token into the secret "${ORDER_TOKEN_SECRET}"`,
        );
      }
      const { template, parameters, reason, autoMerge } = ctx.input;
      // An empty form field means "the cluster's default".
      const lifetime = ctx.input.lifetime?.trim() || undefined;
      // Empty, or the placement marker (the cluster field of a user who
      // does not pick the cluster): send no cluster, the service places it.
      const named = ctx.input.managementCluster?.trim() || undefined;
      const managementCluster =
        named === MANAGEMENT_CLUSTER_PLACED_BY_SERVICE ? undefined : named;

      // No service URL here: baseUrl is internal and the task log is shown
      // to the user; the order's UI link is logged once the order exists.
      ctx.logger.info(
        `Ordering ${template}${
          managementCluster
            ? ` on ${managementCluster}`
            : '; the order service places it'
        }`,
      );
      let created;
      try {
        created = await client.call('/api/v1/orders', token, {
          method: 'POST',
          body: {
            template,
            parameters: parameters ?? {},
            ...(managementCluster ? { managementCluster } : {}),
            ...(reason ? { reason } : {}),
            ...(autoMerge ? { autoMerge } : {}),
            ...(lifetime ? { lifetime } : {}),
          },
        });
      } catch (e) {
        // A timeout or a dropped connection says nothing about the order:
        // the service may have created it before the answer got lost.
        throw new Error(
          `No answer from the order service (${
            (e as Error).message
          }); the order may have been placed: check your orders before retrying`,
        );
      }
      if (created.status !== 201) {
        const message = `The order service refused the order (${created.status}): ${errorMessage(created)}`;
        throw refusalError(created.status, message);
      }

      let order = created.body;
      const id: string = order?.metadata?.name;
      if (!id) {
        // The order exists (201), so failing would invite a second order.
        ctx.logger.warn(
          'The order is placed, but the order service answered without its ID; find it in your orders',
        );
        ctx.output('phase', order?.status?.phase || 'Ordered');
        return;
      }
      const orderUrl = client.orderUrl(id);
      // Without uiUrl there is no link: baseUrl is internal.
      const see = orderUrl ? `, see ${orderUrl}` : '';
      ctx.logger.info(
        `Order ${id} placed by ${order?.spec?.requestedBy || 'unknown'}${see}`,
      );
      ctx.output('orderId', id);
      const expiresAt: string | undefined = order?.spec?.lifetime?.expiresAt;
      if (expiresAt) {
        ctx.output('expiresAt', expiresAt);
        ctx.logger.info(
          `Order ${id} expires ${expiresAt}; it can be extended on its order page`,
        );
      }
      if (orderUrl) ctx.output('orderUrl', orderUrl);
      const pageUrl = orderPageUrl(appBaseUrl, id);
      if (pageUrl) ctx.output('orderPageUrl', pageUrl);

      const prUrl = (o: any): string | undefined =>
        o?.status?.delivery?.pullRequest?.url || undefined;
      // The order exists from here on: failing the task now would make a
      // retry order twice. Errors while waiting are logged, not thrown.
      const deadline = Date.now() + (ctx.input.waitSeconds ?? 60) * 1000;
      try {
        while (!prUrl(order) && Date.now() < deadline) {
          const phase = order?.status?.phase;
          if (phase === 'Failed' || phase === 'Cancelled') break;
          if (ctx.signal?.aborted) break;
          await sleep(pollIntervalMs);
          const r = await client.call(
            `/api/v1/orders/${encodeURIComponent(id)}`,
            token,
          );
          if (r.status === 200) {
            order = r.body;
          } else if (r.status === 401 || r.status === 403) {
            // Retrying with the same token will not help.
            ctx.logger.warn(
              `Stopped waiting for the pull request of order ${id}: ${errorMessage(r)}`,
            );
            break;
          } else {
            ctx.logger.warn(`Reading order ${id}: ${errorMessage(r)}`);
          }
        }
      } catch (e) {
        ctx.logger.warn(
          `Stopped waiting for the pull request of order ${id}: ${
            (e as Error).message
          }; the order is placed${see}`,
        );
      }

      const phase: string = order?.status?.phase || 'Ordered';
      ctx.output('phase', phase);
      if (phase === 'Failed' || phase === 'Cancelled') {
        throw new Error(
          `Order ${id} is ${phase}: ${
            order?.status?.message ||
            order?.status?.statusMessage ||
            'no message'
          }${orderUrl ? ` (${orderUrl})` : ''}`,
        );
      }
      const url = prUrl(order);
      if (url) {
        ctx.output('pullRequestUrl', url);
        ctx.logger.info(`Pull request: ${url}`);
        // Only a hint: the order is placed, so nothing here fails the task.
        const approvalUrl = approvalPageUrl(appBaseUrl, id);
        if (approvalUrl && phase === 'PROpen') {
          try {
            if (await mayApprove(client, token, id)) {
              ctx.output('approvalUrl', approvalUrl);
              ctx.logger.info(
                `Order ${id} waits for approval, and you can approve it yourself: ${approvalUrl}`,
              );
            }
          } catch (e) {
            ctx.logger.warn(
              `Could not tell whether you may approve order ${id}: ${
                (e as Error).message
              }`,
            );
          }
        }
      } else {
        ctx.logger.info(
          `Order ${id} is ${phase}; the pull request follows${see}`,
        );
      }
    },
  });
}
