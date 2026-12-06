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
import { DEFAULT_PLATFORM_GROUPS } from '@stuttgart-things/backstage-plugin-sthings-common';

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

// One definition for the backend and the app (which reads the platform
// groups to offer the management cluster picker to platform users only).
export { DEFAULT_PLATFORM_GROUPS };

/**
 * Unlock roles: a Template annotated `order-role: order-<what>` is also
 * visible to the members of `group:default/order-<what>` (Zitadel role
 * `order-<what>`), the role that may order it. A user with only unlock roles
 * (no developer group) sees just the templates those roles unlock -- a test
 * user for one workflow sees exactly that workflow.
 *
 * The value {@link ORDER_ROLE_ANY} (`*`) unlocks a Template for every unlock
 * role: any user holding at least one `order-<what>` group sees it. Only the
 * exact value `*` -- no lists, no globs. It does not reach users without an
 * unlock role; a generic template meant for developers too carries
 * `audience: developers` as well.
 */
export const ORDER_ROLE_ANNOTATION =
  'backstage.stuttgart-things.com/order-role';
export const ORDER_ROLE_ANY = '*';
export const ORDER_ROLE_GROUP_PREFIX = 'group:default/order-';

/**
 * Members of these groups see the general developer templates
 * ({@link AUDIENCE_DEVELOPERS}).
 */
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
 *   annotation -- plus the Templates of their unlock roles; a user with
 *   those but without a developer group sees only them, and every holder of
 *   an unlock role also sees the templates annotated `order-role: *` (see
 *   ORDER_ROLE_ANNOTATION) --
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
      // the role name: group:default/order-vm -> order-vm
      const orderRoles = refs
        .filter(
          ref =>
            ref.startsWith(ORDER_ROLE_GROUP_PREFIX) &&
            ref.length > ORDER_ROLE_GROUP_PREFIX.length,
        )
        .map(ref => ref.slice('group:default/'.length));
      const seesDeveloperTemplates =
        orderRoles.length === 0 ||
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
        ...orderRoles.map(role =>
          catalogConditions.hasAnnotation({
            annotation: ORDER_ROLE_ANNOTATION,
            value: role,
          }),
        ),
        ...(orderRoles.length > 0
          ? [
              catalogConditions.hasAnnotation({
                annotation: ORDER_ROLE_ANNOTATION,
                value: ORDER_ROLE_ANY,
              }),
            ]
          : []),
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
