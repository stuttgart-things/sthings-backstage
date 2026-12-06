/**
 * The platform groups of the permission policy (template-audience): their
 * members see every template and may do everything. The backend policy
 * enforces it; the app reads the same groups only for convenience, e.g. to
 * offer the management cluster picker to platform users only.
 */

/** Config key of the platform groups (a list of group entity refs). */
export const PLATFORM_GROUPS_CONFIG =
  'permission.templateAudience.platformGroups';

/** The platform groups when {@link PLATFORM_GROUPS_CONFIG} is unset. */
export const DEFAULT_PLATFORM_GROUPS = ['group:default/platform-team'];

const normalize = (ref: string) => ref.toLocaleLowerCase('en-US');

/**
 * Whether a user with these ownership refs (the user and their groups) is
 * a member of one of the platform groups. Refs compare case-insensitively.
 */
export function isPlatformUser(
  ownershipEntityRefs: readonly string[],
  platformGroups: readonly string[] = DEFAULT_PLATFORM_GROUPS,
): boolean {
  const groups = new Set(platformGroups.map(normalize));
  return ownershipEntityRefs.some(ref => groups.has(normalize(ref)));
}
