import { Entity } from '@backstage/catalog-model';

/**
 * Version of the inventory text built here; part of each inventory
 * document's hash, so changing the format re-embeds only the inventory.
 */
export const INVENTORY_FORMAT_VERSION = 3;

/** Id of the document with the counts of all kinds and types. */
export const INVENTORY_OVERVIEW = 'overview';

/** Same default as Roadie's text splitter (ai.embeddings.chunkSize). */
export const DEFAULT_INVENTORY_CHUNK_SIZE = 1000;

/**
 * Groups of up to this many entities are also named in the overview
 * (ragAi.indexing.inventoryInlineNames).
 */
export const DEFAULT_INVENTORY_INLINE_NAMES = 10;

export type InventoryOptions = {
  /**
   * Name the entities of each kind/type group of up to this many entities
   * in the overview too, so one retrieved overview chunk answers "which"
   * for small groups; 0: counts only. Never for count-only kinds (Users).
   */
  inlineNames?: number;
  /**
   * Chunk size (ai.embeddings.chunkSize): names are added to the overview,
   * smallest groups first, only while the whole overview (header included)
   * stays within one chunk. The counts are always there.
   */
  chunkSize?: number;
  /**
   * Tags (metadata.tags) that get their own lists per kind and type, e.g.
   * the platform an entity runs on, so "which VMs run on X" finds one
   * document with all of them (ragAi.indexing.inventoryTags). Never for
   * count-only kinds (Users).
   */
  tags?: string[];
};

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
  /**
   * Overview: the kind of each item, named in the header of each part when
   * the overview has to be split.
   */
  labels?: string[];
  /** Separator of the items in a chunk. */
  separator: string;
};

/**
 * A type or tag on one line and in lower case, without the characters that
 * structure the overview (`[ ] , :`); '' for anything but a string.
 */
