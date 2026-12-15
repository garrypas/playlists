---
name: visual-effects
description: How the music visualiser in the Playlists app works and how to add, tune or fix its effects. Use before any work on the visual effects panel, its WebGL shaders (Kaleidoscope, Bloom, Tunnel, Fireworks and so on), how pictures follow the beat and energy of the music, Random mode, changing effect with a DJ mix, the full-screen view, or when effects look wrong, flicker, feel flat, or draw nothing. Covers the flash-safety limits, recipes that make an effect feel good, and how to see one running.
---

# Visual effects

Kaleidoscope-like pictures that move with the music, in a panel under the top bar or filling the screen. An analyser listens to what's playing, two small modules turn that into levels and movement, and WebGL fragment shaders draw it.

If the code and this file disagree, the code wins: say so, and fix this file in the same task. Behavior is in `.claude/agents/product.md`, the audio graph in `audio-engine`, DJ transitions in `dj`, the full-screen call in `data-api`.

## Rules
1. **Flash safety comes first.** See below. It limits every other choice.
2. **Energy is movement, not brightness.** When an effect feels flat, make it move more on the beat and more in lively passages. Don't make it flash.
3. **Only listen.** Never change what's heard, and never add a second player. The analyser hangs off the decks' gains.
4. **Look at it.** The tests can't draw. A shader isn't done until you've run it and looked at the pictures (see "Seeing it").
5. **Nothing per frame goes through React.** The frame loop reads refs. State is only for what the controls show.

## Files
| File | Role |
|---|---|
| `src/renderer/src/VisualEffects.tsx` | The panel: canvas, controls, frame loop, Random, full-screen keys, hiding controls |
| `src/renderer/src/visuals/` | `musicLevels.ts` (spectrum → levels), `motion.ts` (levels → movement), `blend.ts` (changing effect with a DJ mix, random choice), `effects.ts` (the shaders), `effectsRenderer.ts` (WebGL), and their tests |
| `src/renderer/src/visualEffects.test.tsx` | The panel as the user sees it |
| `scripts/captureEffects.mjs` | Runs the built app and saves pictures of every effect, with frame rates and brightness |

Shared files, covered by other docs: `App.tsx` (`toggleEffects`, `changeEffectsFullScreen`, `mixingInto`, `mixMoment`), `dj/deckEq.ts` (`analyser()`), `styles.css` (`.effects-*`).

## From sound to picture
`toggleEffects()` in `App` opens the panel with `ensureDeckEq()?.analyser()`. `effectsAnalyser` is undefined while closed, and null without Web Audio, when the effects only drift. Each frame then:
1. **Reads** the spectrum and the sound wave (FFT 2048, no smoothing of its own, because that would blur the beats).
2. **`createMusicFollower().update(spectrum, binWidth, volume, seconds)`** gives `MusicLevels`, all 0–1:
   - `bass` (30–150 Hz), `mid` (to 2.5 kHz), `treble` (to 12 kHz): rise in 0.1 s, fall in 0.7 s.
   - `energy`: how lively the passage is. Power averaged over 0.5 s, across an 18 dB range; rises over 0.5 s, falls over 1.4 s.
   - `beat`: jumps to 0.25–1 (higher with more energy) when the lows, or by a bigger jump the mids, leap above their recent level, then fades in about 0.16 s. It follows the sound, not the DJ beat grid, so it works on unanalysed songs.
   - Levels are relative to the loudest lately, which sinks by 0.15 dB a second, so quiet masters still move and quiet passages read as calm.
   - The player's volume is divided out, because the element's `volume` scales what the analyser hears. Muted or 0 reads as silence.
3. **`createMotion().update(levels, seconds, calmer)`** gives `Motion`:
   - `phase`: the clock everything moves by. About 0.12 a second in silence, 2.5–3 at full energy, leaping on beats.
   - `kick` (0–1): a push on each beat. `swing` (−1 to 1): a sway that goes the other way each beat. `ripple` and `rippleStrength`: a shock wave moving outwards from each beat.
