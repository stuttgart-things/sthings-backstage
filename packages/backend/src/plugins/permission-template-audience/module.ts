import {
  createBackendModule,
  coreServices,
} from '@backstage/backend-plugin-api';
import { policyExtensionPoint } from '@backstage/plugin-permission-node/alpha';
import { PLATFORM_GROUPS_CONFIG } from '@stuttgart-things/backstage-plugin-sthings-common';
import {
  AUDIENCE_ANNOTATION,
  AUDIENCE_DEVELOPERS,
  ORDER_ROLE_ANNOTATION,
  ORDER_ROLE_ANY,
  DEFAULT_DEVELOPER_GROUPS,
  DEFAULT_PLATFORM_GROUPS,
  TemplateAudiencePolicy,
} from './policy';

export default createBackendModule({
  pluginId: 'permission',
  moduleId: 'template-audience-policy',

  register(env) {
    env.registerInit({
      deps: {
        policy: policyExtensionPoint,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
      },
      async init({ policy, config, logger }) {
        const platformGroups =
          config.getOptionalStringArray(PLATFORM_GROUPS_CONFIG) ??
          DEFAULT_PLATFORM_GROUPS;

        logger.info(
          `Templates are visible to ${platformGroups.join(', ')}; everyone ` +
            `else sees only templates annotated ` +
            `${AUDIENCE_ANNOTATION}: ${AUDIENCE_DEVELOPERS}, their own ` +
            `tasks, and no catalog import/unregister, template editor or ` +
            `kubernetes proxy`,
        );
        const developerGroups =
          config.getOptionalStringArray(
            'permission.templateAudience.developerGroups',
          ) ?? DEFAULT_DEVELOPER_GROUPS;
        logger.info(
          `Unlock roles (group:default/order-<what>) also see templates ` +
            `annotated ${ORDER_ROLE_ANNOTATION}: order-<what>, and every ` +
            `unlock role sees ${ORDER_ROLE_ANNOTATION}: ${ORDER_ROLE_ANY}; the developer ` +
            `templates only if they hold one of ${developerGroups.join(', ')}`,
        );
        policy.setPolicy(
          new TemplateAudiencePolicy(platformGroups, developerGroups),
        );
      },
    });
  },
});
