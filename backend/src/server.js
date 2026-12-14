// Punto di avvio: compone le dipendenze (config, archivio, impostazioni, tool, agente) e avvia il server HTTP.
import { createAgentProvider, PROMPT_VERSION } from "./agent.js";
import { createAnswerCache } from "./answerCache.js";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createEmbeddingService, createEmbeddingSwitcher } from "./embeddings/service.js";
import { createChatModel } from "./llm.js";
import { createLogger } from "./logger.js";
import { createDocumentStore } from "./rag/documents.js";
import { createIndexer } from "./rag/ingest.js";
import { createRetriever } from "./rag/retriever.js";
import { createGenerationService } from "./generations.js";
import { createSettingsService } from "./settings.js";
import { createCheckpointer, createConversationStore, createSettingsStore, openDatabase } from "./storage/db.js";
import { createDataAgentClient, createDataAgentTool } from "./tools/dataAgent.js";
import { createKnowledgeBaseTool } from "./tools/knowledgeBase.js";

const config = loadConfig();
const log = createLogger(config.LOG_LEVEL);

const db = openDatabase(config.STORAGE_DIR);
const checkpointer = createCheckpointer(config.STORAGE_DIR); // memoria dell'agente persistente tra i riavvii
const conversations = createConversationStore(db);
const settings = createSettingsService({ config, store: createSettingsStore(db) });

const embeddings = createEmbeddingService({ config, store: createSettingsStore(db), getApiKey: () => settings.get().apiKey, log });
const documents = createDocumentStore(config.KB_DIR);
const indexer = createIndexer({ config, embeddings, documents, log });
const retriever = createRetriever({ config, embeddings });
const embeddingSwitcher = createEmbeddingSwitcher({ service: embeddings, indexer, retriever, log });
const dataAgent = createDataAgentClient(config);

const getAgent = createAgentProvider({
  settings,
  buildModel: (override) => createChatModel(config, override),
  tools: [createKnowledgeBaseTool(retriever), createDataAgentTool(dataAgent, () => settings.dataAgentOverride())],
  maxModelCalls: config.AGENT_MAX_MODEL_CALLS,
  checkpointer,
});

// risposte alla stessa prima domanda: valide finché non cambiano modello, prompt, ricerca o dati
const answerCache = createAnswerCache({
  db,
  ttlMs: config.ANSWER_CACHE_TTL_HOURS * 3_600_000,
  async context() {
    const health = await dataAgent.health();
    if (health.status !== "ready" || health.refreshing) return null; // dati in aggiornamento: niente cache
    const e = embeddings.current();
    return {
      model: settings.get().model, settings: settings.version, fallback: config.LLM_FALLBACK_MODELS, prompt: PROMPT_VERSION,
      embedding: e.key, threshold: e.minSimilarity, dataset: health.dataset ?? null,
    };
  },
});

const shutdown = new AbortController();
const app = createApp({
  config, log, getAgent, checkpointer, dataAgent, retriever, conversations, settings, documents, indexer, embeddings, embeddingSwitcher,
  answerCache,
  shutdownSignal: shutdown.signal,
  generations: createGenerationService({ config, settings }),
});
const server = app.listen(config.BACKEND_PORT, config.BACKEND_HOST, () => {
  log.info({ port: config.BACKEND_PORT, model: settings.get().model, embedding: embeddings.current().key }, "back end avviato");
  // modello di embedding locale: caricato subito, così la prima domanda non aspetta
  if (embeddings.current().provider === "local") {
    embeddings.getEmbeddings().load().catch((err) => log.error({ err: err.message }, "caricamento del modello di embedding locale fallito"));
  }
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    log.info({ signal }, "arresto in corso");
    shutdown.abort(); // i turni in corso terminano subito e vengono salvati come interrotti
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
