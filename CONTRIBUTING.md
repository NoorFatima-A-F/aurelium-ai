# Contributing to Aurelium AI

Aurelium AI is a university software engineering project. Issues and suggestions are welcome; larger changes should start with an issue so the scope can be agreed first.

## Development setup

**Backend** (Python 3.11+):

```
cd backend
python -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt     # Windows: .venv\Scripts\python
cp .env.example .env                                        # leave GEMINI_API_KEY empty for Test mode
.venv/bin/python -m src.server
```

**Extension** (Node.js 20+):

```
cd extension
npm install
npm run dev      # rebuilds extension/dist on every change
```

Load `extension/dist` as an unpacked extension on `chrome://extensions` and press **Reload** after each build.

## Before opening a pull request

Run the checks for the part you changed:

```
# backend
cd backend
.venv/bin/python -m pytest
.venv/bin/python -m pytest -q evaluation/test_compare.py

# extension
cd extension
npm test
npm run lint
npm run format:check
npm run build
```

The backend tests use a fake Gemini client, so they need no API key and make no network calls.

## Conventions

- **Counting rules live in one place.** Every number shown to users is computed in `extension/src/session/metrics.ts`. Change the rules there, with tests, rather than in the popup or the report.
- **Wording is tested.** User-facing sentences are covered by tests (for example `dashboard-wording.test.ts` and the summary post-check in `test_summary.py`). Describe the content of the feed, never the person: no diagnoses, causes or advice.
- **Privacy.** Do not store or log titles, captions, comments or video IDs. Content may only be logged through `src/debug.py`, which requires `AUR_DEBUG=1`.
- **Style.** TypeScript is formatted with Prettier (`npm run format`) and linted with ESLint. Python follows PEP 8 with type hints. `.editorconfig` sets indentation and line endings.
- **Secrets.** Never commit `backend/.env` or an API key.

## Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(extension): add toolbar popup
fix(backend): accept api requests only from the extension origin
docs: document architecture and privacy model
test(backend): cover daily summary facts, post-check and fallback
```

Common types are `feat`, `fix`, `docs`, `test`, `refactor`, `style`, `build` and `chore`. Use a scope (`backend`, `extension`, `evaluation`, `presentation`) when the change is limited to one part. Keep each commit to one logical change.
