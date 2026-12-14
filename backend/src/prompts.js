// Prompt in file versionati (src/prompts/*.md) invece che nel codice: si leggono e si confrontano come testo, e
// ognuno ha un'impronta (prime 12 cifre dello SHA-256 del testo finale) che identifica la versione nei log e nei
// report della valutazione. I segnaposto {{NOME}} si sostituiscono al caricamento.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const DIR = new URL("./prompts/", import.meta.url);

/** @returns {{ text: string, version: string }} */
export function loadPrompt(name, vars = {}) {
  const raw = readFileSync(new URL(`${name}.md`, DIR), "utf8").trimEnd();
  const text = raw.replace(/\{\{(\w+)\}\}/g, (_match, key) => {
    if (!(key in vars)) throw new Error(`prompt ${name}: segnaposto {{${key}}} senza valore`);
    return vars[key];
  });
  return { text, version: promptVersion(text) };
}

export const promptVersion = (text) => createHash("sha256").update(text).digest("hex").slice(0, 12);
