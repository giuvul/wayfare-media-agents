import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { api } from "../api.js";
import { generationIds, ROLE_LABEL, summarizeGenerations } from "../generations.js";
import { keys } from "../queries.js";

// OpenRouter rende disponibili i dettagli di una generazione qualche secondo dopo la risposta
const RETRY_MS = 4_000;
const MAX_ATTEMPTS = 15;

const short = (model) => model.split("/").pop();
const usd = (n) => `${n.toLocaleString("it-IT", { maximumFractionDigits: n < 0.01 ? 4 : 2 })} $`;

/** Modello che ha risposto davvero (orchestratore e analista dati), con provider e costo del turno. */
/** `retry`: la risposta è appena arrivata e OpenRouter potrebbe non avere ancora i dettagli; le risposte salvate si chiedono una volta. */
export default function ModelInfo({ generations, requested, retry }) {
  const ids = useMemo(() => generationIds(generations), [generations]);
  // OpenRouter pubblica i dettagli qualche secondo dopo la risposta: per una risposta appena arrivata si riprova
  // ogni RETRY_MS finché mancano, al massimo MAX_ATTEMPTS volte; le risposte salvate si chiedono una volta
  const query = useQuery({
    queryKey: keys.generations(ids),
    queryFn: ({ signal }) => api.generations(ids, signal).then((r) => r.generations),
    enabled: ids.length > 0,
    staleTime: Infinity,
    retry: retry ? 2 : 0,
    refetchInterval: (q) => {
      const found = q.state.data ?? {};
      const missing = ids.some((id) => !found[id]);
      return retry && missing && q.state.dataUpdateCount < MAX_ATTEMPTS ? RETRY_MS : false;
    },
  });
  const details = useMemo(() => Object.fromEntries(Object.entries(query.data ?? {}).filter(([, d]) => d)), [query.data]);
  const complete = ids.every((id) => details[id]);
  const gaveUp = !complete && (query.isError || (query.isFetched && (!retry || query.dataUpdateCount >= MAX_ATTEMPTS)));

  if (ids.length === 0) return null;
  const { pending, roles, costUsd } = summarizeGenerations(generations, details, requested);
  if (roles.length === 0) {
    return <p className="served-model">{gaveUp ? "Modello effettivo non disponibile" : "Verifica del modello effettivo…"}</p>;
  }

  const fallback = roles.flatMap((r) => r.models.filter((m) => m.fallback).map((m) => ({ ...m, role: r.role })));
  // un solo modello per tutto il turno: una riga; altrimenti un modello per ruolo
  const allModels = [...new Set(roles.flatMap((r) => r.models.map((m) => m.model)))];
  const describe = (m) => `${short(m.model)}${m.providers.length ? ` (${m.providers.join(", ")})` : ""}`;
  const parts =
    allModels.length === 1
      ? [`Modello: ${describe({ model: allModels[0], providers: [...new Set(roles.flatMap((r) => r.models.flatMap((m) => m.providers)))] })}`]
      : roles.map((r) => `${ROLE_LABEL[r.role] ?? r.role}: ${r.models.map(describe).join(", ")}`);

  return (
    <div className="served-model" title="Dati di OpenRouter sulle chiamate al modello di questa risposta">
      <span>{parts.join(" · ")}</span>
      {costUsd > 0 && <span>· {usd(costUsd)}</span>}
      {pending > 0 && !gaveUp && <span>· verifica in corso…</span>}
      {fallback.length > 0 && (
        <span className="badge badge-warn">
          {requested ? `Modello di riserva al posto di ${short(requested)}` : "Modello di riserva"}
        </span>
      )}
    </div>
  );
}
