/**
 * Whether the signed-in user is a platform user: one of their ownership refs
 * (the user and their groups) is a platform group of the permission policy
 * (`permission.templateAudience.platformGroups`, default
 * DEFAULT_PLATFORM_GROUPS, both from plugins/sthings-common).
 *
 * Convenience only: the order fields offer the management cluster picker to
 * platform users, everyone else gets the order service's placement. The
 * order service decides who may order where.
 *
 * @packageDocumentation
 */
import { useEffect, useState } from 'react';
import {
  configApiRef,
  identityApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import {
  DEFAULT_PLATFORM_GROUPS,
  isPlatformUser,
  PLATFORM_GROUPS_CONFIG,
} from '@stuttgart-things/backstage-plugin-sthings-common';

/** true or false; undefined while the identity is read. */
export function usePlatformUser(): boolean | undefined {
  const identityApi = useApi(identityApiRef);
  const configApi = useApi(configApiRef);
  const groups =
    configApi.getOptionalStringArray(PLATFORM_GROUPS_CONFIG) ??
    DEFAULT_PLATFORM_GROUPS;
  const key = groups.join('\n');
  const [platform, setPlatform] = useState<boolean>();

  useEffect(() => {
    let current = true;
    identityApi.getBackstageIdentity().then(
      identity => {
        if (current) {
          setPlatform(
            isPlatformUser(identity.ownershipEntityRefs ?? [], key.split('\n')),
          );
        }
      },
      // No identity: not a platform user. The service places the order.
      () => current && setPlatform(false),
    );
    return () => {
      current = false;
    };
  }, [identityApi, key]);

  return platform;
}
