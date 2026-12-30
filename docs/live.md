# Working in the open editor: `specter live`

`specter live` changes the editor while someone is using it. Every change shows in their
window at once, is saved, and can be undone by you or by them (Ctrl+Z). There is no reload
and no screen control. Run `specter live` for the list of commands.

On Linux and macOS, or if `specter` is not on PATH: `node workstation/live/cli.mjs`.

## The one rule

Someone is looking at this window while you work. Do not move their camera, switch their
tabs, start play mode or reload the page unless that is what they asked for. You never need
to: `shot` takes pictures from any angle without moving anything.

## A good way to work

1. **Find out what they mean.** `state` tells you what they are looking at (`lookingAt`) and
   what their mouse is on (`mouseOver`). "This chair" is usually one of those. `find chair`
   lists the nearest to where they look first.
2. **Look.** `shot --marks` shows what they see with ids written on it.
   `shot of=terrace-chair-3` frames one thing. Open the file it names.
3. **Change it.** Prefer one `batch` over many commands: it is one undo step, and nothing
   changes if any part fails.
4. **Check.** Take another `shot of=last`. Say what you changed, in their words.

## Targets

`terrace-chair-3` (an id) · `"terrace chair" --nearest` (a name) · `--all` for every match ·
`agent` · `env` · `last` (what you just changed) · `pointer` (under their mouse) · `center`
(middle of their view) · `light:Corner_Door` · `material:LMBR_000002b_awning_fabric_cian` ·
`mesh:41.2` (a raw piece of the scene, as `at` reports it).

A name that fits several things is refused with a list. Pick an id from it.

## Units and directions

Meters, degrees, Y is up. Things stand on their position: `y` is the bottom, not the middle.
`rotation` and `turn` go counterclockwise seen from above. `at=` takes a place (`1.5,0,-3`,
`2,-3` for ground level, `user`, `pointer`, `agent`, or a thing), and `on=` stands it on
something: the tabletop or the seat, beside whatever is already there. `move=` is relative. Values like `color=original` put one property back.

## Looks

- `color=` paints over the texture. `tint=` colors the texture that is there.
- Walls, floors and awnings are not separate things. Find the material with
  `at center` and change that: `set material:... tint=#884422`. It changes everything made of it.
- `texture=` and `url=` take files on this PC. Models can be .glb, .gltf (in one file) or .fbx.
- Moving a table takes along what stands on it. `alone=true` leaves it behind.
- `seat=0.47` lets the agent sit on something you added. Give the height of the seat.

```text
specter live batch - <<'END'
set terrace-chair-3 color=crimson
add box at=pointer size=0.6,0.4,0.6 color=#222 name=crate
add model url=./lamp.glb on=crate height=0.35
set light:Corner_Door color=#ffb070 intensity=14
END
```

## The interface

`ui` lists what can be clicked, with refs that last until the next `ui`. `css add` restyles
the app and stays: `--ws-accent` is its main color. Settings such as the brain or voices are
easier through `voice`, `brain` and `api` than through dialogs.

## Code

When no command fits, `eval` runs JavaScript in the page. Values you return come back as JSON.

```text
specter live eval "scene.children.length"
specter live eval - <<'END'
const lamps = find('lamp').slice(0, 3);
for (const l of lamps) await live('set', l.id, { emissive: '#ffcc88' });
return lamps.map((l) => l.id);
END
```

In reach: `THREE scene camera renderer controls avatar living env ui connection edits`,
`live(command, ...args, {props})` for the same commands as here, `find(words)`,
`onFrame(dt => …)` and `log(…)`. Changes made through `live()` are saved and can be undone.
Changes made directly to `scene` last until the page reloads.

For behavior that should stay, write a mod: `mod add rain rain.js`. It runs now and at every
start. Return a function that cleans up, so that a new version can replace the old one.

To change the app itself, edit `workstation/packages/surface-webxr/`, then `rebuild`. Styles
apply in place. Code needs `rebuild --reload`: ask first, since it takes a few seconds.

## When something is off

Quotes get mangled on the way through some shells, Windows PowerShell above all. Use `-`
and standard input, or a file, for code, CSS and batches. `events` shows recent errors and
what the agent said; `events --follow` keeps going. Exit code 3 means the editor is not open.

Edits live in `workstation/.runtime/live/`, one file per scene, apart from the scene's own
files. `edits` prints them, and `reset --all` clears them. They survive a reload; the undo
history does not, so use `reset <target>` to put back something from an earlier session.
