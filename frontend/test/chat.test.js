// Stato della chat senza DOM né React: reducer puro e store con streaming finto.
import assert from "node:assert/strict";
import { test } from "node:test";

import { applyEvent, chatReducer, initialChatState } from "../src/chat/reducer.js";
import { createChatStore } from "../src/chat/store.js";

const assistant = { id: "a", role: "assistant", text: "", steps: [], status: "streaming", startedAt: 1000 };
const started = (base = []) =>
  chatReducer(initialChatState, { type: "start", id: "c1", base, user: { id: "u", role: "user", text: "ciao" }, assistant });

test("start aggiunge domanda e risposta in corso, dopo i messaggi salvati", () => {
  const saved = [{ id: "old", role: "user", text: "prima" }];
  const s = started(saved);
  assert.deepEqual(s.threads.c1.messages.map((m) => m.id), ["old", "u", "a"]);
  assert.equal(s.busy.c1, true);
});

test("eventi del turno: strumento, token, risposta finale", () => {
  let m = applyEvent(assistant, "token", { text: "Cerco…" });
  m = applyEvent(m, "tool_start", { id: "t1", name: "cerca_documentazione" });
  assert.equal(m.text, "", "il testo prima di uno strumento era ragionamento");
  assert.equal(m.steps[0].running, true);
  m = applyEvent(m, "tool_end", { id: "t1", output: "ok" });
  assert.deepEqual(m.steps[0], { id: "t1", name: "cerca_documentazione", output: "ok", running: false });
  m = applyEvent(m, "token", { text: "La penale " });
  m = applyEvent(m, "token", { text: "è del 50%." });
  assert.equal(m.text, "La penale è del 50%.");
  m = applyEvent(m, "final", { answer: "La penale è del 50% [§4.3].", steps: m.steps, generations: [], requestedModel: "x" }, 4500);
  assert.equal(m.status, "done");
  assert.equal(m.durationMs, 3500);
});

test("errore: chiude gli strumenti in corso", () => {
  let m = applyEvent(assistant, "tool_start", { id: "t1", name: "analizza_dati" });
  m = applyEvent(m, "error", { message: "Analista non disponibile" });
  assert.equal(m.status, "error");
  assert.equal(m.steps[0].running, false);
});

test("gli altri messaggi restano gli stessi oggetti (memo non li ridisegna)", () => {
  const s = started([{ id: "old", role: "user", text: "prima" }]);
  const next = chatReducer(s, { type: "event", id: "c1", event: "token", data: { text: "x" } });
  assert.equal(next.threads.c1.messages[0], s.threads.c1.messages[0]);
  assert.equal(next.threads.c1.messages[1], s.threads.c1.messages[1]);
  assert.notEqual(next.threads.c1.messages[2], s.threads.c1.messages[2]);
  assert.equal(next.busy, s.busy, "busy invariato: la barra laterale non si ridisegna");
});

test("fail onlyIfStreaming non tocca una risposta conclusa; drop libera la conversazione", () => {
  let s = started();
  s = chatReducer(s, { type: "event", id: "c1", event: "final", data: { answer: "ok", steps: [] }, now: 2000 });
  const same = chatReducer(s, { type: "fail", id: "c1", onlyIfStreaming: true, status: "error", error: "x" });
  assert.equal(same, s);
  s = chatReducer(s, { type: "finish", id: "c1" });
  s = chatReducer(s, { type: "drop", id: "c1" });
  assert.deepEqual(s, { threads: {}, busy: {} });
  assert.equal(chatReducer(s, { type: "drop", id: "c1" }), s);
});

/** Stream finto: emette gli eventi dati; `hold` lo tiene aperto finché il segnale non viene annullato. */
function fakeStream(events, { hold = false, fail = null } = {}) {
  const calls = [];
  const streamChat = async ({ onEvent, signal, demoPass, sessionId, message }) => {
    calls.push({ demoPass, sessionId, message });
    if (fail && calls.length === 1) throw fail;
    for (const [e, d] of events) onEvent(e, d);
    if (hold) {
      await new Promise((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("annullata", "AbortError"))));
    }
  };
  return { streamChat, calls };
}

function manualFrames() {
  const queue = [];
  return { schedule: (fn) => queue.push(fn), run: () => queue.splice(0).forEach((fn) => fn()), pending: () => queue.length };
}

