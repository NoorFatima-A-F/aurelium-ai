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

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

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

# ── CORS ─────────────────────────────────────────────────────────────────────
# Chrome extension origins (service worker + dashboard page) and localhost dev.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_origin_regex=r"chrome-extension://.*",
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
