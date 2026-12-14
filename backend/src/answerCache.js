// Cache delle risposte a domande identiche: la stessa prima domanda, con lo stesso modello, gli stessi prompt e gli
// stessi contenuti, riceve la risposta già data, senza chiamare il modello né gli strumenti (tempo e costo zero).
//
// Quando si usa: solo per la PRIMA domanda di una conversazione. Un seguito ("e per Malpensa?") dipende dalla
// cronologia, quindi non è mai la stessa domanda anche se il testo coincide.
// Quando non si usa: risposte con errori o con strumenti falliti, analisi incomplete, data agent in aggiornamento.
//
// Invalidazione:
// - chiave = hash di domanda normalizzata + contesto: modello scelto, versione delle impostazioni, impronta del
//   prompt, modello di embedding e soglia, statistiche e origine del dataset pulito (dal data agent);
// - ogni modifica riuscita a documenti, dati, dizionario, impostazioni o embedding svuota la cache (app.js);
// - scadenza (ANSWER_CACHE_TTL_HOURS, 0 = cache disattivata) e al massimo MAX_ENTRIES voci.
import { createHash } from "node:crypto";

const MAX_ENTRIES = 500;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS answer_cache (
  key        TEXT PRIMARY KEY,
  data       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_answer_cache_created ON answer_cache(created_at);`;

/** Maiuscole, spazi e punteggiatura finale non cambiano la domanda. */
export const normalizeQuestion = (text) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim().replace(/[\s?!.…]+$/u, "");

/** Una risposta si conserva solo se è completa e nessuno strumento è fallito. */
export function isCacheable(assistant) {
  if (assistant.status !== "done" || !assistant.text?.trim()) return false;
  // error su un'analisi riuscita: interrotta per limite di passi o di tempo, quindi parziale
  return (assistant.steps ?? []).every((s) => s.ok !== false && !s.artifact?.error);
}

/**
 * @param {{ db: import("better-sqlite3").Database, ttlMs: number, context: () => Promise<object|null>,
 *   now?: () => number }} opts `context()`: ciò da cui dipende la risposta oltre alla domanda; null = non usare la
 *   cache in questo momento (per esempio dati in aggiornamento).
 */
export function createAnswerCache({ db, ttlMs, context, now = Date.now }) {
  const enabled = ttlMs > 0;
  db.exec(SCHEMA);
  const q = {
    get: db.prepare("SELECT data, created_at FROM answer_cache WHERE key = ?"),
    set: db.prepare("INSERT INTO answer_cache (key, data, created_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data, created_at = excluded.created_at"),
    expire: db.prepare("DELETE FROM answer_cache WHERE created_at <= ?"),
    trim: db.prepare(`DELETE FROM answer_cache WHERE key NOT IN (SELECT key FROM answer_cache ORDER BY created_at DESC LIMIT ${MAX_ENTRIES})`),
    clear: db.prepare("DELETE FROM answer_cache"),
    count: db.prepare("SELECT COUNT(*) AS n FROM answer_cache"),
  };

  return {
    enabled,
    /** Chiave per la domanda nel contesto attuale; null se la cache non va usata ora. */
    async keyFor(message) {
      if (!enabled) return null;
      let ctx;
      try {
        ctx = await context();
      } catch {
        return null; // contesto non verificabile (data agent irraggiungibile): meglio rispondere da capo
      }
      if (!ctx) return null;
      return createHash("sha256").update(JSON.stringify({ q: normalizeQuestion(message), ...ctx })).digest("hex");
    },
    get(key) {
      if (!key) return null;
      const row = q.get.get(key);
      if (!row) return null;
      if (now() - row.created_at >= ttlMs) return null;
      return JSON.parse(row.data);
    },
    set(key, { text, steps, requestedModel }) {
      if (!key) return;
      q.set.run(key, JSON.stringify({ text, steps, requestedModel }), now());
      q.expire.run(now() - ttlMs);
      q.trim.run();
    },
    clear: () => q.clear.run().changes,
    size: () => q.count.get().n,
  };
}
