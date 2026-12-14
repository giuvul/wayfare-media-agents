// Stati della conversazione: caricamento, errore, benvenuto (anche nella demo), risposta in corso, interrotta,
// fallita, completa con citazione.
import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import ChatView from "../../src/components/ChatView.jsx";
import Message from "../../src/components/Message.jsx";
import { renderApp } from "./render.jsx";

const user = (text) => ({ id: "u1", role: "user", text });
const assistant = (over) => ({ id: "a1", role: "assistant", text: "", steps: [], status: "done", ...over });
const kbStep = { id: "t1", tool: "cerca_documentazione", args: { query: "penali di cancellazione" }, ok: true, durationMs: 120,
  artifact: { ok: true, sources: [{ source: "handbook.md", section: "4.3", sectionTitle: "Cancellazione", similarity: 0.66 }] } };

const noop = () => {};
const view = (props, opts) => renderApp(<ChatView title={null} busy={false} onSend={noop} onStop={noop} onOpenDoc={noop} {...props} />, opts);

describe("ChatView", () => {
  it("in caricamento mostra lo scheletro e blocca l'invio", () => {
    view({ thread: { messages: [], loading: true } });
    expect(screen.getByRole("status", { name: "Caricamento della conversazione" })).toBeInTheDocument();
    expect(screen.queryByText("Come posso aiutarti?")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invia" })).toBeDisabled();
  });

  it("errore di caricamento: il messaggio del server, senza benvenuto", () => {
    view({ thread: { messages: [], error: "Conversazione non trovata." } });
    expect(screen.getByText("Conversazione non trovata.")).toHaveClass("notice-error");
    expect(screen.queryByText("Come posso aiutarti?")).not.toBeInTheDocument();
  });

  it("nuova conversazione: benvenuto e domande suggerite che si inviano con un clic", async () => {
    const onSend = vi.fn();
    view({ thread: null, onSend });
    expect(screen.getByRole("heading", { name: "Come posso aiutarti?" })).toBeInTheDocument();
    expect(screen.queryByText(/Demo pubblica/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Posso pubblicizzare un vino/ }));
    expect(onSend).toHaveBeenCalledWith("Posso pubblicizzare un vino sui Gate Screen?");
  });

  it("demo pubblica: avviso con le domande rimaste", () => {
    view({ thread: null }, { demo: { enabled: true, questionsPerVisitor: 20, remainingToday: 7 } });
    expect(screen.getByText(/fino a 20 domande al giorno \(oggi ne restano 7\)/)).toBeInTheDocument();
    expect(screen.getByText(/in sola lettura/)).toBeInTheDocument();
  });

  it("risposta in corso: Interrompi al posto di Invia; Invio con il testo chiama onSend", async () => {
    const onStop = vi.fn();
    const { rerender } = view({ thread: { messages: [user("Ciao"), assistant({ status: "streaming", startedAt: 1 })] }, busy: true, onStop });
    expect(screen.getByText("Sto ragionando sulla richiesta…")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Interrompi" }));
    expect(onStop).toHaveBeenCalledOnce();

    const onSend = vi.fn();
    rerender(<ChatView thread={{ messages: [] }} busy={false} onSend={onSend} onStop={noop} onOpenDoc={noop} />);
    const box = screen.getByRole("textbox", { name: "Messaggio" });
    await userEvent.type(box, "  Listino CPM?{Enter}");
    expect(onSend).toHaveBeenCalledWith("  Listino CPM?");
    expect(box).toHaveValue("");
  });
});

describe("Message", () => {
  const msg = (over) => renderApp(<Message message={assistant(over)} onOpenDoc={over.onOpenDoc ?? noop} />);

  it("durante lo streaming: ragionamento aperto con lo strumento in corso, niente fonti", () => {
    msg({ status: "streaming", startedAt: 1, text: "", steps: [{ ...kbStep, running: true, artifact: undefined }] });
    const toggle = screen.getByRole("button", { name: "Consulto l'handbook aziendale…" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByText("Fonti dalla documentazione")).not.toBeInTheDocument();
  });

  it("interrotta: avviso neutro, il testo già arrivato resta", () => {
    msg({ status: "stopped", text: "La penale", error: "Risposta interrotta." });
    expect(screen.getByText("La penale")).toBeInTheDocument();
    expect(screen.getByText("Risposta interrotta.")).toHaveClass("notice-muted");
  });

  it("errore: avviso di errore e strumenti chiusi", () => {
    msg({ status: "error", error: "Il modello AI è momentaneamente sovraccarico.", steps: [{ ...kbStep, ok: false }] });
    expect(screen.getByText("Il modello AI è momentaneamente sovraccarico.")).toHaveClass("notice-error");
    expect(screen.getByRole("button", { name: /Ragionamento · 1 passaggio/ })).toHaveAttribute("aria-expanded", "false");
  });

  it("dalla cache: lo dice, senza la verifica del modello effettivo", () => {
    msg({ text: "Penale del 50% [§4.3].", steps: [kbStep], cached: true, generations: [] });
    expect(screen.getByText(/ripresa dalla cache, senza nuove chiamate al modello/)).toBeInTheDocument();
    expect(screen.queryByText(/Verifica del modello effettivo/)).not.toBeInTheDocument();
  });

  it("completa: la citazione apre il documento da cui viene la sezione; il ragionamento si riapre", async () => {
    const onOpenDoc = vi.fn();
    msg({ text: "Penale del 50% [§4.3].", steps: [kbStep], durationMs: 3400, onOpenDoc });
    await userEvent.click(screen.getByRole("button", { name: "§4.3" }));
    expect(onOpenDoc).toHaveBeenCalledWith("handbook.md", "4.3");
    expect(screen.getByText("Fonti dalla documentazione")).toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: /Ragionamento · 1 passaggio · 3,4 s/ });
    fireEvent.click(toggle);
    expect(within(toggle.parentElement).getByText("Ricerca: “penali di cancellazione”")).toBeInTheDocument();
  });
});
