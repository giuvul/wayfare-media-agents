"""Log strutturati in JSON, con l'identificativo della richiesta in ogni riga.

Lo stesso formato del back end (pino): una riga JSON per evento, con `time`, `level`, `service`, `msg` e i campi
passati con `extra`. L'id arriva dal back end nell'header X-Request-Id (o viene generato qui) e viene propagato
alle chiamate al modello attraverso il proxy: una domanda si segue nei log di entrambi i servizi.
Il livello si sceglie con LOG_LEVEL, con gli stessi nomi del back end (fatal, error, warn, info, debug, trace).
"""

from __future__ import annotations

import contextvars
import json
import logging
import re
import uuid

request_id: contextvars.ContextVar[str | None] = contextvars.ContextVar("request_id", default=None)

VALID_ID = re.compile(r"^[A-Za-z0-9._-]{8,64}$")
LEVELS = {"fatal": logging.CRITICAL, "error": logging.ERROR, "warn": logging.WARNING, "info": logging.INFO,
          "debug": logging.DEBUG, "trace": logging.DEBUG}
# attributi standard di LogRecord: tutto il resto viene da `extra` e finisce nel JSON
_STANDARD = set(vars(logging.makeLogRecord({}))) | {"message", "asctime"}


def new_request_id(incoming: str | None) -> str:
    """Riusa l'id ricevuto se ha una forma innocua per i log, altrimenti ne genera uno."""
    return incoming if incoming and VALID_ID.fullmatch(incoming) else uuid.uuid4().hex


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry = {
            "time": int(record.created * 1000),
            "level": record.levelname.lower(),
            "service": "data-agent",
            "logger": record.name,
            "msg": record.getMessage(),
        }
        rid = request_id.get()
        if rid:
            entry["reqId"] = rid
        entry.update({k: v for k, v in vars(record).items() if k not in _STANDARD and not k.startswith("_")})
        if record.exc_info:
            entry["err"] = self.formatException(record.exc_info)
        return json.dumps(entry, ensure_ascii=False, default=str)


def configure(level: str = "info") -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(LEVELS.get(level.lower(), logging.INFO))
    # uvicorn ha i suoi handler: anche i suoi messaggi diventano JSON, l'access log resta al livello scelto
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        logging.getLogger(name).handlers[:] = []
        logging.getLogger(name).propagate = True
    # una riga per ogni chiamata HTTP del client del modello: solo rumore (l'esito è già nel log dell'analisi)
    for name in ("httpx", "httpx2", "openai"):
        logging.getLogger(name).setLevel(max(logging.WARNING, root.level))
