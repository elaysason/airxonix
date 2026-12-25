# airxonix

A neon, Hebrew-first take on AirXonix. Draw a trail across the void, get back to
land, and every area without an enemy in it becomes yours.

Plain static files: no build step, no network access, no external assets. All
sound is synthesized in the browser.

## Run

Open `index.html` in a browser, or build the container (nginx on port 8080):

    docker build -t airxonix .
    docker run -p 8080:8080 airxonix

## Test

    node --test

Covers the rules in `core.js`, including a bot that plays 40 levels and checks
that nothing breaks. Needs Node 20+, no packages.

## Game structure

Four sectors of five levels, then endless. Each sector adds one rule and a boss:

| Sector | Rule | Boss |
| --- | --- | --- |
| 1 | none; level 1 is a playable lesson | Guard: shoots in every direction |
| 2 | vents that warn, then erupt | Eroder: its shots eat captured land |
| 3 | ice: no turning or stopping | Splitter: losing cores releases up to two enemies |
| 4 | gates that enemies jump through | Void King: beams across the whole board |

Levels, layouts, missions and speeds are plain tables near the top of `core.js`.

## Layout

| File | Role |
| --- | --- |
| `core.js` | The whole simulation: movement, capture, enemies, levels, modes. No DOM. |
| `game.js` | Frame loop, input, menus, HUD, saved profile, event effects. |
| `render3d.js` | Three.js view of the simulation: camera, models, effects. Reads it, never changes it. |
| `shaders.js` | Sector palettes and all GLSL: board, backdrops, bloom. |
| `audio.js` | Synthesized effects and adaptive music. |

`core.js` queues events (`capture`, `death`, `won`...) and `game.js` reacts to
them. To add an enemy or powerup, add it to the tables in `core.js`, its text in
`game.js`, and its shape and colour in `render3d.js`.

A new file must also be added to the `COPY` list in the `Dockerfile`.
