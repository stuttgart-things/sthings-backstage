import {
  coreServices,
  createBackendModule,
  LoggerService,
  readSchedulerServiceTaskScheduleDefinitionFromConfig,
  SchedulerServiceTaskScheduleDefinition,
} from '@backstage/backend-plugin-api';
import { catalogProcessingExtensionPoint } from '@backstage/plugin-catalog-node';
import { KubernetesClusterSource, SthingsClusterProcessor } from './cluster';
import {
  MachineryClaimSource,
  MachineryOrderEntityProvider,
} from './machinery';
import { SthingsVmEntityProvider } from './provider';
import { CachedClaimSource, ClaimOwnerIndex } from './claimOwner';
import {
  createVmSource,
  VMS_CONFIG_KEY as CONFIG_KEY,
} from './sources/factory';

const CLUSTERS_CONFIG_KEY = 'catalog.providers.sthingsClusters';

const CLUSTER_SCHEDULE: SchedulerServiceTaskScheduleDefinition = {
  frequency: { minutes: 5 },
  timeout: { minutes: 1 },
  initialDelay: { seconds: 15 },
};

const DEFAULT_SCHEDULE: SchedulerServiceTaskScheduleDefinition = {
  frequency: { minutes: 10 },
  timeout: { minutes: 2 },
  initialDelay: { seconds: 30 },
};

export default createBackendModule({
  pluginId: 'catalog',
  moduleId: 'sthings-vms',

  register(env) {
    env.registerInit({
      deps: {
        catalog: catalogProcessingExtensionPoint,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        scheduler: coreServices.scheduler,
      },
      async init({ catalog, config, logger, scheduler }) {
        // Live facts for existing kubernetes-cluster entities, opt-in per cluster.
        const clustersConfig = config.getOptionalConfig(CLUSTERS_CONFIG_KEY);
        if (clustersConfig) {
          const processor = new SthingsClusterProcessor(
            clustersConfig.keys().map(entity => {
              const c = clustersConfig.getConfig(entity);
              return {
                entity,
                source: new KubernetesClusterSource({
                  endpoint: c.getString('endpoint'),
                  token: c.getString('token'),
                  caCert: c.getOptionalString('caCert'),
                  deployments: c.getOptionalBoolean('deployments'),
                  routes: c.getOptionalBoolean('routes'),
                  logger,
                }),
              };
            }),
            logger,
          );
          catalog.addProcessor(processor);
          await scheduler.scheduleTask({
            id: 'sthings-clusters:refresh',
            ...CLUSTER_SCHEDULE,
            fn: logged('sthings-clusters', logger, () => processor.refresh()),
          });
        }

        const providersConfig = config.getOptionalConfig(CONFIG_KEY);
        if (!providersConfig) {
          if (!clustersConfig) {
            logger.info(
              `No ${CONFIG_KEY} configured, VM entity provider is off`,
            );
          }
          return;
        }

        // The claims of every machinery instance, shared by its order
        // provider and the VM providers (owner of a VM from its claim, #338).
        const claimSources = new Map<string, CachedClaimSource>();
        for (const providerId of providersConfig.keys()) {
          const c = providersConfig.getConfig(providerId);
          if (c.getString('type') !== 'machinery') continue;
          claimSources.set(
            providerId,
            new CachedClaimSource(
              new MachineryClaimSource({
                endpoint: c.getString('endpoint'),
                kinds: c.getOptionalStringArray('kinds'),
                caCert: c.getOptionalString('caCert'),
              }),
            ),
          );
        }

        for (const providerId of providersConfig.keys()) {
          const c = providersConfig.getConfig(providerId);
          const type = c.getString('type');
          const schedule = c.has('schedule')
            ? readSchedulerServiceTaskScheduleDefinitionFromConfig(
                c.getConfig('schedule'),
              )
            : DEFAULT_SCHEDULE;

          // Orders: claims on machinery, owned by whoever they were ordered for.
          if (type === 'machinery') {
            const endpoint = c.getString('endpoint');
            const orders = new MachineryOrderEntityProvider(
              claimSources.get(providerId)!,
              {
                providerId,
                system: c.getString('system'),
                owner: c.getOptionalString('owner') ?? 'team-infrastructure',
                lifecycle: c.getOptionalString('lifecycle') ?? 'production',
                repoUrl:
                  c.getOptionalString('repoUrl') ??
                  'https://github.com/stuttgart-things/stuttgart-things',
                uiUrl: c.getOptionalString('uiUrl') ?? endpoint,
              },
              logger,
            );
            catalog.addEntityProvider(orders);
            await scheduler.scheduleTask({
              id: `${orders.getProviderName()}:refresh`,
              ...schedule,
              fn: logged(orders.getProviderName(), logger, () =>
                orders.refresh(),
              ),
            });
            continue;
          }

          const source = createVmSource(providerId, c, logger);

          const provider = new SthingsVmEntityProvider(
            source,
            {
              providerId,
              system: c.getString('system'),
              owner: c.getOptionalString('owner') ?? 'team-infrastructure',
              lifecycle: c.getOptionalString('lifecycle') ?? 'production',
            },
            logger,
            {
              exclude: c.getOptionalStringArray('exclude'),
              claimOwners: claimOwnersFor(
                providerId,
                c.getOptionalBoolean('ownerFromClaims') ?? true,
                c.getOptionalStringArray('claimProviders'),
                claimSources,
                schedule,
                logger,
              ),
            },
          );
          catalog.addEntityProvider(provider);

          await scheduler.scheduleTask({
            id: `${provider.getProviderName()}:refresh`,
            ...schedule,
            fn: logged(provider.getProviderName(), logger, () =>
              provider.refresh(),
            ),
          });
        }
      },
    });
  },
});

