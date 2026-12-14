// Identificativo di richiesta: uno per ogni richiesta HTTP, riportato in ogni riga di log e nell'header
// X-Request-Id della risposta. Il back end lo passa al data agent, che lo usa nei suoi log e nelle chiamate al
// modello attraverso il proxy: una domanda si segue così dal browser fino a OpenRouter.
import { randomUUID } from "node:crypto";

export const REQUEST_ID_HEADER = "x-request-id";
// un id ricevuto (dal data agent o da un proxy) è accettato solo se ha una forma innocua per i log
const VALID = /^[A-Za-z0-9._-]{8,64}$/;

/** Per pino-http: riusa l'id ricevuto se valido, altrimenti ne genera uno, e lo rimanda nella risposta. */
export function requestId(req, res) {
  const incoming = req.headers[REQUEST_ID_HEADER];
  const id = typeof incoming === "string" && VALID.test(incoming) ? incoming : randomUUID();
  res.setHeader("X-Request-Id", id);
  return id;
}
