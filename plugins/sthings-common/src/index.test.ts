import {
  DEFAULT_PLATFORM_GROUPS,
  isPlatformUser,
  MANAGEMENT_CLUSTER_PLACED_BY_SERVICE,
} from './index';

describe('isPlatformUser', () => {
  it('matches a platform group, case-insensitively', () => {
    expect(
      isPlatformUser(['user:default/a', 'group:default/Platform-Team']),
    ).toBe(true);
    expect(DEFAULT_PLATFORM_GROUPS).toEqual(['group:default/platform-team']);
  });

  it('is false without a platform group', () => {
    expect(isPlatformUser(['user:default/a', 'group:default/dev'])).toBe(false);
    expect(isPlatformUser([])).toBe(false);
  });

  it('uses the given groups instead of the default', () => {
    expect(
      isPlatformUser(['group:default/admins'], ['group:default/admins']),
    ).toBe(true);
    expect(
      isPlatformUser(['group:default/platform-team'], ['group:default/admins']),
    ).toBe(false);
  });
});

describe('MANAGEMENT_CLUSTER_PLACED_BY_SERVICE', () => {
  it('is no valid cluster name', () => {
    expect(MANAGEMENT_CLUSTER_PLACED_BY_SERVICE).not.toMatch(
      /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/,
    );
  });
});
