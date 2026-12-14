// Store della chat: invio dei messaggi, streaming e interruzione, fuori dai componenti React.
//
// - Lo stato vive qui (reducer.js) e i componenti ne leggono solo la parte che serve (useChatSelector): un token
//   ridisegna la conversazione aperta, non l'intera app né la barra laterale.
// - I token arrivano a decine al secondo: si accumulano e si applicano una volta per frame (requestAnimationFrame).
//   Prima di ogni altro evento del turno quelli in attesa vengono applicati, così l'ordine resta quello del server.
// - Non dipende dal DOM: `schedule` e `streamChat` si sostituiscono nei test.
import { chatReducer, initialChatState } from "./reducer.js";

/**
 * @param {{ streamChat: Function, demoPass?: (renew: boolean) => Promise<string|null>, now?: () => number,
 *   schedule?: (fn: () => void) => any, newId?: () => string }} deps
 */
export function createChatStore({
  streamChat,
  demoPass = async () => null,
  now = () => Date.now(),
  schedule = (fn) => requestAnimationFrame(fn),
  newId = () => crypto.randomUUID(),
}) {
  let state = initialChatState;
  const listeners = new Set();
  const controllers = new Map();
  const pending = new Map(); // id conversazione -> testo dei token non ancora applicati
  let scheduled = false;

  const dispatch = (action) => {
    const next = chatReducer(state, action);
    if (next === state) return;
    state = next;
    for (const l of listeners) l();
  };

  const flush = (id) => {
    const text = pending.get(id);
    if (!text) return;
    pending.delete(id);
    dispatch({ type: "event", id, event: "token", data: { text } });
  };
  const flushAll = () => {
    scheduled = false;
    for (const id of [...pending.keys()]) flush(id);
  };

  const onEvent = (id, hooks) => (event, data) => {
    if (event === "token") {
      pending.set(id, (pending.get(id) ?? "") + data.text);
      if (!scheduled) {
        scheduled = true;
        schedule(flushAll);
      }
      return;
    }
    flush(id); // i token già arrivati vengono prima di questo evento
    if (event === "status") hooks.onStatus?.(id);
    dispatch({ type: "event", id, event, data, now: now() });
  };

  /**
   * Invia un messaggio. `base`: i messaggi già salvati della conversazione. Gli hook: onStatus (la conversazione
   * esiste sul server), onSettled(id, messages) a turno concluso, con o senza errori.
   */
  async function send({ id, message, base = [] }, hooks = {}) {
    const text = message.trim();
    if (!text || state.busy[id]) return;
    const controller = new AbortController();
    controllers.set(id, controller);
    dispatch({
      type: "start", id, base,
      user: { id: newId(), role: "user", text },
      assistant: { id: newId(), role: "assistant", text: "", steps: [], status: "streaming", startedAt: now() },
    });
    const handler = onEvent(id, hooks);
    try {
      const chat = async (renew) => streamChat({ message: text, sessionId: id, signal: controller.signal, onEvent: handler, demoPass: await demoPass(renew) });
      try {
        await chat(false);
      } catch (err) {
        if (err.code !== "verifica") throw err;
        await chat(true); // pass anti-bot scaduto o server riavviato: una nuova verifica e un solo nuovo tentativo
      }
      flush(id);
      dispatch({ type: "fail", id, onlyIfStreaming: true, status: "error", error: "La risposta si è interrotta. Riprova." });
    } catch (err) {
      flush(id);
      const stopped = controller.signal.aborted;
      dispatch({
        type: "fail", id,
        status: stopped ? "stopped" : "error",
        error: stopped
          ? "Risposta interrotta."
          : err.name === "TimeoutError"
            ? "Nessuna risposta in tempo utile. Riprova tra poco."
            : err.message || "Impossibile contattare il server.",
      });
    } finally {
      controllers.delete(id);
      dispatch({ type: "finish", id });
      hooks.onSettled?.(id, state.threads[id]?.messages ?? []);
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send,
    stop: (id) => controllers.get(id)?.abort(),
    /** Toglie la copia locale (conversazione eliminata, o passata alla cache del server a turno concluso). */
    drop: (id) => {
      if (!state.busy[id]) dispatch({ type: "drop", id });
    },
  };
}
