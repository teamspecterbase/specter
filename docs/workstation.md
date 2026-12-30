# How the workstation fits together

```text
 Browser (desktop)  ─┐                      ┌─▶ entity (Python): identity, memory, soma, tools, brain
 Meta Quest Browser ─┼─▶ gateway (Node) ─────┤      via the world bridge (ws://127.0.0.1:7878)
   VR / passthrough  │   :3000 http          │
                     │   :3001 https (LAN)   └─▶ motion service (Python): ARDY / built-in / replay
                     │                              started by the gateway, relayed at /motion
```

- **Browser surface** (`workstation/packages/surface-webxr`): the docked editor
  (outliner, viewport, inspector, dock, status bar), the Three.js scene, the
  agent's body, speech, panels and WebXR. The same page becomes immersive on a
  headset: **VR** keeps the environment around you, **Passthrough** hides it so
  the agent stands in your room.
- **Gateway** (`workstation/packages/gateway`): serves the app, loads shells
  and environments, relays each surface session to the entity, relays the
  motion stream, synthesizes speech, and opens the headset HTTPS listener with
  a certificate made on your PC. Requests from this PC are trusted; the LAN
  listener asks each new device for a code that shows on the PC, once.
- **Entity** (`specter/`): the mind. One identity across the workstation,
  Telegram and the CLI. It decides what to say and do; spatial tools
  (`world_*`) become actions in the scene.
- **Motion service** (`motion/`): streams the body. See [motion.md](motion.md).

If the entity is not running, the workstation still opens: the scene and body
work, the title bar shows **entity offline**, and messages get a short note
until the entity is reachable.

## The scene as a place

| File (`workstation/packages/surface-webxr/src/`) | What it does |
|---|---|
| `world-map.ts` | Reads the loaded scenery once and works out where a body can stand, walk and see. Built in the background when a scene loads |
| `agent-sight.ts` | What an agent perceives: named things in view, and a picture from its eyes |
| `agent-view.ts` | Which way an agent looks: at a thing or by degrees, zoomed in, until it looks elsewhere or walks |
| `body-limits.ts` | What the live motion may do to the body: seated hips, legs and back, and how far a neck turns |
| `panels.ts` | The panels around the viewport: opening, closing, resizing, and remembering the layout |
| `walk-stop.ts` | Stopping on the spot: when to tell the body to stop, learned from how long it takes |
| `agent-orders.ts` | Walking to, sitting on and interacting with things, for the user and the agent alike |
| `play-area.ts`, `life-camera.ts`, `play-mode.ts` | Selection and the right-click menu, the overhead camera, and first person |
| `live-edits.ts`, `live-control.ts` | `specter live`: edits to the open scene as a document that can be undone and saved, and the commands that make them ([guide](live.md)) |
| `living-world.ts` | Ties them together |

Walking works in any scene. To let agents name what they see, list it in
`environment.json`: `things` (`id`, `name`, `kind`, `position` at the base, `size`, optional
`seat: {height, yaw}`, `on: [...]` and, for a monitor, `screen: {position, width, yaw, height, tilt}` with
the middle of its glass), `areas` (named floor polygons) and `setting` (one line).

## Screens

An agent puts up a screen with `open_screen` and works on it with `use_screen`: it gets the text, the things it can click, any errors, and a picture. With `on` it goes on a display the scene has, such as a laptop, and `move_screen` places, turns and sizes it in meters and degrees. You add one with *Scene > New screen* or by right-clicking the floor or a display. A screen shows one of these:

| | |
| --- | --- |
| A page | A web address, an app on this computer, or an HTML file from the agent's folder, which reloads when the agent changes it. |
| A file | Text from the agent's folder. What just changed is marked. |
| A command | The output of something the agent left running. |
| Its work | The file it is writing or the command it is running. This one goes up by itself when the agent starts; close it and it stays away until you ask for it. |
| Your window | One of your own windows, shared from your browser until you stop it. |

Click a screen to step up to it, or walk up and press E in play mode. Mouse and keyboard then go to the page. Esc steps back. Right-click to move it, make it larger or smaller, send the agent to it, or close it. An agent sitting at a table gets its screen on the table.

How it travels: the agent's service (`specter/screens`) drives the Edge, Chrome or Chromium already on the computer through its DevTools connection. The page takes pictures through `/screens` on the gateway, which passes on to the same path on the bridge. Screens get more pictures the closer you are, none when they are out of sight, and pages stand still when no window is open. `SPECTER_BROWSER` points to another browser. Screens and their places are kept in `screens.json` beside the agent's settings.

In a headset you see the screens live, but cannot use them yet.

## Editing an agent

`src/studio` is the agent editor, loaded when it is first opened. Forms and code edit the same text, so comments
survive. Everything goes through `POST /api/shells/<slug>/files`: the gateway keeps the body
(`shell.local.yaml` beside `shell.yaml`), and passes the rest on to the entity's service (`specter/agent_files.py`),
which checks it, keeps the version before, and takes it on without a restart.

## Ports

| Port | What |
|---|---|
| 3000 | Desktop app (http, this PC only) |
| 3001 | Headset app (https, your network, asks for a code) |
| 7878 | Entity world bridge (this PC only) |
| 7880 | Built-in motion engine (this PC only) |
| 7881 | ARDY motion engine (this PC only) |
