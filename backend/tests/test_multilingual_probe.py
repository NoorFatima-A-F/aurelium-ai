"""Shape of the multilingual probe file (the probe itself needs a key: scripts/run_multilingual_probe.py)."""

from __future__ import annotations

import json
import py_compile
from pathlib import Path

from src.schemas.content_features import CATEGORY_KEYS

BACKEND = Path(__file__).resolve().parents[1]
PROBE = BACKEND / "tests" / "data" / "multilingual_probe.json"


def test_probe_file_shape():
    data = json.loads(PROBE.read_text(encoding="utf-8"))
    items = data["items"]
    assert len(items) == 12
    allowed_expected = set(CATEGORY_KEYS) | {"ambiguous", "promotional"}
    for i, item in enumerate(items, start=1):
        assert set(item) == {"id", "text", "language", "expected"}
        assert item["id"] == i
        assert isinstance(item["text"], str) and 0 < len(item["text"]) <= 2000
        assert item["language"] in {"Roman Urdu", "Urdu script", "Hindi script"}
        assert item["expected"] in allowed_expected
    assert len({item["text"] for item in items}) == 12
    assert items[0] == {"id": 1, "text": "Allah maaf Karen", "language": "Roman Urdu",
                        "expected": "ambiguous"}
    assert [i["expected"] for i in items].count("ambiguous") == 1
    assert [i["expected"] for i in items].count("promotional") == 1


def test_probe_script_compiles():
    py_compile.compile(str(BACKEND / "scripts" / "run_multilingual_probe.py"), doraise=True)
