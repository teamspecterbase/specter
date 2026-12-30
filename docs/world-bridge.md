# World bridge

The world bridge is how a being gets a body. A world client (the workstation in `workstation/`, or any other client)
opens one authenticated WebSocket to the running being, streams what it perceives,
and receives what the being decides to do. The being stays in Python. The client
only renders and reports.

```text
world client (workstation, VR)            Specter runtime (Python)
  perception events  ───────────▶  spatial context ─▶ Entity turn
  body + scene actions ◀─────────  world_* tools   ◀─ (memory, soma, judgment)
```

The being is the same one that talks on Telegram and the CLI. Pair the world with
the same person key and it is the same relationship, not a second character.

## Status

| Piece | State |
|---|---|
| Bridge server, auth, sessions, turn cancellation | Built and tested |
| 26 `world_*` tools and the action vocabulary below | Built and tested |
| Live spatial context in every world turn | Built and tested |
| Described motion (`world_generate_motion`) | Live, through the motion service; external clip providers optional |
| Workstation world client (`workstation/`) | Working: desktop, VR and passthrough |
| Streaming motion (30 poses a second) | Working: the [motion service](motion.md), relayed by the gateway at `/motion`, beside the bridge |
| Live screens (`/screens`) | Working: see [Screens](#screens) |
| Soma-to-body reflex loop | Not started |
| Speech | Working in the workstation, through the browser and the gateway. No offline speech models yet |

## Running it

```bash
SPECTER_BRIDGE_PORT=7878
SPECTER_BRIDGE_HOST=127.0.0.1
SPECTER_BRIDGE_TOKEN=<random secret>
SPECTER_BRIDGE_PERSON_ID=<your Telegram id from /whoami>
uv run specter run rook
```

`GET /health` is public and identifies nothing. `GET /` upgrades to the WebSocket.
The client sends `Authorization: Bearer <token>`.

## Session messages

Every message is one JSON object with a `type`.

| Client → bridge | Meaning |
|---|---|
| `session.start` | Opens a session. Fields: `sessionId`, `shellName`, `shellSlug`, optional `worldContextMarkdown` (static scene description the being should know). |
| `session.event` | One perception event. Fields: `id`, `event`. |
| `session.stop` | Ends the session. |
| `brain.configure` | Switches inference provider at runtime. Optional `interrupt: true` cancels running turns first. |
| `agent.settings` | Reads or changes what the entity may do and its model use. |
| `agent.files` | Reads, checks or saves the entity's character and memory files for the editor. Fields: `id`, `ask` (`op`: `list`, `read`, `original`, `history`, `past`, `check`, `write`, `reset`, `forget-growth` or `models`). |
| `ping` | Keepalive. |

| Bridge → client | Meaning |
|---|---|
| `session.ready` | Session accepted. |
| `actions` | A batch of actions, with `replyTo` when answering an event. |
| `brain.configured` | Result of `brain.configure`. |
| `pong`, `error` | As named. |

## Perception events

Sent inside `session.event`.

| Event | Effect |
|---|---|
| `event:user_speech` | A finished utterance (`text`, `isFinal`). Starts a full turn. |
| `event:behavior_prompt` | A situational nudge from the world (something happened nearby). Starts a turn. |
| `event:shell_ready` | Body loaded. Being spawns and goes idle. |
| `event:scene_ready`, `event:scene_update` | Scene anchors. |
| `event:user_proximity` | `distance` in meters, `approaching`. |
| `event:user_gaze` | `lookingAtAgent`, `direction`. |
| `event:user_gesture` | `gesture`, `hand`, `position`. |
| `event:camera_frame` | One approved view capture for visual understanding. |
| `event:panel_interaction` | Interaction with a panel the being opened. |
| `event:approval_response` | The user's answer to a permission card. |
| `event:cancel_turn` | Stops the current turn immediately, without asking the model. |
| `event:compact_context` | Compacts conversation history. |

Proximity, gaze, gesture and scene events update a live snapshot that is attached to
the next turn as observation, never as instruction.

## Actions

The being acts through 26 tools. Each one becomes an action the client executes.

| Tool | Action |
|---|---|
| `world_look_around` | `action:look_around`: `target` (`ahead`, `left`, `right`, `behind`, `up`, `down`, `around`, `user` or a thing; empty is where it looks now), `turn` and `tilt` in degrees, `zoom` 1 to 8. The view stays until the next look or a walk |
| `world_go_to` | `action:walk_to` a thing, `user` or `pointed-spot` |
| `world_sit`, `world_stand_up` | `action:sit_on`, `action:stand` |
| `world_interact` | `action:interact`: go to a thing and perform a described motion there |
| `world_move_to` | `action:move_to` (`user`, `away`, `forward`, `left`, `right`, `random`) |
| `world_gesture` | `action:gesture` |
| `world_emote` | `action:emote` with intensity |
| `world_look_at` | `action:look_at` |
| `world_go_idle` | `action:go_idle` |
| `world_speak` | `action:speak` mid-turn |
| `world_generate_motion` | `action:generate_motion`: performed live as `action:body_motion`, or as a clip if an external provider is configured |
| `world_set_environment` | `action:set_environment` |
| `world_spawn_object`, `world_spawn_toy`, `world_spawn_text` | Scene objects |
| `world_remove_object`, `world_clear_objects` | Scene cleanup |
| `world_draw_annotation` | Labeled callout at coordinates |
| `world_show_panel`, `world_hide_panel`, `world_terminal` | In-world panels |
| `world_play_youtube` | A video player |
| `world_request_capture` | Asks the client for one view capture |
| `world_inspect_surface` | Returns the live world contract to the being |

The first five wait for an answer. Their action carries a `requestId`; the client replies
with `event:action_result`: `{requestId, ok, detail, sight?, image?}`. `image` is a JPEG data
URI from the body's own eyes, which the model sees with its next step. It is never
written into history.

`spatialContext` may carry the same senses with every event: `sight` (named things with
distance and side), `userPointedAt`, `userDirected` (what the user had the body do by
clicking) and, with speech, `view` (the picture).

The bridge also emits `action:set_agent_state` (idle, thinking, speaking),
`action:spawn`, `action:turn_cancelled`, `action:context_status` and
`action:error`. Every `world_*` tool is a harmless no-op on Telegram and the CLI.

## Screens

`/screens` is a second WebSocket with the same token, one for each window that shows them. It refuses connections with an `Origin`, which only web pages send. The first one does too, unless `SPECTER_BRIDGE_TOKEN` is set and given.

From the service, as JSON: `screens` (the whole list, whenever anything changes), `doc` (text for a screen), `attend` (the agent is busy with this one), `opened`, `problem`, `files`. Pictures are binary: a `1`, the length of the id, the id, a JPEG.

To the service: `watch` (pictures per second wanted, by screen), `seen` (after each picture; at most two are on their way), `open`, `close`, `place`, `go`, `input`, `files`.

## Writing another client

1. **Session.** Implement the session and event messages above, map actions to the body and scene, and send
   proximity, gaze and speech.
2. **Body.** Connect to the motion service for poses ([protocol](../motion/README.md)). When the being describes a
   movement, the action is `action:body_motion`; send its prompt to the service as an `intent`.
3. **Still open.** Soma ticks on chat time. A fast loop that turns the current soma state into continuous motion
   prompts, without a model call, does not exist yet.
