// Demo pubblica: stato condiviso (sola lettura, domande rimaste), conversazioni di questo browser e verifica
// anti-bot con Cloudflare Turnstile. Il back end applica comunque tutti i controlli: qui si adatta solo l'interfaccia.
import { createContext, useContext } from "react";

export const DemoContext = createContext({ enabled: false, turnstileSiteKey: null });
export const useDemo = () => useContext(DemoContext);

// --- conversazioni di questo browser (nella demo il server non dà l'elenco di tutti) ---
const IDS_KEY = "wayfare.demo.conversations";

export function myConversations() {
  try {
    const ids = JSON.parse(localStorage.getItem(IDS_KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function saveConversations(ids) {
  try {
    localStorage.setItem(IDS_KEY, JSON.stringify(ids.slice(-100)));
  } catch {
    // archiviazione non disponibile (navigazione privata): la cronologia dura quanto la pagina
  }
}

export const rememberConversation = (id) => saveConversations([...myConversations().filter((x) => x !== id), id]);
export const forgetConversation = (id) => saveConversations(myConversations().filter((x) => x !== id));

// --- Cloudflare Turnstile ---
let scriptPromise = null;

function loadTurnstile() {
  scriptPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => resolve(window.turnstile);
    s.onerror = () => {
      scriptPromise = null;
      reject(new Error("Impossibile caricare la verifica anti-bot. Controlla la connessione e riprova."));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

/** Un token Turnstile: il widget compare solo se Cloudflare chiede un'interazione. */
export async function turnstileToken(siteKey) {
  const turnstile = await loadTurnstile();
  const host = document.getElementById("turnstile");
  return new Promise((resolve, reject) => {
    const slot = document.createElement("div");
    host.appendChild(slot);
    const done = (fn, value) => {
      turnstile.remove(widget);
      slot.remove();
      fn(value);
    };
    const widget = turnstile.render(slot, {
      sitekey: siteKey,
      appearance: "interaction-only",
      language: "it",
      callback: (token) => done(resolve, token),
      "error-callback": () => done(reject, new Error("Verifica anti-bot non riuscita. Ricarica la pagina e riprova.")),
      "timeout-callback": () => done(reject, new Error("Verifica anti-bot scaduta. Riprova.")),
    });
  });
}
