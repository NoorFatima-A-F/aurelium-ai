"""Shared fixtures. Forces the offline mock provider; no network, no API key."""

from __future__ import annotations

import os

# Must be set before src.server runs load_dotenv() (which does not override).
os.environ["GEMINI_API_KEY"] = ""
os.environ["AUR_DEBUG"] = "0"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from src.server import app  # noqa: E402
from src.services import classify_content as classify_module  # noqa: E402


@pytest.fixture(autouse=True)
def reset_provider():
    classify_module.set_provider(None)
    yield
    classify_module.set_provider(None)


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)
