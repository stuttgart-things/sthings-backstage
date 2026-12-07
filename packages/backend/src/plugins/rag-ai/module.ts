import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { CatalogClient } from '@backstage/catalog-client';
import {
  augmentationIndexerExtensionPoint,
  modelExtensionPoint,
  retrievalPipelineExtensionPoint,
} from '@roadiehq/rag-ai-node';
import { createDefaultRetrievalPipeline } from '@roadiehq/rag-ai-backend-retrieval-augmenter';
import { createRoadiePgVectorStore } from '@roadiehq/rag-ai-storage-pgvector';
import { SthingsAugmentationIndexer } from './augmenter';
import { createChatModel, readLlmOptions } from './llm';
import {
  readIndexFingerprint,
  readIndexingOptions,
  readInventoryChunkSize,
  runIndexing,
  TechDocsSection,
} from './indexing';
import { createIndexState } from './indexState';
import {
  createIndexRunHistory,
  recordIndexRun,
  redactError,
} from './indexRuns';
import { createIndexRunsRouter } from './indexRunsRouter';

/**
 * Wires the Roadie RAG-AI backend (pluginId `rag-ai`): OpenAI-compatible
 * embeddings of reduced catalog entities (augmenter.ts) and chat model
 * (OpenRouter by default), pgvector storage in the plugin's own database
 * (backend.database.plugin.rag-ai) and Roadie's default retrieval pipeline. Loaded only when ragAi.enabled is true, see index.ts.
 * Re-indexes catalog, TechDocs and the catalog inventory (inventory.ts) on
 * ragAi.indexing.schedule (indexing.ts) and records each run in
 * rag_ai_index_runs, readable at GET /api/rag-ai/index-runs (indexRuns.ts).
 */
export default createBackendModule({
  pluginId: 'rag-ai',
  moduleId: 'llm',

  register(env) {
    env.registerInit({
      deps: {
        logger: coreServices.logger,
        config: coreServices.rootConfig,
        database: coreServices.database,
        discovery: coreServices.discovery,
        auth: coreServices.auth,
        scheduler: coreServices.scheduler,
        httpRouter: coreServices.httpRouter,
        indexer: augmentationIndexerExtensionPoint,
        pipeline: retrievalPipelineExtensionPoint,
        model: modelExtensionPoint,
      },
      async init({
        logger,
        config,
        database,
        discovery,
        auth,
        scheduler,
        httpRouter,
        indexer,
        pipeline,
        model,
      }) {
        const llmOptions = readLlmOptions(config);

        const vectorStore = await createRoadiePgVectorStore({
          logger,
          database,
          config,
        });

        const catalogApi = new CatalogClient({ discoveryApi: discovery });
        const augmentationIndexer = new SthingsAugmentationIndexer({
          logger,
          auth,
          vectorStore,
          catalogApi,
          discovery,
          config,
        });

        indexer.setAugmentationIndexer(augmentationIndexer);
        pipeline.setRetrievalPipeline(
          createDefaultRetrievalPipeline({
            discovery,
            logger,
            vectorStore: augmentationIndexer.vectorStore,
            auth,
          }),
        );
        model.setBaseLLM(createChatModel(llmOptions));

        const db = await database.getClient();
        const runs = createIndexRunHistory({
          db,
          embeddingsModel: config.getOptionalString(
            'ai.embeddings.openai.modelName',
          ),
        });
        try {
          await runs.ensureTable();
        } catch (e) {
          // Created on first use then; never blocks the start.
          logger.warn(
            `RAG-AI: could not create the index run table, retrying on first use: ${redactError(e)}`,
          );
        }
        // Same default auth policy as Roadie's routes (user or service).
        httpRouter.use(createIndexRunsRouter({ history: runs }));

        const indexing = readIndexingOptions(config, logger);
        if (indexing.enabled) {
          const pluginToken = async (targetPluginId: string) =>
            (
              await auth.getPluginRequestToken({
                onBehalfOf: await auth.getOwnServiceCredentials(),
                targetPluginId,
              })
            ).token;

          await scheduler.scheduleTask({
            id: 'rag-ai-indexing',
            frequency: { cron: indexing.schedule },
            timeout: { minutes: 30 },
            // One run per schedule, also with several replicas.
            scope: 'global',
            fn: async () => {
              await recordIndexRun(runs, logger, 'scheduler', async () =>
                runIndexing({
                  logger,
                  indexer: augmentationIndexer,
                  catalog: catalogApi,
                  catalogToken: () => pluginToken('catalog'),
                  buildTechDocs: async ({ kind, namespace, name }) => {
                    // TechDocs are built on demand and not persisted across pod
                    // restarts, so build them before Roadie reads the index.
                    const base = await discovery.getBaseUrl('techdocs');
                    const path = `${namespace}/${kind}/${name}`;
                    const headers = {
                      Authorization: `Bearer ${await pluginToken('techdocs')}`,
                    };
                    const sync = await fetch(`${base}/sync/${path}`, {
                      headers,
                    });
                    const events = await sync.text();
                    if (!sync.ok || events.includes('event: error')) {
                      return [];
                    }
                    const index = await fetch(
                      `${base}/static/docs/${path}/search/search_index.json`,
                      { headers },
                    );
                    if (!index.ok) {
                      return [];
                    }
                    const { docs = [] } = (await index.json()) as {
                      docs?: Partial<TechDocsSection>[];
                    };
                    // Same sections Roadie indexes.
                    return docs
                      .filter(d => d.location?.includes('#') && d.text)
                      .map(({ location, text, title }) => ({
                        location: location!,
                        text: text!,
                        title,
                      }));
                  },
                  listIndexed: async () =>
                    (
                      await db.raw(
                        `SELECT DISTINCT metadata->>'source' AS source,
                         metadata->>'entityRef' AS "entityRef",
                         metadata->>'kind' AS kind,
                         metadata->>'inventory' AS inventory
                       FROM embeddings`,
                      )
                    ).rows,
                  state: await createIndexState(db),
                  fingerprint: readIndexFingerprint(config),
                  catalogBatchSize: indexing.catalogBatchSize,
                  inventory: indexing.inventory
                    ? {
                        chunkSize: readInventoryChunkSize(config),
                        inlineNames: indexing.inventoryInlineNames,
                        tags: indexing.inventoryTags,
                        embed: texts =>
                          augmentationIndexer.embeddings.embedDocuments(texts),
                        // Same rows as Roadie's RoadiePgVectorStore.addVectors.
                        replace: (id, docs, vectors) =>
                          db.transaction(async tx => {
                            await tx.raw(
                              `DELETE FROM embeddings WHERE metadata::jsonb @> :filter`,
                              {
                                filter: JSON.stringify({
                                  source: 'catalog',
                                  inventory: id,
                                }),
                              },
                            );
                            await tx('embeddings').insert(
                              docs.map((doc, i) => ({
                                content: doc.content.replace(/\0/g, ''),
                                vector: `[${vectors[i].join(',')}]`,
                                metadata: doc.metadata,
                              })),
                            );
                          }),
                      }
                    : undefined,
                }),
              );
            },
          });
        }

        logger.info(
          `RAG-AI enabled: chat ${llmOptions.models.join(', ')} via ${
            llmOptions.baseUrl
          }, embeddings ${config.getOptionalString(
            'ai.embeddings.openai.modelName',
          )}, indexing ${
            indexing.enabled
              ? `on '${indexing.schedule}', catalog batches of ${
                  indexing.catalogBatchSize
                }, inventory ${indexing.inventory ? 'on' : 'off'}`
              : 'off'
          }`,
        );
      },
    });
  },
});
