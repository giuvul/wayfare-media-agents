// Demo pubblica: protegge i crediti OpenRouter quando l'app è online e aperta a chiunque.
// - DEMO_MODE: tutto in sola lettura tranne la chat; ogni visitatore vede solo le proprie conversazioni;
//   domande limitate per visitatore (IP) e in totale al giorno; budget giornaliero in dollari letto da OpenRouter.
// - Turnstile (Cloudflare), attivo se ci sono le chiavi: prima della chat il browser supera la verifica anti-bot e
//   riceve un pass firmato, valido qualche ora, da mandare con ogni domanda.
// I contatori sono in memoria e ripartono a ogni riavvio: il tetto vero resta il limite di credito della chiave.
import { createHmac, randomBytes } from "node:crypto";

import { sameSecret } from "./routes/llmProxy.js";

const PASS_TTL_MS = 2 * 3_600_000;
const BUDGET_TTL_MS = 60_000;
const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** Scritture consentite nella demo: la chat, la verifica anti-bot e l'eliminazione delle proprie conversazioni. */
const DEMO_WRITES = [
  ["POST", /^\/chat$/],
  ["POST", /^\/demo\/verify$/],
  ["DELETE", /^\/conversations\/[^/]+$/],
];

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

export function createDemoGuard({ config, settings, log, fetchImpl = fetch, now = Date.now }) {
  const enabled = config.DEMO_MODE;
  const turnstile = Boolean(config.TURNSTILE_SECRET_KEY);
  const passSecret = randomBytes(32); // i pass valgono fino al riavvio: poi il browser ripete la verifica
  let day = utcDay(now());
  let total = 0;
  const perVisitor = new Map(); // ip -> domande di oggi
  let budget = { at: 0, usedUsd: null };

  function rollDay() {
    const today = utcDay(now());
    if (today !== day) {
      day = today;
      total = 0;
      perVisitor.clear();
    }
  }

  const sign = (payload) => createHmac("sha256", passSecret).update(payload).digest("base64url");

  function issuePass() {
    const expiresAt = now() + PASS_TTL_MS;
    const payload = `${expiresAt}.${randomBytes(9).toString("base64url")}`;
    return { pass: `${payload}.${sign(payload)}`, expiresAt };
  }

  function validPass(pass) {
    const [exp, nonce, sig, ...rest] = String(pass ?? "").split(".");
    if (!exp || !nonce || !sig || rest.length) return false;
    return sameSecret(sig, sign(`${exp}.${nonce}`)) && Number(exp) > now();
  }

  /** Spesa di oggi (giorno UTC) della chiave in uso, da OpenRouter; null se non disponibile. */
  async function usedToday() {
    if (now() - budget.at < BUDGET_TTL_MS) return budget.usedUsd;
    let usedUsd = null;
    try {
      const res = await fetchImpl(`${config.OPENROUTER_BASE_URL}/key`, {
        headers: { Authorization: `Bearer ${settings.get().apiKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { data } = await res.json();
      usedUsd = typeof data?.usage_daily === "number" ? data.usage_daily : null;
    } catch (err) {
      log.warn({ err: err.message }, "demo: consumo giornaliero della chiave non disponibile");
    }
    budget = { at: now(), usedUsd };
    return usedUsd;
  }

  const remainingFor = (ip) => Math.max(0, Math.min(
    config.DEMO_QUESTIONS_PER_VISITOR - (perVisitor.get(ip) ?? 0),
    config.DEMO_QUESTIONS_PER_DAY - total,
  ));

  const refuse = (res, status, code, error) => res.status(status).json({ error, code });

  return {
    enabled,
    turnstile,

    /** Stato per il frontend: modalità, chiave pubblica di Turnstile, domande rimaste a questo visitatore. */
    info(ip) {
      rollDay();
      return {
        enabled,
        turnstileSiteKey: turnstile ? config.TURNSTILE_SITE_KEY : null,
        questionsPerVisitor: enabled ? config.DEMO_QUESTIONS_PER_VISITOR : null,
        remainingToday: enabled ? remainingFor(ip) : null,
      };
    },

    /** Verifica il token di Turnstile con Cloudflare; se valido restituisce un pass firmato. */
    async verify(token, ip) {
      const body = new URLSearchParams({ secret: config.TURNSTILE_SECRET_KEY, response: token });
      if (ip) body.set("remoteip", ip);
      try {
        const res = await fetchImpl(SITEVERIFY_URL, { method: "POST", body, signal: AbortSignal.timeout(10_000) });
        const data = await res.json();
        if (data.success === true) return issuePass();
        log.info({ codes: data["error-codes"] }, "demo: verifica anti-bot non superata");
      } catch (err) {
        log.warn({ err: err.message }, "demo: Cloudflare Turnstile non raggiungibile");
      }
      return null;
    },

    /** Middleware su /api: nella demo blocca ogni modifica tranne quelle in DEMO_WRITES. */
    readOnly(req, res, next) {
      if (!enabled || ["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
      if (DEMO_WRITES.some(([method, path]) => method === req.method && path.test(req.path))) return next();
      return refuse(res, 403, "demo", "Nella demo pubblica questa modifica non è disponibile.");
    },

    /** Middleware della chat: pass anti-bot, limiti di domande e budget giornaliero, in quest'ordine. */
    async chat(req, res, next) {
      if (turnstile && !validPass(req.get("x-demo-pass"))) {
        return refuse(res, 403, "verifica", "Verifica anti-bot scaduta o mancante: ricarica la pagina.");
      }
      if (!enabled) return next();
      rollDay();
      if (total >= config.DEMO_QUESTIONS_PER_DAY) {
        return refuse(res, 429, "limite", "La demo ha raggiunto il numero massimo di domande per oggi. Riprova domani.");
      }
      if ((perVisitor.get(req.ip) ?? 0) >= config.DEMO_QUESTIONS_PER_VISITOR) {
        return refuse(res, 429, "limite", `Hai usato le ${config.DEMO_QUESTIONS_PER_VISITOR} domande disponibili oggi in questa demo. Riprova domani.`);
      }
      if (config.DEMO_DAILY_BUDGET_USD > 0) {
        const used = await usedToday();
        if (used !== null && used >= config.DEMO_DAILY_BUDGET_USD) {
          return refuse(res, 429, "budget", "La demo ha esaurito il budget di oggi. Riprova domani.");
        }
      }
      total += 1;
      perVisitor.set(req.ip, (perVisitor.get(req.ip) ?? 0) + 1);
      next();
    },
  };
}
