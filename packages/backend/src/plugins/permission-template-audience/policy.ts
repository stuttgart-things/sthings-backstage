import {
  AuthorizeResult,
  PermissionCondition,
  PermissionCriteria,
  PolicyDecision,
  isPermission,
} from '@backstage/plugin-permission-common';
import {
  PermissionPolicy,
  PolicyQuery,
  PolicyQueryUser,
} from '@backstage/plugin-permission-node';
import { catalogEntityReadPermission } from '@backstage/plugin-catalog-common/alpha';
import {
  catalogConditions,
  createCatalogConditionalDecision,
} from '@backstage/plugin-catalog-backend/alpha';
import {
  taskCancelPermission,
  taskReadPermission,
} from '@backstage/plugin-scaffolder-common/alpha';
import {
  createScaffolderTaskConditionalDecision,
  scaffolderTaskConditions,
} from '@backstage/plugin-scaffolder-backend/alpha';

/**
 * A Template carrying this annotation with value {@link AUDIENCE_DEVELOPERS} is
 * visible to everyone. Every other Template is visible only to the platform
 * groups.
 *
 * An allowlist on purpose: a new template is platform-only until someone
 * decides it is meant for developers, rather than public until someone
 * remembers to hide it.
 */
export const AUDIENCE_ANNOTATION = 'backstage.stuttgart-things.com/audience';
export const AUDIENCE_DEVELOPERS = 'developers';

export const DEFAULT_PLATFORM_GROUPS = ['group:default/platform-team'];

/**
 * Beta tracks: a Template annotated `beta-track: <track>` is also visible to
 * the members of `group:default/beta-<track>` (Zitadel role
 * `backstage-beta-<track>`). A track is one workflow under test -- e.g.
 * vm-machinery: order, resize and delete a VM on machinery.
 *
 * A beta tester sees the general developer templates only when they also hold
 * a developer group, so a test user with just the track role sees exactly
 * the track.
 */
export const BETA_TRACK_ANNOTATION =
  'backstage.stuttgart-things.com/beta-track';
export const BETA_GROUP_PREFIX = 'group:default/beta-';

/**
 * Unlock roles: a Template annotated `order-role: order-<what>` is also
 * visible to the members of `group:default/order-<what>` (Zitadel role
 * `order-<what>`), the role that may order it. They replace the beta tracks
 * for released order workflows. Like a beta tester, a user with only unlock
 * roles (no developer group) sees just the templates those roles unlock.
 */
export const ORDER_ROLE_ANNOTATION =
  'backstage.stuttgart-things.com/order-role';
export const ORDER_ROLE_GROUP_PREFIX = 'group:default/order-';
export const DEFAULT_DEVELOPER_GROUPS = ['group:default/guests'];

/**
 * Orders are private: a Resource of one of these `spec.type`s is readable only
 * by its owner -- the user it was ordered for, or the members of the group --
 * and by the platform groups. Other users neither see it in the catalog nor
 * can open it by URL.
 */
export const PRIVATE_RESOURCE_TYPES = ['machinery-order'];

type EntityCriteria = PermissionCriteria<PermissionCondition<'catalog-entity'>>;

/** anyOf over a list known to be non-empty (its first entry is fixed). */
const anyOf = (
  first: EntityCriteria,
  ...rest: EntityCriteria[]
): EntityCriteria => ({ anyOf: [first, ...rest] });

/**
 * Permissions only the platform groups hold. Matched by name, so the policy
 * needs no dependency on every plugin that defines one.
 *
 * - catalog.entity.create / catalog.location.create: registering entities,
 *   the catalog-import page included. Note that the scaffolder's
 *   catalog:register action runs with the caller's credentials, so a
 *   developer template must not use it.
 * - catalog.entity.delete / catalog.location.delete: unregistering.
 * - scaffolder.template.management: the template editor and dry-run
 *   (/create/edit).
 * - kubernetes.proxy: raw requests to the clusters through Backstage.
 */
export const PLATFORM_ONLY_PERMISSIONS = new Set([
  'catalog.entity.create',
  'catalog.entity.delete',
  'catalog.location.create',
  'catalog.location.delete',
  'scaffolder.template.management',
  'kubernetes.proxy',
]);

/**
 * Permission name prefixes only the platform groups hold: whole admin plugins.
 *
 * - devtools.*: DevTools (config, versions, external dependencies, scheduled
 *   tasks and triggering them).
 * - catalog.entities.unprocessed.*: the unprocessed-entities view and
 *   deleting entries from it.
 * - announcement.*: creating, editing and deleting announcements (and their
 *   categories and tags). Reading them needs no permission.
 */
export const PLATFORM_ONLY_PREFIXES = [
  'devtools.',
  'catalog.entities.unprocessed.',
  'announcement.',
];

