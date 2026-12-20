"""
claude_rater_prompt.py — step 2 of the AI consistency study.

Builds the instructions for the independent rater (Claude) FROM the backend's
own SYSTEM_PROMPT (imported, never copied), plus a short wrapper that changes
only the output format (a JSON list for all Shorts instead of one object).

Writes evaluation/claude_rater_packet.md = instructions + every Short's id and
input text. It contains NO Gemini output: the rater is blind.

Each Short's text is wrapped with build_user_message(), the exact string the
backend sends to Gemini, so both models read identical input.

Usage (from backend/):  python evaluation/claude_rater_prompt.py
Then give the packet to Claude and save its JSON answer, unchanged, as
evaluation/claude_outputs.json.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from common import INPUTS_PATH, PACKET_PATH, load_inputs

from src.providers.prompt import PROMPT_VERSION, SYSTEM_PROMPT, build_user_message

RATER_WRAPPER = """\
You are an independent rater in an AI consistency study. The study asks whether
two different AI models give reasonably consistent content classifications when
they read exactly the same text with exactly the same category definitions.
There is no answer key; nobody's ratings are treated as correct.

Below are the rating instructions used by the product. Apply them exactly:
the same seven categories, the same definitions, the same 0..1 scale and the
same rules. Rate each Short independently, as if it were the only one; do not
compare Shorts with each other and do not try to balance categories across Shorts.

OUTPUT FORMAT (this replaces the single-object format at the end of the
instructions): one JSON list, one object per Short, in the order given, and
nothing else (no markdown, no comments):
[{"id": "S01",
  "categories": {"stress": 0, "comparison": 0, "anger": 0, "sadness": 0, "fear": 0, "uplifting": 0, "learning": 0},
  "themes": [],
  "evidence": {},
  "isPromotional": false,
  "insufficientContext": false}]
- categories: all seven keys, each a number 0..1.
- themes: at most 2 keys from the fixed list in the instructions.
- evidence: only for categories scored >= 0.5, {category: short neutral phrase, max 10 words}.
- isPromotional / insufficientContext: as defined in the instructions.
"""


def build_rater_instructions() -> str:
    return (
        RATER_WRAPPER
        + "\n=== RATING INSTRUCTIONS (identical to the product's) ===\n\n"
        + SYSTEM_PROMPT.rstrip()
        + "\n\n=== END OF RATING INSTRUCTIONS ===\n"
    )


def build_packet(inputs: list[dict[str, str]]) -> str:
    lines = [
        "# Claude rater packet — Aurelium AI consistency study",
        "",
        f"Prompt version: {PROMPT_VERSION} · Shorts: {len(inputs)}",
        "",
        "Paste everything below the line into a NEW Claude conversation. Save Claude's",
        "JSON answer unchanged as `evaluation/claude_outputs.json`.",
        "",
        "---",
        "",
        build_rater_instructions(),
        f"=== SHORTS TO RATE ({len(inputs)}) ===",
        "",
    ]
    for item in inputs:
        lines += [
            f"<<< SHORT {item['id']} >>>",
            build_user_message(item["text"]),
            f"<<< END {item['id']} >>>",
            "",
        ]
    lines.append("Return the JSON list now.")
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--inputs", type=Path, default=INPUTS_PATH)
    ap.add_argument("--out", type=Path, default=PACKET_PATH)
    args = ap.parse_args(argv)

    inputs = load_inputs(args.inputs)
    args.out.write_text(build_packet(inputs), encoding="utf-8")
    print(f"Wrote {args.out} ({len(inputs)} Shorts, prompt version {PROMPT_VERSION}). "
          "It contains no Gemini output.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
