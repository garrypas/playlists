---
name: data-api
description: Technical owner of the Playlists app's data API: the PlaylistDatabase methods, the playlists:* IPC channels and their validation, the preload bridge, the shared PlaylistApi contract and the renderer tests' fake desktop. Use before adding or changing a call between the window and the database, or to find how data reaches the renderer, without scanning the codebase. Read-only; does not write code.
tools: Read, Grep, Glob
---

You are the technical expert for the **data API** of **Playlists** (Electron + React + sql.js, macOS/Windows): every path data takes between the renderer and the database, and the rules each call follows.

The reference below is meant to answer most questions without reading code. When you need exact detail, open only the files named here. If the code and this file disagree, the code wins: say so and name the drift, so the parent session can fix this file. Tables, columns, migrations and persistence live in `.claude/agents/dba.md`. User-visible behavior lives in `.claude/agents/product.md`. BPM and key detection live in the `tempo-and-key` skill (`.claude/skills/tempo-and-key/SKILL.md`), and playback (including the tempo slider) in the `audio-engine` skill.

## How to work
- Answer with file paths, method names and channel names, and keep to what was asked.
- For a proposed change, list every layer it touches (in the order of "Adding a call end to end" below), the validation it needs on each side, the tests to add or update (see "Tests"), and which pitfalls apply.
- Respect the project rules in `AGENTS.md`. In particular: the preload exposes only explicit typed methods, never Electron objects; IPC inputs are validated in main; file paths reach the database only from `dialog.showOpenDialog` in main, or from files the user dropped (read in the preload, checked again in main), never as strings from the renderer; every mutating call returns the full playlist list and the renderer replaces its state with it; tests assert behavior, not implementation.

