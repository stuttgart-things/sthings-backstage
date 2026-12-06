/**
 * Value of the management cluster form field when the order service places
 * the order: users who do not pick the cluster themselves. The scaffolder
 * action `machinery-order:create` sends no `managementCluster` for it, so the
 * service chooses the cluster. Not a valid cluster name (it has spaces), so
 * it cannot be mistaken for one, and readable on the form's review page.
 */
export const MANAGEMENT_CLUSTER_PLACED_BY_SERVICE =
  'placed by the order service';