export function inventoryLabel(value: unknown): string {
  return typeof value === 'string'
    ? value
        .replace(/[[\],:]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
    : '';
}

/** spec.type as an inventory label, '' when there is none. */
function typeOf(entity: Entity): string {
  return inventoryLabel(entity.spec?.type);
}

/** `name`, or `namespace/name` outside the default namespace. */
function shortRef(entity: Entity): string {
  const namespace = entity.metadata.namespace ?? 'default';
  return namespace === 'default'
    ? entity.metadata.name
    : `${namespace}/${entity.metadata.name}`;
}

/** Same length as a real date, to size the overview header. */
const DATE_PLACEHOLDER = '0000-00-00';

const byText = (a: string, b: string) => a.localeCompare(b, 'en');

/**
 * The inventory documents of a catalog: one overview with the counts per kind
 * and type, one list per kind and spec.type (kinds without types: per kind)
 * and, for each wanted tag, one list per kind and type with that tag. Sorted,
 * so the same catalog gives the same documents.
 */
export function buildInventory(
  entities: Entity[],
  {
    inlineNames = DEFAULT_INVENTORY_INLINE_NAMES,
    chunkSize = DEFAULT_INVENTORY_CHUNK_SIZE,
    tags = [],
  }: InventoryOptions = {},
): InventoryDoc[] {
  const wanted = [...new Set(tags.map(inventoryLabel).filter(Boolean))].sort(
    byText,
  );
  // kind (lower case) -> type -> tag -> names, for the wanted tags
  const tagged = new Map<string, Map<string, Map<string, string[]>>>();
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
    const entityTags = new Set(
      (Array.isArray(entity.metadata.tags) ? entity.metadata.tags : []).map(
        inventoryLabel,
      ),
    );
    for (const tag of wanted.filter(t => entityTags.has(t))) {
      if (!tagged.has(lower)) {
        tagged.set(lower, new Map());
      }
      const byType = tagged.get(lower)!;
      if (!byType.has(type)) {
        byType.set(type, new Map());
      }
      const byTag = byType.get(type)!;
      byTag.set(tag, [...(byTag.get(tag) ?? []), shortRef(entity)]);
    }
  }

  type Group = { kind: string; label: string; names: string[] };
  type KindLine = {
    kind: string;
    count: number;
    typed: boolean;
    groups: Group[];
  };
  const docs: InventoryDoc[] = [];
  const lines: KindLine[] = [];
  // tag -> [`<Kind>[ type <t>| without type]`, count] per group with the tag
  const tagCounts = new Map<string, [string, number][]>();
  let total = 0;
  for (const lower of [...kinds.keys()].sort(byText)) {
    const { kind, types } = kinds.get(lower)!;
    const typeNames = [...types.keys()].sort(byText);
    const count = typeNames.reduce((n, t) => n + types.get(t)!.length, 0);
    total += count;
    for (const names of types.values()) {
      names.sort(byText);
    }
    const typed = typeNames.filter(Boolean);
    // the untyped group last
    const groups: Group[] = typed.map(t => ({
      kind,
      label: `type ${t}`,
      names: types.get(t)!,
    }));
    if (types.has('')) {
      groups.push({
        kind,
        label: typed.length ? 'without type' : '',
        names: types.get('')!,
      });
    }
    lines.push({ kind, count, typed: typed.length > 0, groups });
    if (COUNT_ONLY_KINDS.has(lower)) {
      continue;
    }
    for (const type of typeNames) {
      const names = types.get(type)!;
      const id = type ? `kind:${kind}/type:${type}` : `kind:${kind}`;
      const without = typed.length ? ' without type' : '';
      const subject = type
        ? `${kind} entities of type ${type}`
        : `${kind} entities${without}`;
      docs.push({
        id,
        subject,
        total: names.length,
        items: names,
        separator: ', ',
      });
      for (const [tag, tagNames] of [
        ...(tagged.get(lower)?.get(type) ?? new Map<string, string[]>()),
      ].sort(([a], [b]) => byText(a, b))) {
        tagNames.sort(byText);
        docs.push({
          id: `${id}/tag:${tag}`,
          subject: `${subject} with tag ${tag}`,
          total: tagNames.length,
          items: tagNames,
          separator: ', ',
        });
        tagCounts.set(tag, [
          ...(tagCounts.get(tag) ?? []),
          [`${kind}${type ? ` type ${type}` : without}`, tagNames.length],
        ]);
      }
    }
  }
  if (lines.length === 0) {
    return [];
  }

  const named = new Set<Group>();
  // Per-tag counts, added only where the overview stays one chunk.
  const tagLines: [string, string][] = [];
  const part = (g: Group) =>
    `${g.label ? `${g.label}: ` : ''}${g.names.length}${
      named.has(g) ? ` [${g.names.join(', ')}]` : ''
    }`;
  const overview = (): InventoryDoc => ({
    id: INVENTORY_OVERVIEW,
    subject: `number of catalog entities per kind and type${
      tagLines.length ? ' (and per tag)' : ''
    }${
      inlineNames > 0
        ? `, with the names of groups of up to ${inlineNames} in brackets where they fit`
        : ''
    }`,
    total,
    items: [
      ...lines.map(l =>
        l.typed
          ? `${l.kind}: ${l.count} (${l.groups.map(part).join(', ')})`
          : `${l.kind}: ${part(l.groups[0])}`,
      ),
      ...tagLines.map(([, line]) => line),
    ],
    labels: [...lines.map(l => l.kind), ...tagLines.map(([label]) => label)],
    separator: '\n',
  });
  // Kind counts always; then names of the smallest groups first, while the
  // overview stays one chunk.
  const fits = () =>
    inventoryChunks(overview(), DATE_PLACEHOLDER, Infinity)[0].length <=
    chunkSize;
  const candidates = lines
    .filter(l => !COUNT_ONLY_KINDS.has(l.kind.toLowerCase()))
    .flatMap(l => l.groups)
    .filter(g => g.names.length <= inlineNames)
    .sort(
      (a, b) =>
        a.names.length - b.names.length ||
        byText(a.kind, b.kind) ||
        byText(a.label, b.label),
    );
  for (const group of candidates) {
    named.add(group);
    if (!fits()) {
      named.delete(group);
      break;
    }
  }
  // Then the tag counts, each where it still fits: the tag lists have
  // their own documents with totals, the names came first.
  for (const tag of wanted) {
    const counts = tagCounts.get(tag);
    if (!counts) {
      continue;
    }
    const n = counts.reduce((sum, [, count]) => sum + count, 0);
    const per = counts.map(([group, count]) => `${group}: ${count}`);
    tagLines.push([`tag ${tag}`, `Tag ${tag}: ${n} (${per.join(', ')})`]);
    if (!fits()) {
      tagLines.pop();
    }
  }
  return [overview(), ...docs];
}

/**
 * The chunks of an inventory document. Every chunk starts with a header that
 * names the group and its total, so a list split across chunks still says
 * how many there are, e.g.
 * `Catalog inventory, count and complete list of Resource entities of type
 * vm: 37 in total (inventory last changed 2026-12-04). Part 1 of 2, items
 * 1-25:` followed by the names. Items are packed up to `chunkSize`
 * characters (at least one per chunk); the header comes on top. A split
 * overview names the kinds of each part instead of the item range.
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

  const subject =
    doc.id === INVENTORY_OVERVIEW
      ? `Catalog inventory overview, ${doc.subject}: ${doc.total} entities in total`
      : `Catalog inventory, count and complete list of ${doc.subject}: ${doc.total} in total`;
  let first = 1;
  return parts.map((items, i) => {
    const which = doc.labels
      ? `: ${doc.labels.slice(first - 1, first - 1 + items.length).join(', ')}`
      : `, items ${first}-${first + items.length - 1}:`;
    const range =
      parts.length > 1 ? ` Part ${i + 1} of ${parts.length}${which}` : '';
    first += items.length;
    return `${subject} (inventory last changed ${changedOn}).${range}\n${items.join(
      doc.separator,
    )}`;
  });
}

/** What an inventory document's hash covers: everything but the date. */
export function inventoryHashContent(doc: InventoryDoc): unknown {
  return [`inventory-v${INVENTORY_FORMAT_VERSION}`, doc];
}
