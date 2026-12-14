// Le conversazioni con una risposta in corso, lette dallo store della chat: cambiano solo all'inizio e alla fine
// di un turno, quindi la barra laterale non si ridisegna a ogni token.
import { useChatSelector } from "../chat/useChat.js";

export function BusyIds({ children }) {
  return children(useChatSelector((s) => s.busy));
}
