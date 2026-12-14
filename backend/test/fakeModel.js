// Modello finto e deterministico per i test: restituisce in ordine le risposte preparate, senza rete.
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, AIMessageChunk } from "@langchain/core/messages";
import { ChatGenerationChunk } from "@langchain/core/outputs";

export class ScriptedChatModel extends BaseChatModel {
  constructor(responses) {
    super({});
    this.responses = responses;
    this.calls = 0;
    this.received = [];
  }
  _llmType() {
    return "scripted";
  }
  bindTools() {
    return this;
  }
  /** Come un provider reale: prima il testo a pezzi, poi i frammenti della chiamata allo strumento. */
  async *_streamResponseChunks(messages, _options, runManager) {
    this.received.push(messages); // per i test: la cronologia che il modello ha ricevuto a ogni chiamata
    const next = this.responses[this.calls++];
    if (next instanceof Error) throw next;
    const { content = "", tool_calls: calls = [], usage } = typeof next === "string" ? { content: next } : next;
    const id = `gen-scripted-${this.calls}`; // come OpenRouter: un id di generazione diverso per ogni chiamata
    for (let i = 0; i < content.length; i += 7) {
      const text = content.slice(i, i + 7);
      const chunk = new ChatGenerationChunk({ text, message: new AIMessageChunk({ content: text, id }) });
      yield chunk;
      await runManager?.handleLLMNewToken(text, undefined, undefined, undefined, undefined, { chunk }); // stream "messages"
    }
    for (const [index, c] of calls.entries()) {
      const chunk = new ChatGenerationChunk({
        text: "",
        message: new AIMessageChunk({ content: "", id, tool_call_chunks: [{ id: c.id, name: c.name, args: JSON.stringify(c.args), index, type: "tool_call_chunk" }] }),
      });
      yield chunk;
      await runManager?.handleLLMNewToken("", undefined, undefined, undefined, undefined, { chunk });
    }
    if (usage) {
      // come OpenRouter con stream_options.include_usage: i token arrivano in un ultimo frammento senza testo
      const [input_tokens, output_tokens] = usage;
      yield new ChatGenerationChunk({ text: "", message: new AIMessageChunk({ content: "", id, usage_metadata: { input_tokens, output_tokens, total_tokens: input_tokens + output_tokens } }) });
    }
  }

  async _generate(messages) {
    this.received.push(messages);
    const next = this.responses[this.calls++];
    if (next instanceof Error) throw next;
    const message = typeof next === "string" ? new AIMessage(next) : new AIMessage(next);
    return { generations: [{ text: typeof next === "string" ? next : "", message }] };
  }
}
