// Dati dal server con TanStack Query: cache, invalidazione, nuovi tentativi, polling e annullamento in un solo
// posto, invece di un useEffect con il suo timer per ciascuno. Le chiavi sono raccolte qui per invalidarle per nome.
import { useCallback } from "react";
import { QueryClient, useQuery } from "@tanstack/react-query";

import { api } from "./api.js";
import { myConversations } from "./demo.js";

export const keys = {
  health: ["health"],
  demo: ["demo"],
  history: ["conversations"],
  conversation: (id) => ["conversations", id],
  generations: (ids) => ["generations", ...ids],
  cleaning: ["kb", "cleaning"],
  embeddings: ["embeddings"],
};

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        refetchOnWindowFocus: false, // i dati cambiano per azioni dell'utente, che invalidano le chiavi giuste
        staleTime: 30_000,
        gcTime: 5 * 60_000, // conversazioni non più aperte: tolte dalla memoria dopo 5 minuti
      },
    },
  });
}

/** Stato dei servizi, aggiornato ogni 30 secondi. */
export const useHealth = () => useQuery({ queryKey: keys.health, queryFn: api.health, refetchInterval: 30_000, staleTime: 0 });

export const useDemoInfo = () => useQuery({ queryKey: keys.demo, queryFn: api.demo, staleTime: Infinity });

/** Cronologia: nella demo pubblica solo le conversazioni create da questo browser. */
export function useHistory(demo) {
  return useQuery({
    queryKey: keys.history,
    queryFn: () => api.conversations(demo.enabled ? myConversations() : undefined).then((r) => r.conversations),
    enabled: Boolean(demo),
    staleTime: 0,
  });
}

/** Una conversazione salvata. `enabled: false` mentre la conversazione ha un turno in corso in questa pagina. */
export const useConversation = (id, enabled = true) =>
  useQuery({ queryKey: keys.conversation(id), queryFn: () => api.conversation(id), enabled: Boolean(id) && enabled, retry: 0 });

/**
 * Un job sul server (pulizia, cambio di embedding) ricaricato ogni `intervalMs` finché `isRunning(data)` è vero.
 * Sostituisce il vecchio usePolling.
 */
export function useJob(key, fetcher, isRunning, intervalMs) {
  const query = useQuery({
    queryKey: key,
    queryFn: fetcher,
    staleTime: 0,
    refetchInterval: (q) => (q.state.data && isRunning(q.state.data) ? intervalMs : false),
  });
  const { refetch } = query;
  // reload(ms): ricarica subito o dopo un attimo (il server ha appena accettato un nuovo job)
  const reload = useCallback((delay = 0) => setTimeout(() => refetch(), delay), [refetch]);
  return { data: query.data ?? null, error: query.error?.message ?? null, reload };
}
