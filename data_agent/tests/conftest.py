import os
import sys
from pathlib import Path

import pytest

SERVICE_DIR = Path(__file__).resolve().parents[1]
REPO_DIR = SERVICE_DIR.parent
sys.path.insert(0, str(SERVICE_DIR))
sys.path.insert(0, str(REPO_DIR / "data" / "generator"))

# I test offline non chiamano il modello: valori fittizi solo se manca il .env
# (le variabili d'ambiente hanno la precedenza sul file, quindi non vanno impostate se il .env esiste).
if not (REPO_DIR / ".env").exists():
    os.environ.setdefault("LLM_MODEL", "test/modello")
    os.environ.setdefault("DATA_AGENT_TOKEN", "test-token-0123456789")


@pytest.fixture(scope="session")
def raw_df():
    import pandas as pd

    return pd.read_csv(REPO_DIR / "data" / "campagne_wayfare.csv")


@pytest.fixture(scope="session")
def ground_truth():
    import json

    return json.loads((REPO_DIR / "data" / "generator" / "ground_truth.json").read_text(encoding="utf-8"))


class ReferenceCleaningLLM:
    """Modello finto per la pulizia: risponde con il codice di riferimento del generatore, che supera i controlli.

    Permette di provare l'intero percorso di preparazione (anche dopo un errore) senza rete e senza costi.
    """

    model_name = "finto/pulizia-di-riferimento"

    def __init__(self):
        import inspect

        import generate_dataset as g

        helpers = "\n\n".join(inspect.getsource(f) for f in (g._parse_data, g._parse_cpm, g._parse_bool, g.reference_clean))
        self.code = (
            "import numpy as np\nimport pandas as pd\nfrom datetime import date\n\n"
            f"MESI_IT = {g.MESI_IT!r}\nSETTORI_CANONICI = {g.SETTORI_CANONICI!r}\n\n{helpers}\n\n"
            "def pulisci(df):\n    return reference_clean(df).drop(columns=['riga_valida']), ['pulizia di riferimento']\n"
        )
        self.calls = 0

    def invoke(self, messages):
        from types import SimpleNamespace

        self.calls += 1
        return SimpleNamespace(content=f"```python\n{self.code}```")


@pytest.fixture
def reference_llm():
    return ReferenceCleaningLLM()
