import {
  AuthorizeResult,
  createPermission,
} from '@backstage/plugin-permission-common';
import { PolicyQueryUser } from '@backstage/plugin-permission-node';
import {
  catalogEntityDeletePermission,
  catalogEntityReadPermission,
} from '@backstage/plugin-catalog-common/alpha';
import {
  taskCancelPermission,
  taskReadPermission,
} from '@backstage/plugin-scaffolder-common/alpha';
import {
  AUDIENCE_ANNOTATION,
  AUDIENCE_DEVELOPERS,
  ORDER_ROLE_ANNOTATION,
  ORDER_ROLE_ANY,
  TemplateAudiencePolicy,
} from './policy';

function userOwning(...ownershipEntityRefs: string[]): PolicyQueryUser {
  // Only info.ownershipEntityRefs is read by the policy.
  return {
    info: { userEntityRef: ownershipEntityRefs[0], ownershipEntityRefs },
  } as unknown as PolicyQueryUser;
}

const notTemplate = {
  not: {
    rule: 'IS_ENTITY_KIND',
    resourceType: 'catalog-entity',
    params: { kinds: ['Template'] },
  },
};
const developerRule = {
  rule: 'HAS_ANNOTATION',
  resourceType: 'catalog-entity',
  params: { annotation: AUDIENCE_ANNOTATION, value: AUDIENCE_DEVELOPERS },
};

/** Orders: readable only when not an order, or owned by one of `refs`. */
const ownOrders = (refs: string[]) => ({
  anyOf: [
    {
      rule: 'IS_ENTITY_OWNER',
      resourceType: 'catalog-entity',
      params: { claims: refs },
    },
    {
      not: {
        rule: 'HAS_SPEC',
        resourceType: 'catalog-entity',
        params: { key: 'type', value: 'machinery-order' },
      },
    },
  ],
});

/** The read decision for a non-platform user: template rules + own orders. */
const allowing = (refs: string[], ...templateRules: object[]) => ({
  result: AuthorizeResult.CONDITIONAL,
  pluginId: 'catalog',
  resourceType: 'catalog-entity',
  conditions: {
    allOf: [{ anyOf: [notTemplate, ...templateRules] }, ownOrders(refs)],
  },
});

