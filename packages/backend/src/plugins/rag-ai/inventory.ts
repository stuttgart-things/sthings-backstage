import { Entity } from '@backstage/catalog-model';

/**
 * Version of the inventory text built here; part of each inventory
 * document's hash, so changing the format re-embeds only the inventory.
 */
export const INVENTORY_FORMAT_VERSION = 2;

/** Id of the document with the counts of all kinds and types. */
export const INVENTORY_OVERVIEW = 'overview';

/** Same default as Roadie's text splitter (ai.embeddings.chunkSize). */
export const DEFAULT_INVENTORY_CHUNK_SIZE = 1000;

/**
 * Locations are catalog plumbing (where entities are read from): nobody
 * asks for them, so they are neither counted nor listed.
 */
const SKIPPED_KINDS = new Set(['location']);
/**
 * Users are counted in the overview, but not listed: usually synced from the
 * identity provider, many and not what questions about the platform are
 * about. Groups (teams) are few and listed.
 */
const COUNT_ONLY_KINDS = new Set(['user']);

/**
 * A synthetic document listing catalog entities, so that "how many" and
 * "which" questions find one chunk with the full count instead of counting
 * the handful of entity chunks a question retrieves.
 */
export type InventoryDoc = {
  /**
   * Stable id: `kind:<Kind>` or `kind:<Kind>/type:<type>` for a group,
   * `overview` for the counts (the prefixes keep a kind named "overview"
   * apart). Stored as `metadata.inventory` of its chunks.
   */
  id: string;
  /** What the header says the document is about. */
  subject: string;
  /** Entities counted. */
  total: number;
  /** Entity names (group) or `<Kind>: <count> (...)` lines (overview). */
  items: string[];
  /** Separator of the items in a chunk. */
  separator: string;
};

/** spec.type on one line and in lower case, '' when there is none. */
function typeOf(entity: Entity): string {
  const type = entity.spec?.type;
  return typeof type === 'string'
    ? type.replace(/\s+/g, ' ').trim().toLowerCase()
    : '';
}

/** `name`, or `namespace/name` outside the default namespace. */
function shortRef(entity: Entity): string {
  const namespace = entity.metadata.namespace ?? 'default';
  return namespace === 'default'
    ? entity.metadata.name
    : `${namespace}/${entity.metadata.name}`;
}

const byText = (a: string, b: string) => a.localeCompare(b, 'en');

/**
 * The inventory documents of a catalog: one overview with the counts per kind
 * and type, and one list per kind and spec.type (kinds without types: per
 * kind). Sorted, so the same catalog gives the same documents.
 */
export function buildInventory(entities: Entity[]): InventoryDoc[] {
  // kind (lower case) -> type -> names. Kinds and types are matched
  // case-insensitively; a kind is spelled as its first spelling in sort
  // order, so the documents do not depend on the catalog order.
  const kinds = new Map<
    string,
    { kind: string; types: Map<string, string[]> }
  >();
  for (const entity of entities) {
    const lower = entity.kind.toLowerCase();
    if (SKIPPED_KINDS.has(lower)) {
      continue;
    }
    const group = kinds.get(lower);
    if (!group) {
      kinds.set(lower, { kind: entity.kind, types: new Map() });
    } else if (entity.kind < group.kind) {
      group.kind = entity.kind;
    }
    const { types } = kinds.get(lower)!;
    const type = typeOf(entity);
    types.set(type, [...(types.get(type) ?? []), shortRef(entity)]);
  }

  const docs: InventoryDoc[] = [];
  const overview: string[] = [];
  let total = 0;
  for (const lower of [...kinds.keys()].sort(byText)) {
    const { kind, types } = kinds.get(lower)!;
    const typeNames = [...types.keys()].sort(byText);
    const count = typeNames.reduce((n, t) => n + types.get(t)!.length, 0);
    total += count;
    const perType = typeNames
      .filter(Boolean)
      .map(t => `type ${t}: ${types.get(t)!.length}`);
    if (perType.length > 0 && types.has('')) {
      perType.push(`without type: ${types.get('')!.length}`);
    }
    overview.push(
      `${kind}: ${count}${perType.length ? ` (${perType.join(', ')})` : ''}`,
    );
    if (COUNT_ONLY_KINDS.has(lower)) {
      continue;
    }
    for (const type of typeNames) {
      const names = types.get(type)!.sort(byText);
      docs.push({
        id: type ? `kind:${kind}/type:${type}` : `kind:${kind}`,
        subject: type
          ? `${kind} entities of type ${type}`
          : `${kind} entities${perType.length ? ' without type' : ''}`,
        total: names.length,
        items: names,
        separator: ', ',
      });
    }
  }
  if (overview.length === 0) {
    return [];
  }
  return [
    {
      id: INVENTORY_OVERVIEW,
      subject: 'number of catalog entities per kind and type',
      total,
      items: overview,
      separator: '\n',
    },
    ...docs,
  ];
}

/**
 * The chunks of an inventory document. Every chunk starts with a header that
 * names the group and its total, so a list split across chunks still says
 * how many there are, e.g.
 * `Catalog inventory, count and complete list of Resource entities of type
 * vm: 37 in total (inventory last changed 2026-12-04). Part 1 of 2, items
 * 1-25:` followed by the names. Items are packed up to `chunkSize`
 * characters (at least one per chunk); the header comes on top.
 */
export function inventoryChunks(
  doc: InventoryDoc,
  changedOn: string,
  chunkSize: number,
): string[] {
  const parts: string[][] = [];
  let current: string[] = [];
  let length = 0;
  for (const item of doc.items) {
    const added = (current.length ? doc.separator.length : 0) + item.length;
    if (current.length > 0 && length + added > chunkSize) {
      parts.push(current);
      current = [];
      length = 0;
    }
    length += (current.length ? doc.separator.length : 0) + item.length;
    current.push(item);
  }
  parts.push(current);

  const what =
    doc.id === INVENTORY_OVERVIEW
      ? `Catalog inventory overview, ${doc.subject}: ${doc.total} entities in total`
      : `Catalog inventory, count and complete list of ${doc.subject}: ${doc.total} in total`;
  let first = 1;
  return parts.map((items, i) => {
    const range =
      parts.length > 1
        ? ` Part ${i + 1} of ${parts.length}, items ${first}-${
            first + items.length - 1
          }:`
        : '';
    first += items.length;
    return `${what} (inventory last changed ${changedOn}).${range}\n${items.join(
      doc.separator,
    )}`;
  });
}

/** What an inventory document's hash covers: everything but the date. */
export function inventoryHashContent(doc: InventoryDoc): unknown {
  return [`inventory-v${INVENTORY_FORMAT_VERSION}`, doc];
}
