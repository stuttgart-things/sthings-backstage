import {
  coreServices,
  createBackendModule,
  createBackendPlugin,
} from '@backstage/backend-plugin-api';
import { scaffolderActionsExtensionPoint } from '@backstage/plugin-scaffolder-node';
import { createMachineryOrderAction } from './action';
import { OrderServiceClient } from './client';
import { createOrdersRouter } from './router';

/**
 * Backend plugin `orders` (#291): /api/orders/* forwards the scaffolder
 * fields' reads to machinery-order-service with the user's own token
 * (router.ts). Off (503) unless machineryOrder.baseUrl is set.
 */
export const ordersPlugin = createBackendPlugin({
  pluginId: 'orders',
  register(env) {
    env.registerInit({
      deps: {
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        httpRouter: coreServices.httpRouter,
        httpAuth: coreServices.httpAuth,
      },
      async init({ config, logger, httpRouter, httpAuth }) {
        const client = OrderServiceClient.fromConfig(config);
        if (!client) {
          logger.info(
            'machineryOrder.baseUrl is not set; /api/orders answers 503',
          );
        }
        httpRouter.use(
          createOrdersRouter({
            client,
            suggestClient: OrderServiceClient.suggestFromConfig(config),
            logger,
            requireUser: req => httpAuth.credentials(req, { allow: ['user'] }),
          }),
        );
      },
    });
  },
});

/** Scaffolder module with the action `machinery-order:create` (action.ts). */
export const machineryOrderScaffolderModule = createBackendModule({
  pluginId: 'scaffolder',
  moduleId: 'machinery-order',
  register(env) {
    env.registerInit({
      deps: {
        config: coreServices.rootConfig,
        scaffolderActions: scaffolderActionsExtensionPoint,
      },
      async init({ config, scaffolderActions }) {
        scaffolderActions.addActions(
          createMachineryOrderAction({
            client: OrderServiceClient.fromConfig(config),
            appBaseUrl: config.getOptionalString('app.baseUrl'),
          }),
        );
      },
    });
  },
});