describe('TemplateAudiencePolicy', () => {
  const policy = new TemplateAudiencePolicy();
  const read = { permission: catalogEntityReadPermission };

  it('lets platform-team read every entity', async () => {
    const decision = await policy.handle(
      read,
      userOwning(
        'user:default/patrick-hermann-sva',
        'group:default/platform-team',
      ),
    );
    expect(decision).toEqual({ result: AuthorizeResult.ALLOW });
  });

  it('matches the platform group case-insensitively', async () => {
    const decision = await new TemplateAudiencePolicy([
      'group:default/Platform-Team',
    ]).handle(
      read,
      userOwning('user:default/x', 'group:default/platform-team'),
    );
    expect(decision).toEqual({ result: AuthorizeResult.ALLOW });
  });

  it('shows everyone else only non-templates and developer templates', async () => {
    const decision = await policy.handle(
      read,
      userOwning('user:default/dev', 'group:default/guests'),
    );
    expect(decision).toEqual(
      allowing(['user:default/dev', 'group:default/guests'], developerRule),
    );
  });

  it('treats a user without ownership refs, e.g. guest, as a developer', async () => {
    expect(
      await policy.handle(read, userOwning('user:development/guest')),
    ).toEqual(allowing(['user:development/guest'], developerRule));
    expect(await policy.handle(read, undefined)).toEqual(
      allowing([], developerRule),
    );
  });

  describe('unlock roles (order-role)', () => {
    const unlocks = (value: string) => ({
      rule: 'HAS_ANNOTATION',
      resourceType: 'catalog-entity',
      params: { annotation: ORDER_ROLE_ANNOTATION, value },
    });

    it('shows a user with only unlock roles just what they unlock', async () => {
      const refs = [
        'user:default/u',
        'group:default/order-vm',
        'group:default/order-service-repo',
      ];
      expect(await policy.handle(read, userOwning(...refs))).toEqual(
        allowing(
          refs,
          unlocks('order-vm'),
          unlocks('order-service-repo'),
          unlocks(ORDER_ROLE_ANY),
        ),
      );
    });

    it('gives a developer with an unlock role both', async () => {
      const refs = [
        'user:default/u',
        'group:default/guests',
        'group:default/Order-VM',
      ];
      expect(await policy.handle(read, userOwning(...refs))).toEqual(
        allowing(
          ['user:default/u', 'group:default/guests', 'group:default/order-vm'],
          developerRule,
          unlocks('order-vm'),
          unlocks(ORDER_ROLE_ANY),
        ),
      );
    });

    it('ignores a bare order- group', async () => {
      const refs = ['user:default/u', 'group:default/order-'];
      expect(await policy.handle(read, userOwning(...refs))).toEqual(
        allowing(refs, developerRule),
      );
    });
  });

  describe('unlock roles: team and developer groups', () => {
    const unlocks = (value: string) => ({
      rule: 'HAS_ANNOTATION',
      resourceType: 'catalog-entity',
      params: { annotation: ORDER_ROLE_ANNOTATION, value },
    });

    it('does not count a team group as a developer group (biff)', async () => {
      const refs = [
        'user:default/biff',
        'group:default/hill-valley',
        'group:default/order-vm',
      ];
      expect(await policy.handle(read, userOwning(...refs))).toEqual(
        allowing(refs, unlocks('order-vm'), unlocks(ORDER_ROLE_ANY)),
      );
    });

    it('honours configured developer groups', async () => {
      const custom = new TemplateAudiencePolicy(undefined, [
        'group:default/devs',
      ]);
      const refs = [
        'user:default/x',
        'group:default/devs',
        'group:default/order-a',
      ];
      expect(await custom.handle(read, userOwning(...refs))).toEqual(
        allowing(
          refs,
          developerRule,
          unlocks('order-a'),
          unlocks(ORDER_ROLE_ANY),
        ),
      );
    });

    it('treats a beta-* group like no group (developer templates only)', async () => {
      const refs = ['user:default/x', 'group:default/beta-vm-machinery'];
      expect(await policy.handle(read, userOwning(...refs))).toEqual(
        allowing(refs, developerRule),
      );
    });
  });

  describe('template visibility by user', () => {
    type Entity = {
      kind: string;
      metadata: { annotations?: Record<string, string> };
      spec?: Record<string, unknown>;
      relations?: { type: string; targetRef: string }[];
    };

    // Evaluates the conditions the policy returns against an entity, for the
    // catalog rules it uses.
    const matches = (criteria: any, entity: Entity): boolean => {
      if ('allOf' in criteria) {
        return criteria.allOf.every((c: any) => matches(c, entity));
      }
      if ('anyOf' in criteria) {
        return criteria.anyOf.some((c: any) => matches(c, entity));
      }
      if ('not' in criteria) {
        return !matches(criteria.not, entity);
      }
      const { rule, params } = criteria;
      switch (rule) {
        case 'IS_ENTITY_KIND':
          return params.kinds
            .map((k: string) => k.toLocaleLowerCase('en-US'))
            .includes(entity.kind.toLocaleLowerCase('en-US'));
        case 'HAS_ANNOTATION':
          return (
            entity.metadata.annotations?.[params.annotation] === params.value
          );
        case 'HAS_SPEC':
          return entity.spec?.[params.key] === params.value;
        case 'IS_ENTITY_OWNER':
          return (entity.relations ?? []).some(
            r => r.type === 'ownedBy' && params.claims.includes(r.targetRef),
          );
        default:
          throw new Error(`unexpected rule ${rule}`);
      }
    };

    const visible = async (refs: string[] | undefined, entity: Entity) => {
      const decision = await policy.handle(
        read,
        refs ? userOwning(...refs) : undefined,
      );
      if (decision.result !== AuthorizeResult.CONDITIONAL) {
        return decision.result === AuthorizeResult.ALLOW;
      }
      return matches(decision.conditions, entity);
    };

    const template = (annotations: Record<string, string>): Entity => ({
      kind: 'Template',
      metadata: { annotations },
    });
    const templates: Record<string, Entity> = {
      'developer-only': template({
        [AUDIENCE_ANNOTATION]: AUDIENCE_DEVELOPERS,
      }),
      'role-specific': template({ [ORDER_ROLE_ANNOTATION]: 'order-vm' }),
      'other-role': template({ [ORDER_ROLE_ANNOTATION]: 'order-service-repo' }),
      generic: template({
        [AUDIENCE_ANNOTATION]: AUDIENCE_DEVELOPERS,
        [ORDER_ROLE_ANNOTATION]: ORDER_ROLE_ANY,
      }),
      'platform-only': template({}),
      'wildcard-only': template({ [ORDER_ROLE_ANNOTATION]: ORDER_ROLE_ANY }),
      'list-not-wildcard': template({
        [ORDER_ROLE_ANNOTATION]: 'order-vm,*',
      }),
    };
    const users: Record<string, string[] | undefined> = {
      developer: ['user:default/dev', 'group:default/guests'],
      platform: ['user:default/p', 'group:default/platform-team'],
      'order-role-only': ['user:default/o', 'group:default/order-vm'],
      none: undefined,
    };
    // templates each user sees; every other template is hidden
    const sees: Record<string, string[]> = {
      developer: ['developer-only', 'generic'],
      platform: Object.keys(templates),
      'order-role-only': ['role-specific', 'generic', 'wildcard-only'],
      none: ['developer-only', 'generic'],
    };

    it.each(
      Object.keys(users).flatMap(user =>
        Object.keys(templates).map(name => ({
          user,
          name,
          expected: sees[user].includes(name),
        })),
      ),
    )(
      '$user sees $name template: $expected',
      async ({ user, name, expected }) => {
        expect(await visible(users[user], templates[name])).toBe(expected);
      },
    );
  });

  it('honours configured platform groups instead of the default', async () => {
    const custom = new TemplateAudiencePolicy([
      'group:default/team-infrastructure',
    ]);
    expect(
      await custom.handle(
        read,
        userOwning('user:default/a', 'group:default/team-infrastructure'),
      ),
    ).toEqual({ result: AuthorizeResult.ALLOW });
    expect(
      await custom.handle(
        read,
        userOwning('user:default/b', 'group:default/platform-team'),
      ),
    ).toEqual(
      allowing(
        ['user:default/b', 'group:default/platform-team'],
        developerRule,
      ),
    );
  });

  describe('platform-only permissions', () => {
    const names = [
      'catalog.entity.create',
      'catalog.entity.delete',
      'catalog.location.create',
      'catalog.location.delete',
      'scaffolder.template.management',
      'kubernetes.proxy',
      'devtools.administer',
      'devtools.config',
      'devtools.scheduler.trigger',
      'catalog.entities.unprocessed.read',
      'catalog.entities.unprocessed.delete',
      'announcement.entity.create',
      'announcement.entity.update',
      'announcement.entity.delete',
    ];

    it.each(names)('denies %s to developers and guest', async name => {
      const permission = createPermission({ name, attributes: {} });
      for (const user of [
        userOwning('user:default/dev', 'group:default/guests'),
        userOwning('user:development/guest'),
        undefined,
      ]) {
        expect(await policy.handle({ permission }, user)).toEqual({
          result: AuthorizeResult.DENY,
        });
      }
    });

    it.each(names)('allows %s to platform-team', async name => {
      const permission = createPermission({ name, attributes: {} });
      expect(
        await policy.handle(
          { permission },
          userOwning('user:default/p', 'group:default/platform-team'),
        ),
      ).toEqual({ result: AuthorizeResult.ALLOW });
    });

    it('denies the typed catalog delete permission too', async () => {
      expect(
        await policy.handle(
          { permission: catalogEntityDeletePermission },
          userOwning('user:default/dev'),
        ),
      ).toEqual({ result: AuthorizeResult.DENY });
    });
  });

  describe('scaffolder tasks', () => {
    it.each([taskReadPermission, taskCancelPermission])(
      'limits $name to own tasks for developers',
      async permission => {
        expect(
          await policy.handle(
            { permission },
            userOwning('user:default/dev', 'group:default/guests'),
          ),
        ).toEqual({
          result: AuthorizeResult.CONDITIONAL,
          pluginId: 'scaffolder',
          resourceType: 'scaffolder-task',
          conditions: {
            rule: 'IS_TASK_OWNER',
            resourceType: 'scaffolder-task',
            params: { createdBy: ['user:default/dev'] },
          },
        });
      },
    );

    it('denies tasks to a caller without a user ref', async () => {
      expect(
        await policy.handle({ permission: taskReadPermission }, undefined),
      ).toEqual({ result: AuthorizeResult.DENY });
    });

    it('lets platform-team read and cancel every task', async () => {
      const platform = userOwning(
        'user:default/p',
        'group:default/platform-team',
      );
      for (const permission of [taskReadPermission, taskCancelPermission]) {
        expect(await policy.handle({ permission }, platform)).toEqual({
          result: AuthorizeResult.ALLOW,
        });
      }
    });
  });

  it('leaves every other permission allowed, as under allow-all', async () => {
    const dev = userOwning('user:default/dev');
    for (const name of [
      'scaffolder.task.create',
      'scaffolder.action.execute',
      'catalog.entity.refresh',
      'kubernetes.resources.read',
    ]) {
      expect(
        await policy.handle(
          { permission: createPermission({ name, attributes: {} }) },
          dev,
        ),
      ).toEqual({ result: AuthorizeResult.ALLOW });
    }
  });
});
