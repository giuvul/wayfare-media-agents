// Cache delle risposte alla stessa prima domanda: chiave, scadenza, invalidazione e comportamento nella chat.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pino from "pino";

import { createOrchestrator } from "../src/agent.js";
import { createAnswerCache, isCacheable, normalizeQuestion } from "../src/answerCache.js";
import { createApp } from "../src/app.js";
import { createConversationStore, openDatabase } from "../src/storage/db.js";
import { ScriptedChatModel } from "./fakeModel.js";

const HOUR = 3_600_000;

test("domande uguali a meno di maiuscole, spazi e punteggiatura finale", () => {
  assert.equal(normalizeQuestion("  Qual è il  LISTINO CPM?? "), "qual è il listino cpm");
  assert.equal(normalizeQuestion("Qual è il listino CPM"), normalizeQuestion("qual è il listino cpm?"));
  assert.notEqual(normalizeQuestion("listino CPM a Linate?"), normalizeQuestion("listino CPM a Malpensa?"));
});

test("si conservano solo risposte complete, senza strumenti falliti né analisi interrotte", () => {
  const ok = { status: "done", text: "Risposta.", steps: [{ ok: true, artifact: {} }] };
  assert.equal(isCacheable(ok), true);
  assert.equal(isCacheable({ ...ok, status: "error" }), false);
  assert.equal(isCacheable({ ...ok, text: "  " }), false);
  assert.equal(isCacheable({ ...ok, steps: [{ ok: false }] }), false);
  assert.equal(isCacheable({ ...ok, steps: [{ ok: true, artifact: { error: "limite di passi raggiunto" } }] }), false);
});

test("chiave dal contesto, scadenza, svuotamento e cache disattivata", async () => {
  let t = 0;
  let ctx = { model: "a" };
  const cache = createAnswerCache({ db: openDatabase(":memory:"), ttlMs: HOUR, context: async () => ctx, now: () => t });
  const key = await cache.keyFor("Listino CPM?");
  assert.equal(key, await cache.keyFor("listino cpm"));
  cache.set(key, { text: "Gate Screen 18 €", steps: [] });
  assert.equal(cache.get(key).text, "Gate Screen 18 €");

  ctx = { model: "b" }; // altro modello: altra chiave
  assert.notEqual(await cache.keyFor("Listino CPM?"), key);
  ctx = null; // contesto non utilizzabile (dati in aggiornamento)
  assert.equal(await cache.keyFor("Listino CPM?"), null);

  t = HOUR; // scaduta
  assert.equal(cache.get(key), null);
  t = 0;
  assert.equal(cache.clear(), 1);
  assert.equal(cache.get(key), null);

  const failing = createAnswerCache({ db: openDatabase(":memory:"), ttlMs: HOUR, context: async () => { throw new Error("data agent giù"); } });
  assert.equal(await failing.keyFor("x"), null);
  const off = createAnswerCache({ db: openDatabase(":memory:"), ttlMs: 0, context: async () => ({}) });
  assert.equal(off.enabled, false);
  assert.equal(await off.keyFor("x"), null);
});

test("al massimo 500 voci: le più vecchie escono", async () => {
  let t = 0;
  const cache = createAnswerCache({ db: openDatabase(":memory:"), ttlMs: 1000 * HOUR, context: async () => ({}), now: () => t });
  const first = await cache.keyFor("domanda 0");
  for (let i = 0; i < 505; i++) {
    t = i;
    cache.set(await cache.keyFor(`domanda ${i}`), { text: `r${i}`, steps: [] });
  }
  assert.equal(cache.size(), 500);
  assert.equal(cache.get(first), null);
  assert.equal(cache.get(await cache.keyFor("domanda 504")).text, "r504");
});

// --- nella chat ---

const config = { FRONTEND_ORIGIN: ["http://localhost:5173"], TRUST_PROXY: 0, CHAT_TIMEOUT_MS: 5000, CHAT_RATE_LIMIT_PER_MIN: 100, LLM_MODEL: "test" };

