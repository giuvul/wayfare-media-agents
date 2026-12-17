// Richieste simultanee alla chat ed errori del data agent (dataset non caricato, servizio irraggiungibile), anche
// insieme: un errore catturato in una conversazione non blocca né rallenta le altre, e la conversazione resta usabile.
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

const dataConfig = { DATA_AGENT_URL: "http://data-agent.test", DATA_AGENT_TOKEN: "x".repeat(16), DATA_AGENT_TIMEOUT_MS: 5000 };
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

/** Modello finto che sceglie la risposta in base ai messaggi ricevuti: serve quando le richieste si sovrappongono. */
class RoutingModel extends ScriptedChatModel {
  constructor(route, delayMs = 100) {
    super([]);
    this.route = route;
    this.delayMs = delayMs;
  }
  async *_streamResponseChunks(messages, options, runManager) {
    await sleep(this.delayMs);
    // un modello preparato per questa sola chiamata, con un numero progressivo: l'id del messaggio resta unico
    const n = this.calls++;
    const once = new ScriptedChatModel([]);
    once.responses[n] = this.route(messages);
    once.calls = n;
    yield* once._streamResponseChunks(messages, options, runManager);
  }
}
const lastText = (messages) => String(messages.at(-1).content);
const isToolResult = (messages) => "tool_call_id" in messages.at(-1);

function makeDeps(model, tools = [], overrides = {}) {
  const { agent, checkpointer } = createOrchestrator({ model, tools, maxModelCalls: 4 });
  return {
    config: { ...config, ...overrides },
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

test("in parallelo, il modello fallisce in alcune conversazioni: le altre rispondono e quelle fallite restano usabili", () => {
  const model = new RoutingModel((messages) => (lastText(messages).includes("guasto") ? new Error("upstream connect error") : "Risposta."), 150);
  // il turno deve durare più dei tentativi del middleware (circa 4,5 s), che qui falliscono tutti
  const deps = makeDeps(model, [], { CHAT_TIMEOUT_MS: 20_000 });
  return withServer(deps, async (base) => {
    const turns = ["Domanda 0", "guasto 1", "Domanda 2", "guasto 3", "Domanda 4"].map((message) => ({ id: randomUUID(), message }));
    const responses = await Promise.all(turns.map((t) => ask(base, t.id, t.message)));
    for (const [i, r] of responses.entries()) {
      const failed = turns[i].message.includes("guasto");
      assert.equal(r.status, failed ? 500 : 200);
      const body = await r.json();
      // l'errore è catturato: messaggio per l'utente, senza il dettaglio tecnico del provider
      if (failed) assert.equal(body.error, "Si è verificato un errore durante l'elaborazione. Riprova tra poco.");
      else assert.equal(body.answer, "Risposta.");
    }
    for (const t of turns.filter((x) => x.message.includes("guasto"))) {
      // la risposta fallita resta nella cronologia, marcata come errore, e la conversazione non resta bloccata
      assert.deepEqual(deps.conversations.messages(t.id).map((m) => [m.role, m.status ?? null]), [["user", null], ["assistant", "error"]]);
      const retry = await ask(base, t.id, "Riprovo adesso");
      assert.equal(retry.status, 200);
      assert.equal((await retry.json()).answer, "Risposta.");
    }
  });
});

test("in parallelo, il data agent fallisce per alcune analisi: il modello riceve l'errore e tutte le conversazioni rispondono", () => {
  const detail = "Dataset non disponibile: Il file dei dati (CSV) non è stato trovato.";
  let inFlight = 0;
  let peak = 0;
  const fetchImpl = async (_url, init) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await sleep(100);
    inFlight -= 1;
    const { task } = JSON.parse(init.body);
    if (task.includes("guasto")) return Response.json({ detail }, { status: 503 });
    return Response.json({ answer: `Risultato per: ${task}`, code: [], charts: [], table: null, cleaning: {}, steps: 1, duration_ms: 100, error: null, completa: true });
  };
  const tool = createDataAgentTool(createDataAgentClient(dataConfig, fetchImpl));
  // prima chiamata: delega la domanda all'analista; seconda: risponde con ciò che lo strumento ha restituito
  const model = new RoutingModel((messages) =>
    isToolResult(messages)
      ? (lastText(messages).startsWith("ERRORE") ? "Analisi non disponibile ora." : "Ecco i numeri.")
      : { tool_calls: [{ id: `c-${randomUUID()}`, name: "analizza_dati", args: { task: `Analisi richiesta: ${lastText(messages)}` }, type: "tool_call" }] });
  // turno abbastanza lungo da lasciare all'analisi il tempo minimo (sotto, lo strumento non la avvia)
  const deps = makeDeps(model, [tool], { CHAT_TIMEOUT_MS: 60_000 });
  return withServer(deps, async (base) => {
    const turns = ["CPM per formato", "guasto: spesa per settore", "Impression per aeroporto", "guasto: trend mensile"].map((message) => ({ id: randomUUID(), message }));
    const responses = await Promise.all(turns.map((t) => ask(base, t.id, t.message)));
    assert.ok(peak > 1, "le analisi delle conversazioni diverse devono sovrapporsi");
    for (const [i, r] of responses.entries()) {
      const failed = turns[i].message.includes("guasto");
      assert.equal(r.status, 200); // l'errore dello strumento non fa fallire il turno
      const body = await r.json();
      assert.equal(body.answer, failed ? "Analisi non disponibile ora." : "Ecco i numeri.");
      assert.equal(body.steps.length, 1);
      assert.equal(body.steps[0].ok, !failed);
      if (failed) assert.equal(body.steps[0].artifact.error, detail);
    }
  });
});

test("errore nel salvataggio della domanda: 500, e la conversazione non resta bloccata", () => {
  const deps = makeDeps(new ScriptedChatModel(["Risposta."]));
  const ensure = deps.conversations.ensure;
  let failures = 1;
  deps.conversations.ensure = (...args) => {
    if (failures-- > 0) throw new Error("SQLITE_BUSY: database is locked");
    return ensure(...args);
  };
  return withServer(deps, async (base) => {
    const sessionId = randomUUID();
    const first = await ask(base, sessionId);
    assert.equal(first.status, 500);
    assert.doesNotMatch(await first.text(), /SQLITE_BUSY/);
    const again = await ask(base, sessionId);
    assert.equal(again.status, 200); // senza il rilascio sarebbe 409 "risposta in corso"
    assert.equal((await again.json()).answer, "Risposta.");
  });
});

// --- errori del data agent visti dall'orchestratore ---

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