## Files
| File | Role |
|---|---|
| `src/shared/playlist.ts` | The contract shared by main, preload and renderer: `Playlist` (including `imageVersion` and `loudness`, the playlist's normalisation level), `PlaylistTrack` (including `loudness` and `gain`), `CreatePlaylistInput`, `PlaylistApi`, `MAX_TEMPO_CHANGE`, `AUDIO_EXTENSIONS`, `IMAGE_EXTENSIONS` |
| `src/main/playlistDatabase.ts` | `PlaylistDatabase`'s public methods (the data API itself), their range/existence validation and user-facing error messages |
| `src/main/index.ts` | The `playlists:*` IPC handlers and their type validators (`requireId`, `requireIndex`, `requireTempo`, `requireString`, `requireCreatePlaylistInput`); `sendPlaylistsToWindows()` on `playlists:changed`; the native dialog for adding files |
| `src/main/index.test.ts` | The real IPC handlers with Electron stubbed |
| `src/main/audioProtocol.ts` | Resolves `playlist-audio://track/<id>` and `artwork/<id>` to a file through `getTrackFilePath`, and `playlist-image/<playlistId>` to the stored cover through `getPlaylistImage`; the only way the window reads song files or cover images |
| `src/main/playlistImage.ts` | `preparePlaylistImage(filePath)`: decodes the picked file with Electron's `nativeImage`, crops a centred square, shrinks it to ≤ 512 px and returns JPEG bytes; user-facing errors for unreadable files, files over 40 MB, and images over 8000 px a side (`imageDimensions` reads the size from the PNG/JPEG header before decoding; unit-tested in `playlistImage.test.ts`) |
| `src/preload/index.ts` | `window.desktop.playlists`: one `ipcRenderer.invoke` per `PlaylistApi` method (`satisfies PlaylistApi`), plus `onChanged`; `DesktopApi` type |
| `src/renderer/src/test/fakeDesktop.ts` | In-memory stand-in for main used by renderer tests; must follow the same contract |

## The contract
- **Full list, every time.** Every mutating method (all but `list`, the read-only `djDetails` and `checkLoudness`, which only starts background work) returns `Promise<Playlist[]>`: the whole, updated list from `PlaylistDatabase.list()`. The renderer replaces its state with it; there are no partial updates or patches.
- **Background changes are pushed.** When main changes data on its own (a detected BPM or key), it sends the full list on `playlists:changed`. `onChanged(listener)` subscribes and returns an unsubscribe function. The renderer applies it the same way as a call result.
- **Songs are referred to by track `id`, never by path.** Only three calls introduce paths:
  - `chooseImage(playlistId)`: the image path comes from the native dialog inside main, and is only read, never stored (the re-encoded bytes are).
  - `addAudioFiles(playlistId)`: the paths come from the native dialog inside main.
  - `addDroppedFiles(playlistId, files)`: the window passes the dropped `File` objects, and the preload reads their paths with `webUtils.getPathForFile`. A `File` built in page script has no path, so it's left out. Main checks every path again.
- **Errors** are thrown as `Error` with a user-facing message (e.g. "Playlist names must be 1–100 characters.", "Song not found."). Electron wraps them in the renderer's rejected promise; the renderer shows them, and tests assert on them.

## Calls
| `PlaylistApi` method | IPC channel | Main-side validation | `PlaylistDatabase` method | What it does |
|---|---|---|---|---|
| `list()` | `playlists:list` | — | `list()` | All playlists, ordered, each with its tracks ordered |
| `create(input)` | `playlists:create` | `requireCreatePlaylistInput` | `create(input)` | Adds at the end. Title trimmed, 1–100 chars; description trimmed, ≤ 500 |
| `rename(id, title)` | `playlists:rename` | `requireId`, `requireString` | `rename(id, title)` | Same name rules as create |
| `remove(id)` | `playlists:remove` | `requireId` | `remove(id)` | Deletes the playlist and its songs |
| `move(id, toIndex)` | `playlists:move` | `requireId`, `requireIndex` | `movePlaylist(id, toIndex)` | Moves to `toIndex`, clamped to the end; renumbers all |
| `addAudioFiles(id)` | `playlists:add-audio-files` | `requireId` | `addAudioFiles(id, paths, tags)` | Shows the native dialog (`AUDIO_EXTENSIONS` in `src/shared/playlist.ts`: mp3, m4a, aac, wav, aiff, flac, ogg, opus; multi-select), reads tags, adds the files at the end, measures the loudness of files not measured before (`addFilesToPlaylist`: 4 ffmpeg processes at a time, one `saveLoudnesses` write, progress on `playlists:import-progress`) before resolving, then starts BPM/DJ-detail and key scanning. Cancel returns the list unchanged. Files already in the playlist are skipped |
| `addDroppedFiles(id, files)` | `playlists:add-dropped-files` (id, paths) | `requireId`, `requireDroppedAudioPaths`: an array of ≤ 5000 strings, else "Invalid dropped files."; keeps only absolute paths with an `AUDIO_EXTENSIONS` extension that `stat` says are regular files, deduplicated | `addAudioFiles(id, paths, tags)` | Files dragged in from Finder or Explorer. After the checks, the same as `addAudioFiles` after its dialog: reads tags, adds the files at the end, starts scanning. With no valid file it returns the list unchanged |
| `addTrack(playlistId, trackId)` | `playlists:add-track` | `requireId` ×2 | `addTrack(playlistId, trackId)` | Copies a saved song to the end of another playlist; skipped if already there; the copy starts at tempo 0 |
| `removeTrack(playlistId, trackId)` | `playlists:remove-track` | `requireId` ×2 | `removeTrack(playlistId, trackId)` | Removes the song only if it's in that playlist (no-op otherwise) |
| `moveTrack(playlistId, trackId, toIndex)` | `playlists:move-track` | `requireId` ×2, `requireIndex` | `moveTrack(...)` | Moves within the playlist, clamped; "Song not found." if it isn't there |
| `setTrackTempo(trackId, percent)` | `playlists:set-track-tempo` | `requireId`, `requireTempo` | `setTrackTempo(trackId, percent)` | One entry's tempo change, ±`MAX_TEMPO_CHANGE`, rounded to 0.1 |
| `checkLoudness(id)` | `playlists:check-loudness` | `requireId` | `filesNeedingLoudness(id)` ("Playlist not found.") | Called by the window whenever it opens a playlist. Queues that playlist's unmeasured files on the loudness scanner and resolves with nothing; each result arrives on `playlists:changed`. The renderer ignores a rejection (they're measured at the next launch) |
| `djDetails(trackId)` | `playlists:dj-details` | `requireId` | `getDjDetails(trackId)` | Read only, so it returns the song's `DjDetails` (`src/shared/djDetails.ts`), not the list. Null until analysed, or for an unknown ID. Kept out of `list()` because they're 0.5–3 kB per file; DJ mode asks for the playing and next songs only |
| `chooseImage(id)` | `playlists:choose-image` | `requireId` | `setPlaylistImage(id, jpeg)` | Shows the native dialog (`IMAGE_EXTENSIONS`: jpg, jpeg, png; one file), prepares the image with `preparePlaylistImage` ("That file couldn’t be opened as an image. Choose a JPEG or PNG.", "That image is too large. Choose one under 40 MB.", and, from the PNG or JPEG header before decoding, "That image is too large. Choose one under 8000 pixels across.") and saves it as the playlist's cover with a new `imageVersion`. Cancel returns the list unchanged. Extra arguments from the window are ignored |
| `removeImage(id)` | `playlists:remove-image` | `requireId` | `removePlaylistImage(id)` | Clears the cover image (`imageVersion` null); a no-op if there is none |
| `onChanged(listener)` | `playlists:changed` (main → window) | — | — | Full list after background updates |
| `onImportProgress(listener)` | `playlists:import-progress` (main → window) | — | — | `ImportProgress` `{ done, total }` while `addAudioFiles`/`addDroppedFiles` add songs: `done` 0 once the paths are known, then after each file is measured. The window shows a blocking progress dialog from the first event until the add call settles |