4. **Works out each effect's share**, then `createEffectsRenderer(canvas).draw(...)` draws the strongest one or two and mixes them on the canvas.

**The renderer:** WebGL 1, at most 1.6 M pixels (bigger pictures are drawn smaller and stretched). Each effect on show has its own pair of frames, one drawn from the other, so trails work and two effects don't smear into each other. Frames are freed when an effect leaves or the size changes. It returns null without WebGL, when the panel says so, and is made again if the graphics card drops its context. `phase` starts at 20, so every effect opens partway in.

## Flash safety
More than three flashes a second can cause seizures in people with photosensitive epilepsy. These limits lower the risk; the app hasn't been tested to a photosensitivity standard, so don't claim that it has.
- **Beats:** `MIN_BEAT_GAP` (0.35 s). Faster music pulses on every other beat. Never lower it.
- **Cuts in a DJ mix:** `MIN_CUT_GAP` (0.35 s). Above about 171 BPM they fall on every other beat.
- **Both together:** while a mix cuts, `beatFlash` sends the shaders `beat` 0, because cuts and heard beats can fall at different moments and add up. `kick` is still sent.
- **So in shaders, `kick` is for movement only.** Light things, or change how much of the picture is lit, with `beat`.
- **Bands** light parts of the picture, so they're smoothed. Without that, fast hi-hats flicker.
- **`wave()` changes completely every frame.** Use it for thin lines, at small amplitude (Electric 0.07, Night drive's hills 0.12), never for brightness or large edges.
- **Patterns flicker too.** Bold rows or tiles passing a point more than about three times a second count. With `phase` at up to 3 a second, keep a repeating pattern's `phase` multiplier at or below 0.8 (Tunnel 0.8, Night drive's road 0.75).
- **Reduce motion** (the system setting) drops beats, kicks, swings, ripples and cuts, and only drifts.
- **Measured** on a 120 BPM test song, every effect pulses twice a second. Lava lamp's is the strongest (brightness about 50 to 90 of 255), because its blobs swell with `beat`; calm that one first if flashing is a worry.

## Writing a shader
Add `{ id, name, shader }` to `EFFECTS` in `effects.ts`. The arrows, Random and DJ mixes pick it up by themselves. Keep `id` for good: it's saved as the last effect shown. The shader defines `vec3 effect(vec2 p)`: the colour at `p`, where the shorter side runs from −1 to 1, so the panel (wide) and full screen show different amounts at the sides.

| Input | Use |
|---|---|
| `phase`, `kick`, `swing` | Movement. Multiply `phase` by different small numbers for each part, so it never visibly repeats |
| `bass`, `mid`, `treble`, `energy`, `beat` | Size and light |
| `camera(p)` | `p` with the beat's zoom, sway and shock wave applied. The quickest way to make an effect feel alive |
| `before(p)`, `keep(share)` | The last frame, for trails, and how much of it to keep whatever the frame rate |
| `wave(x)` | The sound wave, for x from 0 to 1 |
| `mirrors(p, count)`, `turn(angle)`, `hash(p)`, `hue(t, shift)`, `glow()` | Kaleidoscope folding, rotation, noise, colour cycling, and a safe overall brightness |

