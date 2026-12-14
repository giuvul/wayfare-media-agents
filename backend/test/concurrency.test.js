// Richieste simultanee alla chat ed errori del data agent (dataset non caricato, servizio irraggiungibile).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import pino from "pino";

import { createOrchestrator } from "../src/agent.js";
import { createApp } from "../src/app.js";
import { createConversationStore, openDatabase } from "../src/storage/db.js";
import { createDataAgentClient, createDataAgentTool } from "../src/tools/dataAgent.js";
import { ScriptedChatModel } from "./fakeModel.js";

const config = { FRONTEND_ORIGIN: ["http://localhost:5173"], TRUST_PROXY: 0, CHAT_TIMEOUT_MS: 5000, CHAT_RATE_LIMIT_PER_MIN: 100, LLM_MODEL: "test" };

/** Modello finto che impiega `delayMs` a rispondere: abbastanza per far sovrapporre le richieste. */
class SlowModel extends ScriptedChatModel {
  constructor(responses, delayMs) {
    super(responses);
    this.delayMs = delayMs;
  }
  async *_streamResponseChunks(...args) {
    await sleep(this.delayMs);
    yield* super._streamResponseChunks(...args);
  }
}

function makeDeps(model) {
  const { agent, checkpointer } = createOrchestrator({ model, tools: [], maxModelCalls: 4 });
  return {
    config,
    log: pino({ level: "silent" }),
    getAgent: () => agent,
    checkpointer,
    conversations: createConversationStore(openDatabase(":memory:")),
    settings: { get: () => ({ model: "test" }), dataAgentOverride: () => ({}) },
    dataAgent: { health: async () => ({ status: "ready" }) },
    retriever: { status: async () => ({ chunks: 1 }) },
    documents: {},
    indexer: {},
  };
}

async function withServer(deps, fn) {
  const server = createApp(deps).listen(0);
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}
const ask = (base, sessionId, message = "Quante campagne?") =>
  fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, sessionId }) });

test("due messaggi insieme nella stessa conversazione: il secondo riceve 409, poi la conversazione torna libera", () => {
  const deps = makeDeps(new SlowModel(["Prima risposta.", "Seconda risposta."], 200));
  return withServer(deps, async (base) => {
    const sessionId = randomUUID();
    const [first, second] = await Promise.all([ask(base, sessionId), sleep(50).then(() => ask(base, sessionId))]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 409);
    assert.match((await second.json()).error, /già una risposta in corso/);
    assert.equal((await first.json()).answer, "Prima risposta.");
    const again = await ask(base, sessionId, "E nel 2026?");
    assert.equal(again.status, 200);
    // il messaggio rifiutato non entra nella cronologia: domanda e risposta per ciascuno dei due turni completati
    assert.deepEqual(deps.conversations.messages(sessionId).map((m) => m.role), ["user", "assistant", "user", "assistant"]);
  });
});

test("conversazioni diverse rispondono in parallelo, ognuna con la sua cronologia", () => {
  const n = 5;
  const deps = makeDeps(new SlowModel(Array.from({ length: n }, () => "Risposta."), 300));
  return withServer(deps, async (base) => {
    const ids = Array.from({ length: n }, () => randomUUID());
    const started = Date.now();
    const responses = await Promise.all(ids.map((id, i) => ask(base, id, `Domanda ${i}`)));
    const elapsed = Date.now() - started;
    assert.deepEqual(responses.map((r) => r.status), Array(n).fill(200));
    assert.ok(elapsed < n * 300, `le richieste devono sovrapporsi, non mettersi in fila (${elapsed} ms)`);
    for (const [i, id] of ids.entries()) {
      const saved = deps.conversations.messages(id);
      assert.deepEqual(saved.map((m) => [m.role, m.text]), [["user", `Domanda ${i}`], ["assistant", "Risposta."]]);
    }
  });
});

// --- errori del data agent visti dall'orchestratore ---

const dataConfig = { DATA_AGENT_URL: "http://data-agent.test", DATA_AGENT_TOKEN: "x".repeat(16), DATA_AGENT_TIMEOUT_MS: 5000 };
const invoke = (tool) => tool.invoke({ type: "tool_call", id: "c1", name: "analizza_dati", args: { task: "Conta le campagne distinte." } });

test("dataset non caricato: il modello riceve il motivo dal data agent e l'artifact lo registra", async () => {
  const detail = "Dataset non disponibile: Il file dei dati (CSV) non è stato trovato.";
  const fetchImpl = async () => new Response(JSON.stringify({ detail }), { status: 503, headers: { "Content-Type": "application/json" } });
  const msg = await invoke(createDataAgentTool(createDataAgentClient(dataConfig, fetchImpl)));
  assert.match(msg.content, /^ERRORE: Dataset non disponibile: Il file dei dati \(CSV\) non è stato trovato\./);
  assert.deepEqual([msg.artifact.ok, msg.artifact.error], [false, detail]);
});

test("data agent irraggiungibile: messaggio generico, senza dettagli tecnici", async () => {
  const fetchImpl = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); };
  const msg = await invoke(createDataAgentTool(createDataAgentClient(dataConfig, fetchImpl)));
  assert.match(msg.content, /l'analista dati non è raggiungibile/);
  assert.doesNotMatch(msg.content, /ECONNREFUSED|fetch failed/);
});

test("risposta del data agent non valida (HTML di un proxy): trattata come errore, non come analisi", async () => {
  const fetchImpl = async () => new Response("<html>502 Bad Gateway</html>", { status: 502 });
  const msg = await invoke(createDataAgentTool(createDataAgentClient(dataConfig, fetchImpl)));
  assert.equal(msg.artifact.ok, false);
  assert.doesNotMatch(msg.content, /<html>/);
});
