# sthings-backstage


<div align="center">
  <p>
    <img src="https://github.com/stuttgart-things/docs/blob/main/hugo/sthings-backstage.jpg" alt="sthings" width="450" />
  </p>
  <p>
    <strong>[An Internal Developer Portal]</strong> - built on Backstage for stuttgart-things.

  </p>
</div>


## Overview

sthings-backstage provides a centralized platform for managing software development across the organization, featuring:

- **Software Catalog** - Centralized registry for services and components
- **TechDocs** - Technical documentation managed as code
- **Software Templates** - Scaffolding system for creating new projects
- **Kubernetes Integration** - Visibility and management of Kubernetes clusters
- **GitHub Integration** - Authentication, catalog import, and scaffolder actions
- **GitHub Scaffolder Module** - Extended GitHub actions for software templates
- **Claim Machinery Plugin** - Integration with Claim Machinery API for dynamic claim templates
- **Claim Registry Plugin** - Scaffolder extensions for browsing and deleting claims via GitHub PRs
- **YAML Utils Module** - Scaffolder action for parsing workspace YAML files in template workflows
- **GitHub Actions Plugin** - CI/CD visibility for GitHub Actions workflow runs on entity pages
- **Unified Search** - Cross-entity search functionality
- **RAG-AI** - Ask questions on catalog and TechDocs (Roadie RAG-AI, OpenRouter, pgvector; optional)

## Getting Started

**Prerequisites:** Node.js 22 or 24, Yarn 4.13.0

```sh
yarn install
yarn dev
```

This starts the frontend on port 3000 and backend on port 7007.

## Project Structure

```text
sthings-backstage/
├── packages/app/       # Frontend React application
├── packages/backend/   # Backend Node.js API
├── plugins/            # Custom plugins directory
├── app-config.yaml     # Main configuration
└── catalog-info.yaml   # Catalog entity definitions
```

## Tasks

