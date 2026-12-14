"""Richieste simultanee, errori nel caricamento del dataset e scadenza dei grafici."""

import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import app.main as main
from app import charts
from app.cleaning import DatasetLoadError, prepare_clean_data

TOKEN = {"X-Internal-Token": main.get_settings().data_agent_token.get_secret_value()}


@pytest.fixture(autouse=True)
def fresh_state(monkeypatch):
    monkeypatch.setattr(main, "state", main.State())  # ogni test parte da un servizio appena avviato


def settings_with(tmp_path, csv: bytes | None, dictionary: bytes | None = b"# Dizionario\n"):
    csv_path, dict_path = tmp_path / "dati.csv", tmp_path / "dizionario.md"
    if csv is not None:
        csv_path.write_bytes(csv)
    if dictionary is not None:
        dict_path.write_bytes(dictionary)
    return main.get_settings().model_copy(update={
        "data_csv_path": csv_path, "data_dictionary_path": dict_path,
        "cache_dir": tmp_path / "cache", "charts_dir": tmp_path / "charts",
    })


# --- errori nel caricamento del dataset ---

@pytest.mark.parametrize(("csv", "dictionary", "message"), [
    (None, b"# D\n", "Il file dei dati (CSV) non è stato trovato."),
    (b"", b"# D\n", "Il file dei dati (CSV) è vuoto."),
    (b"id_riga,impression_erogate\nR1,10\n", None, "Il dizionario dati non è stato trovato."),
    (b"id_riga,impression_erogate\nR1,10\n", b"\xff\xfe\x00", "Il dizionario dati non è un testo UTF-8."),
    (b"aeroporto,formato\nFCO,Totem\n", b"# D\n", "mancano id_riga, impression_erogate"),
    (b"id_riga,impression_erogate\n", b"# D\n", "non contiene righe"),
    (b'id_riga,impression_erogate\n"R1,10\n', b"# D\n", "non è un CSV leggibile"),
])
def test_dataset_illeggibile_da_un_errore_chiaro(tmp_path, csv, dictionary, message):
    with pytest.raises(DatasetLoadError, match=re.escape(message)):
        prepare_clean_data(settings_with(tmp_path, csv, dictionary))


def test_errore_al_primo_avvio_porta_il_servizio_in_errore(tmp_path):
    main._prepare(settings_with(tmp_path, None))
    assert main.state.status == "error"
    assert main.state.error == "Il file dei dati (CSV) non è stato trovato."
    assert str(tmp_path) not in main.state.error  # nessun percorso del server nel messaggio


def test_errore_in_aggiornamento_continua_a_servire_i_dati_precedenti(tmp_path):
    previous = SimpleNamespace(source="cache", stats={"righe_valide": 3})
    main.state.data, main.state.analyst, main.state.status = previous, object(), "ready"
    main._prepare(settings_with(tmp_path, b""))
    assert main.state.status == "ready" and main.state.data is previous
    assert main.state.refreshing is False
    assert main.state.error == "Il file dei dati (CSV) è vuoto."


def test_health_e_analyze_con_dataset_in_errore(monkeypatch):
    monkeypatch.setattr(main, "_prepare", lambda settings, force=False, llm=None: None)
    with TestClient(main.app) as c:
        main.state.status, main.state.error = "error", "Il file dei dati (CSV) non è stato trovato."
        body = c.get("/health").json()
        assert body["status"] == "error" and "non è stato trovato" in body["error"]
        r = c.post("/analyze", json={"task": "CPM per formato"}, headers=TOKEN)
        assert r.status_code == 503
        assert r.json()["detail"] == "Dataset non disponibile: Il file dei dati (CSV) non è stato trovato."


# --- richieste simultanee ---

class SlowAnalyst:
    """Analista finto: ogni analisi dura un po' e registra quante ne girano insieme."""

    def __init__(self, duration_s=0.2):
        self.duration_s, self.running, self.peak, self.lock = duration_s, 0, 0, threading.Lock()

    def analyze(self, task, llm, budget):
        with self.lock:
            self.running += 1
            self.peak = max(self.peak, self.running)
        time.sleep(self.duration_s)
        with self.lock:
            self.running -= 1
        return SimpleNamespace(answer=f"ok: {task}", code=[], charts=[], table=None, steps=1, duration_ms=200,
                               error=None, complete=True, generations=[], usage={"input": 0, "output": 0, "total": 0})


def test_analisi_simultanee_rispettano_il_limite_di_concorrenza(monkeypatch):
    monkeypatch.setattr(main, "_prepare", lambda settings, force=False, llm=None: None)
    monkeypatch.setattr(main.get_settings(), "max_concurrent_analyses", 2)
    analyst = SlowAnalyst()
    with TestClient(main.app) as c:
        main.state.analyst, main.state.status = analyst, "ready"
        main.state.data = SimpleNamespace(source="cache", report=[], stats={})
        with ThreadPoolExecutor(6) as pool:
            responses = list(pool.map(
                lambda i: c.post("/analyze", json={"task": f"domanda {i}"}, headers=TOKEN), range(6)))
    assert [r.status_code for r in responses] == [200] * 6
    assert sorted(r.json()["answer"] for r in responses) == sorted(f"ok: domanda {i}" for i in range(6))
    assert analyst.peak == 2  # mai più di due insieme, e le altre aspettano invece di fallire


def test_ricostruzioni_simultanee_ne_parte_una_sola(monkeypatch):
    started = []

    def slow_prepare(settings, force=False, llm=None):
        started.append(force)
        time.sleep(0.3)
        main.state.status, main.state.refreshing = "ready", False

    with TestClient(main.app) as c:
        monkeypatch.setattr(main, "_prepare", slow_prepare)
        main.state.status, main.state.analyst = "ready", object()
        started.clear()
        with ThreadPoolExecutor(5) as pool:
            codes = list(pool.map(lambda _: c.post("/cleaning/rebuild", json={"mode": "refresh"}, headers=TOKEN).status_code,
                                  range(5)))
        time.sleep(0.4)
    assert sorted(codes) == [202, 409, 409, 409, 409]
    assert len(started) == 1


# --- scadenza dei grafici ---

def test_grafici_scaduti_eliminati(tmp_path):
    now = time.time()
    old, fresh, other = tmp_path / ("a" * 32 + ".png"), tmp_path / ("b" * 32 + ".png"), tmp_path / "note.txt"
    for p in (old, fresh, other):
        p.write_bytes(b"x")
    os.utime(old, (now - 8 * 86400, now - 8 * 86400))
    os.utime(other, (now - 8 * 86400, now - 8 * 86400))
    assert charts.purge_expired(tmp_path, 7 * 86400, now=now) == 1
    assert not old.exists() and fresh.exists() and other.exists()  # solo PNG, solo quelli scaduti
    assert charts.purge_expired(tmp_path / "manca", 1) == 0


def test_janitor_disattivato_con_ttl_zero(tmp_path):
    assert charts.start_janitor(tmp_path, 0) is None
    stop = charts.start_janitor(tmp_path, 1, interval_s=0.05)
    assert stop is not None
    stop.set()
