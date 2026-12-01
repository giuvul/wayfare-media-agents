import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pino from "pino";

import { createApp } from "../src/app.js";
import { createConversationStore, openDatabase } from "../src/storage/db.js";

const base = {
  FRONTEND_ORIGIN: ["http://localhost:5173"], TRUST_PROXY: 0, CHAT_TIMEOUT_MS: 5000, CHAT_RATE_LIMIT_PER_MIN: 100,
  LLM_MODEL: "test", OPENROUTER_BASE_URL: "https://or.test/api/v1",
  DEMO_MODE: true, DEMO_QUESTIONS_PER_VISITOR: 2, DEMO_QUESTIONS_PER_DAY: 100, DEMO_DAILY_BUDGET_USD: 0,
};

// agente che fallisce subito: qui conta solo se la domanda supera i controlli della demo e arriva all'agente
const agent = { stream: async () => { throw new Error("agente finto") } };
const reachedAgent = (res) => res.status === 500;

function makeDeps(config, { usageDaily = 0, turnstileOk = true } = {}) {
  const calls = [];
  const demoFetch = async (url, init) => {
    calls.push(String(url));
    if (String(url).includes("turnstile")) {
      assert.equal(init.body.get("secret"), config.TURNSTILE_SECRET_KEY);
      return Response.json({ success: turnstileOk && init.body.get("response") === "token-buono" });
    }
    return Response.json({ data: { usage_daily: usageDaily } });
  };
  return {
    calls,
    deps: {
      config, log: pino({ level: "silent" }), getAgent: () => agent, demoFetch,
      checkpointer: { getTuple: async () => undefined, deleteThread: async () => {} },
      conversations: createConversationStore(openDatabase(":memory:")),
      settings: { get: () => ({ model: "test", apiKey: "sk-test" }), dataAgentOverride: () => ({}), describe: async () => ({}) },
      dataAgent: { health: async () => ({ status: "ready" }), deleteChart: async () => {} },
      retriever: { status: async () => ({ chunks: 1 }) },
      documents: {}, indexer: {}, embeddings: {}, embeddingSwitcher: {},
    },
  };
}

async function withServer(deps, fn) {
  const server = createApp(deps).listen(0);
  try {
    await fn(`http://127.0.0.1:${server.address().port}/api`);
  } finally {
    server.close();
  }
}

const ask = (api, headers = {}, sessionId = randomUUID()) => fetch(`${api}/chat`, {
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify({ message: "ciao", sessionId }),
});

