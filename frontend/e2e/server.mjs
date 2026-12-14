// Back end per i test end-to-end: l'app vera (rotte, streaming SSE, conversazioni, documenti della knowledge base)
// con il modello finto dei test del back end al posto di OpenRouter e una ricerca finta al posto di Chroma.
// Nessuna chiamata esterna, risposte deterministiche.
//   node e2e/server.mjs [porta]
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createOrchestrator } from "../../backend/src/agent.js";
import { createApp } from "../../backend/src/app.js";
import { createLogger } from "../../backend/src/logger.js";
import { createDocumentStore } from "../../backend/src/rag/documents.js";
import { createConversationStore, openDatabase } from "../../backend/src/storage/db.js";
import { createKnowledgeBaseTool } from "../../backend/src/tools/knowledgeBase.js";
import { ScriptedChatModel } from "../../backend/test/fakeModel.js";

const PORT = Number(process.argv[2] ?? 3901);
const KB_DIR = path.resolve(import.meta.dirname, "../../data/kb");
const HANDBOOK = "wayfare_media_handbook.md";

export const QUESTION = "Che penale paga un cliente che cancella 10 giorni prima?";
export const ANSWER = "Con 10 giorni di preavviso la penale è del 50% del valore pianificato della campagna [§4.3].";

/** Ogni turno: una ricerca nella documentazione, poi la risposta con la citazione. Ricomincia a ogni turno. */
class CancellationModel extends ScriptedChatModel {
  constructor() {
    super([]);
  }
  async *_streamResponseChunks(messages, options, runManager) {
    const last = messages.at(-1);
    const afterTool = (last?.type ?? last?._getType?.()) === "tool";
    // si aggiunge alla coda invece di ricominciare: ogni chiamata deve avere un id di generazione diverso
    this.responses.push(
      afterTool
        ? ANSWER
        : { content: "Cerco la regola sulle cancellazioni.", tool_calls: [{ id: `kb-${Date.now()}`, name: "cerca_documentazione", type: "tool_call", args: { motivo: "Serve la regola sulle penali.", query: "penali di cancellazione" } }] },
    );
    yield* super._streamResponseChunks(messages, options, runManager);
  }
}

const documents = createDocumentStore(KB_DIR);
const handbook = await documents.load(HANDBOOK);

const retriever = {
  status: async () => ({ chunks: handbook.sections.length }),
  // la sezione 4.3 dell'handbook vero, con la forma dei risultati di Chroma
  async search() {
    const s = handbook.sections.find((x) => x.id === "4.3");
    return [{ source: HANDBOOK, docTitle: handbook.title, section: s.id, sectionTitle: s.title, page: null, similarity: 0.66, text: `${s.title}\n${s.text}` }];
  },
};

const { agent, checkpointer } = createOrchestrator({ model: new CancellationModel(), tools: [createKnowledgeBaseTool(retriever)], maxModelCalls: 6 });
const config = {
  FRONTEND_ORIGIN: ["http://127.0.0.1:5199"], TRUST_PROXY: 0, CHAT_TIMEOUT_MS: 30_000, CHAT_RATE_LIMIT_PER_MIN: 1000, LLM_MODEL: "test/modello-finto",
};
const app = createApp({
  config,
  log: createLogger("warn"),
  getAgent: () => agent,
  checkpointer,
  conversations: createConversationStore(openDatabase(path.join(mkdtempSync(path.join(tmpdir(), "wayfare-e2e-")), "e2e.db"))),
  settings: { get: () => ({ model: config.LLM_MODEL }), dataAgentOverride: () => ({}) },
  generations: { lookup: async (ids) => Object.fromEntries(ids.map((id) => [id, { model: config.LLM_MODEL, provider: "Test", costUsd: 0 }])) },
  dataAgent: { health: async () => ({ status: "ready" }) },
  retriever,
  documents,
  indexer: { counts: async () => ({ [HANDBOOK]: handbook.sections.length }) },
});
app.listen(PORT, "127.0.0.1", () => console.log(`back end e2e su http://127.0.0.1:${PORT}`));
