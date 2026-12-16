# RL replay viewer

A standalone browser viewer for car soccer training simulations. Play from any car, follow the ball, switch to a stadium camera, scrub through goals or export a clip. Team nameplates carry a boost ring and overlap in camera depth order. WebGL 2 powers the 3D view. Classic uses a 2D canvas. Playback and video export use the bundled sound bank. Serve `sounds.bin` alongside `index.html` as `application/octet-stream`. If the bank cannot be loaded or decoded, the viewer synthesizes fallback sounds.

## Quick start

From the repository root, run `python -m http.server 8080 --bind 127.0.0.1` and open [the viewer](http://127.0.0.1:8080/). Select **Watch sample** for a synthetic six-car recording or **Open replay** to read a local file in the browser. No build, packages, training server or GPU compute library is required.

## Dashboard integration guide for Claude

1. Inspect the dashboard's static assets directory, authentication and existing replay format. Keep the training loop unchanged. If the dashboard has a different schema, add an adapter that produces the JSON below. This viewer cannot parse native Rocket League `.replay` files.
2. Copy `index.html`, `arena3d.js`, `sound.js`, `sounds.bin`, `video.js` and `sample.json` together to a static subdirectory such as `public/replay-viewer/`. Keep the filenames and serve the JS files as JavaScript. The exporter loads video.js on demand.
3. Start with this embed. The iframe isolates the viewer's full-screen CSS and camera controls from the dashboard.

```html
<iframe id="match-viewer" title="Match replay"
  src="/replay-viewer/index.html?replay=sample.json"
  style="display:block;width:100%;height:70vh;border:0"></iframe>
```

4. Expose a read-only same-origin endpoint returning a single authorized replay. Return JSON directly, without an HTML wrapper or redirect. Use existing session authentication. Avoid secrets in URLs. When the user selects a match, set the iframe URL like this.

```js
function showReplay(matchId) {
  const viewer = new URL('/replay-viewer/index.html', location.origin);
  viewer.searchParams.set('replay', '/api/replays/' + encodeURIComponent(matchId));
  document.getElementById('match-viewer').src = viewer.href;
}
```

5. Verify the sample first, then a dashboard match. Check team colors, clock, goal markers, switching cars, boost amounts, seeking across a kickoff, and a short video export. Use localhost or HTTPS for browser encoding support. Available video codecs vary by device. Exports include replay audio by default even when playback is muted. Uncheck **Include replay audio** for a silent clip. If audio is blocked, tap the speaker or Play. Keep the dashboard's recording files outside this repository.

## Export speed

Select **0.25×**, **0.5×**, **1×**, **2×** or **4×** on the playback bar before making a video. The export sheet shows the selected speed and estimated duration. Whole games and clips to the next goal use that speed for play and goal celebrations. Sound effects follow the action at their normal pitch. When the game ends without a goal, exports with audio keep one second for the final horn.

## Replay format

Use [sample.json](sample.json) as a working fixture. Its paths are synthetic and intended for UI testing. All frame and slot indices are zero-based. Send a single JSON object with these fields.

| Field | Meaning |
| --- | --- |
| `v` | Number 2 |
| `fps`, `frames`, `seconds` | Sample rate (normally 30), total frames (at least 2), and initial clock duration |
| `blue`, `orange` | Team display strings |
| `names` | Optional list of per-car names in slot order. Missing names use team and player number. |
| `ball` | Flat array of XYZ positions, three numbers per frame |
| `cars` | Even number of tracks, blue first then orange. Keep slots stable, including during demolitions. Each track is a flat array of 11 numbers per frame. |
| `goals` | Chronological array such as `[{"f":90,"team":0}]`. Blue scores as 0, orange as 1. Use an empty array for no goals. |
| `dashes` | Optional chronological list of `[frame, slot, countInChain]` |
| `wheels` | Set to 1 when supplying steering and wheel flags. Omit to estimate steering from motion. |

Each car frame contains `[x,y,z,fx,fy,fz,ux,uy,uz,boost,flags]`. Use simulator units with the orange goal at positive Y, positive X to the left when facing orange, and Z up. Multiply the forward and up unit vectors by 100 and round to integers. For a car facing orange on level ground use `[0,100,0,0,0,100]` for the six orientation values. Boost ranges from 0 to 100.

Flags are a bitmask. Bit 0 means demolished, bit 1 boosting, bits 2–4 encode steering (0 straight, 1 full left, 2 full right, 3 half left, 4 half right), bit 5 handbrake and bit 6 airborne. Keep all car and ball tracks at the same frame count. Omit optional action events to infer effects from motion.

For compact binary, use a URL or filename ending in `.bin`. Write one UTF-8 JSON header line terminated by LF, replacing cars with the car count and omitting ball. Follow it with the ball track and then each car track. Store channels consecutively within a track. Each channel contains an absolute initial value followed by deltas, all signed little-endian 16-bit integers. See `decodeGame` in index.html.

## Development

Run `node test.cjs` with a recent Node.js to check the sampler, camera and overlapping labels. No npm install is needed. The browser entry point contains playback, HUD and input handling. The arena is generated in arena3d.js, event planning and audio live in sound.js, and video.js handles encoding and muxing.
