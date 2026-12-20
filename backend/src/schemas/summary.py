"""
summary.py

Schemas for POST /api/summary.

The request carries ONLY aggregate numbers for one day (never titles,
captions, comments or video ids). Unknown fields are rejected so content
cannot be smuggled in by accident.
"""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from .content_features import ThemeKey


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CategoryCounts(_Strict):
    stress: int = Field(0, ge=0)
    comparison: int = Field(0, ge=0)
    anger: int = Field(0, ge=0)
    sadness: int = Field(0, ge=0)
    fear: int = Field(0, ge=0)
    uplifting: int = Field(0, ge=0)
    learning: int = Field(0, ge=0)


class CategoryShares(_Strict):
    stress: float = Field(0.0, ge=0.0, le=1.0)
    comparison: float = Field(0.0, ge=0.0, le=1.0)
    anger: float = Field(0.0, ge=0.0, le=1.0)
    sadness: float = Field(0.0, ge=0.0, le=1.0)
    fear: float = Field(0.0, ge=0.0, le=1.0)
    uplifting: float = Field(0.0, ge=0.0, le=1.0)
    learning: float = Field(0.0, ge=0.0, le=1.0)


class ThemeCount(_Strict):
    theme: ThemeKey
    count: int = Field(..., ge=0)


class SummaryRequest(_Strict):
    date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    analyzed: int = Field(..., ge=0)
    adsSkipped: int = Field(0, ge=0)
    categoryCounts: CategoryCounts
    heavyCount: int = Field(0, ge=0)
    weeklyShares: Optional[CategoryShares] = None
    weeklyHeavyShare: Optional[float] = Field(None, ge=0.0, le=1.0)
    topThemes: list[ThemeCount] = Field(default_factory=list, max_length=5)


class SummaryResponse(BaseModel):
    summary: str
    source: Literal["gemini", "template"]
    model: Optional[str] = None