**What works:**
- **Trails:** `trail = max(before(q) * keep(0.97) - 0.003, 0.0)`, then `max(trail, drawn)`. Sampling a slightly shrunk `p` makes them stream outwards; speed that up with `energy` and `kick`, and turn it with `swing`. The small subtraction matters: without it, 8-bit rounding leaves ghosts that never fade.
- **Glowing lines:** `width / (distance + softness)`.
- **Quiet passages:** scale light by something like `0.5 + 0.5 * energy`, so they dim as well as slow down.
- **Colour:** `hue(t, shift)` drifting with `phase * 0.02` or so. If a scene needs its own colours (Night drive's sunset), sway the hue a little with `sin` instead, or it drifts to green.

**What goes wrong:**
- `before(camera(p))`: the camera's push compounds every frame. Use plain `p` for trails and `camera(p)` for what's drawn.
- Things that leave trails as they travel (Fireworks' sparks) drawn through `camera(p)`: the sway curls the trails.
- Too much light adding up to white (the first Tunnel). Keep the sum under about 1.
- Too much fine detail (the first Fractal, at 8 folds): muddy, and it shimmers. Fewer steps and stronger colour read better.
- Positions from `sin(n * something)` can bunch up (the first Lava lamp). Space things evenly, then wobble them.
- WebGL 1 needs loops with constant bounds and float literals (`1.0`, not `1`).

## Random and DJ mixes
- `App` passes `song` (the file path), `mixingInto` (the incoming file while a mix can be heard, else null) and `mixMoment()`. That's read every frame: progress from `plan.sweepFrom` to `plan.endAt`, and the beat count from `plan.bars`, null for a cut or quick fade, which just fade.
- In Random, each new song picks `anotherEffect`. During a mix the new effect waits in `incoming`, is named once the decks swap, and settles when the mix ends. If the mix is called off, the old one stays. Choosing by hand during a mix counts for the incoming song too (`settledFor`).
- `mixShare(moment, calmer)`: a fade, with cuts on the beat that give the incoming effect 1, then 2, then 3 beats in 4. The first eighth only fades. The pattern is decided when each beat begins, so it can't cut off the beat.
- Saved in `localStorage`: `visualEffect` (an effect's `id`) and `visualEffectRandom` (`'on'`/`'off'`).

## Full screen
The panel becomes `position: fixed`, the rest of the app `inert`, and `window.desktop.appWindow.setFullScreen` fills the screen. The web's own `requestFullscreen` needs a permission the app denies; don't loosen that. Leaving another way (the window's button, a shortcut) arrives through `onFullScreenChanged` and brings the panel back.

## Seeing it
```
npm run build && npx electron scripts/captureEffects.mjs [folder for the pictures]
```
- It uses a throwaway profile and a generated 120 BPM song, so the user's playlists aren't touched. It takes about 70 seconds and opens a window.
- For each effect it saves two pictures and prints the frame rate and two seconds of brightness. Read the pictures. Count the brightness peaks: there should be one per beat, so about four.
- It exits with 1 and prints `SHADER …` if a shader doesn't compile. In the app itself, that effect just stays black.
- Electron can't start inside Claude Code's sandbox on macOS, so run it outside the sandbox.
- It doesn't show a DJ mix, full screen or real music. Check those in `npm run dev`.

All eleven effects ran at about 120 fps in the panel on an M3 Max (Electron 45). Windows and slower graphics haven't been checked.

## Tests
- `visuals/musicLevels.test.ts`: one pulse a beat, the flash limit, no flicker with fast drums, quiet passages, volume, silence.
- `visuals/motion.test.ts`: lively against calm, kicks and swings, reduced motion.
- `visuals/blend.test.ts`: cuts on the beat and their limit, beat flashes held back, fading, random choice.
- `visualEffects.test.tsx`: opening, cycling, remembering, full screen, playback untouched, Random with and without a DJ mix.
- jsdom can't draw: `test/setup.ts` gives the canvas a WebGL that accepts everything and an analyser that hears silence. Mock `getContext` to return null for a computer without WebGL.

## Recipes
- **Add an effect:** write the shader, run the capture script, fix what it shows, run it again, then add the name to `product.md`.
- **More or less energy everywhere:** the `phase` speed and the `kick`, `swing` and `ripple` settings in `motion.ts`, and the amounts in `camera()`. Recheck Tunnel and Night drive's road against the pattern limit, slowing their multipliers if the clock speeds up.
- **One effect feels flat:** put it through `camera(p)`, give its trails a push from `kick`, or let `bass` change a size.
- **An effect flickers:** look for `kick` or `wave` in light, a fast `phase` multiplier, or thin bright bands that the kick moves back and forth.
- **An effect is black:** run the capture script for the compile error.

## Keeping this file current
Update this file in the same task when a change alters the levels, movement, limits, shader inputs, Random or DJ behavior, the renderer, the capture script or the tests, or teaches you something about what looks good. New effects only need a mention here if they teach something; the list of them is in `product.md`.
