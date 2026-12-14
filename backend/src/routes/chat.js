// POST /api/chat: un turno di conversazione, in JSON o in streaming SSE. Domanda e risposta vengono salvate.
import { randomUUID } from "node:crypto";
import express from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";

import { PROMPT_VERSION, recordExchange, runTurn } from "../agent.js";
import { isCacheable } from "../answerCache.js";
import { userFacingError } from "../errors.js";

const ChatRequest = z.object({
  message: z.string().trim().min(1, "Il messaggio è vuoto.").max(2000, "Il messaggio supera i 2000 caratteri."),
  sessionId: z.uuid("sessionId deve essere un UUID."),
});

export function chatRouter({ config, getAgent, checkpointer, conversations, activeSessions, settings, shutdownSignal, answerCache }) {
  const router = express.Router();
  router.use(express.json({ limit: "16kb" }));
  const limiter = rateLimit({
    windowMs: 60_000,
    limit: config.CHAT_RATE_LIMIT_PER_MIN,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Troppe richieste: attendi un minuto prima di riprovare." },
  });

  router.post("/chat", limiter, async (req, res) => {
    const parsed = ChatRequest.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
    const { message, sessionId } = parsed.data;
    if (activeSessions.has(sessionId)) {
      return res.status(409).json({ error: "C'è già una risposta in corso per questa conversazione." });
    }
    activeSessions.add(sessionId);

    const clientGone = new AbortController();
    res.on("close", () => !res.writableFinished && clientGone.abort());
    const signals = [clientGone.signal, AbortSignal.timeout(config.CHAT_TIMEOUT_MS)];
    const signal = AbortSignal.any(shutdownSignal ? [...signals, shutdownSignal] : signals);
    const wantsStream = req.accepts(["application/json", "text/event-stream"]) === "text/event-stream";

    const started = Date.now();
    // modello scelto al momento del turno: l'interfaccia lo confronta con quello che ha risposto davvero
    const requestedModel = settings.get().model;
    const assistant = { id: randomUUID(), role: "assistant", text: "", steps: [], status: "done", requestedModel };
    // gli step arrivati prima di un errore restano visibili anche nella cronologia
    const partial = new Map();
    const track = (event, data) => {
      if (event === "tool_start" || event === "tool_end") partial.set(data.id, { ...partial.get(data.id), ...data });
    };

    let send = () => {};
    let heartbeat = null;
    let conversation = null;
    let usage = null;
    let cacheKey = null;
    let cache = "no"; // esito per il log: "no" (non applicabile), "miss", "hit"
    try {
      // solo la prima domanda di una conversazione: un seguito dipende dalla cronologia
      const firstQuestion = !conversations.get(sessionId) || conversations.messages(sessionId).length === 0;
      if (answerCache?.enabled && firstQuestion) {
        cacheKey = await answerCache.keyFor(message);
        if (cacheKey) cache = "miss";
      }
      conversation = conversations.ensure(sessionId, message);
      conversations.addMessage(sessionId, { id: randomUUID(), role: "user", text: message });
    } catch (err) {
      activeSessions.delete(sessionId); // senza salvataggio il turno non parte, e la conversazione non resta bloccata
      throw err;
    }
    if (wantsStream) {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no", // niente buffering dei proxy: gli eventi arrivano subito
      });
      send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      heartbeat = setInterval(() => res.write(": keep-alive\n\n"), 15_000);
      send("status", { stage: "thinking", conversation });
    }

    try {
      const cached = answerCache?.get(cacheKey);
      if (cached) {
        cache = "hit";
        // la risposta entra anche nella memoria dell'agente: i seguiti hanno il contesto della prima domanda
        await recordExchange({ agent: await getAgent(), sessionId, message, answer: cached.text });
        Object.assign(assistant, { text: cached.text, steps: cached.steps, cached: true });
        send("final", { answer: cached.text, steps: cached.steps, generations: [], requestedModel, cached: true });
      } else {
        const result = await runTurn({
          agent: await getAgent(),
          checkpointer,
          sessionId,
          message,
          signal,
          deadline: started + config.CHAT_TIMEOUT_MS,
          requestId: req.id,
          onEvent: (event, data) => {
            track(event, data);
            send(event, event === "final" ? { ...data, requestedModel } : data);
          },
        });
        Object.assign(assistant, { text: result.answer, steps: result.steps, generations: result.generations });
        usage = result.usage;
        if (cacheKey && isCacheable(assistant)) answerCache.set(cacheKey, assistant);
      }
    } catch (err) {
      const stopped = clientGone.signal.aborted;
      const restarting = shutdownSignal?.aborted;
      Object.assign(assistant, {
        steps: [...partial.values()],
        status: stopped ? "stopped" : "error",
        error: stopped ? "Risposta interrotta." : restarting ? "Il server si sta riavviando: invia di nuovo il messaggio tra poco." : userFacingError(err),
      });
      if (!stopped) req.log.error({ err }, "turno di chat fallito");
      send("error", { message: assistant.error });
    } finally {
      // prima si libera la conversazione: un errore nel salvataggio non deve lasciarla bloccata
      activeSessions.delete(sessionId);
      clearInterval(heartbeat);
      assistant.durationMs = Date.now() - started;
      // una riga per turno: esito, tempi, strumenti e token; della domanda solo la lunghezza, non il testo
      req.log.info({
        sessionId,
        status: assistant.status,
        durationMs: assistant.durationMs,
        model: requestedModel,
        prompt: PROMPT_VERSION,
        questionChars: message.length,
        tools: (assistant.steps ?? []).map((s) => `${s.tool}:${s.ok === false ? "errore" : "ok"}`),
        tokens: usage,
        cache,
      }, "turno di chat concluso");
      try {
        conversations.addMessage(sessionId, assistant);
      } catch (err) {
        req.log.error({ err }, "risposta non salvata nella cronologia");
      }
    }

    if (wantsStream) return res.end();
    if (assistant.status === "error") return res.status(500).json({ error: assistant.error });
    return res.json({ answer: assistant.text, steps: assistant.steps, generations: assistant.generations, requestedModel, conversation, ...(assistant.cached ? { cached: true } : {}) });
  });

  return router;
}
