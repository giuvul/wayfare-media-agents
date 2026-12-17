"""Richieste simultanee, errori nel caricamento del dataset (e ripresa dopo l'errore), pulizia dei grafici."""

import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import app.main as main
from app import charts
from app.cleaning import DatasetLoadError, prepare_clean_data

REPO_DIR = Path(__file__).resolve().parents[2]
REAL_CSV = (REPO_DIR / "data" / "campagne_wayfare.csv").read_bytes()
REAL_DICTIONARY = (REPO_DIR / "data" / "dizionario_dati.md").read_bytes()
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


# --- dopo l'errore: il servizio si riprende senza essere riavviato ---

def test_dopo_un_errore_al_primo_avvio_il_servizio_si_riprende(tmp_path, reference_llm):
    settings = settings_with(tmp_path, None, REAL_DICTIONARY)
    main._prepare(settings, llm=reference_llm)
    assert main.state.status == "error" and main.state.analyst is None
    assert reference_llm.calls == 0  # nessuna chiamata al modello per un file che manca

    (tmp_path / "dati.csv").write_bytes(REAL_CSV)  # il file viene ripristinato
    main._prepare(settings, llm=reference_llm)
    assert main.state.status == "ready" and main.state.error is None
    assert main.state.data.source == "generata" and main.state.analyst is not None


def test_modello_irraggiungibile_durante_la_pulizia_poi_ripresa(tmp_path, reference_llm):
    """Il caso visto in produzione: il modello non risponde durante la prima pulizia (Connection error)."""

    class Unreachable:
        def invoke(self, messages):
            raise ConnectionError("Connection error.")

    settings = settings_with(tmp_path, REAL_CSV, REAL_DICTIONARY)
    main._prepare(settings, llm=Unreachable())
    assert main.state.status == "error" and main.state.error == "Connection error."
    assert main.state.refreshing is False  # niente stato bloccato: un nuovo tentativo è possibile

    main._prepare(settings, llm=reference_llm)
    assert main.state.status == "ready" and main.state.error is None


def test_metadati_della_cache_corrotti_si_ricalcola(tmp_path, reference_llm):
    settings = settings_with(tmp_path, REAL_CSV, REAL_DICTIONARY)
    first = prepare_clean_data(settings, llm=reference_llm)
    (settings.cache_dir / "pulizia.json").write_text("{scrittura interrotta", encoding="utf-8")

    again = prepare_clean_data(settings, llm=reference_llm)
    assert again.source == "generata" and reference_llm.calls == 2
    assert again.stats["righe_valide"] == first.stats["righe_valide"]


def test_dati_in_cache_troncati_riusa_il_codice_senza_il_modello(tmp_path, reference_llm):
    settings = settings_with(tmp_path, REAL_CSV, REAL_DICTIONARY)
    first = prepare_clean_data(settings, llm=reference_llm)
    cached = settings.cache_dir / "df.pkl"
    cached.write_bytes(cached.read_bytes()[:1000])  # disco pieno o scrittura interrotta

    main._prepare(settings, llm=reference_llm)
    assert main.state.status == "ready" and main.state.error is None
    assert main.state.data.source == "riusata" and reference_llm.calls == 1  # nessuna nuova chiamata al modello
    assert main.state.data.stats["righe_valide"] == first.stats["righe_valide"]


# --- richieste simultanee ---

class SlowAnalyst:
    """Analista finto: ogni analisi dura un po' e registra quante ne girano insieme.

    I compiti che contengono `fail_on` sollevano un'eccezione imprevista a metà analisi.
    """

    def __init__(self, duration_s=0.2, fail_on=None):
        self.duration_s, self.fail_on = duration_s, fail_on
        self.running, self.peak, self.lock = 0, 0, threading.Lock()

    def analyze(self, task, llm, budget):
        with self.lock:
            self.running += 1
            self.peak = max(self.peak, self.running)
        try:
            time.sleep(self.duration_s)
            if self.fail_on and self.fail_on in task:
                raise RuntimeError("guasto simulato nel codice di analisi")
        finally:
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


def test_analisi_che_falliscono_non_bloccano_le_altre(monkeypatch):
    monkeypatch.setattr(main, "_prepare", lambda settings, force=False, llm=None: None)
    monkeypatch.setattr(main.get_settings(), "max_concurrent_analyses", 2)
    analyst = SlowAnalyst(duration_s=0.15, fail_on="guasto")
    tasks = ["domanda 0", "guasto 1", "domanda 2", "guasto 3", "domanda 4", "domanda 5"]
    with TestClient(main.app) as c:
        main.state.analyst, main.state.status = analyst, "ready"
        main.state.data = SimpleNamespace(source="cache", report=[], stats={})
        with ThreadPoolExecutor(6) as pool:
            responses = list(pool.map(lambda t: c.post("/analyze", json={"task": t}, headers=TOKEN), tasks))
        # l'errore è catturato: chi lo riceve ha un messaggio chiaro, senza dettagli interni
        for task, r in zip(tasks, responses, strict=True):
            if "guasto" in task:
                assert r.status_code == 500
                assert r.json()["detail"] == "Analisi non riuscita per un errore interno: riprova."
                assert "simulato" not in r.text
            else:
                assert r.status_code == 200 and r.json()["answer"] == f"ok: {task}"
        assert analyst.peak == 2 and analyst.running == 0
        assert main.app.state.semaphore._value == 2  # i posti occupati dalle analisi fallite sono stati liberati
        after = c.post("/analyze", json={"task": "domanda dopo"}, headers=TOKEN)
        assert after.status_code == 200 and main.state.status == "ready"


