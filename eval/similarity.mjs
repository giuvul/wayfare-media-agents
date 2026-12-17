#!/usr/bin/env node
// Si può estendere la cache delle risposte alle domande "simili"? Questo esperimento misura se la similarità tra
// embedding separa le riformulazioni della stessa domanda (stessa risposta) dalle domande quasi uguali ma con
// risposta diversa: un altro anno, trimestre, aeroporto, metrica, "top 5" invece di "top 10", "escludendo" invece di
// "includendo". Le coppie sono in eval/similarity.json. Non usa il modello linguistico, solo gli embedding.
//
// Uso (legge il .env del repository come il back end):
//   node eval/similarity.mjs                                         # modello di embedding attivo nell'app
//   node eval/similarity.mjs --model openai/text-embedding-3-small   # un altro modello OpenRouter
//   node eval/similarity.mjs --provider local --model Xenova/multilingual-e5-small
//
// Una cache per domande simili è sicura solo se esiste una soglia che riconosce le riformulazioni senza far passare
// nessuna domanda diversa: il report indica se esiste e quante riformulazioni riconoscerebbe.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { loadConfig } from "../backend/src/config.js";
import { createEmbeddingService } from "../backend/src/embeddings/service.js";
import { createLogger } from "../backend/src/logger.js";
import { createSettingsService } from "../backend/src/settings.js";
import { createSettingsStore, openDatabase } from "../backend/src/storage/db.js";

const here = dirname(fileURLToPath(import.meta.url));
const { values: opts } = parseArgs({
  options: {
    provider: { type: "string" },
    model: { type: "string" },
    out: { type: "string", default: join(here, "results") },
  },
});

const config = loadConfig();
const store = createSettingsStore(openDatabase(config.STORAGE_DIR));
const settings = createSettingsService({ config, store });
const service = createEmbeddingService({ config, store, getApiKey: () => settings.get().apiKey, log: createLogger("warn") });
const target = opts.model ? service.target({ provider: opts.provider ?? "openrouter", model: opts.model }) : service.current();
const embeddings = service.getEmbeddings(target);

const { coppie: pairs } = JSON.parse(readFileSync(join(here, "similarity.json"), "utf8"));
const texts = [...new Set(pairs.flatMap((p) => [p.a, p.b]))];
// una cache confronta domanda con domanda: per i modelli locali entrambe con il prefisso delle query (E5);
// per OpenRouter una sola richiesta per tutti i testi (i modelli gratuiti accettano 20 richieste al minuto)
const vectors = target.provider === "local"
  ? await Promise.all(texts.map((t) => embeddings.embedQuery(t)))
  : await embeddings.embedDocuments(texts);
const byText = new Map(texts.map((t, i) => [t, vectors[i]]));

const cosine = (x, y) => {
  let dot = 0, nx = 0, ny = 0;
  for (let i = 0; i < x.length; i++) {
    dot += x[i] * y[i];
    nx += x[i] * x[i];
    ny += y[i] * y[i];
  }
  return dot / Math.sqrt(nx * ny);
};
const rows = pairs.map((p) => ({ ...p, similarity: Number(cosine(byText.get(p.a), byText.get(p.b)).toFixed(4)) }));
const same = rows.filter((r) => r.tipo === "parafrasi").map((r) => r.similarity);
const different = rows.filter((r) => r.tipo === "diversa").map((r) => r.similarity);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const pct = (n, d) => `${Math.round((n / d) * 100)}%`;

// soglia sicura: appena sopra la domanda diversa più simile (nessuna risposta sbagliata servita)
const safeThreshold = Math.max(...different) + 0.0001;
const recognizedSafe = same.filter((s) => s >= safeThreshold).length;
// soglia utile: la riformulazione meno simile (tutte riconosciute), e quante domande diverse passerebbero
const usefulThreshold = Math.min(...same);
const wrongUseful = different.filter((s) => s >= usefulThreshold).length;
const metrics = {
  parafrasi: { n: same.length, min: Math.min(...same), mediana: median(same), max: Math.max(...same) },
  diverse: { n: different.length, min: Math.min(...different), mediana: median(different), max: Math.max(...different) },
  separabili: Math.max(...different) < Math.min(...same),
  soglia_sicura: { soglia: Number(safeThreshold.toFixed(4)), parafrasi_riconosciute: recognizedSafe },
  soglia_che_riconosce_tutte: { soglia: usefulThreshold, risposte_sbagliate: wrongUseful },
};

const date = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const name = `${date}_similarita_${target.key.replace(/[^\w.-]+/g, "-")}`;
mkdirSync(opts.out, { recursive: true });
writeFileSync(join(opts.out, `${name}.json`), JSON.stringify({ data: new Date().toISOString(), embedding: target.key, metriche: metrics, coppie: rows }, null, 2));
const f = (x) => x.toFixed(3);
const md = [
  `# Cache per domande simili: ${target.key}`,
  "",
  `${same.length} riformulazioni (stessa risposta) e ${different.length} domande quasi uguali con risposta diversa.`,
  "",
  "| | min | mediana | max |",
  "|---|---|---|---|",
  `| Riformulazioni | ${f(metrics.parafrasi.min)} | ${f(metrics.parafrasi.mediana)} | ${f(metrics.parafrasi.max)} |`,
  `| Domande diverse | ${f(metrics.diverse.min)} | ${f(metrics.diverse.mediana)} | ${f(metrics.diverse.max)} |`,
  "",
  metrics.separabili
    ? `Le due famiglie sono separabili: con soglia ${f(safeThreshold)} nessuna risposta sbagliata, ${recognizedSafe} riformulazioni su ${same.length} riconosciute (${pct(recognizedSafe, same.length)}).`
    : `Le due famiglie NON sono separabili. Con la soglia più bassa che non sbaglia mai (${f(safeThreshold)}) si riconoscono ${recognizedSafe} riformulazioni su ${same.length} (${pct(recognizedSafe, same.length)}); con quella che le riconosce tutte (${f(usefulThreshold)}) si servirebbero ${wrongUseful} risposte sbagliate su ${different.length} (${pct(wrongUseful, different.length)}).`,
  "",
  "| Similarità | Tipo | Differenza | Domanda A | Domanda B |",
  "|---|---|---|---|---|",
  ...[...rows].sort((x, y) => y.similarity - x.similarity)
    .map((r) => `| ${f(r.similarity)} | ${r.tipo} | ${r.differenza ?? ""} | ${r.a} | ${r.b} |`),
  "",
].join("\n");
writeFileSync(join(opts.out, `${name}.md`), md);
console.log(md.split("\n").slice(0, 10).join("\n"));
console.log(`report: eval/results/${name}.md`);