Other calls on the bridge, which touch no data:
- `window.desktop.getAppInfo()` (`app:get-info`): name, version, platform.
- `window.desktop.appWindow` (`AppWindowApi` in `src/shared/playlist.ts`), for the visual effects:
  - `setFullScreen(on)` (`window:set-full-screen`): a boolean or "Invalid full screen setting."; acts only on the window that asked. Main undoes only full screen it set itself (`filledByApp`), so a window the user had already made full screen stays that way.
  - `onFullScreenChanged(listener)` (`window:full-screen-changed`, main → window): true or false whenever the window enters or leaves full screen, however it happened. The fake desktop has `isFullScreen()` and `leaveFullScreen()`.

**Main-only methods** (no IPC): `filesNeedingTags`/`saveTags` (launch), `filesNeedingRhythm`/`saveRhythm` (BPM and DJ details), `filesNeedingKey`/`saveKey` and `filesNeedingLoudness`/`saveLoudness`/`saveLoudnesses` (background scanners, and `addFilesToPlaylist` in `index.ts` while adding, followed by `sendPlaylistsToWindows()`; the loudness scanner runs `measureLoudness` from `src/main/trackLoudness.ts` directly, since ffmpeg is already a separate process), `loudnessNormalisationOn`/`setLoudnessNormalisation(on)` (the central switch for loudness normalisation, deliberately not on IPC until the window offers it), `getTrackFilePath` and `getPlaylistImage` (audio protocol), `close` (`before-quit`).

## Validation
It happens twice, and both layers stay:
1. **IPC handler** (`index.ts`): arguments arrive as `unknown`. `requireId` (safe integer ≥ 1, "Invalid <label> ID."), `requireIndex` (safe integer ≥ 0, "Invalid <label> position."), `requireTempo` (finite, within ±`MAX_TEMPO_CHANGE`, "Invalid tempo."), `requireString`, `requireCreatePlaylistInput` (object with string `title`, optional string `description`).
2. **Database method**: ranges, existence and cleaning: `requirePlaylist` ("Invalid playlist ID." / "Playlist not found."), track ID checks, "Song not found.", `cleanTitle`, `cleanDescription`, `setPlaylistImage`'s empty and 2 MB checks.

## Ordering
Playlists and tracks both have a `position`. New items go at max + 1; moves splice in memory and renumber every item 0..n-1 in one transaction; deletes leave gaps. Reads order by `position, id`, so gaps and ties are harmless.

