import { LoggerService } from '@backstage/backend-plugin-api';
import {
  asOwnerRef,
  CLAIM_OWNER_ANNOTATION,
  CLAIM_REQUESTED_BY_ANNOTATION,
  MachineryResource,
  ORDER_ID_ANNOTATION,
  orderEntityName,
} from './machinery';

/**
 * Owner of VM entities from the machinery claims that built them
 * (sthings-backstage#338). A VM from a hypervisor inventory is owned by
 * whoever its claim was ordered for, like the claim's `<claim>-order` entity,
 * so it shows under "Owned" too. VMs without a matching claim keep the
 * provider's configured owner.
 */

/** Annotation some claims may carry with the hypervisor VM name. */
export const CLAIM_VM_NAME_ANNOTATION = 'stuttgart-things.com/vm-name';

/** On the VM entity: the claim that built it, `<kind>/<namespace>/<name>`. */
export const VM_CLAIM_ANNOTATION = 'machinery.stuttgart-things.com/claim';

/**
 * The VM source a claim kind builds on, as `VmRecord.cloud` names it:
 * `NativeProxmoxVM` -> `proxmox`, `NativeVsphereVM` -> `vsphere`, a kind with
 * `Harvester` -> `harvester`. Undefined for other kinds.
 */
export function claimCloud(kind: string): string | undefined {
  const k = kind.toLowerCase();
  return ['proxmox', 'vsphere', 'harvester'].find(c => k.includes(c));
}

/**
 * The hypervisor name of the VM a claim builds: `spec.vm.name` when machinery
 * returns it, else the claim's `stuttgart-things.com/vm-name` annotation, else
 * the claim name without its `-vm` suffix (create-vm names the claim of VM
 * `<vm>` `<vm>-vm`; a name without the suffix is taken as it is).
 */
export function claimVmName(claim: MachineryResource): string | undefined {
  const fromSpec = claim.spec?.vm?.name;
  if (typeof fromSpec === 'string' && fromSpec.trim()) return fromSpec.trim();
  const fromAnnotation = claim.annotations?.[CLAIM_VM_NAME_ANNOTATION]?.trim();
  if (fromAnnotation) return fromAnnotation;
  const name = claim.name?.trim();
  if (!name) return undefined;
  return name.endsWith('-vm') && name.length > 3 ? name.slice(0, -3) : name;
}

/** The claim a VM was built from, as far as the VM entity needs it. */
export interface VmClaim {
  /** Entity ref of the owner: claim owner, else requester. */
  owner: string;
  kind: string;
  name: string;
  namespace: string;
  /** Name of the claim's order entity (`<claim>-order`). */
  orderEntity: string;
  /** machinery-order-service order ID, for orders placed through it. */
  orderId?: string;
}

/**
 * Claims by the VM they built (cloud and VM name). Only claims that name an
 * owner (`stuttgart-things.com/owner`, else `requested-by`) count. A VM that
 * two such claims match gets no owner from them, with a warning: guessing
 * could hand a VM to the wrong person.
 */
export class ClaimOwnerIndex {
  private readonly byVm = new Map<string, VmClaim | 'ambiguous'>();

  constructor(claims: MachineryResource[], logger?: LoggerService) {
    for (const claim of claims) {
      const cloud = claimCloud(claim.kind ?? '');
      const vm = claimVmName(claim);
      if (!cloud || !vm) continue;
      const ann = claim.annotations ?? {};
      const owner =
        asOwnerRef(ann[CLAIM_OWNER_ANNOTATION]) ??
        asOwnerRef(ann[CLAIM_REQUESTED_BY_ANNOTATION]);
      if (!owner) continue;
      const key = ClaimOwnerIndex.key(cloud, vm);
      const found: VmClaim = {
        owner,
        kind: claim.kind,
        name: claim.name,
        namespace: claim.namespace ?? 'default',
        orderEntity: orderEntityName(claim),
        ...(ann[ORDER_ID_ANNOTATION]?.trim()
          ? { orderId: ann[ORDER_ID_ANNOTATION].trim() }
          : {}),
      };
      const had = this.byVm.get(key);
      if (had === undefined) {
        this.byVm.set(key, found);
      } else if (had !== 'ambiguous' && !sameClaim(had, found)) {
        this.byVm.set(key, 'ambiguous');
        logger?.warn(
          `VM ${vm} (${cloud}) matches the claims ${claimRef(had)} and ${claimRef(found)}; its entity keeps the default owner`,
        );
      }
    }
  }

  private static key(cloud: string, vm: string) {
    return `${cloud}/${vm.toLowerCase()}`;
  }

  /** The claim that built VM `vm` of `cloud`, if exactly one did. */
  lookup(cloud: string, vm: string): VmClaim | undefined {
    const hit = this.byVm.get(ClaimOwnerIndex.key(cloud, vm));
    return hit === 'ambiguous' ? undefined : hit;
  }
}

/** `<kind>/<namespace>/<name>`. */
export function claimRef(c: Pick<VmClaim, 'kind' | 'namespace' | 'name'>) {
  return `${c.kind}/${c.namespace}/${c.name}`;
}

function sameClaim(a: VmClaim, b: VmClaim) {
  return claimRef(a) === claimRef(b) && a.owner === b.owner;
}

/**
 * A claim source that remembers its last successful list. The order provider
 * lists through it on its own schedule; VM providers take that list while it
 * is fresh, list themselves when it is not, and fall back to the last list
 * when listing fails, so a machinery outage does not flip VM owners back.
 */
export class CachedClaimSource {
  private last?: { claims: MachineryResource[]; at: number };

  constructor(
    private readonly source: { listClaims(): Promise<MachineryResource[]> },
    private readonly now: () => number = Date.now,
  ) {}

  /** Lists from machinery; throws on failure (the order provider's path). */
  async listClaims(): Promise<MachineryResource[]> {
    const claims = await this.source.listClaims();
    this.last = { claims, at: this.now() };
    return claims;
  }

  /**
   * The claims, at most maxAgeMs old if machinery answers; else the last list
   * (undefined if there never was one). The error is passed to onError.
   */
  async recentClaims(
    maxAgeMs: number,
    onError?: (e: Error) => void,
  ): Promise<MachineryResource[] | undefined> {
    if (this.last && this.now() - this.last.at <= maxAgeMs) {
      return this.last.claims;
    }
    try {
      return await this.listClaims();
    } catch (e) {
      onError?.(e as Error);
      return this.last?.claims;
    }
  }
}
