import { SchedulerServiceTaskScheduleDefinitionConfig } from '@backstage/backend-plugin-api';

export interface Config {
  catalog?: {
    providers?: {
      /**
       * VM inventories to mirror into the catalog, keyed by provider id
       * (e.g. `proxmox-labul`). Each entry becomes one entity provider that
       * owns exactly the VMs its source returns.
       */
      /**
       * Live facts (version, nodes, size, status) for existing `Resource`
       * entities of type `kubernetes-cluster`, keyed by entity name (e.g.
       * `machinery-cluster`). Opt-in per cluster; clusters not listed stay
       * as their catalog-info.yaml says. Asked every 5 minutes.
       */
      sthingsClusters?: {
        [entityName: string]: {
          /** Kubernetes API, e.g. https://10.100.136.121:6443 */
          endpoint: string;
          /**
           * Bearer token of a ServiceAccount that may get/list nodes.
           * @visibility secret
           */
          token: string;
          /** PEM to trust for this endpoint, usually the cluster CA. */
          caCert?: string;
          /**
           * Also list Flux Kustomizations/HelmReleases and Argo CD
           * Applications (needs get/list on them). Default true; APIs that
           * are not installed are skipped.
           */
          deployments?: boolean;
          /**
           * Add every hostname of the cluster's Gateway API HTTPRoutes to the
           * entity's links (needs get/list on httproutes). Default true;
           * skipped when the Gateway API is not installed.
           */
          routes?: boolean;
        };
      };
      sthingsVms?: {
        [providerId: string]: {
          /** Inventory backend. */
          type: 'proxmox' | 'vsphere' | 'harvester' | 'machinery';
          /**
           * API base URL: Proxmox, e.g. https://ul-pve01.labul.sva.de:8006,
           * vCenter, e.g. https://10.100.135.50, or the Kubernetes API of a
           * Harvester cluster, e.g. https://harvester.sthings.lab:6443
           */
          endpoint: string;
          /** proxmox: only VMs in this Proxmox pool are ours. */
          pool?: string;
          /** proxmox: API token id, e.g. `backstage@pve!catalog` (PVEAuditor is enough). */
          tokenId?: string;
          /**
           * proxmox: API token secret.
           * @visibility secret
           */
          tokenSecret?: string;
          /**
           * vsphere: inventory path of the VM folder, subfolders included, e.g.
           * `NetApp-HCI-Datacenter/vm/stuttgart-things`.
           */
          folder?: string;
          /** vsphere: vCenter user; the Read-only role on the folder is enough. */
          username?: string;
          /**
           * vsphere: password of `username`.
           * @visibility secret
           */
          password?: string;
          /**
           * vsphere: vim25 API version sent in SOAPAction. Defaults to
           * `7.0.3.0`; vCenter 8 answers it as well.
           */
          apiVersion?: string;
          /**
           * harvester: bearer token of a ServiceAccount that may get/list
           * kubevirt.io virtualmachines and virtualmachineinstances.
           * @visibility secret
           */
          token?: string;
          /** harvester: only these namespaces; unset means every namespace. */
          namespaces?: string[];
          /**
           * harvester: UI base URL for the entity link, e.g. https://harvester.sthings.lab.
           * machinery: base URL of the machinery UI for the status link;
           * defaults to `endpoint`.
           */
          uiUrl?: string;
          /**
           * machinery: claim kinds that are orders. Defaults to
           * `NativeVsphereVM`, `NativeProxmoxVM`. Only claims with a
           * `stuttgart-things.com/source-path` annotation count.
           */
          kinds?: string[];
          /**
           * machinery: repository the claims live in, for the order link.
           * Defaults to https://github.com/stuttgart-things/stuttgart-things.
           */
          repoUrl?: string;
          /**
           * PEM to trust for this endpoint instead of the Node trust store.
           * Can be the server's own self-signed certificate (pinning), e.g.
           * Proxmox's default node certificate when its CA is not at hand,
           * or (machinery) the Vault PKI CA of an instance in another lab.
           */
          caCert?: string;
          /**
           * VM names (as the source reports them) to leave out, e.g.
           * `ubuntu26-base-*`. `*` matches any run of characters. For VMs whose
           * entity is written elsewhere -- a catalog-info.yaml from a Scaffolder
           * template -- and for templates nobody can delete.
           */
          exclude?: string[];
          /**
           * VM sources: take a VM's owner from the machinery claim that built
           * it (claim owner, else requester; sthings-backstage#338). Default
           * true; VMs without a claim keep `owner`.
           */
          ownerFromClaims?: boolean;
          /**
           * VM sources: the `type: machinery` providers whose claims are read
           * for the owner. Default: all of them.
           */
          claimProviders?: string[];
          /** System entity the VMs belong to, e.g. `labul`. */
          system: string;
          /** Owner entity ref. Defaults to `team-infrastructure`. */
          owner?: string;
          /** Lifecycle. Defaults to `production`. */
          lifecycle?: string;
          /** Defaults to every 10 minutes with a 2 minute timeout. */
          schedule?: SchedulerServiceTaskScheduleDefinitionConfig;
        };
      };
    };
  };

  /** Live VM info on the entity page (vm-info plugin, sthings-backstage#244). */
  vmInfo?: {
    /**
     * Seconds one answer is reused before the hypervisor is asked again.
     * Default 30.
     */
    cacheSeconds?: number;
  };
}