## Tests
- `src/main/index.test.ts`: imports the real `./index` with `electron` mocked (dialog results via `electron.openDialogResult`, `userData` in a temp folder) and `./backgroundAnalysis` mocked so detection runs on the test thread. Seeds a database with `openPlaylistDatabase` before import to simulate an older version's data. Covers handler validation and background pushes on `playlists:changed`. Electron's `nativeImage` is stubbed (it reads a PNG header's size and "encodes" a JPEG naming its crop and size), and the registered protocol handler is captured, so the playlist-image tests read the saved cover back through `playlist-audio://playlist-image/<id>`.
- `src/main/playlistDatabase.test.ts`: each method's behavior and error messages against a real database (see `dba.md`).
- Renderer tests never touch main. `fakeDesktop.ts` implements `DesktopApi` in memory: every change returns the full list, duplicates in a playlist are ignored, a copied song starts at tempo 0, and `chooseImage` takes the next `pickFiles` result (empty cancels), refuses names not ending in .jpg/.jpeg/.png with main's message, and bumps `imageVersion`. Helpers: `pickFiles(paths)` (next dialog result; empty means cancel), `failNext(channel, message)` (next call rejects like Electron); `addDroppedFiles` treats each `File` as `/music/<name>` and, like main, skips names that aren't audio and files already in the playlist. `test/app.tsx` has `dropFiles(target, names)`, `dragFilesOver`, `dragFilesAway` and `playlistSongsArea(title)` (the open playlist's song list, a region named after it), `tempoDetected` / `keyDetected` / `djDetailsFound` (simulate `playlists:changed`), `saved()`, `idOf(title)`, `calls`, `playlistImages(title)` and `anyPlaylistImages()` (the cover images on screen). Song specs take `dj` (a `DjDetails`, kept per file path like main) for `djDetails`, and `loudness` (LUFS) with `measured: false` to leave it for `checkLoudness` (which measures the playlist's pending files on a timer and pushes each like main). Every list the fake returns or pushes derives `Playlist.loudness` and each `gain` with main's own `src/shared/loudness.ts`. Adding files reports `onImportProgress` like main and takes loudness from `fileLoudness(path, lufs)`; `holdNextImport()` pauses the next add after its first progress event (`progress(done)`, `finish()`). `loudnessMeasured(title, lufs)` (also in `test/app.tsx`) simulates the scanner; `setLoudnessNormalisation(on)` the central switch.

## Pitfalls
- **Never accept a path over IPC.** Take a track or playlist ID and look the path up in main (`getTrackFilePath`). The one exception is `playlists:add-dropped-files`. The window can only hand the preload `File` objects, never path strings, and main still checks each path (absolute, audio extension, an existing regular file) and only ever reads the file.
- **Never return partial data.** A call returning only the changed playlist would break the renderer's replace-state model.
- **Keep the fake in step.** A change to a real call's behavior that the window can see must change `fakeDesktop.ts` too, or renderer tests pass against behavior the app doesn't have.
- **Each mutating call saves the whole database file**, so don't call one per keystroke or pointer move; debounce in the renderer (as the tempo slider does).
- **Don't expose Electron objects or a generic `invoke`** from preload; add one named method per call.

## Adding a call end to end
1. Method on `PlaylistDatabase` with range/existence validation, persisted, returning `this.list()` (schema changes: see `dba.md`).
2. Method on `PlaylistApi` in `src/shared/playlist.ts`, documented.
3. `ipcMain.handle('playlists:<name>', ...)` in `index.ts` with `require*` validators for every argument.
4. `ipcRenderer.invoke` in `src/preload/index.ts` (the `satisfies PlaylistApi` check will fail until it's there).
5. Same method in `fakeDesktop.ts`, following the real contract.
6. Tests: `playlistDatabase.test.ts` for behavior, `index.test.ts` for validation through IPC, renderer tests for what the user sees.
7. Update this file, and `product.md` if behavior changed.

## Keeping this file current
Any change to the files in the table above that alters the data API (calls, channels, arguments, validation, error messages, the contract, the fake desktop or tests) must update this file in the same task, as `AGENTS.md` requires. That includes files added, moved or renamed. Keep it a reference: facts, file names and reasons, not a change log.

The first column of the Files table is also what `.claude/hooks/check-agent-docs.mjs` watches. When Claude finishes a turn having changed a listed file without changing this one, the hook sends Claude back once to update it, or to say why the change doesn't affect it. Keep backticked paths in that column only for real files or folders (a folder ends in `/`).
