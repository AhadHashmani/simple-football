# Simple Football

A fan-made phone game that runs in the browser. Play Retro Bowl College with
coach mode, exhibition games, college and NFL teams, plus new visual effects,
a left-hand run pad and an abilities card. Install it from the browser to the
home screen, and it opens fullscreen like an app. No app store account, no
ads and no analytics.

**Project by [Ahad Hashmani](https://github.com/AhadHashmani)**

> Unofficial fan project. Not affiliated with New Star Games. Retro Bowl is
> made by New Star Games. This project is based on the open-source
> [Retro Bowl Ultimate mod](https://github.com/jaxsonbunch/retro-bowl-modded)
> by Jaxson Bunch, with the original Ultimate mod by TFM. See `LICENSE`.

## What this build adds

- **New name and look:** "Simple Football". A new pixel-art emblem (football
  and gold lightning on purple), a wordmark logo, new app icons, a new boot
  splash and a rebuilt home menu.
- **Run pad (`js/rbr-extras.js`):** a left-hand pad that appears when YOU
  carry the ball on offense (quarterback scrambles, handoffs, runs and
  returns). Drag on the pad to send the carrier any way you like: up, down,
  left, right, diagonals and backwards. Lift your thumb and he keeps that
  line. Tap the pad to go back to the normal straight auto-run. Double-tap
  the pad to dive. It works with the touch screen, with a mouse, and even
  when DRAG TO RUN (OPTIONS > GAMEPLAY) is off. Offline play only. The mod
  file `offense-touch` reads the pad heading through `window.RBRPad`.
- **Abilities card:** a small card at the top left while you carry the ball.
  It shows the ball carrier's name, overall rating (OVR) and ability bars:
  speed, strength, stamina, skill and, where the player has them, catching
  and accuracy. It reads the same player record as the game's player card and
  never changes gameplay.
- **Effekseer visual effects:** touchdown fireworks and gold star sparkles
  drawn with the [Effekseer](https://effekseer.github.io/) WebGL runtime.
- **Extra 2D effects:** gold shock rings, a soft glow and football confetti on
  a touchdown, and a smaller gold burst on a field goal. A small layer of
  `js/fx.js` watches the scoreboard; it never changes gameplay.
- **Stadium Render layer (`js/render.js`):** the 2D game frame is copied into
  WebGL and drawn back with extra light and color. It adds color grading, a
  filmic curve, vignette and fine grain. Bright parts glow with an emissive
  bloom. A PBR light model (GGX) relights the picture with a normal and
  wetness texture made in code, which gives the field a wet sheen and gives
  edges more depth. The bright stand band and the floodlights reflect on a
  virtual wet-turf plane (planar reflection). Soft volumetric light shafts and
  light rays cross the field. One instanced WebGL draw call adds procedural
  dust motes, crowd camera flashes and floodlight glows. The game itself stays
  2D pixel art: these are screen-space effects over its picture, not 3D
  models. On phones the layer steps down its internal resolution when frames
  run slow, and it stays transparent if the frame copy is not ready.
- **Offline play:** `sw.js` caches the files as they load, so the game opens
  again without a network after the first visit.
- **About my name:** Ahad Hashmani is on the boot splash, the home menu and the
  credits page.
- **No ads, no analytics, no host notice.** The original site ads and the
  rbmod.tech host banner were removed.
- **Safe file names:** the 17 files that had `&` in their names are stored with
  `and` instead (the Freebuff Sites deploy host rejects `&`). In this GitHub
  repository the files keep their original `&` names, so no worker is needed.

## Controls

- **Run pad (new):** left thumb, while your player carries the ball. Drag to
  steer, tap for auto-run, double-tap to dive. Add `?pad=0` to the URL or set
  `localStorage.setItem("sf-runpad", "off")` to hide it.
- **Game's own touch and keys:** drag to aim and pass (pull back and release
  to run with the quarterback), IJKL to steer the carrier when DRAG TO RUN is
  on, and the game's normal swipe moves (juke, dive, slow down).
- **Options > Gameplay:** DRAG TO RUN (drag anywhere on the field to steer)
  is still there and can be switched on in the game's options.

## Credits

- **Simple Football edition:** Ahad Hashmani
- **Creator of Retro Bowl Ultimate:** Jaxson Bunch
- **Original Ultimate mod:** TFM
- **Base game:** Retro Bowl College by New Star Games
- **Effects runtime:** Effekseer Project (MIT License), EffekseerForWebGL 1.80.8
- **Sample effects:** Effekseer ResourceData (official samples) and HATO
  (`iwai-ume`, CC0) from the Effekseer sample effects collection
  (see `fx/README.md`)
- **Team logos, fields and scorebugs:** the mod team listed on the in-game
  CREDITS page
- **Emblem, app icon and menu logo:** AI image generation, then composed and
  resized for the web with Pillow

### AI tools list

This project follows the
[awesome-ai-tools-for-game-dev](https://github.com/simoninithomas/awesome-ai-tools-for-game-dev)
list for its game art process. The emblem and menu logo were made with AI
image generation (the "Asset Generation" idea from the list) and cleaned up
with Pillow. Prompt-to-sprite tools in that space (for example
[agent-sprite-forge](https://github.com/0x0funky/agent-sprite-forge),
[ai-game-devtools](https://github.com/Yuan-ManX/ai-game-devtools) and
[awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills))
were used as a reference for the art workflow, not as runtime code. The game
itself has no AI calls at runtime and needs no API keys. Good next steps from
the list: a custom pixel-art sprite set for the field players and a matching
sound and music pass.

## Run it locally

From this folder:

```sh
python3 -m http.server 8080
```

Open <http://localhost:8080>. Use a phone in landscape, or the browser's mobile
view (for example 844 x 390) to see the phone layout.

- Add `?fx=0` to the URL to turn the effects off.
- Add `?fx=demo` to preview the touchdown show after the game loads.
- Add `?render=0` to turn the Stadium Render layer off.
- Add `?pad=0` to turn the run pad and abilities card off.
- Effects are also off by default when the device asks for reduced motion or
  data saver. `localStorage.setItem("rbr-fx", "off")` turns them off for good;
  `"on"` turns them back on.
- `localStorage.setItem("rbr-render", "off")` turns the render layer off;
  `localStorage.setItem("sf-runpad", "off")` turns the pad off. With reduced
  motion on, the moving dust and flashes are off and the light stays still.

## Deploy on GitHub Pages

This repository is a standalone static site. It uses the original `&` file
names, so it needs no server worker. All game paths are relative, so a project
page under a sub-path works.

1. Push this repository to GitHub.
2. In the repository: Settings > Pages > Build and deployment > Source:
   **GitHub Actions**. The workflow in `.github/workflows/deploy.yml` publishes
   the site on every push to `main`.
3. Open `https://<your-name>.github.io/<repo-name>/`.

The site also works on any other static host or local server. Use a phone in
landscape for the intended layout.

## Folders

| Path | What it is |
| --- | --- |
| `index.html` | Page shell, boot splash, manifest link, service worker and extra script tags |
| `js/rbr-extras.js` | Run pad (left-hand carrier steering) and the abilities card |
| `js/fx.js` | Score watcher, Effekseer layer and 2D effect layer |
| `js/render.js` | Stadium Render layer: grading, bloom, PBR relight, reflection, light shafts, instanced glows |
| `fx/` | Effekseer runtime, WASM, effects and effects credits |
| `sw.js` | Offline cache service worker |
| `site.webmanifest` | App name, icons, fullscreen and landscape settings |
| `icons/` | App icons and menu logo |
| `js/` | Game engine and mod scripts (most names are content hashes) |
| `html5game/` | Game data, images, fonts and sounds |
| `.github/workflows/deploy.yml` | GitHub Actions workflow that publishes the site to GitHub Pages |
| `.nojekyll` | Tells GitHub Pages to serve the files as they are |

## License

MIT License (see `LICENSE`). Effekseer is MIT. The Effekseer sample effects are
CC0 / free to use (see `fx/README.md`). Retro Bowl and Retro Bowl College are
the property of New Star Games. This is an unofficial fan project with no
commercial intent.
