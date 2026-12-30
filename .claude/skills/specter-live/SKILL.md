---
name: specter-live
description: Change the Specter editor while it is open - the 3D scene, objects, materials, lights, the agent (Rook), the interface - or see what the user sees in it. Use whenever the user asks to move, add, recolor, remove, restyle, inspect or script anything in Specter, the workstation, the scene or the viewport, instead of controlling the screen.
---

The user is working in the Specter editor right now. Use the `specter live` command to work in
that same window. Changes show at once, are saved, and can be undone. Do not use screen control,
do not restart anything, and do not move the user's camera unless they ask.

1. Run `specter live guide` once and follow it. (`specter live` alone lists the commands.)
2. Start with `specter live state`: it says what the user is looking at and pointing at.
3. Look with `specter live shot --marks`, which saves a picture and names the file. Open it.
4. Change things with `set`, `add`, `dup`, `rm` or one `batch`. Undo with `specter live undo`.
5. Check with `specter live shot of=last`.

If `specter` is not found, run `node <specter folder>/workstation/live/cli.mjs` instead. Exit code
3 means the editor is not open: ask the user to run `specter`.
