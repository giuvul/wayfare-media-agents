// Stato della chat come funzione pura: (stato, azione) -> nuovo stato. Nessun DOM, nessuna rete: si testa in Node.
//
// Lo stato contiene solo le conversazioni con un turno in corso o appena concluso in questa pagina (`threads`) e
// l'insieme di quelle occupate (`busy`). Le conversazioni salvate arrivano dal server attraverso la cache di
// TanStack Query; a turno concluso la copia locale passa a quella cache e qui viene eliminata, quindi lo stato
// non cresce con il numero di conversazioni aperte.
//
// Gli oggetti dei messaggi non toccati restano identici: i componenti memoizzati non si ridisegnano.

export const initialChatState = Object.freeze({ threads: {}, busy: {} });

const stopSteps = (steps) => steps.map((s) => (s.running ? { ...s, running: false } : s));

/** Applica un evento del turno (SSE) al messaggio dell'assistente in corso. */
export function applyEvent(message, event, data, now = Date.now()) {
  switch (event) {
    case "tool_start":
      // il testo arrivato prima di uno strumento era ragionamento, non risposta
      return { ...message, text: "", steps: [...message.steps, { ...data, running: true }] };
    case "tool_end":
      return { ...message, steps: message.steps.map((s) => (s.id === data.id ? { ...s, ...data, running: false } : s)) };
    case "token":
      return { ...message, text: message.text + data.text };
    case "final":
      return {
        ...message, text: data.answer, steps: data.steps, status: "done", durationMs: now - message.startedAt,
        generations: data.generations, requestedModel: data.requestedModel, ...(data.cached ? { cached: true } : {}),
      };
    case "error":
      return { ...message, status: "error", error: data.message, steps: stopSteps(message.steps) };
    default:
      return message; // status e eventi sconosciuti non cambiano il messaggio
  }
}

function updateLast(state, id, fn) {
  const thread = state.threads[id];
  if (!thread || thread.messages.length === 0) return state;
  const last = thread.messages.at(-1);
  const next = fn(last);
  if (next === last) return state;
  return { ...state, threads: { ...state.threads, [id]: { ...thread, messages: [...thread.messages.slice(0, -1), next] } } };
}

export function chatReducer(state, action) {
  switch (action.type) {
    case "start": {
      // base: i messaggi già salvati della conversazione (dalla cache del server), se ce ne sono
      const base = state.threads[action.id]?.messages ?? action.base ?? [];
      return {
        threads: { ...state.threads, [action.id]: { messages: [...base, action.user, action.assistant] } },
        busy: { ...state.busy, [action.id]: true },
      };
    }
    case "event":
      return updateLast(state, action.id, (m) => applyEvent(m, action.event, action.data, action.now));
    case "fail":
      // onlyIfStreaming: il flusso si è chiuso senza "final" né "error" (connessione caduta a metà)
      return updateLast(state, action.id, (m) => {
        if (action.onlyIfStreaming && m.status !== "streaming") return m;
        return { ...m, status: action.status, error: action.error, steps: stopSteps(m.steps) };
      });
    case "finish": {
      const { [action.id]: _done, ...busy } = state.busy;
      return { ...state, busy };
    }
    case "drop": {
      if (!(action.id in state.threads) && !(action.id in state.busy)) return state;
      const { [action.id]: _thread, ...threads } = state.threads;
      const { [action.id]: _busy, ...busy } = state.busy;
      return { threads, busy };
    }
    default:
      return state;
  }
}
