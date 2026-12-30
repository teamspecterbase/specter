# workstation/

The 3D workstation: a web app that runs on your desktop and, from the same
address, in a headset (VR or passthrough). See the repository
[README](../README.md) to set it up.

```text
packages/
  surface-webxr/   the app in the browser (Three.js): layout, scene, body, XR
  gateway/         local server: serves the app, relays the entity and the motion stream
  bindings/        connections to the entity (Presence Protocol) and to model APIs
  core/            protocol types shared by the browser and the gateway
  runtime/         shell loading (shell.yaml) and behaviors
  embodiment/      behavior engine and animation state
  cli/             `npm start`, `npm run cli -- setup`
shells/            agent bodies: model, look, voice, behaviors, binding
environments/      scenes: environment.json (lights, spawns, prop anchors) + glTF
store/             the Store catalog
behaviors/         spatial behavior definitions
tests/             node --test suites (npm test)
```

```bash
npm install
npm run build
npm test
npm start            # http://localhost:3000 (desktop) and https://<LAN-IP>:3001 (headset)
```

## Shells

A shell is a folder with a `shell.yaml`:

```yaml
name: Rook
model: models/rook.glb
look: { color: "#8f7f75", roughness: 0.72 }   # for untextured bodies
motion: { source: stream }                     # live motion; omit to use clips
voice: { provider: edge, voice: en-US-GuyNeural }
binding: { type: entity }                      # the paired entity is the mind
```

What someone changes in the app is saved as `shell.local.yaml` in the same folder. It is used instead
of `shell.yaml` and Git ignores it, so updates and edits stay out of each other's way.

With `motion.source: stream`, the body is driven by the motion service and
retargeted onto any Mixamo-style rig (`mixamorig:*` bone names, with or without
the prefix). Avatar states (talking, waving, pointing…) are sent to the motion
service as short prompts.

## Environments

An environment is a folder with an `environment.json` and, optionally, a glTF
scene:

```json
{
  "name": "Sump 09 · Bypass Exchange",
  "model": "scene.glb",
  "background": [0.086, 0.11, 0.106],
  "ambient": { "color": [0.71, 0.76, 0.72], "energy": 0.47 },
  "lights": [{ "name": "Bench", "type": "OmniLight3D", "position": [0, 3, 0], "color": [1, 0.8, 0.6], "energy": 1.5, "range": 6 }],
  "spawn": { "agent": { "position": [-4.4, 0.025, -1.9], "yaw": 0.35 } },
  "anchors": [{ "name": "Bench_Vise", "position": [-3.48, 1.18, -2.81] }]
}
```

Environments show on the desktop and in VR, and hide in passthrough.
