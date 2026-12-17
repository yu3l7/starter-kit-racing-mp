# Starter Kit Racing

A JavaScript/Three.js port of [Kenney's Starter Kit Racing](https://github.com/KenneyNL/Starter-Kit-Racing).

[Play](https://mrdoob.github.io/Starter-Kit-Racing/) · [Devlog](https://x.com/mrdoob/status/2048358619985690935)

![Screenshot](screenshot.png)

## Run locally

```bash
npm install
npm start
# open http://localhost:8080/
```

`server/server.js` serves the game and hosts the WebSocket relay on the same port (`/ws`).
Opening `index.html` through any plain static server (or `python3 -m http.server`) still works for single-player; the multiplayer button will just report that the server is unreachable.

## Multiplayer

- Click **Play online** (bottom-left) → enter a name → create a room or join with a 4-character code.
- Or open a room link directly: `/?room=CODE` (optionally `&map=<track code>` and `&name=YourName`).
- **Copy invite link** in the in-room HUD shares the room and its track.
- Up to **8 players** per room. Cars **collide** with each other: each client drives a kinematic sphere proxy per remote player from network snapshots, so contact pushes cars apart, kills speed and plays the impact sound. No teleport/sweeps on respawn.
- Vehicle colours and starting grid slots are assigned by join order (yellow → green → purple → red).
- Each player's client simulates its own car and sends state at 20 Hz; the server relays it to the room, keeps the latest state for late joiners and maintains the room's best-lap leaderboard (in memory, cleared when the room empties).
- Car-to-car collisions are client-side: each client adds a kinematic sphere body (radius 0.5) for every remote player, driven by interpolated snapshots (`js/Physics.js`, `js/RemoteCars.js`), so the local car is pushed/blocked by others; both sides get an impact response (`Vehicle.bump`) and impact audio.
- Lap times are validated for basic sanity (2 s – 1 h) and reported to the room on completion.
- Rooms live on the server and are deleted when the last player leaves.

### Sharing / deploying

- **Everything on one host (simplest):** deploy this folder to any Node host (Render, Railway, Fly.io, a VPS…) and run `npm install && npm start` (`PORT` is respected). The page and the relay share an origin, so multiplayer works out of the box.
- **Quick public link from your machine:** start the server, then expose port 8080 with a tunnel, e.g. `cloudflared tunnel --url http://localhost:8080`, and share the tunnel URL. The WebSocket is proxied automatically.
- **Static-only hosting** (Netlify Drop, GitHub Pages, Cloudflare Pages, itch.io): single-player and the track editor work. Multiplayer needs a relay: deploy `server/server.js` somewhere reachable over WebSockets and append `?server=wss://your-relay-host` to the game URL.

### Tests

```bash
npm start          # in one terminal
npm test           # protocol tests (server/test.mjs)
node server/browser-test.mjs   # headless Chrome end-to-end test (optional, needs Chrome)
```

## Credits

- Game assets by [Kenney](https://kenney.nl/) (CC0)
- Physics engine: [crashcat](https://github.com/isaac-mason/crashcat)
- Ported to JavaScript with [Claude](https://claude.ai/)
