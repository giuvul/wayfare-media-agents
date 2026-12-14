#!/usr/bin/env node
// Qualità della ricerca nella documentazione, separata dalla qualità delle risposte: interroga direttamente il
// retriever (embedding + Chroma) con le query di eval/retrieval.json e misura se le sezioni attese compaiono tra i
// primi k passaggi. Non usa il modello linguistico; costa solo gli embedding delle query (gratuiti con il modello
// predefinito).
//
// Uso (con Chroma avviato e la documentazione indicizzata; legge il .env del repository come il back end):
//   node eval/retrieval.mjs               # modello di embedding e soglia attivi nell'app
//   node eval/retrieval.mjs --k 8         # più passaggi
//   node eval/retrieval.mjs --pause 0     # senza pause (embedding locali o modelli a pagamento)
//
// Metriche: hit@1, hit@3, hit@k (recall: la sezione giusta è tra i primi k), MRR (rango medio reciproco) senza
// soglia; poi l'effetto della soglia di similarità: quante risposte giuste taglia, e quante query senza risposta
// nella documentazione ("fuori") restituiscono comunque passaggi.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { loadConfig } from "../backend/src/config.js";
import { createEmbeddingService } from "../backend/src/embeddings/service.js";
import { createLogger } from "../backend/src/logger.js";
import { createRetriever } from "../backend/src/rag/retriever.js";
import { createSettingsService } from "../backend/src/settings.js";
import { createSettingsStore, openDatabase } from "../backend/src/storage/db.js";

const here = dirname(fileURLToPath(import.meta.url));
const { values: opts } = parseArgs({
  options: {
    k: { type: "string" },
    out: { type: "string", default: join(here, "results") },
    // i modelli gratuiti di OpenRouter accettano 20 richieste al minuto: una query ogni 3,5 s resta sotto
    pause: { type: "string", default: "3500" },
  },
});

const config = loadConfig();
const log = createLogger("warn");
// le impostazioni dell'app (modello di embedding scelto e soglia calibrata) stanno nel database del back end
const store = createSettingsStore(openDatabase(config.STORAGE_DIR));
const settings = createSettingsService({ config, store });
const embeddings = createEmbeddingService({ config, store, getApiKey: () => settings.get().apiKey, log });
const retriever = createRetriever({ config, embeddings });
const target = embeddings.current();
const k = Number(opts.k ?? Math.max(5, config.RAG_TOP_K));

const { query: queries } = JSON.parse(readFileSync(join(here, "retrieval.json"), "utf8"));
const rows = [];
for (const item of queries) {
  // senza soglia: il ranking puro; la soglia si applica dopo, per misurarne l'effetto separatamente
  const search = () => retriever.search(item.q, { topK: k, minSimilarity: -1 });
  // un 429 (limite al minuto) si ripete una volta dopo la finestra
  const hits = await search().catch((err) => (err.status === 429 ? sleep(61_000).then(search) : Promise.reject(err)));
  await sleep(Number(opts.pause));
  const sections = hits.map((h) => String(h.section));
  const rank = item.sezioni.length ? sections.findIndex((s) => item.sezioni.includes(s)) + 1 : 0; // 0 = assente
  const kept = hits.filter((h) => h.similarity >= target.minSimilarity);
  rows.push({
    ...item,
    rank,
    top: hits.slice(0, 3).map((h) => `§${h.section} (${h.similarity})`),
    bestSimilarity: hits[0]?.similarity ?? null,
    keptAfterThreshold: kept.length,
    rankAfterThreshold: rank && rank <= kept.length ? rank : 0,
  });
  process.stdout.write(`${rank ? `@${rank}`.padEnd(4) : item.sezioni.length ? "MISS" : `${kept.length} p`.padEnd(4)} ${item.q}\n`);
}

const answerable = rows.filter((r) => r.sezioni.length);
const outside = rows.filter((r) => !r.sezioni.length);
const share = (n, d) => (d ? n / d : 0);
const pct = (x) => `${(x * 100).toFixed(0)}%`;
const hitAt = (n, list = answerable, key = "rank") => share(list.filter((r) => r[key] && r[key] <= n).length, list.length);
const metrics = {
  "hit@1": hitAt(1),
  "hit@3": hitAt(3),
  [`hit@${k}`]: hitAt(k),
  mrr: share(answerable.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0), answerable.length),
  [`hit@${k} dopo la soglia`]: hitAt(k, answerable, "rankAfterThreshold"),
  "fuori ambito senza passaggi": share(outside.filter((r) => r.keptAfterThreshold === 0).length, outside.length),
};
const byType = {};
for (const r of answerable) {
  byType[r.tipo] ??= { n: 0, hit3: 0 };
  byType[r.tipo].n += 1;
  byType[r.tipo].hit3 += r.rank && r.rank <= 3 ? 1 : 0;
}

const date = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const name = `${date}_retrieval_${target.key.replace(/[^\w.-]+/g, "-")}`;
mkdirSync(opts.out, { recursive: true });
const summary = { data: new Date().toISOString(), embedding: target.key, soglia: target.minSimilarity, fonte_soglia: target.thresholdSource, k, metriche: metrics, per_tipo: byType };
writeFileSync(join(opts.out, `${name}.json`), JSON.stringify({ ...summary, query: rows }, null, 2));
const md = [
  `# Ricerca nella documentazione: ${target.key}`,
  "",
  `Soglia di similarità ${target.minSimilarity} (${target.thresholdSource}), primi ${k} passaggi, ${answerable.length} query con risposta e ${outside.length} senza.`,
  "",
  "| Metrica | Valore |",
  "|---|---|",
  ...Object.entries(metrics).map(([m, v]) => `| ${m} | ${m === "mrr" ? v.toFixed(2) : pct(v)} |`),
  "",
  "| Tipo di query | Query | hit@3 |",
  "|---|---|---|",
  ...Object.entries(byType).map(([t, v]) => `| ${t} | ${v.n} | ${pct(share(v.hit3, v.n))} |`),
  "",
  "| Query | Attese | Rango | Primi 3 | Passaggi dopo la soglia |",
  "|---|---|---|---|---|",
  ...rows.map((r) => `| ${r.q} | ${r.sezioni.map((s) => `§${s}`).join(", ") || "nessuna"} | ${r.sezioni.length ? r.rank || "assente" : "-"} | ${r.top.join(", ")} | ${r.keptAfterThreshold} |`),
  "",
].join("\n");
writeFileSync(join(opts.out, `${name}.md`), md);
console.log(`\n${Object.entries(metrics).map(([m, v]) => `${m} ${m === "mrr" ? v.toFixed(2) : pct(v)}`).join(" · ")}`);
console.log(`report: eval/results/${name}.md`);
