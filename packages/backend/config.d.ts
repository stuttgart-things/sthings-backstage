export interface Config {
  ragAi?: {
    /**
     * Loads the Roadie RAG-AI backend plugin (pluginId rag-ai). Set via
     * RAG_AI_ENABLED. See README "RAG-AI".
     */
    enabled?: boolean | string;
    /** Chat model behind an OpenAI-compatible endpoint (OpenRouter by default). */
    llm?: {
      /** Defaults to https://openrouter.ai/api/v1 */
      baseUrl?: string;
      /**
       * API key of the endpoint (LLM_API_KEY).
       * @visibility secret
       */
      apiKey?: string;
      /** Comma-separated model ids; the first is used, up to 3 more are OpenRouter fallbacks. */
      models?: string;
      /** Answer token cap, including a reasoning model's thinking. Defaults to 4000. */
      maxTokens?: number | string;
      temperature?: number | string;
    };
    /** Scheduled re-indexing of catalog and TechDocs. */
    indexing?: {
      /** Defaults to true (RAG_INDEX_ENABLED). */
      enabled?: boolean | string;
      /** Crontab string in the pod's time zone, defaults to `0 3 * * *` (RAG_INDEX_SCHEDULE). */
      schedule?: string;
      /**
       * Changed catalog entities per embeddings call, defaults to 50
       * (RAG_INDEX_CATALOG_BATCH_SIZE). A full run costs about one embeddings
       * request per batch: larger batches need fewer requests, smaller ones
       * find a rejected entity with fewer.
       */
      catalogBatchSize?: number | string;
      /**
       * Also embeds a catalog inventory: per kind and spec.type the number
       * and names of the entities, plus an overview of all counts, so that
       * "how many / which" questions get the full count. Defaults to true
       * (RAG_INDEX_INVENTORY); false removes the stored inventory.
       */
      inventory?: boolean | string;
      /**
       * The inventory overview also names the entities of every kind/type
       * group of up to this many entities, e.g. `Group: 6 (type admin: 2
       * [a, b], type team: 4 [c, d, e, f])`, so one retrieved chunk answers
       * "which" for small groups. Names are added, smallest groups first,
       * only while the overview stays one chunk. Defaults to 10
       * (RAG_INDEX_INVENTORY_INLINE_NAMES); 0 lists counts only. Users are
       * never named.
       */
      inventoryInlineNames?: number | string;
      /**
       * Tags (metadata.tags) that get their own inventory lists per kind and
       * type, e.g. `[proxmox, vsphere]` for the platform entities run on, so
       * "which VMs run on proxmox?" finds one document with all of them. A
       * list, or a comma-separated string (RAG_INDEX_INVENTORY_TAGS). Unset
       * or empty: no tag lists. Users are never listed; the overview also
       * gets per-tag counts where they still fit in its one chunk after the
       * kind counts and names. Storage: an entity is stored once more per
       * configured tag it carries.
       */
      inventoryTags?: string[] | string;
    };
  };
  /** machinery-order-service (#291, docs/machinery-order.md). Unset = off. */
  machineryOrder?: {
    /** Base URL of the order service API (MACHINERY_ORDER_URL). */
    baseUrl?: string;
    /**
     * Base URL of its web UI for order links (MACHINERY_ORDER_UI_URL); unset =
     * no links. Public: the order cards link to it (#368).
     * @visibility frontend
     */
    uiUrl?: string;
    /** Suggestions from free text (#264). */
    suggest?: {
      /**
       * Base URL of claim-machinery-api (v0.54.0+) with suggestions turned
       * on. It must accept the same user token as the order service.
       */
      baseUrl?: string;
    };
  };
}