function makeDeps(model) {
  const db = openDatabase(":memory:");
  const { agent, checkpointer } = createOrchestrator({ model, tools: [], maxModelCalls: 4 });
  const removed = [];
  return {
    config,
    log: pino({ level: "silent" }),
    getAgent: () => agent,
    checkpointer,
    conversations: createConversationStore(db),
    settings: { get: () => ({ model: "test" }), dataAgentOverride: () => ({}) },
    dataAgent: { health: async () => ({ status: "ready" }) },
    retriever: { status: async () => ({ chunks: 1 }) },
    documents: { remove: async (id) => removed.push(id) },
    indexer: { removeDocument: async () => {} },
    answerCache: createAnswerCache({ db, ttlMs: HOUR, context: async () => ({ model: "test" }) }),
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
const ask = (base, sessionId, message) =>
  fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, sessionId }) }).then((r) => r.json());

test("stessa prima domanda in un'altra conversazione: risposta dalla cache, senza chiamare il modello", () => {
  const model = new ScriptedChatModel(["Il listino del Gate Screen è 18 € [§3.1].", "Per Malpensa vale lo stesso listino [§3.1]."]);
  const deps = makeDeps(model);
  return withServer(deps, async (base) => {
    const first = await ask(base, randomUUID(), "Listino del Gate Screen?");
    assert.equal(first.cached, undefined);
    const other = randomUUID();
    const again = await ask(base, other, "  listino del gate screen ");
    assert.equal(again.cached, true);
    assert.equal(again.answer, first.answer);
    assert.equal(model.calls, 1, "il modello non è stato richiamato");
    // la risposta dalla cache è salvata nella cronologia come le altre
    assert.deepEqual(deps.conversations.messages(other).map((m) => [m.role, m.text]), [["user", "listino del gate screen"], ["assistant", first.answer]]);

    // il seguito va al modello, e il modello vede lo scambio servito dalla cache
    const follow = await ask(base, other, "E per Malpensa?");
    assert.equal(follow.cached, undefined);
    assert.equal(model.calls, 2);
    const seen = model.received[1].map((m) => [m.type, String(m.content)]).slice(1);
    assert.deepEqual(seen, [["human", "listino del gate screen"], ["ai", first.answer], ["human", "E per Malpensa?"]]);
  });
});

test("un seguito non usa mai la cache, anche se il testo è uguale a una prima domanda", () => {
  const model = new ScriptedChatModel(["Prima.", "Seconda.", "Terza."]);
  const deps = makeDeps(model);
  return withServer(deps, async (base) => {
    await ask(base, randomUUID(), "E per Malpensa?");
    const session = randomUUID();
    await ask(base, session, "Listino CPM?");
    const follow = await ask(base, session, "E per Malpensa?");
    assert.equal(follow.cached, undefined);
    assert.equal(follow.answer, "Terza.");
  });
});

test("una modifica riuscita alla knowledge base svuota la cache, una rifiutata no", () => {
  const model = new ScriptedChatModel(["Risposta 1.", "Risposta 2."]);
  const deps = makeDeps(model);
  return withServer(deps, async (base) => {
    await ask(base, randomUUID(), "Penale a 10 giorni?");
    assert.equal(deps.answerCache.size(), 1);
    const bad = await fetch(`${base}/api/kb/documents/non-valido`, { method: "DELETE" });
    assert.equal(bad.status, 400);
    assert.equal(deps.answerCache.size(), 1, "richiesta rifiutata: la cache resta");
    const del = await fetch(`${base}/api/kb/documents/vecchio.md`, { method: "DELETE" });
    assert.equal(del.status, 204);
    assert.equal(deps.answerCache.size(), 0);
    const fresh = await ask(base, randomUUID(), "Penale a 10 giorni?");
    assert.equal(fresh.answer, "Risposta 2.", "dopo la modifica la domanda va di nuovo al modello");
  });
});