test("demo: tutto in sola lettura tranne chat ed eliminazione delle proprie conversazioni", async () => {
  const { deps } = makeDeps(base);
  await withServer(deps, async (api) => {
    const put = (path, body) => fetch(`${api}${path}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    for (const res of [
      await put("/settings", { model: "openai/costoso" }),
      await put("/settings", { apiKey: "sk-or-v1-altrui" }),
      await put("/kb/dictionary", { content: "x" }),
      await fetch(`${api}/kb/documents/handbook.md`, { method: "DELETE" }),
      await fetch(`${api}/kb/cleaning/rebuild`, { method: "POST" }),
      await fetch(`${api}/embeddings/switch`, { method: "POST" }),
    ]) {
      assert.equal(res.status, 403);
      assert.equal((await res.json()).code, "demo");
    }
    assert.ok(reachedAgent(await ask(api)));
    const info = await (await fetch(`${api}/demo`)).json();
    assert.deepEqual(info, { enabled: true, turnstileSiteKey: null, questionsPerVisitor: 2, remainingToday: 1 });
  });
});

test("demo: ogni visitatore vede solo le conversazioni di cui conosce l'id", async () => {
  const { deps } = makeDeps(base);
  const mine = randomUUID();
  deps.conversations.ensure(mine, "Mia");
  deps.conversations.ensure(randomUUID(), "Di un altro");
  await withServer(deps, async (api) => {
    assert.deepEqual((await (await fetch(`${api}/conversations`)).json()).conversations, []);
    const list = (await (await fetch(`${api}/conversations?ids=${mine},non-uuid`)).json()).conversations;
    assert.deepEqual(list.map((c) => c.title), ["Mia"]);
  });
});

test("demo: limite di domande per visitatore e al giorno", async () => {
  const { deps } = makeDeps({ ...base, DEMO_QUESTIONS_PER_VISITOR: 2 });
  await withServer(deps, async (api) => {
    assert.ok(reachedAgent(await ask(api)));
    assert.ok(reachedAgent(await ask(api)));
    const res = await ask(api);
    assert.equal(res.status, 429);
    assert.equal((await res.json()).code, "limite");
  });
  const { deps: d2 } = makeDeps({ ...base, DEMO_QUESTIONS_PER_DAY: 1, DEMO_QUESTIONS_PER_VISITOR: 5 });
  await withServer(d2, async (api) => {
    assert.ok(reachedAgent(await ask(api)));
    assert.match((await (await ask(api)).json()).error, /massimo di domande per oggi/);
  });
});

test("demo: oltre il budget giornaliero di OpenRouter la chat si ferma; il consumo è letto al massimo una volta al minuto", async () => {
  const { deps, calls } = makeDeps({ ...base, DEMO_DAILY_BUDGET_USD: 0.5, DEMO_QUESTIONS_PER_VISITOR: 5 }, { usageDaily: 0.2 });
  await withServer(deps, async (api) => {
    assert.ok(reachedAgent(await ask(api)));
    assert.ok(reachedAgent(await ask(api)));
  });
  assert.deepEqual(calls, ["https://or.test/api/v1/key"]);
  const { deps: over } = makeDeps({ ...base, DEMO_DAILY_BUDGET_USD: 0.5 }, { usageDaily: 0.51 });
  await withServer(over, async (api) => {
    const res = await ask(api);
    assert.equal(res.status, 429);
    assert.equal((await res.json()).code, "budget");
  });
});

test("Turnstile: senza pass niente chat; il token verificato da Cloudflare dà un pass valido", async () => {
  const config = { ...base, DEMO_QUESTIONS_PER_VISITOR: 5, TURNSTILE_SITE_KEY: "0x-sito", TURNSTILE_SECRET_KEY: "0x-segreto" };
  const { deps } = makeDeps(config);
  await withServer(deps, async (api) => {
    assert.equal((await (await fetch(`${api}/demo`)).json()).turnstileSiteKey, "0x-sito");
    const noPass = await ask(api);
    assert.equal(noPass.status, 403);
    assert.equal((await noPass.json()).code, "verifica");
    assert.equal((await ask(api, { "X-Demo-Pass": "123.abc.firma-falsa" })).status, 403);

    const verify = (token) => fetch(`${api}/demo/verify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
    assert.equal((await verify("token-cattivo")).status, 403);
    const { pass, expiresAt } = await (await verify("token-buono")).json();
    assert.ok(expiresAt > Date.now());
    assert.ok(reachedAgent(await ask(api, { "X-Demo-Pass": pass })));
    // pass manomesso: la scadenza cambia, la firma non torna più
    const [exp, ...rest] = pass.split(".");
    assert.equal((await ask(api, { "X-Demo-Pass": [Number(exp) + 1, ...rest].join(".") })).status, 403);
  });
});

test("fuori dalla demo nulla cambia", async () => {
  const { deps } = makeDeps({ ...base, DEMO_MODE: false });
  await withServer(deps, async (api) => {
    assert.deepEqual(await (await fetch(`${api}/demo`)).json(), { enabled: false, turnstileSiteKey: null, questionsPerVisitor: null, remainingToday: null });
    for (let i = 0; i < 4; i++) assert.ok(reachedAgent(await ask(api)));
    assert.equal((await fetch(`${api}/demo/verify`, { method: "POST" })).status, 404);
  });
});
