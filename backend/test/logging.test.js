// Log: id di richiesta generato e propagato al data agent, token del turno, niente testo delle domande.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { test } from "node:test";
import pino from "pino";

import { createOrchestrator, runTurn } from "../src/agent.js";
import { createApp } from "../src/app.js";
import { createConversationStore, openDatabase } from "../src/storage/db.js";
import { createDataAgentClient, createDataAgentTool } from "../src/tools/dataAgent.js";
import { ScriptedChatModel } from "./fakeModel.js";

// turno lungo: con meno di ~35 s lo strumento non avvia analisi (riserva per la risposta finale)
const config = { FRONTEND_ORIGIN: ["http://localhost:5173"], TRUST_PROXY: 0, CHAT_TIMEOUT_MS: 120_000, CHAT_RATE_LIMIT_PER_MIN: 100, LLM_MODEL: "test" };
const call = (id, name, args, usage) => ({ content: "", tool_calls: [{ id, name, args, type: "tool_call" }], usage });

/** Data agent finto: registra gli header ricevuti e restituisce un'analisi con i suoi token. */
function fakeDataAgent() {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url: String(url), headers: init.headers });
    const body = { answer: "177 campagne.", code: [], charts: [], table: null, cleaning: {}, steps: 1, duration_ms: 5, error: null, completa: true, token: { input: 900, output: 100, total: 1000 } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return { requests, client: createDataAgentClient({ DATA_AGENT_URL: "http://da.test", DATA_AGENT_TOKEN: "x".repeat(16), DATA_AGENT_TIMEOUT_MS: 5000 }, fetchImpl) };
}

function captureLog() {
  const lines = [];
  const stream = new Writable({ write(chunk, _enc, cb) { lines.push(JSON.parse(chunk)); cb(); } });
  return { lines, log: pino({ level: "info" }, stream) };
}

async function withServer(deps, fn) {
  const server = createApp(deps).listen(0);
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

function makeDeps(model, log, tools = []) {
  const { agent, checkpointer } = createOrchestrator({ model, tools, maxModelCalls: 4 });
  return {
    config, log, getAgent: () => agent, checkpointer,
    conversations: createConversationStore(openDatabase(":memory:")),
    settings: { get: () => ({ model: "test" }), dataAgentOverride: () => ({}) },
    dataAgent: { health: async () => ({ status: "ready" }) },
    retriever: { status: async () => ({ chunks: 1 }) },
    documents: {}, indexer: {},
  };
}

test("ogni richiesta ha un id nuovo, restituito in X-Request-Id; un id ricevuto valido viene riusato", () => {
  const { log } = captureLog();
  return withServer(makeDeps(new ScriptedChatModel([]), log), async (base) => {
    const a = (await fetch(`${base}/api/conversations`)).headers.get("x-request-id");
    const b = (await fetch(`${base}/api/conversations`)).headers.get("x-request-id");
    assert.match(a, /^[0-9a-f-]{36}$/);
    assert.notEqual(a, b);
    const kept = await fetch(`${base}/api/conversations`, { headers: { "X-Request-Id": "abc123def456" } });
    assert.equal(kept.headers.get("x-request-id"), "abc123def456");
    const replaced = await fetch(`${base}/api/conversations`, { headers: { "X-Request-Id": "id con spazi e {graffe}" } });
    assert.match(replaced.headers.get("x-request-id"), /^[0-9a-f-]{36}$/);
  });
});

test("il turno registra esito, strumenti e token, l'id arriva al data agent, e la domanda non compare nei log", () => {
  const { lines, log } = captureLog();
  const da = fakeDataAgent();
  const model = new ScriptedChatModel([
    call("c1", "analizza_dati", { task: "Conta le campagne distinte del 2025." }, [500, 40]),
    { content: "Sono 177.", usage: [700, 20] },
  ]);
  const deps = makeDeps(model, log, [createDataAgentTool(da.client)]);
  return withServer(deps, async (base) => {
    const question = "Domanda riservata del cliente ACME: quante campagne?";
    const res = await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: question, sessionId: randomUUID() }) });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.answer, "Sono 177.", JSON.stringify(body));
    const id = res.headers.get("x-request-id");
    assert.equal(da.requests[0].headers["X-Request-Id"], id);
    const turn = lines.find((l) => l.msg === "turno di chat concluso");
    assert.equal(turn.req.id, id);
    assert.equal(turn.status, "done");
    assert.equal(turn.questionChars, question.length);
    assert.deepEqual(turn.tools, ["analizza_dati:ok"]);
    assert.deepEqual(turn.tokens, { orchestratore: { input: 1200, output: 60, total: 1260 }, analista: { input: 900, output: 100, total: 1000 } });
    assert.ok(lines.every((l) => !JSON.stringify(l).includes("ACME")), "il testo della domanda non va nei log");
  });
});

test("runTurn senza token dal provider: contatori a zero, non undefined", async () => {
  const { agent, checkpointer } = createOrchestrator({ model: new ScriptedChatModel(["Ciao."]), tools: [], maxModelCalls: 2 });
  const res = await runTurn({ agent, checkpointer, sessionId: randomUUID(), message: "ciao" });
  assert.deepEqual(res.usage.orchestratore, { input: 0, output: 0, total: 0 });
});
