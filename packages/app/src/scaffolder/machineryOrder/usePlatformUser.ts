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
  ConfigApi,
  configApiRef,
  IdentityApi,
  identityApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import {
  DEFAULT_PLATFORM_GROUPS,
  isPlatformUser,
  PLATFORM_GROUPS_CONFIG,
} from '@stuttgart-things/backstage-plugin-sthings-common';

/** The platform groups from config, else the default. */
export function platformGroupsOf(configApi?: ConfigApi): string[] {
  return (
    configApi?.getOptionalStringArray(PLATFORM_GROUPS_CONFIG) ??
    DEFAULT_PLATFORM_GROUPS
  );
}

/** Whether the signed-in user is a platform user; false without identity. */
export async function readPlatformUser(
  identityApi: IdentityApi | undefined,
  configApi: ConfigApi | undefined,
): Promise<boolean> {
  if (!identityApi) return false;
  try {
    const identity = await identityApi.getBackstageIdentity();
    return isPlatformUser(
      identity.ownershipEntityRefs ?? [],
      platformGroupsOf(configApi),
    );
  } catch {
    return false;
  }
}

/** true or false; undefined while the identity is read. */
export function usePlatformUser(): boolean | undefined {
  const identityApi = useApi(identityApiRef);
  const configApi = useApi(configApiRef);
  // Config is static; the key only keeps the effect from running per render.
  const key = platformGroupsOf(configApi).join('\n');
  const [platform, setPlatform] = useState<boolean>();

  useEffect(() => {
    let current = true;
    // No identity: not a platform user. The service places the order.
    readPlatformUser(identityApi, configApi).then(p => {
      if (current) setPlatform(p);
    });
    return () => {
      current = false;
    };
  }, [identityApi, configApi, key]);

  return platform;
}
