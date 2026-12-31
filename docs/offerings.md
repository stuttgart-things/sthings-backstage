# Offerings

`/offerings` (sidebar: **Offerings**, home page toolkit) is a curated entry
into the platform: what you can order, operate and learn, grouped by phase or
topic. It is fed by catalog entities, so a team adds an offering with a
YAML file, not a code change.

## Schema

An offering is a `Resource` with `spec.type: offering`:

```yaml
apiVersion: backstage.io/v1alpha1
kind: Resource
metadata:
  name: offering-order-vm
  title: Order a VM # card title
  description: A virtual machine on Proxmox, vSphere or Harvester.
  annotations:
    backstage.stuttgart-things.com/offering-group: Order # section
    backstage.stuttgart-things.com/offering-order: '10' # sort key
    backstage.stuttgart-things.com/offering-icon: vm # icon key
  links: # buttons; the first is the primary one
    - url: portal:/create
      title: Order
    - url: portal:/catalog?filters[kind]=resource&filters[type]=vm
      title: My VMs
spec:
  type: offering
  owner: group:default/platform-team
```

| Field            | Effect                                                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `offering-group` | Section the card appears in. Without it: **Other**, listed last.                                                              |
| `offering-order` | Lower comes first, within a section and for the sections (by their first card). Without it: after the ordered ones, by title. |
| `offering-icon`  | `vm`, `cluster`, `claim`, `order`, `docs`, `storage`, `tools`, `learn`; anything else shows a star.                           |
| `links`          | Buttons on the card. Internal paths (`/create`, `/docs/...`, `/catalog?...`) and full URLs both work.                         |

Every card also has **Details**, the offering's catalog page.

## Where offerings live

The platform's own offerings are per instance, each registered as the
Location `sthings-backstage-offerings` in that instance's catalog index
(backstage-resources#92):

| Instance                   | File                                                                      | Catalog index                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| sthings-dev (LabUL, LabDA) | [`catalog/offerings.yaml`](../catalog/offerings.yaml)                     | [`services/sthings-dev/catalog-index.yaml`](https://github.com/stuttgart-things/backstage-resources/blob/main/services/sthings-dev/catalog-index.yaml)             |
| sthings-harvester          | [`catalog/offerings-harvester.yaml`](../catalog/offerings-harvester.yaml) | [`services/sthings-harvester/catalog-index.yaml`](https://github.com/stuttgart-things/backstage-resources/blob/main/services/sthings-harvester/catalog-index.yaml) |

LabUL also loads [`catalog/offerings-labul.yaml`](../catalog/offerings-labul.yaml)
(Location `sthings-backstage-offerings-labul` in
[`services/sthings-labul/catalog-index.yaml`](https://github.com/stuttgart-things/backstage-resources/blob/main/services/sthings-labul/catalog-index.yaml)):
offerings only LabUL has: the Micro-VM and the LLM key. Its names must not repeat one
of `offerings.yaml`.

The dev and Harvester files use the same entity names; each instance loads
only one of the two. Link
only templates the instance has: a button to a missing template leads to
an empty page.
Not in `app-config.yaml`: the deployed instances load only their mounted
config files, never the image's `app-config.yaml`. A team can keep its
own offerings in its repository and register that file like any other
catalog file; the owner should be the team's group.

To link straight to one scaffolder template, use
`portal:/create/templates/default/<template-name>`.

Form fields can be set in the link with `?formData=<URL-encoded JSON>`. The
Micro-VM offering picks its template in "Order from catalog" that way:
`?formData=%7B%22template%22%3A%22micro-vm%22%7D` is `{"template":"micro-vm"}`.
A template the user may not order is dropped by the form.

`portal:/orders?template=<name>` opens My orders with only the orders of that
template. Cancelled and removed orders are hidden there until "Show closed". `view=team` shows the orders for the user's
teams, `view=all` every order the user may see. "My teams" needs an order
service that knows `?team=true` (after v0.43.0); an older one shows all.

The Links card on the offering's own catalog page shows `portal:` links as
they are; use the buttons on `/offerings`.
