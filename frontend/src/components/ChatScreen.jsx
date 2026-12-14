// La conversazione aperta: unisce la copia locale (turno in corso, dallo store della chat) e quella salvata (dal
// server, via TanStack Query). È l'unico componente che si ridisegna durante lo streaming.
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useChatSelector, useChatStore } from "../chat/useChat.js";
import { rememberConversation } from "../demo.js";
import { keys, useConversation } from "../queries.js";
import { navigate } from "../router.js";
import ChatView from "./ChatView.jsx";

// una conversazione salvata non ancora caricata è già "in caricamento" dal primo render: niente benvenuto
const LOADING_THREAD = { messages: [], loading: true };

export default function ChatScreen({ id, title, demoEnabled, onOpenDoc }) {
  const store = useChatStore();
  const queryClient = useQueryClient();
  const local = useChatSelector((s) => (id ? s.threads[id] : undefined));
  const busy = useChatSelector((s) => Boolean(id && s.busy[id]));
  const saved = useConversation(id, !local);

  let thread = null;
  if (local) thread = local;
  else if (id && saved.data) thread = { messages: saved.data.messages };
  else if (id && saved.error) thread = { messages: [], error: saved.error.message };
  else if (id) thread = LOADING_THREAD;

  const send = useCallback((text) => {
    let target = id;
    if (!target) {
      target = crypto.randomUUID();
      navigate(`/c/${target}`, { replace: true });
      if (demoEnabled) rememberConversation(target);
    }
    const base = queryClient.getQueryData(keys.conversation(target))?.messages ?? [];
    store.send({ id: target, message: text, base }, {
      // la conversazione esiste sul server: compare subito nella cronologia
      onStatus: () => queryClient.invalidateQueries({ queryKey: keys.history, exact: true }),
      onSettled: (done, messages) => {
        // la copia locale passa alla cache del server (stessi oggetti: niente ridisegno) e lascia lo store
        queryClient.setQueryData(keys.conversation(done), (old) => ({ ...old, id: done, messages }));
        store.drop(done);
        queryClient.invalidateQueries({ queryKey: keys.history, exact: true });
        if (demoEnabled) queryClient.invalidateQueries({ queryKey: keys.demo }); // domande rimaste
      },
    });
  }, [id, demoEnabled, store, queryClient]);

  return (
    <ChatView key={id ?? "new"} thread={thread} title={title} busy={busy} onSend={send}
      onStop={() => store.stop(id)} onOpenDoc={onOpenDoc} />
  );
}
