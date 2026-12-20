"""
summary.py

POST /api/summary — a 1-3 sentence description of today's feed, built from
aggregate numbers only (no titles, captions or comments are accepted).
The code computes the facts; Gemini (if configured) only rewords them.
Always ends with "This describes your feed, not your mental health."
"""

from __future__ import annotations

from fastapi import APIRouter

from ..schemas.summary import SummaryRequest, SummaryResponse
from ..services.summarize import build_summary

router = APIRouter()


@router.post("/summary", response_model=SummaryResponse, response_model_exclude_none=True)
async def summarize_day(req: SummaryRequest) -> SummaryResponse:
    return await build_summary(req)