This project uses [Task](https://taskfile.dev) for automation. Run `task --list` to see all available tasks.

| Task | Description |
|------|-------------|
| `task dev` | Start Backstage in development mode with .env loaded |
| `task build-push-scan-image` | Build, push, and scan container image using Dagger |
| `task do` | Interactive task selector (requires gum) |

**Included task modules:**

| Prefix | Source |
|--------|--------|
| `init:` | Backstage initialization tasks |
| `git:` | Git operations |
| `docker:` | Docker build tasks |
| `trivy:` | Container security scanning |

## Documentation

See the [docs](docs/) folder for detailed documentation:

- [Configuration](docs/configuration.md) - Environment variables and secrets
- [GitHub Integration](docs/github-integration.md) - OAuth and API setup
- [Zitadel Sign-in](docs/zitadel.md) - OIDC login; Zitadel roles (`backstage-platform`, `backstage-developer`, `backstage-team-<team>`, `order-<what>`) to Backstage groups
- [Permissions](docs/permissions.md) - What platform and developers may do; template audience and unlock roles
- [GitHub Scaffolder Module](docs/github-scaffolder-module.md) - Extended GitHub actions for templates
- [Scaffolding](docs/scaffolding.md) - Project templates and structure
- [Claim Machinery Plugin](docs/claim-machinery-plugin.md) - Installation and configuration guide
- [Ordering through machinery-order-service](docs/machinery-order.md) - Action `machinery-order:create` and `/api/orders`, with the user's own ZITADEL token
- [Machinery Claim Picker](docs/machinery-claim-picker.md) - Pick ordered XRs from the live inventory (stuttgart-things/machinery)
- [Order Owner Picker](docs/order-owner-picker.md) - "Ordered for": the user or one of their groups, the owner of the order in the catalog
- [YAML Utils Module](docs/yaml-utils-module.md) - Scaffolder action for parsing YAML files
- [GitHub Actions Plugin](docs/github-actions-plugin.md) - CI/CD workflow visibility on entity pages

## Claim Machinery Plugin

This instance includes the `backstage-claim-machinery-plugin` which provides custom scaffolder extensions for rendering Kubernetes claim manifests via the Claim Machinery API.

### Components

| Component | Location | Purpose |
|-----------|----------|---------|
| Backend Action | `packages/backend/src/plugins/scaffolder-claim-machinery/` | `claim-machinery:render` scaffolder action |
| Field Extensions | `packages/app/src/scaffolder/` | `ClaimMachineryPicker` and `ClaimMachineryParameters` UI components |

### Configuration

```yaml
# app-config.yaml
claimMachinery:
  apiUrl: ${CLAIM_MACHINERY_API_URL}

proxy:
  endpoints:
    '/claim-machinery':
      target: ${CLAIM_MACHINERY_API_URL}
      changeOrigin: true
```

### Environment Variables

| Variable | Description |
|----------|-------------|
| `CLAIM_MACHINERY_API_URL` | URL of the Claim Machinery API |

For complete installation and usage details, see the [Claim Machinery Plugin documentation](docs/claim-machinery-plugin.md).

## Machinery Claim Picker

Scaffolder field `MachineryClaimPicker` (`packages/app/src/scaffolder/MachineryClaimPickerExtension.tsx`): picks an ordered XR from the live inventory that [stuttgart-things/machinery](https://github.com/stuttgart-things/machinery) watches, through the `/machinery` proxy (`MACHINERY_URL`), or several instances at once with `proxyPaths` (e.g. `[machinery, machinery-labul]`). Replaces the Registry Claim Picker and its `claim-registry:delete` action; machinery-registry-api is archived. Details: [docs/machinery-claim-picker.md](docs/machinery-claim-picker.md).

## YAML Utils Module

The `utils:yaml:parse` scaffolder action reads and parses YAML files from the scaffolder workspace. This enables append-mode templates that fetch existing configuration from a repository, merge new entries, and create a PR with the combined result.

### Components

| Component | Location | Purpose |
|-----------|----------|---------|
| Backend Action | `packages/backend/src/plugins/scaffolder-yaml-utils/` | `utils:yaml:parse` scaffolder action |

### Key Features

- Reads YAML files from the scaffolder workspace and outputs parsed content
- Graceful error handling: returns `{}` for missing or invalid files
- Designed for use with `fetch:plain` to enable merge/append workflows

For complete details, see the [YAML Utils Module documentation](docs/yaml-utils-module.md).

## GitHub Actions Plugin

The CI/CD tab on service and website entity pages displays GitHub Actions workflow runs for the associated repository.

### Components

| Component | Location | Purpose |
|-----------|----------|---------|
| Frontend Plugin | `@backstage-community/plugin-github-actions` | `EntityGithubActionsContent` on CI/CD tab |
| Entity Page Integration | `packages/app/src/components/catalog/EntityPage.tsx` | Conditional rendering via `isGithubActionsAvailable` |

### Required Annotation

Catalog entities must have the `github.com/project-slug` annotation to enable the CI/CD tab:

```yaml
metadata:
  annotations:
    github.com/project-slug: 'org/repo-name'
```

For complete details, see the [GitHub Actions Plugin documentation](docs/github-actions-plugin.md).

## RAG-AI

[Roadie RAG-AI](https://github.com/RoadieHQ/roadie-backstage-plugins/tree/main/plugins/backend/rag-ai-backend)
answers questions on catalog entities and TechDocs. Chat and embeddings go to an
OpenAI-compatible endpoint, [OpenRouter](https://openrouter.ai) with free models by
default (same account and model list as homerun2-ai-pitcher). The embeddings live in a
**separate** pgvector Postgres (`rag-postgres`, flux `apps/backstage-rag-postgres`); the
main Backstage database needs no pgvector. **Off by default**: without
`RAG_AI_ENABLED=true` nothing is loaded and nothing changes.

> Roadie marks RAG-AI as a _reference implementation_ with minimal support.

### Components

| Component      | Location                                                                              | Purpose                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Backend plugin | `@roadiehq/rag-ai-backend`                                                            | pluginId **`rag-ai`**, routes under `/api/rag-ai`                                                                              |
| Backend module | `packages/backend/src/plugins/rag-ai/module.ts`                                       | module `llm`: pgvector store, OpenAI-compatible embeddings, default retrieval pipeline, `ChatOpenAI` with OpenRouter fallbacks |
| Feature loader | `packages/backend/src/plugins/rag-ai/index.ts`                                        | loads plugin and module only when `ragAi.enabled` is true                                                                      |
| Frontend       | `packages/app/src/components/askAi` on Roadie's `ragAiApiRef`                         | "Ask AI" sidebar entry, `ctrl+,` and [pinned questions](#pinned-questions), only when `ragAi.enabled` is true                  |

### Environment variables

| Variable                     | Required        | Default                                                                                                    | Meaning                                                                                                                                                                                                                      |
| ---------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RAG_AI_ENABLED`             | yes (to enable) | `false`                                                                                                    | `true` loads the backend plugin and shows the sidebar entry                                                                                                                                                                  |
| `RAG_PG_HOST`                | yes             | –                                                                                                          | rag-postgres host, e.g. `rag-postgres-rw.<ns>.svc`                                                                                                                                                                           |
| `RAG_PG_PORT`                | no              | `5432`                                                                                                     | rag-postgres port                                                                                                                                                                                                            |
| `RAG_PG_DATABASE`            | no              | `backstage_rag`                                                                                            | database (created by CNPG, not by Backstage)                                                                                                                                                                                 |
| `RAG_PG_USER`                | no              | `rag`                                                                                                      | owner of the database (secret `rag-postgres-creds`, key `username`)                                                                                                                                                          |
| `RAG_PG_PASSWORD`            | yes             | –                                                                                                          | secret `rag-postgres-creds`, key `password`                                                                                                                                                                                  |
| `LLM_API_KEY`                | yes             | –                                                                                                          | API key of the endpoint, used for chat **and** embeddings (secret). Must not be empty: endpoints without auth (Ollama) take any value, e.g. `ollama`                                                                         |
| `LLM_BASE_URL`               | no              | `https://openrouter.ai/api/v1`                                                                             | any OpenAI-compatible endpoint (LiteLLM, vLLM, Ollama `/v1`)                                                                                                                                                                 |
| `LLM_MODEL`                  | no              | `nvidia/nemotron-3-super-120b-a12b:free,google/gemma-4-31b-it:free,nvidia/nemotron-3-ultra-550b-a55b:free` | chat models, comma-separated, most reliable first; the first is used, up to 3 more are OpenRouter fallbacks (non-OpenRouter endpoints: first model only). Avoid `openrouter/free`: it can route to tiny or classifier models |
| `LLM_EMBEDDINGS_MODEL`       | no              | `nvidia/nemotron-3-embed-1b:free`                                                                          | embeddings model (2048 dimensions). Changing it requires re-indexing, see below                                                                                                                                              |
| `LLM_MAX_TOKENS`             | no              | `4000`                                                                                                     | answer token cap, including a reasoning model's thinking                                                                                                                                                                     |
| `RAG_EMBEDDINGS_CONCURRENCY` | no              | `2`                                                                                                        | parallel embeddings requests (free models: 20 requests/minute)                                                                                                                                                               |
| `RAG_CONTEXT_CHUNKS`         | no              | `6`                                                                                                        | document chunks added to each question                                                                                                                                                                                       |

Free OpenRouter models allow 20 requests/minute and **50 requests/day** (1,000/day once
the account bought ≥ 10 credits). A question costs 2 requests (embedding + chat); indexing
costs one request per 128 chunks.

### Data privacy

Every question and every indexing run sends catalog entities and TechDocs pages to
the LLM endpoint, so this content **leaves the cluster**. With the free OpenRouter
models it goes to whichever third-party provider serves the model, and free tiers may
log prompts or use them for training. Fine for public or demo content (e.g. the
`sthings-dev` catalog); for internal documentation either decide this consciously or
point `LLM_BASE_URL` at an endpoint you run yourself (see below).

### Switching the provider

Only configuration changes, no code: the chat model and the embeddings both use the
OpenAI API, which Ollama, vLLM and LiteLLM also serve. Example for Ollama:

```bash
LLM_BASE_URL=http://ollama.<ns>.svc:11434/v1
LLM_API_KEY=ollama                 # any non-empty value
LLM_MODEL=llama3.1:8b              # one model; fallbacks are OpenRouter-only
LLM_EMBEDDINGS_MODEL=nomic-embed-text
```

The vector column has no fixed dimension, so no migration is needed, but a new
embeddings model means `TRUNCATE embeddings;` and indexing everything again.

### app-config

All of it is in `app-config.yaml`, always present and filled from the variables above:

```yaml
backend:
  database:
    plugin:
      rag-ai:
        client: pg
        ensureExists: false # CNPG creates the DB; rag has no CREATEDB
        connection:
          host: ${RAG_PG_HOST:-}
          port: ${RAG_PG_PORT:-5432}
          database: ${RAG_PG_DATABASE:-backstage_rag}
          user: ${RAG_PG_USER:-rag}
          password: ${RAG_PG_PASSWORD:-}
  startup:
    plugins:
      rag-ai:
        onPluginBootFailure: continue
        modules:
          llm:
            onPluginModuleBootFailure: continue

ragAi:
  enabled: ${RAG_AI_ENABLED:-false}
  llm:
    baseUrl: ${LLM_BASE_URL:-https://openrouter.ai/api/v1}
    apiKey: ${LLM_API_KEY:-}
    models: ${LLM_MODEL:-nvidia/nemotron-3-super-120b-a12b:free,google/gemma-4-31b-it:free,nvidia/nemotron-3-ultra-550b-a55b:free}
    maxTokens: ${LLM_MAX_TOKENS:-4000}
  indexing:
    enabled: ${RAG_INDEX_ENABLED:-true}
    schedule: ${RAG_INDEX_SCHEDULE:-0 3 * * *}
    catalogBatchSize: ${RAG_INDEX_CATALOG_BATCH_SIZE:-50}
    inventory: ${RAG_INDEX_INVENTORY:-true}
    inventoryInlineNames: ${RAG_INDEX_INVENTORY_INLINE_NAMES:-10}
    inventoryTags: ${RAG_INDEX_INVENTORY_TAGS:-} # e.g. proxmox,vsphere

ai:
  supportedSources: ["catalog", "tech-docs"]
  prompts:
    prefix: >-
      You answer questions about the stuttgart-things platform ...
  embeddings:
    chunkSize: 1000
    chunkOverlap: 200
    concurrencyLimit: ${RAG_EMBEDDINGS_CONCURRENCY:-2}
    openai:
      openAiBaseUrl: ${LLM_BASE_URL:-https://openrouter.ai/api/v1}
      openAiApiKey: ${LLM_API_KEY:-}
      modelName: ${LLM_EMBEDDINGS_MODEL:-nvidia/nemotron-3-embed-1b:free}
      batchSize: 128 # nemotron-3-embed-1b:free takes at most 256
  storage:
    pgVector:
      amount: ${RAG_CONTEXT_CHUNKS:-6}
```

Only `ragAi.enabled` and `ragAi.pinnedQuestions` reach the frontend; `ragAi.llm.apiKey`
is marked `@visibility secret`.

### Pinned questions

The "Ask AI" dialog can show suggested questions as chips above the question box.
A click puts the question into the box and asks it like a typed one (live, with the
selected source; nothing is cached). An optional `link` appears above the answer,
e.g. a filtered catalog page that shows the full list behind a "how many" answer; it
also appears when the same question is typed. Chips and the Ask button are disabled
while an answer streams.

```yaml
ragAi:
  pinnedQuestions:
    - question: How many VMs are in the catalog?
      link:
        title: All VMs in the catalog
        url: /catalog?filters[kind]=resource&filters[type]=vm
    - question: Which templates can I use to order a VM?
      link:
        title: Create...
        url: /create
    - question: Who owns the developer portal?
```

| Key        | Required | Meaning                                                                                                                      |
| ---------- | -------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `question` | yes      | chip label and the question sent to the LLM                                                                                  |
| `link`     | no       | `title` and `url`: an app path (`/catalog?...`) or an `http(s)://` URL; any other `url` is ignored (browser console warning) |

`app-config.yaml` sets `pinnedQuestions: []` (no chips); set the list per instance,
e.g. in `app-config.<env>.yaml` or the Helm values' app-config. Questions in the
language of your users work best: the prompt tells the model to answer in the
language of the question.

The dialog is our own (`packages/app/src/components/askAi`), because Roadie's
`SidebarRagModal` takes only `title`, `hotkey` and `icon`. It calls Roadie's exported
`RagAiApi` (`ragAiApiRef`, same backend route `/api/rag-ai/query/<source>`) and keeps
Roadie's layout. The dialog shows, from top to bottom:

- the pinned-question chips (only when configured),
- the question box (`ctrl+enter` or **Ask**) and the source select (All, Catalog,
  TechDocs; default All),
- the pinned question's link, if any,
- a warning when the backend reports an error, sends no body, or the stream ends
  without an answer,
- the streamed answer, rendered as Markdown (links open in a new tab),
- **Related Entities**: the catalog entities of the chunks sent to the LLM,
- **Related TechDocs**: TechDocs pages of those chunks (`app.baseUrl` +
  `ai.techDocsPath`, default `/docs`, as in Roadie),
- **Embedded snippets** (collapsed): the chunk texts sent to the LLM.

Clicking the pinned link, a related entity or a TechDocs page closes the dialog.
Closing it clears the question, source and answer. `ctrl+,` opens it from anywhere.

### Database

- The `rag-ai` plugin gets its own connection through `backend.database.plugin.rag-ai`,
  so the main database (no pgvector) is never touched. Besides the `embeddings` table
  (`id uuid`, `content`, `metadata jsonb`, `vector`), Backstage keeps the plugin's
  signing keys there (`backstage_backend_public_keys__*`).
- The plugin's migration runs `CREATE EXTENSION IF NOT EXISTS "uuid-ossp"` and `"vector"`.
  `vector` must exist already (CNPG `postInitApplicationSQL`); `uuid-ossp` is a trusted
  extension the database owner `rag` creates itself. Tested with a non-superuser owner.
- The `llm` module adds two tables of its own: `rag_ai_index_state` (content hashes, see
  [Indexing](#indexing)) and `rag_ai_index_runs` (one row per indexing run, see
  [Run history](#run-history)), created with the database owner's rights only if
  missing: the run table at backend start (or on first use), the state table at the
  start of each run.

### Indexing

The `llm` module re-indexes catalog and TechDocs on a schedule (Backstage scheduler,
`packages/backend/src/plugins/rag-ai/indexing.ts`). It needs no token and, with several
replicas, runs once per schedule.

| Variable                           | Default     | Description                                                       |
| ---------------------------------- | ----------- | ----------------------------------------------------------------- |
| `RAG_INDEX_ENABLED`                | `true`      | `false` turns the scheduled indexing off (RAG-AI itself stays on) |
| `RAG_INDEX_SCHEDULE`               | `0 3 * * *` | crontab, pod time zone (usually UTC)                              |
| `RAG_INDEX_CATALOG_BATCH_SIZE`     | `50`        | changed catalog entities per call, about one request per batch    |
| `RAG_INDEX_INVENTORY`              | `true`      | `false` stops embedding the catalog inventory and removes it      |
| `RAG_INDEX_INVENTORY_INLINE_NAMES` | `10`        | overview names the entities of groups up to this size; `0`: off   |
| `RAG_INDEX_INVENTORY_TAGS`         | –           | comma-separated tags with their own lists, e.g. `proxmox,vsphere` |

A run:

1. embeds the **catalog inventory** documents that changed (see below),
2. indexes the catalog entities that changed **in batches** of `catalogBatchSize`
   (grouped by kind and namespace),
3. builds the TechDocs of each entity with a `backstage.io/techdocs-ref` annotation
   (`/api/techdocs/sync/...`; built docs are not persisted across pod restarts) and
   indexes the changed ones **per entity**,
4. removes embeddings of entities that are no longer in the catalog, and inventory
   documents of kinds or types that are gone.

#### Catalog inventory

A question gets only `RAG_CONTEXT_CHUNKS` chunks, so "how many VMs do we have, which
are they?" would be answered from a handful of entity chunks. The run therefore also
embeds synthetic inventory documents (`inventory.ts`), built from the catalog:

- an **overview** with the number of entities per kind and `spec.type`, and the names
  of every group of up to `inventoryInlineNames` entities (default 10), e.g.
  `Resource: 40 (type cluster: 3 [a, b, c], type vm: 37)`. A question like "which
  groups?" then gets all small groups from the one overview chunk, even when their own
  list chunks are not among the retrieved ones. Users are never named. The overview
  stays **one chunk**: names are added smallest groups first while the whole overview,
  header included, fits `chunkSize`; the counts of all kinds are always there. Only
  when the counts alone do not fit is the overview split, with the same header on every
  part plus the kinds in it (`Part 2 of 3: Group, Resource`). Characters that structure
  the overview (`[ ] , :`) are removed from types,
- one **list per kind and `spec.type`** (per kind when it has no types) with the entity
  names (`namespace/name` outside `default`), sorted,
- for each tag in `inventoryTags` (e.g. the platform entities run on: `proxmox,vsphere`),
  one **list per kind, `spec.type` and tag** of the entities carrying that tag
  (`metadata.tags`, case-insensitive; `[ ] , :` in a tag become spaces), e.g.
  `Catalog inventory, count and complete list of Resource entities of type vm with
  tag proxmox: 19 in total ...`, so "which VMs run on proxmox?" does not depend on
  retrieving all VM chunks. Ids
  `kind:<Kind>/type:<type>/tag:<tag>` (`kind:<Kind>/tag:<tag>` without types); Users
  get none. The overview may also get one line per tag, e.g. `Tag proxmox: 19
  (Resource type vm: 19)`. Its one-chunk budget goes to the kind counts first (always
  there), then to the inline names, then to the tag lines, each tag line only if it
  still fits; tag lines can therefore be left out of the overview (the tag lists keep
  their own totals). Lists of a tag that is no longer configured or no longer carried
  by any entity are removed at the end of the run. Cost: one request per kind/type/tag
  list on the first run, then only when a list changes; the overview is re-embedded
  once whenever tag lines appear or disappear (tags configured or removed, or a tag
  line no longer fitting).

Every chunk starts with a header naming the group and its total, e.g.
`Catalog inventory, count and complete list of Resource entities of type vm: 37 in total
(inventory last changed 2026-12-04). Part 1 of 2, items 1-25:`, so a list split across
chunks still says how many there are. Names are packed up to `ai.embeddings.chunkSize`
characters per chunk. `Location` entities are left out (catalog plumbing); `User`s
are only counted in the overview, not listed (many, synced from the identity provider).
The prompt prefix (`ai.prompts.prefix`) points the model at these documents for
counting and listing questions.

Kinds and types are grouped case-insensitively. The chunks are stored with
`source: catalog` (so catalog questions retrieve them) and `metadata.inventory`
(`overview`, `kind:<Kind>` or `kind:<Kind>/type:<type>`) instead of an `entityRef`: they
do not show up as "Related Entities", Roadie's delete-by-entity never touches them, and
the orphan cleanup leaves them alone. A document is re-embedded only when its content
changes; the hash leaves out the date, which is the date of the last change. The new
chunks are embedded first and then replace the old ones in one transaction, so a failed
or rejected request keeps the old document (and retries it on the next run). A typical
change (one VM added) costs two requests: the overview and the VM list.

The stored inventory is kept when the catalog has nothing to count (empty, or only
Locations, e.g. right after a catalog reset), and for one run when the count drops
below half of the last embedded overview (logged as a warning); if the smaller count is
still there on the next run, it is accepted. The counts are as fresh as the last run
(`RAG_INDEX_SCHEDULE`), not live; for the current state of a VM use the portal or
`vm-info`.

Catalog entities are embedded in a reduced form (`augmenter.ts`, subclass of Roadie's
`DefaultVectorAugmentationIndexer`): without `uid`/`etag`, the computed `relations` and
`status`, the VM status annotation `vm.stuttgart-things.com/status` and, for
Templates, `spec.steps`. That leaves out what costs chunks without helping to answer
questions, and a new VM no longer re-indexes its System and owner Group (membership
stays in each entity's `spec`).

The LLM sees only the text of the retrieved chunks, and a split entity names itself only
in its first chunk, so every chunk starts with an identity line, e.g.
`Entity: resource:default/<name> (kind Resource, type vm, title <title>)`, and every
TechDocs chunk with `TechDocs of <entity ref>, page <location> (<section title>)`
(titles on one line, capped at 120 characters). The header is added after splitting, so a
chunk can exceed `chunkSize` by the header length. The chunk format has a version
(`CHUNK_FORMAT_VERSION`) in the hash, so changing it re-indexes everything once; so does
a rollback to an image with an older format.

Each catalog entity and each TechDocs entity is only re-indexed when its content (for
the catalog: the reduced form) changed since the last successful run, or when it has no
embeddings. The content hashes live in the table `rag_ai_index_state` next to
`embeddings`; the hash includes the embeddings model and chunking, so changing them
re-indexes everything. A night without changes costs no embeddings request; one changed
entity (e.g. an edited template) costs about one. A full run (first run, model
change, chunk format change, or after `DELETE FROM rag_ai_index_state;`) costs one
request per catalog batch (more if a batch has over 128 chunks) plus about one per
TechDocs entity and one per inventory document (kinds and types in the catalog).

Roadie's `createEmbeddings` deletes the embeddings of the matched entities before it
creates new ones, so a failed call loses the embeddings of its entities until the next
run, which retries them (their hashes are removed). This includes a rejected entity: it
loses its old embeddings and is tried again on every run until the provider accepts it.
An entity whose docs do not build keeps its old embeddings. A fresh database is filled
at the first scheduled run.

The embeddings client retries a failed request with backoff (LangChain, up to 6 times)
only for `408`, `429` and `5xx`/network errors; other `4xx` and a used-up quota fail at
once (`errors.ts`). A failed call is then handled by the provider's answer:

- `422`/`413`, or `400` from a content filter, input rejected: a catalog batch is split
  in halves until the rejected entities are found, and only those are skipped; rejected
  TechDocs skip that entity. The run goes on.
- `429`, rate limit: the run stops; what is left is indexed on the next run, which
  starts with the TechDocs.
- anything else: the batch (or TechDocs entity) counts as failed, the run goes on.

Rejections that look systematic (e.g. a wrong model) also stop the run: more than
`max(3, min(10, catalogBatchSize))` rejected entities (catalog and TechDocs) in one run.
Failures are logged with error class and HTTP status, not the provider's
message (it may quote the input). The summary line counts rejected and failed entities
and lists up to 10 rejected refs.

To index by hand, use the backend API (needs a Backstage user or service token):

```bash
# TechDocs of some components (docs must have been built/published)
curl -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  http://localhost:7007/api/rag-ai/embeddings/tech-docs \
  -d '{"entityFilter":{"kind":"component","metadata.name":["flux","claim-machinery-api"]}}'

# catalog entities
curl -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  http://localhost:7007/api/rag-ai/embeddings/catalog -d '{"entityFilter":{"kind":"component"}}'
```

Re-running a POST replaces the embeddings of the matched entities. After changing
`LLM_EMBEDDINGS_MODEL`, run `TRUNCATE embeddings;` in `backstage_rag`: vectors of
different models cannot be compared. The next scheduled run indexes everything again.

#### Run history

The summary line of a run is only in the pod log, which is gone once the pod is
replaced. Each scheduled run is therefore also recorded in the table
`rag_ai_index_runs` (rag-ai database, next to `embeddings`), inserted as `running`
when the run starts and updated when it ends:

| Column                                                                                       | Meaning                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                                                         | increasing run number                                                                                                                                                                     |
| `trigger`                                                                                    | `scheduler`: the cron schedule or a manual trigger through the scheduler API (`POST /api/rag-ai/.backstage/scheduler/v1/tasks/rag-ai-indexing/trigger`), which the task cannot tell apart |
| `started_at`, `finished_at`                                                                  | `timestamptz`; `finished_at` is empty while running                                                                                                                                       |
| `status`                                                                                     | `running`, `succeeded` (the run got to the end; it may still have `failed`/`rejected` entities or have `stopped` early) or `failed` (the run threw, see `error`)                          |
| `stopped`                                                                                    | `rate-limit` or `rejections` when the run ended early, otherwise empty                                                                                                                    |
| `catalog`, `tech_docs`, `inventory`, `unchanged`, `skipped`, `rejected`, `failed`, `removed` | the counters of the summary log line (embeddings created; entities or documents)                                                                                                          |
| `error`                                                                                      | message of a failed run, at most 500 characters; HTTP errors only by name and status, credentials in URLs, bearer tokens and key-like values replaced by `***`                            |
| `embeddings_model`                                                                           | `ai.embeddings.openai.modelName` at the time of the run                                                                                                                                   |

A run whose pod died (image bump, eviction, node loss) **stays `running`**: a
`running` row older than the task timeout (30 minutes) is a run that never finished.
Rows older than 90 days, and all but the newest 1000, are deleted at the start of each
run. Writing the record never breaks the indexing: if the table cannot be written,
the run goes on and a warning (`could not insert/update the run record`) is logged.
Manual `POST /api/rag-ai/embeddings/...` calls are not runs and are not recorded.

The history is also readable through the backend, newest first:

- `GET /api/rag-ai/index-runs?limit=N`: `{"items": [...]}`, `limit` default 10, at most
  100 (larger values are capped, anything but a positive integer is a 400),
- `GET /api/rag-ai/index-runs/latest`: the newest run, 404 before the first run.

Fields are the columns in camelCase (`startedAt`, `finishedAt`, `techDocs`,
`embeddingsModel`, ...), times in ISO 8601 UTC. Both routes are read-only and protected
like Roadie's `rag-ai` routes (Backstage's default policy): a Backstage user token or a
service token is required, anonymous requests get 401. A health probe can use a static
token from `backend.auth.externalAccess` restricted to the plugin:

```yaml
backend:
  auth:
    externalAccess:
      - type: static
        options:
          token: ${RAG_PROBE_TOKEN}
          subject: rag-index-probe
        accessRestrictions:
          - plugin: rag-ai
```

Note that such a token can call **every** `rag-ai` route, also Roadie's
`POST /embeddings/...` and `/query/...` (which cost embeddings and LLM requests);
Roadie's routes have no permissions to restrict it further. Querying the table
read-only (below) needs no Backstage token at all.

Check last night's run:

```bash
# database (e.g. psql in the rag-postgres pod or with the rag-postgres credentials)
psql "$RAG_DB_URL" -c "SELECT id, status, started_at, finished_at,
    finished_at - started_at AS duration, stopped, catalog, tech_docs, inventory,
    unchanged, skipped, rejected, failed, removed, error
  FROM rag_ai_index_runs ORDER BY id DESC LIMIT 5;"

# did a run succeed in the last 24 hours?
psql "$RAG_DB_URL" -tAc "SELECT count(*) FROM rag_ai_index_runs
  WHERE status = 'succeeded' AND started_at > now() - interval '24 hours';"

# backend API
curl -s -H "Authorization: Bearer $TOKEN" \
  "$BACKEND_URL/api/rag-ai/index-runs/latest" | jq
curl -s -H "Authorization: Bearer $TOKEN" \
  "$BACKEND_URL/api/rag-ai/index-runs?limit=5" \
  | jq -r '.items[] | [.id, .status, .startedAt, .finishedAt, .catalog, .techDocs, .inventory, .failed, .error] | @tsv'
```

### Switching it off

Leave `RAG_AI_ENABLED` unset (or `false`): plugin and module are not loaded, the sidebar
entry is hidden, the `rag-ai` database config is never used. With RAG enabled but
rag-postgres unreachable or `LLM_API_KEY` missing, the backend still starts;
only `/api/rag-ai` is unavailable and the error is logged.

## Known Upgrade Constraints

### React 19

React 19 upgrade is **blocked** by upstream Backstage dependencies (as of April 2026). Key blockers:

| Dependency | Issue | Status |
|-----------|-------|--------|
| `@material-ui/core` (MUI v4) | Uses `ReactDOM.findDOMNode()`, removed in React 19 | Waiting on Backstage MUI v5 migration |
| `@graphiql/react@0.29.0` | Uses `unmountComponentAtNode`, removed in React 19. Newer versions (0.37+) have breaking API changes incompatible with `@backstage/plugin-api-docs` | Waiting on `@backstage/plugin-api-docs` update |
| `react-markdown@8.0.7` | TypeScript type errors with `@types/react@19` | Fixable via resolution to `^10.1.0`, but moot given the above |

**Action:** Revisit once Backstage officially supports React 19 and completes the MUI v5 migration. Track progress in the [Backstage MUI v5 migration issue](https://github.com/backstage/backstage/issues/20447).
