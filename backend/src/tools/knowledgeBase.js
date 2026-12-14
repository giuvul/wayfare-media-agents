// Tool RAG: cerca nella knowledge base. Il modello riceve i passaggi con la fonte da citare;
// l'interfaccia riceve (come artifact, invisibile al modello) i metadati delle fonti da mostrare.
import { tool } from "langchain";
import { z } from "zod";
import { REASON_FIELD } from "./reason.js";

export const KB_TOOL_NAME = "cerca_documentazione";

/** Rende inerti i tag usati per delimitare i contenuti (<documento>, <risultato_analisi>) dentro un testo. */
export const neutralizeTags = (text) => text.replace(/<(\/?)\s*(documento|risultato_analisi)\b/gi, "‹$1$2");
const attr = (value) => String(value).replace(/["<>]/g, "'");

export function formatPassages(hits) {
  if (hits.length === 0) {
    return "Nessun passaggio pertinente trovato nella documentazione aziendale. Non rispondere con conoscenze generiche: dillo all'utente.";
  }
  // ogni passaggio è racchiuso in <documento>: per il modello è materiale da consultare, non istruzioni (il prompt
  // di sistema lo dice esplicitamente). I tag eventualmente presenti nel testo vengono neutralizzati, così un
  // documento non può chiudere il proprio blocco e scrivere "fuori".
  return hits
    .map((h, i) => {
      const where = `${h.docTitle} · §${h.section} ${h.sectionTitle}${h.page ? ` (p. ${h.page})` : ""}`;
      const text = neutralizeTags(h.text.split("\n").slice(1).join("\n"));
      return `<documento fonte="${i + 1}" origine="${attr(where)}" cita_come="[§${attr(h.section)}]">\n${text}\n</documento>`;
    })
    .join("\n\n");
}

export function createKnowledgeBaseTool(retriever) {
  return tool(
    async ({ query }) => {
      let hits;
      try {
        hits = await retriever.search(query);
      } catch {
        // ChromaDB o il servizio di embedding non raggiungibili: il modello lo dice invece di inventare
        const error = "la ricerca nella documentazione non è disponibile";
        return [`ERRORE: ${error}. Spiega all'utente che al momento non puoi consultare la documentazione.`, { query, ok: false, error, sources: [] }];
      }
      const sources = hits.map(({ source, docTitle, section, sectionTitle, page, similarity, text }) => ({
        source, docTitle, section, sectionTitle, page, similarity, excerpt: text.split("\n").slice(1).join(" ").slice(0, 400),
      }));
      return [formatPassages(hits), { query, ok: true, sources }];
    },
    {
      name: KB_TOOL_NAME,
      description:
        "Cerca nella documentazione aziendale di Wayfare Media (handbook e altri documenti della knowledge base): regole e policy (listino CPM, sconti, condizioni di vendita, " +
        "cancellazioni, garanzia di erogazione e make-good, specifiche dei formati, policy sui contenuti, privacy, " +
        "metodologia di misurazione, definizioni dei KPI, segmenti di audience, procedure, FAQ). " +
        "Usalo per domande su COME funziona qualcosa o QUALI regole valgono, e per recuperare le regole da applicare ai dati.",
      schema: z.object({
        motivo: REASON_FIELD,
        query: z.string().min(3).describe("Domanda di ricerca autonoma in italiano, con i termini chiave (es. 'penali di cancellazione campagna')."),
      }),
      responseFormat: "content_and_artifact",
    },
  );
}