/**
 * Separates platform users from developers.
 *
 * Platform groups may do everything. Everyone else -- developers, guest, a
 * user without ownership refs -- gets:
 *
 * - `catalog.entity.read`: every entity except Templates without the audience
 *   annotation -- plus the Templates of their beta tracks and unlock roles;
 *   a user with those but without a developer group sees only them (see
 *   BETA_TRACK_ANNOTATION, ORDER_ROLE_ANNOTATION) --
 *   and no orders (PRIVATE_RESOURCE_TYPES) but their own and their groups'.
 *   The Create page lists templates through the catalog, and the
 *   scaffolder loads the template for a task with the CALLER's credentials, so
 *   a template a user cannot read is "not found" when they try to start it.
 * - `scaffolder.task.read` / `scaffolder.task.cancel`: only tasks they
 *   started themselves.
 * - {@link PLATFORM_ONLY_PERMISSIONS} and {@link PLATFORM_ONLY_PREFIXES}: denied.
 * - everything else: allowed, as under the allow-all policy.
 *
 * Service principals never reach this policy. The permission client decides
 * them on the spot from their access restrictions, so the Dapr worker's static
 * token keeps reading and running platform templates.
 */
export class TemplateAudiencePolicy implements PermissionPolicy {
  private readonly platformGroups: Set<string>;
  private readonly developerGroups: Set<string>;

  constructor(
    platformGroups: string[] = DEFAULT_PLATFORM_GROUPS,
    developerGroups: string[] = DEFAULT_DEVELOPER_GROUPS,
  ) {
    this.platformGroups = new Set(platformGroups.map(normalize));
    this.developerGroups = new Set(developerGroups.map(normalize));
  }

  async handle(
    request: PolicyQuery,
    user?: PolicyQueryUser,
  ): Promise<PolicyDecision> {
    const ownership = user?.info.ownershipEntityRefs ?? [];
    if (ownership.some(ref => this.platformGroups.has(normalize(ref)))) {
      return { result: AuthorizeResult.ALLOW };
    }

    const name = request.permission.name;
    if (
      PLATFORM_ONLY_PERMISSIONS.has(name) ||
      PLATFORM_ONLY_PREFIXES.some(prefix => name.startsWith(prefix))
    ) {
      return { result: AuthorizeResult.DENY };
    }

    if (isPermission(request.permission, catalogEntityReadPermission)) {
      const refs = ownership.map(normalize);
      const tracks = refs
        .filter(ref => ref.startsWith(BETA_GROUP_PREFIX))
        .map(ref => ref.slice(BETA_GROUP_PREFIX.length))
        .filter(Boolean);
      // the role name: group:default/order-vm -> order-vm
      const orderRoles = refs
        .filter(
          ref =>
            ref.startsWith(ORDER_ROLE_GROUP_PREFIX) &&
            ref.length > ORDER_ROLE_GROUP_PREFIX.length,
        )
        .map(ref => ref.slice('group:default/'.length));
      const seesDeveloperTemplates =
        (tracks.length === 0 && orderRoles.length === 0) ||
        refs.some(ref => this.developerGroups.has(ref));
      const templates = anyOf(
        { not: catalogConditions.isEntityKind({ kinds: ['Template'] }) },
        ...(seesDeveloperTemplates
          ? [
              catalogConditions.hasAnnotation({
                annotation: AUDIENCE_ANNOTATION,
                value: AUDIENCE_DEVELOPERS,
              }),
            ]
          : []),
        ...tracks.map(track =>
          catalogConditions.hasAnnotation({
            annotation: BETA_TRACK_ANNOTATION,
            value: track,
          }),
        ),
        ...orderRoles.map(role =>
          catalogConditions.hasAnnotation({
            annotation: ORDER_ROLE_ANNOTATION,
            value: role,
          }),
        ),
      );
      const ownOrders = anyOf(
        catalogConditions.isEntityOwner({ claims: refs }),
        ...PRIVATE_RESOURCE_TYPES.map(type => ({
          not: catalogConditions.hasSpec({ key: 'type', value: type }),
        })),
      );
      return createCatalogConditionalDecision(request.permission, {
        allOf: [templates, ownOrders],
      });
    }

    if (
      isPermission(request.permission, taskReadPermission) ||
      isPermission(request.permission, taskCancelPermission)
    ) {
      const userRef = user?.info.userEntityRef;
      if (!userRef) {
        return { result: AuthorizeResult.DENY };
      }
      return createScaffolderTaskConditionalDecision(
        request.permission,
        scaffolderTaskConditions.isTaskOwner({ createdBy: [userRef] }),
      );
    }

    return { result: AuthorizeResult.ALLOW };
  }
}

// Entity refs compare case-insensitively; a group written as
// group:default/Platform-Team in config must still match the token.
function normalize(ref: string): string {
  return ref.toLocaleLowerCase('en-US');
}
