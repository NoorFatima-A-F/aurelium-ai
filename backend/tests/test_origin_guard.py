"""Only the extension may call /api/* from a browser (CORS + server-side origin guard)."""

from __future__ import annotations

import json

import pytest

from src.providers.mock_provider import MockProvider
from src.server import extension_origin_pattern, origin_allowed
from src.services import classify_content as classify_module

EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"   # 32 letters a-p
EVIL = "https://evil.example"
BODY = json.dumps({"text": "deadline tomorrow no sleep", "source": "youtube_shorts"})
JSON = {"Content-Type": "application/json"}


class CountingProvider(MockProvider):
    """Mock provider that counts calls, to prove refused requests never reach it."""

    def __init__(self) -> None:
        super().__init__()
        self.calls = 0

    async def analyze(self, request):
        self.calls += 1
        return await super().analyze(request)


@pytest.fixture
def provider():
    p = CountingProvider()
    classify_module.set_provider(p)
    return p


# ── The extension keeps working ─────────────────────────────────────────────

def test_extension_origin_can_analyze_and_read_the_reply(client, provider):
    resp = client.post("/api/analyze", content=BODY, headers={**JSON, "Origin": EXT})
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == EXT
    assert provider.calls == 1


def test_extension_preflight_is_allowed(client):
    resp = client.options("/api/analyze", headers={
        "Origin": EXT, "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
    })
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == EXT


def test_extension_can_request_a_summary(client):
    req = {
        "date": "2026-12-20", "analyzed": 3, "adsSkipped": 0,
        "categoryCounts": {k: 0 for k in ("stress", "comparison", "anger", "sadness", "fear", "uplifting", "learning")},
        "heavyCount": 0, "weeklyShares": None, "weeklyHeavyShare": None, "topThemes": [],
    }
    resp = client.post("/api/summary", content=json.dumps(req), headers={**JSON, "Origin": EXT})
    assert resp.status_code == 200


def test_local_programs_without_origin_still_work(client, provider):
    """curl, scripts and tests send no Origin; CORS cannot and does not limit them."""
    resp = client.post("/api/analyze", content=BODY, headers=JSON)
    assert resp.status_code == 200
    assert provider.calls == 1


def test_health_stays_open_but_unreadable_for_websites(client):
    assert client.get("/health").status_code == 200
    resp = client.get("/health", headers={"Origin": EVIL})
    assert "access-control-allow-origin" not in resp.headers


# ── Websites are refused before anything runs ───────────────────────────────

@pytest.mark.parametrize("path", ["/api/analyze", "/api/summary"])
def test_website_post_is_refused_before_the_provider(client, provider, path):
    resp = client.post(path, content=BODY, headers={**JSON, "Origin": EVIL})
    assert resp.status_code == 403
    assert "access-control-allow-origin" not in resp.headers
    assert provider.calls == 0


def test_no_cors_simple_request_is_refused(client, provider):
    """fetch(url, {mode: "no-cors", body: blob}): no preflight, no Content-Type, Origin set."""
    resp = client.post("/api/analyze", content=BODY.encode(), headers={"Origin": EVIL})
    assert resp.status_code == 403
    assert provider.calls == 0


def test_website_preflight_gets_no_allow_header(client):
    resp = client.options("/api/analyze", headers={
        "Origin": EVIL, "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
    })
    assert "access-control-allow-origin" not in resp.headers


@pytest.mark.parametrize("ctype", [None, "text/plain", "application/x-www-form-urlencoded", "multipart/form-data"])
def test_api_accepts_json_bodies_only(client, provider, ctype):
    headers = {"Origin": EXT}
    if ctype:
        headers["Content-Type"] = ctype
    resp = client.post("/api/analyze", content=BODY, headers=headers)
    assert resp.status_code == 415
    assert provider.calls == 0


def test_json_with_charset_is_accepted(client, provider):
    resp = client.post("/api/analyze", content=BODY,
                       headers={"Content-Type": "application/json; charset=utf-8", "Origin": EXT})
    assert resp.status_code == 200


# ── Origin matching ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("origin", [
    "null",                                                     # sandboxed iframe, file://
    EVIL,
    "http://localhost:3000",
    "chrome-extension://abc",                                   # too short
    "chrome-extension://abcdefghijklmnopabcdefghijklmnoz",      # z is not a-p
    EXT + ".evil.example",                                      # look-alike suffix
    "https://" + EXT[len("chrome-extension://"):],
    "moz-extension://abcdefghijklmnopabcdefghijklmnop",
])
def test_lookalike_origins_are_refused(origin):
    assert origin_allowed(origin) is False


def test_allowed_origins():
    assert origin_allowed(None) is True
    assert origin_allowed(EXT) is True


def test_pinned_extension_id():
    other = "chrome-extension://" + "p" * 32
    pinned = extension_origin_pattern("ABCDEFGHIJKLMNOPABCDEFGHIJKLMNOP")  # case-insensitive input
    assert pinned.fullmatch(EXT)
    assert not pinned.fullmatch(other)


def test_invalid_pinned_id_falls_back_to_any_extension():
    pattern = extension_origin_pattern("not-an-id")
    assert pattern.fullmatch(EXT)
    assert pattern.fullmatch("chrome-extension://" + "p" * 32)
    assert not pattern.fullmatch(EVIL)