def test_aggiornamento_fallito_mentre_le_analisi_continuano(monkeypatch):
    previous = SimpleNamespace(source="cache", report=[], stats={"righe_valide": 3})

    def failing_clean(settings, force=False, llm=None):
        time.sleep(0.2)  # l'errore arriva mentre le analisi sono in corso
        raise DatasetLoadError("Il file dei dati (CSV) è vuoto.")

    monkeypatch.setattr(main, "prepare_clean_data", failing_clean)
    with TestClient(main.app) as c:
        deadline = time.time() + 5  # la preparazione all'avvio usa anche lei la versione che fallisce: la si aspetta
        while main.state.status != "error" and time.time() < deadline:
            time.sleep(0.02)
        analyst = SlowAnalyst(duration_s=0.3)
        main.state.analyst, main.state.status, main.state.data, main.state.error = analyst, "ready", previous, None
        with ThreadPoolExecutor(5) as pool:
            rebuild = pool.submit(c.post, "/cleaning/rebuild", json={"mode": "refresh"}, headers=TOKEN)
            analyses = [pool.submit(c.post, "/analyze", json={"task": f"domanda {i}"}, headers=TOKEN) for i in range(4)]
            assert rebuild.result().status_code == 202
            assert [f.result().status_code for f in analyses] == [200] * 4
        deadline = time.time() + 5
        while main.state.refreshing and time.time() < deadline:
            time.sleep(0.05)
        # l'eccezione è stata catturata: si continua sui dati precedenti, con l'errore visibile in /health
        assert main.state.status == "ready" and main.state.data is previous and main.state.refreshing is False
        health = c.get("/health").json()
        assert health["status"] == "ready" and health["error"] == "Il file dei dati (CSV) è vuoto."
        assert c.post("/analyze", json={"task": "domanda dopo"}, headers=TOKEN).status_code == 200
        # e un nuovo aggiornamento si può avviare
        assert c.post("/cleaning/rebuild", json={"mode": "refresh"}, headers=TOKEN).status_code == 202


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


# --- pulizia dei grafici: scadenza e spazio su disco ---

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


def test_janitor_disattivato_solo_con_tutte_le_regole_a_zero(tmp_path):
    assert charts.start_janitor(tmp_path, 0) is None
    assert charts.start_janitor(tmp_path, 0, 0, 0) is None
    for stop in (charts.start_janitor(tmp_path, 1, interval_s=0.05),
                 charts.start_janitor(tmp_path, 0, min_free_mb=1, interval_s=0.05)):
        assert stop is not None
        stop.set()


def make_charts(directory: Path, n: int, size: int = 100) -> list[Path]:
    """`n` PNG da `size` byte, dal più vecchio (indice 0) al più recente."""
    now, paths = time.time(), []
    for i in range(n):
        path = directory / f"{i:032x}.png"
        path.write_bytes(b"x" * size)
        os.utime(path, (now - (n - i) * 60, now - (n - i) * 60))
        paths.append(path)
    return paths


def test_oltre_lo_spazio_massimo_si_eliminano_i_grafici_piu_vecchi(tmp_path):
    paths = make_charts(tmp_path, 5)
    (tmp_path / "altro.txt").write_bytes(b"x" * 1000)  # solo i PNG contano e vengono toccati
    report = charts.enforce_disk_limits(tmp_path, max_bytes=250, min_free_bytes=0, disk_free=lambda p: 10**9)
    assert report.removed == 3 and report.charts == 2 and report.charts_bytes == 200
    assert [p.exists() for p in paths] == [False, False, False, True, True]
    assert (tmp_path / "altro.txt").exists()


def test_poco_spazio_libero_si_eliminano_i_piu_vecchi_finche_basta(tmp_path):
    paths = make_charts(tmp_path, 5)
    in_use = lambda: sum(p.stat().st_size for p in paths if p.exists())  # noqa: E731
    disk_free = lambda p: 50 + (500 - in_use())  # noqa: E731  il disco libera ciò che si elimina
    report = charts.enforce_disk_limits(tmp_path, max_bytes=0, min_free_bytes=260, disk_free=disk_free)
    assert report.removed == 3 and report.free_bytes == 350 and report.low_space is False
    assert [p.exists() for p in paths] == [False, False, False, True, True]


def test_disco_pieno_per_altro_si_segnala_senza_errori(tmp_path, caplog):
    make_charts(tmp_path, 3)
    report = charts.enforce_disk_limits(tmp_path, max_bytes=0, min_free_bytes=10**6, disk_free=lambda p: 10)
    assert report.removed == 3 and report.charts == 0 and report.low_space is True
    # il controllo periodico lo registra come errore, senza fermarsi
    make_charts(tmp_path, 1)
    with caplog.at_level("WARNING", logger="data_agent.charts"):
        report = charts.check(tmp_path, ttl_hours=0, max_mb=0, min_free_mb=10**9)
    assert report.low_space is True
    assert any("spazio su disco sotto la soglia" in r.message for r in caplog.records)


def test_spazio_sufficiente_non_elimina_nulla(tmp_path):
    paths = make_charts(tmp_path, 3)
    report = charts.enforce_disk_limits(tmp_path, max_bytes=10**6, min_free_bytes=100, disk_free=lambda p: 10**9)
    assert report.removed == 0 and all(p.exists() for p in paths)
    assert charts.enforce_disk_limits(tmp_path / "manca", 1, 1).removed == 0
