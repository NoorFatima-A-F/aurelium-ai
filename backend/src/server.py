"""
server.py

Aurelium AI — FastAPI backend (v0.2.1).

Measures the emotional mix of the YouTube Shorts a user watches: it rates what
each Short CONTAINS (title, description, audio track name, top comments) and
never the viewer's mood or mental health. YouTube Shorts only.

Endpoints:
  GET  /health        provider, model, prompt version, app version
  POST /api/analyze   text of one Short → ContentFeatures
  POST /api/summary   today's aggregate numbers → 2-4 sentence summary

AI provider (set in .env or Cloud Run env vars):
  GEMINI_API_KEY    → Gemini via the google-genai SDK (GEMINI_MODEL, default gemini-3.1-flash-lite)
  not set           → offline mock provider (placeholder scores)

Privacy: titles/captions/comments and model replies are never logged unless
AUR_DEBUG=1. No audio is downloaded or transcribed.

Run:
  Local dev:  python -m src.server   (127.0.0.1:$PORT, default 8787; AUR_RELOAD=0 disables reload)
  Cloud Run:  PORT set by GCP, binds 0.0.0.0:$PORT
"""

from __future__ import annotations

import logging
import os
import re
from typing import Optional

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

# Load .env before any provider reads env vars
load_dotenv()

from . import __version__                                   # noqa: E402
from .routes.analyze import router as analyze_router        # noqa: E402
from .routes.summary import router as summary_router        # noqa: E402
from .services.classify_content import provider_info        # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

app = FastAPI(
    title="Aurelium AI — Backend",
    description=(
        "Rates the emotional content mix of YouTube Shorts (exposure, not effects). "
        "Powered by Google Gemini via the google-genai SDK; offline mock provider for development."
    ),
    version=__version__,
    docs_url="/docs",
    redoc_url=None,
)

# ── Who may call the API ─────────────────────────────────────────────────────
# Only the Aurelium extension (its service worker and the Feed report page)
# calls this backend, from a chrome-extension://<32 letters a-p> origin.
#
# Two layers, because CORS alone is not enough:
#  1. CORS lets only extension pages READ responses.
#  2. CORS does not stop a web page from SENDING a "simple" request (for example
#     fetch(url, {method: "POST", mode: "no-cors", body: blob})). The server would
#     still run it and spend the user's Gemini quota. So every POST to /api/*
#     that carries a non-extension Origin is refused here, before any route or
#     provider runs, and /api/* only accepts JSON bodies (a browser cannot send
#     those cross-site without a CORS preflight, which layer 1 refuses).
#
# Requests without an Origin header (curl, scripts and tests on this computer)
# are allowed: Origin is a browser mechanism and cannot restrict local programs.
#
# Optional: set AUR_EXTENSION_ID in backend/.env to accept only that one
# extension ID (shown on chrome://extensions) instead of any extension.

_EXTENSION_ID_RE = re.compile(r"[a-p]{32}")


def extension_origin_pattern(extension_id: str = "") -> re.Pattern[str]:
    """Regex (used with fullmatch) for the extension origins that may call the API."""
    ext_id = extension_id.strip().lower()
    if ext_id and _EXTENSION_ID_RE.fullmatch(ext_id):
        return re.compile(rf"chrome-extension://{ext_id}")
    if ext_id:
        logger.warning("[AUR] Ignoring AUR_EXTENSION_ID: not a Chrome extension ID (32 letters a-p).")
    return re.compile(r"chrome-extension://[a-p]{32}")


EXTENSION_ORIGIN_RE = extension_origin_pattern(os.environ.get("AUR_EXTENSION_ID", ""))


def origin_allowed(origin: Optional[str]) -> bool:
    """No Origin (a local program) or the extension's origin. "null" and websites are refused."""
    return origin is None or EXTENSION_ORIGIN_RE.fullmatch(origin) is not None


@app.middleware("http")
async def api_request_guard(request: Request, call_next):
    if request.method == "POST" and request.url.path.startswith("/api/"):
        origin = request.headers.get("origin")
        if not origin_allowed(origin):
            logger.warning("[AUR] Refused %s from origin %r", request.url.path, (origin or "")[:80])
            return JSONResponse({"detail": "Origin not allowed"}, status_code=403)
        media_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
        if media_type != "application/json":
            return JSONResponse({"detail": "Content-Type must be application/json"}, status_code=415)
    return await call_next(request)


# Added after the guard, so CORS is the outer layer: it answers preflights and
# adds CORS headers (only ever for the extension's origin).
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=EXTENSION_ORIGIN_RE.pattern,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
    expose_headers=["Retry-After"],  # read by the extension on HTTP 429
)

# ── Routes ───────────────────────────────────────────────────────────────────
app.include_router(analyze_router, prefix="/api")
app.include_router(summary_router, prefix="/api")


@app.get("/health", tags=["health"])
async def health() -> dict[str, str]:
    """Health check. Exposes the provider name and model, never keys or env values."""
    return {"status": "ok", **provider_info(), "version": __version__}


# ── Dev entrypoint ───────────────────────────────────────────────────────────
if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8787"))
    on_cloud_run = bool(os.environ.get("K_SERVICE"))
    # Cloud Run expects 0.0.0.0; local dev stays on loopback.
    host = "0.0.0.0" if on_cloud_run else "127.0.0.1"
    reload = not on_cloud_run and os.environ.get("AUR_RELOAD", "1") != "0"

    logger.info("Starting Aurelium AI backend %s on %s:%d", __version__, host, port)
    uvicorn.run("src.server:app", host=host, port=port, reload=reload, log_level="info")
