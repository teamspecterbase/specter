# Specter

A 3D workstation where AI agents have bodies. `specter/` is the agent's mind (Python),
`workstation/` the app (Node gateway and a three.js page), `motion/` the body motion service.
See `docs/workstation.md` for how they fit together.

## The user usually has the app open

To change anything in it (the scene, objects, materials, lights, the agent, the interface), or to
see what they see, use `specter live`. Read `docs/live.md` first, or run `specter live guide`.
Changes show in their window at once. Do not use screen control, restart the app or move their
camera to do something `specter live` can do.

If you change the app's source, run `specter live rebuild`. Styles apply without a reload.
For the gateway or the Python side, `specter rebuild` builds everything and restarts the app.
Ask before `rebuild --reload`, `specter rebuild` or `specter restart`.

## Checks

- Workstation: `cd workstation && npm test`
- Entity: `uv run pytest` and `uv run ruff check specter tests`
- Motion: `uv run --project motion pytest motion`

Never commit `.env`, `workstation/.runtime/` or `workstation/shells/*/models/private/`.
