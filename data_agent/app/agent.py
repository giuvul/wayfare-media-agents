"""Agente pandas: riceve un compito di analisi, scrive ed esegue codice Python sul DataFrame pulito,
produce grafici e una sintesi narrativa per chi deve decidere.

Implementa il pattern di `create_pandas_dataframe_agent` (ReAct + interprete Python su un DataFrame)
con `create_agent` di LangChain 1.x e un interprete isolato (`sandbox.Sandbox`): il pacchetto
`langchain-experimental` che ospitava il pandas agent è stato dismesso a maggio 2026
(https://github.com/langchain-ai/langchain-experimental/issues/87).
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field

import pandas as pd
from langchain.agents import create_agent
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.tools import StructuredTool
from langgraph.errors import GraphRecursionError

from . import safe_pickle
from .cleaning import CleanedData
from .config import Settings
from .llm import build_llm
from .prompts import load_prompt
from .sandbox import Sandbox

log = logging.getLogger("data_agent.agent")

FINALIZE_RESERVE_S = 15.0

FINALIZE_PROMPT = load_prompt("analista_conclusione").text

# prompt in file versionati (app/prompts/*.md); l'impronta identifica la versione nei log dell'analisi
ANALYST_PROMPT = load_prompt("analista")
SYSTEM_PROMPT = ANALYST_PROMPT.text

TOOL_DESCRIPTION = (
    "Esegue codice Python (pandas/numpy/matplotlib/seaborn) sul DataFrame `df` delle campagne e restituisce "
    "l'output stampato e il valore dell'ultima espressione. Lo stato delle variabili resta tra le chiamate."
)


@dataclass
class AnalysisResult:
    answer: str
    code: list[str] = field(default_factory=list)
    charts: list[str] = field(default_factory=list)
    table: dict | None = None
    steps: int = 0
    error: str | None = None
    duration_ms: int = 0
    complete: bool = True  # False se passi o tempo sono finiti e la risposta è stata forzata con risultati parziali
    # id OpenRouter delle chiamate al modello: il back end li usa per sapere quale modello ha risposto davvero
    generations: list[str] = field(default_factory=list)
    # token consumati dalle chiamate al modello dell'analisi (input, output, totale): per i log
    usage: dict = field(default_factory=lambda: {"input": 0, "output": 0, "total": 0})


def _schema(df: pd.DataFrame) -> str:
    lines = []
    for col in df.columns:
        s = df[col]
        if pd.api.types.is_numeric_dtype(s) and not pd.api.types.is_bool_dtype(s):
            extra = f"min {s.min():.4g}, max {s.max():.4g}"
        elif pd.api.types.is_datetime64_any_dtype(s):
            extra = f"dal {s.min():%Y-%m-%d} al {s.max():%Y-%m-%d}"
        else:
            values = s.dropna().unique()
            extra = "valori: " + ", ".join(map(str, values[:9])) + (" ..." if len(values) > 9 else "")
        lines.append(f"- {col} ({s.dtype}): {extra}")
    return "\n".join(lines)


def _generation_id(message) -> str | None:
    """Id della generazione OpenRouter ("gen-..."), che langchain-openai conserva in response_metadata."""
    gid = getattr(message, "response_metadata", {}).get("id") if isinstance(message, AIMessage) else None
    return gid if isinstance(gid, str) and gid.startswith("gen-") else None


def _text(message: AIMessage) -> str:
    content = message.content
    if isinstance(content, list):
        return "".join(p.get("text", "") if isinstance(p, dict) else str(p) for p in content).strip()
    return str(content).strip()


class DataAnalyst:
    def __init__(self, settings: Settings, data: CleanedData):
        self.settings = settings
        self.data = data
        df = safe_pickle.load_path(data.valid_path)
        self._system_prompt = SYSTEM_PROMPT.format(
            righe_valide=len(df), schema=_schema(df), head=df.head(3).to_string(),
            data_estrazione=df["data"].max().strftime("%Y-%m-%d"), max_passi=settings.max_agent_steps,
        )

    def analyze(self, task: str, llm=None, timeout_s: float | None = None) -> AnalysisResult:
        """`timeout_s`: tempo concesso dal chiamante (il resto del suo turno), se inferiore a quello configurato."""
        if llm is None:  # creato a ogni analisi: porta l'id della richiesta in corso (e all'avvio il proxy può mancare)
            llm = build_llm(self.settings)
        started = time.monotonic()
        budget = min(self.settings.request_timeout_s, timeout_s or float("inf"))
        # l'esplorazione si ferma prima della fine del budget: il controllo avviene tra un passo e l'altro, quindi
        # serve una riserva per l'esecuzione o la chiamata al modello in corso e per la risposta finale
        deadline = started + budget - min(FINALIZE_RESERVE_S, budget / 4)
        result = AnalysisResult(answer="")
        frames = {"df": self.data.valid_path, "df_completo": self.data.complete_path}

        with Sandbox(frames, self.settings.charts_dir, self.settings.exec_timeout_s) as box:

            def esegui_python(codice: str) -> str:
                if time.monotonic() > deadline:
                    return "Tempo a disposizione esaurito: non eseguire altro codice e scrivi la risposta finale."
                result.code.append(codice)
                out = box.run(codice, timeout_s=deadline - time.monotonic())  # mai oltre il tempo rimasto
                result.charts.extend(out.charts)
                if not out.ok:
                    return f"ERRORE\n{out.error}"
                note = f"\n[Grafico salvato ({len(out.charts)})]" if out.charts else ""
                return (out.output or "(nessun output: usa print() o metti un'espressione alla fine)") + note

            tool = StructuredTool.from_function(esegui_python, name="esegui_python", description=TOOL_DESCRIPTION)
            agent = create_agent(model=llm, tools=[tool], system_prompt=self._system_prompt)
            messages: list = []
            exhausted = False
            try:
                # stream dello stato: se i passi finiscono, il lavoro fatto fin qui non va perso
                for state in agent.stream(
                    {"messages": [{"role": "user", "content": task}]},
                    config={"recursion_limit": 2 * self.settings.max_agent_steps + 1},
                    stream_mode="values",
                ):
                    messages = state["messages"]
                    if time.monotonic() > deadline:
                        exhausted = True
                        break
            except GraphRecursionError:
                exhausted = True
            except Exception as exc:  # errori del provider LLM, rete, ecc.
                log.exception("analisi fallita")
                result.error = f"Analisi non riuscita: {type(exc).__name__}: {exc}"[:500]
            result.steps = sum(isinstance(m, ToolMessage) for m in messages)
            result.complete = not exhausted

            final = None
            if messages and isinstance(messages[-1], AIMessage) and not messages[-1].tool_calls:
                final = messages[-1]
            elif exhausted and result.steps:
                # ultima chiamata senza strumenti: il modello deve concludere con i numeri già calcolati
                log.info("passi o tempo esauriti dopo %d esecuzioni: risposta finale forzata", result.steps)
                history = list(messages)
                if isinstance(history[-1], AIMessage) and history[-1].tool_calls:
                    history.pop()  # tool call senza risposta: l'API la rifiuterebbe
                try:
                    final = llm.invoke([("system", self._system_prompt), *history,
                                              HumanMessage(FINALIZE_PROMPT)])
                except Exception as exc:
                    result.error = f"Analisi non riuscita: {type(exc).__name__}: {exc}"[:500]
            result.generations = [g for m in [*messages, final] if (g := _generation_id(m))]
            result.generations = list(dict.fromkeys(result.generations))  # final può essere già in messages
            counted = {id(m): m for m in [*messages, final] if isinstance(m, AIMessage)}  # final può essere in messages
            for m in counted.values():
                u = m.usage_metadata or {}
                result.usage["input"] += u.get("input_tokens", 0)
                result.usage["output"] += u.get("output_tokens", 0)
                result.usage["total"] += u.get("total_tokens", 0)
            result.answer = _text(final) if final else ""
            if not result.answer and not result.error:
                if not exhausted:
                    result.error = "L'agente non ha prodotto una risposta finale."
                elif time.monotonic() > deadline:
                    result.error = "Tempo a disposizione esaurito prima di una conclusione."
                else:
                    result.error = f"Analisi interrotta dopo {self.settings.max_agent_steps} passi senza una conclusione."
            result.table = box.table("risultato")

        result.duration_ms = int((time.monotonic() - started) * 1000)
        log.info("analisi conclusa", extra={"passi": result.steps, "grafici": len(result.charts),
                 "durationMs": result.duration_ms, "errore": bool(result.error), "completa": result.complete,
                 "tokens": result.usage, "prompt": ANALYST_PROMPT.version})
        return result