/**
 * The owner lookup of one VM provider: the claims of the machinery instances
 * it reads (`claimProviders`, default all), each at most one VM refresh old.
 * A VM is matched by hypervisor kind and VM name, not by lab: a machinery in
 * one lab builds VMs in another (LabDA's machinery builds LabUL Proxmox VMs).
 * `ownerFromClaims: false` turns it off.
 */
export function claimOwnersFor(
  providerId: string,
  enabled: boolean,
  names: string[] | undefined,
  sources: Map<string, CachedClaimSource>,
  schedule: SchedulerServiceTaskScheduleDefinition,
  logger: LoggerService,
): (() => Promise<ClaimOwnerIndex | undefined>) | undefined {
  if (!enabled) return undefined;
  for (const name of names ?? []) {
    if (!sources.has(name)) {
      throw new Error(
        `${CONFIG_KEY}.${providerId}.claimProviders: ${name} is not a provider of type machinery`,
      );
    }
  }
  const picked = names
    ? names.map(n => sources.get(n)!)
    : [...sources.values()];
  if (picked.length === 0) return undefined;
  const maxAgeMs = durationMs(schedule.frequency) ?? 10 * 60 * 1000;
  return async () => {
    const lists = await Promise.all(
      picked.map(s =>
        s.recentClaims(maxAgeMs, e =>
          logger.warn(
            `sthings-vms:${providerId}: machinery claims unavailable, using the last list: ${e.message}`,
          ),
        ),
      ),
    );
    if (lists.every(l => l === undefined)) return undefined;
    return new ClaimOwnerIndex(
      lists.flatMap(l => l ?? []),
      logger,
    );
  };
}

/** A schedule frequency in ms, if it is a plain duration. */
export function durationMs(
  frequency: SchedulerServiceTaskScheduleDefinition['frequency'],
): number | undefined {
  if (!frequency || typeof frequency !== 'object' || 'cron' in frequency) {
    return undefined;
  }
  if ('trigger' in frequency) return undefined;
  const asDuration = frequency as { toMillis?: () => number };
  if (typeof asDuration.toMillis === 'function') return asDuration.toMillis();
  const f = frequency as Record<string, number | undefined>;
  const ms =
    (f.milliseconds ?? 0) +
    (f.seconds ?? 0) * 1e3 +
    (f.minutes ?? 0) * 6e4 +
    (f.hours ?? 0) * 3.6e6 +
    (f.days ?? 0) * 8.64e7;
  return ms > 0 ? ms : undefined;
}

/**
 * The scheduler logs a failed task's error as `{}`, hiding e.g. a vCenter
 * login fault. Log the message ourselves, then fail the task as before.
 */
function logged(
  name: string,
  logger: LoggerService,
  fn: () => Promise<void>,
): () => Promise<void> {
  return async () => {
    try {
      await fn();
    } catch (e) {
      logger.error(`${name}: refresh failed: ${(e as Error).message}`);
      throw e;
    }
  };
}
