"""Log JSON con l'id della richiesta, propagato dal back end; niente testo delle domande."""

import json
import logging
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import app.main as main
from app import logs
from app.llm import build_llm

TOKEN = {"X-Internal-Token": main.get_settings().data_agent_token.get_secret_value()}


@pytest.fixture(autouse=True)
def fresh_state(monkeypatch):
    monkeypatch.setattr(main, "state", main.State())


def test_formato_json_con_id_e_campi_extra():
    record = logging.makeLogRecord({"name": "data_agent", "levelno": logging.INFO, "levelname": "INFO",
                                    "msg": "analisi %s", "args": ("conclusa",), "passi": 3})
    token = logs.request_id.set("abc123def456")
    try:
        entry = json.loads(logs.JsonFormatter().format(record))
    finally:
        logs.request_id.reset(token)
    assert entry["msg"] == "analisi conclusa" and entry["level"] == "info" and entry["service"] == "data-agent"
    assert entry["reqId"] == "abc123def456" and entry["passi"] == 3


@pytest.mark.parametrize(("incoming", "kept"), [("abc123def456", True), ("1f0e-uuid-like-id", True),
                                                 (None, False), ("x\ny", False), ("corto", False), ("a" * 65, False)])
def test_id_ricevuto_solo_se_innocuo(incoming, kept):
    rid = logs.new_request_id(incoming)
    assert (rid == incoming) is kept and logs.VALID_ID.fullmatch(rid)


def test_livello_dei_log_configurabile():
    try:
        logs.configure("warn")
        assert logging.getLogger().level == logging.WARNING
        logs.configure("debug")
        assert logging.getLogger().level == logging.DEBUG
    finally:
        logs.configure("info")


def test_id_della_richiesta_nella_risposta_nei_log_e_verso_il_modello(monkeypatch, caplog):
    monkeypatch.setattr(main, "_prepare", lambda settings, force=False, llm=None: None)
    monkeypatch.setattr("app.llm.supports_temperature", lambda settings, model: False)  # niente rete
    seen = {}

    class Analyst:
        def analyze(self, task, llm, budget):
            seen["rid"] = logs.request_id.get()
            seen["headers"] = build_llm(main.get_settings()).default_headers
            return SimpleNamespace(answer="ok", code=[], charts=[], table=None, steps=1, duration_ms=1, error=None,
                                   complete=True, generations=[], usage={"input": 10, "output": 2, "total": 12})

    with TestClient(main.app) as c, caplog.at_level(logging.INFO):
        main.state.analyst, main.state.status = Analyst(), "ready"
        main.state.data = SimpleNamespace(source="cache", report=[], stats={})
        r = c.post("/analyze", json={"task": "Dati riservati del cliente ACME"},
                   headers={**TOKEN, "X-Request-Id": "req-0123456789"})
    assert r.status_code == 200 and r.headers["x-request-id"] == "req-0123456789"
    assert r.json()["token"] == {"input": 10, "output": 2, "total": 12}
    assert seen["rid"] == "req-0123456789" and seen["headers"]["X-Request-Id"] == "req-0123456789"
    request = next(rec for rec in caplog.records if rec.getMessage() == "analisi richiesta")
    assert request.taskChars == len("Dati riservati del cliente ACME")
    assert all("ACME" not in json.dumps(vars(rec), default=str) for rec in caplog.records)
