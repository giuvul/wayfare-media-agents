"""Prompt in file versionati (`app/prompts/*.md`) invece che nel codice.

Ogni prompt ha un'impronta (prime 12 cifre dello SHA-256 del testo) che identifica la versione nei log. I
segnaposto `{nome}` restano nel testo e si riempiono con `str.format` dove il prompt viene usato.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path

DIR = Path(__file__).resolve().parent / "prompts"


@dataclass(frozen=True)
class Prompt:
    text: str
    version: str


def load_prompt(name: str) -> Prompt:
    text = (DIR / f"{name}.md").read_text(encoding="utf-8").rstrip("\n")
    return Prompt(text, hashlib.sha256(text.encode()).hexdigest()[:12])


def neutralize_tags(text: str, tag: str) -> str:
    """Rende inerti i tag `<tag>`/`</tag>` dentro un contenuto: non può chiudere il blocco che lo delimita."""
    return re.sub(rf"<(/?)\s*({re.escape(tag)})\b", r"‹\1\2", text, flags=re.IGNORECASE)
