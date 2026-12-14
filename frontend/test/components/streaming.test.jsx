// Lo streaming ridisegna solo la conversazione aperta: né la barra laterale né i messaggi già completi.
import { act, screen } from "@testing-library/react";
import { Profiler } from "react";
import { describe, expect, it } from "vitest";

import { createChatStore } from "../../src/chat/store.js";
import { useChatSelector } from "../../src/chat/useChat.js";
import { BusyIds } from "../../src/components/BusyIds.jsx";
import ChatView from "../../src/components/ChatView.jsx";
import { renderApp } from "./render.jsx";

function Screen({ id }) {
  const thread = useChatSelector((s) => s.threads[id]);
  return <ChatView thread={thread ?? null} busy={false} onSend={() => {}} onStop={() => {}} onOpenDoc={() => {}} />;
}

describe("streaming", () => {
  it("dieci token in un frame: un solo aggiornamento; la barra laterale si ridisegna solo a inizio e fine turno", async () => {
    let emit;
    let finish;
    const streamChat = ({ onEvent }) => new Promise((resolve) => { emit = onEvent; finish = resolve; });
    const frames = [];
    const store = createChatStore({ streamChat, schedule: (fn) => frames.push(fn) });
    const renders = { sidebar: 0, chat: 0 };
    const count = (name) => () => { renders[name]++; };

    renderApp(
      <>
        <Profiler id="sidebar" onRender={count("sidebar")}>
          <BusyIds>{(busy) => <p>{Object.keys(busy).length} in corso</p>}</BusyIds>
        </Profiler>
        <Profiler id="chat" onRender={count("chat")}>
          <Screen id="c1" />
        </Profiler>
      </>,
      { store },
    );
    let sending;
    await act(async () => { sending = store.send({ id: "c1", message: "Listino?" }); });
    expect(screen.getByText("1 in corso")).toBeInTheDocument();
    const before = { ...renders };

    act(() => { for (let i = 0; i < 10; i++) emit("token", { text: `t${i} ` }); });
    expect(renders.chat).toBe(before.chat); // nessun token applicato prima del frame
    act(() => frames.splice(0).forEach((fn) => fn()));
    expect(renders.chat).toBe(before.chat + 1);
    expect(screen.getByText(/t0 t1 .* t9/)).toBeInTheDocument();
    expect(renders.sidebar).toBe(before.sidebar);

    await act(async () => {
      emit("final", { answer: "Listino [§3.1].", steps: [] });
      finish();
      await sending;
    });
    expect(screen.getByText("0 in corso")).toBeInTheDocument();
    expect(renders.sidebar).toBe(before.sidebar + 1);
  });
});
