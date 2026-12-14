// Collegamento tra lo store della chat e React: ogni componente si iscrive solo alla parte di stato che usa.
import { createContext, useContext, useSyncExternalStore } from "react";

export const ChatStoreContext = createContext(null);
export const useChatStore = () => useContext(ChatStoreContext);

/** `selector` deve restituire un valore già presente nello stato (non un oggetto nuovo a ogni chiamata). */
export function useChatSelector(selector) {
  const store = useChatStore();
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()));
}
