# Starter Kit Racing

Port of the Kenney "Starter Kit Racing" Godot 4.6 project to plain JavaScript and three.js with crashcat physics.

## Structure

- `js/` — JavaScript port
  - `main.js` — Entry point, scene setup, game loop
  - `Physics.js` — crashcat wall colliders and sphere body (ported from Godot collision shapes)
  - `Track.js` — GridMap track layout and piece placement
  - `Vehicle.js` — Vehicle physics and controls
  - `Camera.js` — Camera system
  - `Controls.js` — Input handling
  - `Particles.js` — Smoke trail effects
  - `Audio.js` — Sound: positional sources on the vehicle, distance lowpass, outdoor reverb; engine and impacts are synthesized, skid is a sample with tone/pitch variation
  - `EngineWorklet.js` — Procedural engine synth (AudioWorklet)
  - `ImpactSound.js` — Procedural collision one-shots (rendered into AudioBuffers at init)
- `models/` — GLB models shared between both versions
- `audio/` — Sample assets (skid.ogg; engine and impacts are synthesized). The synth DSP cores are plain classes importable from Node for offline rendering/analysis.
- `sprites/` — Sprite assets

## Key conventions

- GridMap cell size: 9.99 units, scale: 0.75 (`CELL_RAW` and `GRID_SCALE` in `Track.js`)
- Track group has `position.y = -0.5` offset
- Godot vehicle models use `root_scale = 0.5`
- Wall colliders: friction 0.0, restitution 0.1
- Corner colliders: arc center at `(-CELL_HALF, +CELL_HALF)` in local space, outer wall radius `2*CELL_HALF - 0.25`
- Orientation mapping from Godot GridMap indices: `{ 0: 0°, 10: 180°, 16: 90°, 22: 270° }`

## Porting reference

Godot collision shapes are defined in `_godot/models/Library/mesh-library.tscn` as `ConcavePolygonShape3D` vertex data. The JS port approximates these with crashcat cuboid colliders.

## Multiplayer additions

- `server/server.js` — Node HTTP static server + WebSocket relay (`ws`), serves the game on one port (`npm start`, default 8080). Rooms keyed by 4-char code, up to 8 players; assigns vehicle colour + grid slot; relays `state` (20 Hz client → 20–30 Hz relay), stores latest state for late joiners, tracks room best laps in memory.
- `js/Net.js` — client WebSocket connection, room join/create, `?room=&map=&name=&server=` URL params, lobby modal, invite link, in-room HUD (players + best laps), toasts.
- `js/RemoteCars.js` — remote cars: consumes snapshots, interpolates with 120 ms delay, drives cosmetic body/wheel animation via a `Vehicle` instance, and owns a kinematic sphere proxy (`createRemoteSphereBody` / `moveRemoteSphereBody` / `snapRemoteSphereBody` in `Physics.js`) for car-to-car collisions. `main.js` contact listener detects sphere↔proxy contacts, plays impact audio and calls `Vehicle.bump(relSpeed)` to cut speed.
- `js/Track.js` — `computeSpawnSlots(cells, count)`: staggered 2-column start grid from the finish line.
- `js/main.js` — connects to the room before building the world (waits for server map/slot), creates remote cars, sends local state every 50 ms, hooks `lapTimer.onLap` → `net.sendLap`. Exposes `window.__racing` debug handle.
- `js/Vehicle.js` — `spawnPos`/`spawnAngle` used on respawn; `js/LapTimer.js` — optional `onLap({ time, lap, isBest })` callback.
- Client-authoritative movement (each client simulates its own car); server-side lap/anti-cheat validation is basic.
- Car collisions: `enableCollision(OL_MOVING, OL_MOVING)` + one kinematic sphere proxy per remote player, moved with `rigidBody.moveKinematic` each frame BEFORE `updateWorld` (kinematic jump > 3 units snaps via `setTransform` and zeroes velocity). Collision response is symmetric-approx: attacker is blocked by the victim proxy; victim's local sphere is shoved by the attacker's moving proxy.
- Debug/test handle: `window.__racing` (`vehicle`, `remoteCars`, `net`, `lapTimer`, `controls`, `world`, `sphereBody`, `teleport(x,z,angle)`, `lastCarCollision`).