test("store: i token si applicano una volta per frame, in ordine con gli altri eventi", async () => {
  const frames = manualFrames();
  let renders = 0;
  const { streamChat } = fakeStream([["status", {}], ["token", { text: "a" }], ["token", { text: "b" }], ["token", { text: "c" }]], { hold: true });
  let n = 0;
  const store = createChatStore({ streamChat, schedule: frames.schedule, newId: () => `m${++n}`, now: () => 0 });
  store.subscribe(() => renders++);
  const done = store.send({ id: "c1", message: "  domanda  " });
  await new Promise((r) => setImmediate(r));
  const before = renders;
  assert.equal(store.getState().threads.c1.messages[1].text, "", "nessun token prima del frame");
  assert.equal(frames.pending(), 1, "un solo frame richiesto per tre token");
  frames.run();
  assert.equal(store.getState().threads.c1.messages[1].text, "abc");
  assert.equal(renders, before + 1, "tre token, un solo aggiornamento");
  assert.equal(store.getState().threads.c1.messages[0].text, "domanda");
  store.stop("c1");
  await done;
  const last = store.getState().threads.c1.messages[1];
  assert.equal(last.status, "stopped");
  assert.equal(last.text, "abc");
  assert.equal(store.getState().busy.c1, undefined);
});

test("store: token in attesa applicati prima della risposta finale; onSettled riceve i messaggi", async () => {
  const frames = manualFrames();
  const { streamChat } = fakeStream([["token", { text: "bozza" }], ["final", { answer: "Risposta [§1].", steps: [] }]]);
  const store = createChatStore({ streamChat, schedule: frames.schedule, now: () => 5 });
  let settled;
  let status = 0;
  await store.send({ id: "c1", message: "x" }, { onStatus: () => status++, onSettled: (id, msgs) => (settled = { id, msgs }) });
  assert.equal(settled.id, "c1");
  assert.equal(settled.msgs[1].text, "Risposta [§1].");
  assert.equal(settled.msgs[1].status, "done");
  frames.run(); // il frame arriva dopo: non deve riscrivere la risposta finale
  assert.equal(store.getState().threads.c1.messages[1].text, "Risposta [§1].");
  assert.equal(status, 0);
  store.drop("c1");
  assert.equal(store.getState().threads.c1, undefined);
});

test("store: flusso chiuso senza final è un errore; una conversazione occupata rifiuta un secondo invio", async () => {
  const { streamChat, calls } = fakeStream([["token", { text: "a metà" }]], {});
  const store = createChatStore({ streamChat, schedule: () => {} });
  await store.send({ id: "c1", message: "x" });
  const m = store.getState().threads.c1.messages[1];
  assert.equal(m.status, "error");
  assert.match(m.error, /interrotta/);
  assert.equal(m.text, "a metà");

  const held = fakeStream([], { hold: true });
  const busy = createChatStore({ streamChat: held.streamChat, schedule: () => {} });
  const first = busy.send({ id: "c2", message: "uno" });
  await busy.send({ id: "c2", message: "due" });
  assert.equal(held.calls.length, 1);
  busy.drop("c2");
  assert.ok(busy.getState().threads.c2, "drop ignorato mentre il turno è in corso");
  busy.stop("c2");
  await first;
  assert.equal(calls.length, 1);
});

test("store: errore del server e nuovo tentativo dopo la verifica anti-bot", async () => {
  const verify = Object.assign(new Error("Verifica scaduta"), { code: "verifica" });
  const { streamChat, calls } = fakeStream([["final", { answer: "ok", steps: [] }]], { fail: verify });
  const passes = [];
  const store = createChatStore({ streamChat, schedule: () => {}, demoPass: async (renew) => (passes.push(renew), renew ? "nuovo" : "vecchio") });
  await store.send({ id: "c1", message: "x" });
  assert.deepEqual(passes, [false, true]);
  assert.deepEqual(calls.map((c) => c.demoPass), ["vecchio", "nuovo"]);
  assert.equal(store.getState().threads.c1.messages[1].status, "done");

  const limit = Object.assign(new Error("Limite di domande raggiunto"), { code: "limite" });
  const failing = createChatStore({ streamChat: fakeStream([], { fail: limit }).streamChat, schedule: () => {} });
  await failing.send({ id: "c1", message: "x" });
  assert.equal(failing.getState().threads.c1.messages[1].error, "Limite di domande raggiunto");

  const timeout = createChatStore({ streamChat: async () => { throw new DOMException("t", "TimeoutError"); }, schedule: () => {} });
  await timeout.send({ id: "c1", message: "x" });
  assert.match(timeout.getState().threads.c1.messages[1].error, /tempo utile/);
});
