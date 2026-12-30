# Contributing

Specter is a Python runtime for persistent beings, plus a world bridge that embodied
clients connect to. Keep changes focused. When the world bridge protocol changes,
update the protocol notes in `docs/world-bridge.md` in the same change.

## Setup

```bash
uv sync --extra dev
```

## Checks

```bash
uv run pytest && uv run ruff check specter tests
(cd motion && uv run --extra dev pytest)
(cd workstation && npm test)
```

Changes to `scripts/windows` or `bin` also run `tests/windows/command.ps1` on Windows in CI.

Do not commit `.env`, runtime state, chat transcripts, credentials, or licensed
avatar assets. New configuration keys must be implemented in code and documented.
Identity and memory live in the being, never in a world client.

## Releasing

Everything lands on `main`. People who installed Specter get releases, so a release is what most of them see.

1. `python scripts/bump_version.py beta` (or `final`, `patch`, `minor`).
2. Add a part to `CHANGELOG.md` that starts with `## ` and the version. It becomes the release notes.
3. Commit, push, and wait for CI.
4. `git tag v0.2.0-beta.1 && git push origin v0.2.0-beta.1`, with your version.

The tag runs every test again and then publishes the release. It stops if the tag, `specter/__version__.py` and the
changelog disagree. A version with `-beta` is marked as a pre-release.
