// Contesto delle notifiche (il componente che le mostra è in toasts.jsx).
import { createContext, useContext } from "react";

export const ToastContext = createContext({ error: () => {}, info: () => {} });
export const useToast = () => useContext(ToastContext);
