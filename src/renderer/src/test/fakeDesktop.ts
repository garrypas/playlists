import type { DesktopApi } from '../../../preload'
import type { DjDetails } from '../../../shared/djDetails'
import { normalisationGain, playlistLoudness } from '../../../shared/loudness'
import { isAudioFileName, type ImportProgress, type Playlist, type PlaylistTrack } from '../../../shared/playlist'

export type SongSpec =
  | string
  | {
      title: string
      artist?: string
      album?: string
      albumArtist?: string
      trackNumber?: number | null
      discNumber?: number | null
      durationSeconds?: number | null
      bpm?: number | null
      key?: string | null
      /** How much faster or slower (percent) it plays in this playlist. */
      tempo?: number
      /** What background analysis found for mixing it; unknown (null) if left out. */
      dj?: DjDetails
      /** How loud the file is (integrated loudness, LUFS); unknown (null) if left out. */
      loudness?: number | null
      /**
       * Whether the loudness has been measured yet (default true). If not, it's found when its playlist is opened
       * (`checkLoudness`) or with `loudnessMeasured`.
       */
      measured?: boolean
    }

export interface FakeDesktop {
  api: DesktopApi
  /** The playlists as saved on "disk". */
  saved: () => Playlist[]
  idOf: (songTitle: string) => number
  titleOf: (songId: number) => string | undefined
  /** Files the system file dialog (for songs or a playlist image) will return next; empty means the user cancels. */
  pickFiles: (paths: string[]) => void
  /** How loud a file on "disk" is (LUFS), measured when it's added by picking or dropping it. */
  fileLoudness: (path: string, loudness: number) => void
  /**
   * Makes the next add (picked or dropped files) wait part-way, after main has said how many files it's measuring,
   * until `finish` is called; `progress(done)` reports files measured meanwhile, as main does.
   */
  holdNextImport: () => { progress: (done: number) => void; finish: () => void }
  /** The main process finished detecting a song's tempo and tells the window (`bpm` undefined: no steady beat). */
  tempoDetected: (songTitle: string, bpm: number | undefined) => void
  /** The main process finished finding a song's key and tells the window (`key` undefined: no key fits it). */
  keyDetected: (songTitle: string, key: string | undefined) => void
  /** The main process finished finding a song's DJ details (beat grid, phrases, drops) and tells the window. */
  djDetailsFound: (songTitle: string, details: DjDetails) => void
  /** The main process finished measuring a song's loudness (LUFS; undefined: silent) and tells the window. */
  loudnessMeasured: (songTitle: string, loudness: number | undefined) => void
  /** Switches loudness normalisation off or on for every playlist, as main's central setting does. */
  setLoudnessNormalisation: (on: boolean) => void
  /** Makes the next call to the main process fail, the way Electron reports it. */
  failNext: (channel: string, message: string) => void
  calls: string[]
  /** Whether the window fills the screen. */
  isFullScreen: () => boolean
  /** The user leaves full screen with the window's own button or a system shortcut. */
  leaveFullScreen: () => void
}

// An in-memory stand-in for the main process, following the same contract: every change returns the full list.
export function createFakeDesktop(playlists: { title: string; songs?: SongSpec[] }[]): FakeDesktop {
  let nextPlaylistId = 1
  let nextTrackId = 1
  const allTitles = new Map<number, string>()
  let picked: string[] = []
  let imageVersion = 0
  let failure: { channel: string; message: string } | null = null
  const calls: string[] = []
  const changeListeners = new Set<(playlists: Playlist[]) => void>()
  const progressListeners = new Set<(progress: ImportProgress) => void>()
  const loudnessOnDisk = new Map<string, number>()
  let importHold: { promise: Promise<void>; release: () => void } | null = null
  // DJ details belong to the file, like the main process keeps them.
  const djDetails = new Map<string, DjDetails>()
  // Loudness not yet measured, by file: found when a playlist holding the file is opened.
  const unmeasuredLoudness = new Map<string, number | null>()
  let normalising = true

  function track(spec: SongSpec, position: number, filePath?: string): PlaylistTrack {
    const {
      title,
      artist = 'Unknown artist',
      album = '',
      albumArtist = '',
      trackNumber = null,
      discNumber = null,
      durationSeconds = null,
      bpm = null,
      key = null,
      tempo = 0,
      dj,
      loudness = null,
      measured = true,
    } = typeof spec === 'string' ? { title: spec } : spec
    const id = nextTrackId++
    if (dj) djDetails.set(filePath ?? `/music/${title}.mp3`, dj)
    if (!measured) unmeasuredLoudness.set(filePath ?? `/music/${title}.mp3`, loudness)
    allTitles.set(id, title)
    return {
      id,
      filePath: filePath ?? `/music/${title}.mp3`,
      title,
      artist,
      album,
      albumArtist,
      trackNumber,
      discNumber,
      durationSeconds,
      bpm,
      key,
      tempo,
      loudness: measured ? loudness : null,
      gain: 1,
      position,
    }
  }

  let store: Playlist[] = playlists.map(({ title, songs = [] }) => ({
    id: nextPlaylistId++,
    title,
    description: '',
    gradient: 'sage',
    icon: '♫',
    imageVersion: null,
    loudness: null,
    tracks: songs.map((song, position) => track(song, position)),
  }))

  // The playlists as main sends them: each with its loudness level, and each song's gain to reach it.
  function snapshot(): Playlist[] {
    return structuredClone(store).map((playlist) => {
      const loudness = normalising ? playlistLoudness(playlist.tracks) : null
      const tracks = playlist.tracks.map((item) => ({ ...item, gain: normalisationGain(item.loudness, loudness) }))
      return { ...playlist, loudness, tracks }
    })
  }

  function notifyChanged(): void {
    for (const listener of changeListeners) listener(snapshot())
  }

  async function call(channel: string, change: () => void = () => {}): Promise<Playlist[]> {
    calls.push(channel)
    if (failure?.channel === channel) {
      const { message } = failure
      failure = null
      throw new Error(`Error invoking remote method '${channel}': Error: ${message}`)
    }
    change()
    return snapshot()
  }

  function reportProgress(progress: ImportProgress): void {
    for (const listener of progressListeners) listener(progress)
  }

  // Like main: says how many files it's adding, measures each new file's loudness, and only then returns the list.
  async function importFiles(channel: string, paths: string[], add: () => void): Promise<Playlist[]> {
    if (paths.length > 0) {
      reportProgress({ done: 0, total: paths.length })
      const hold = importHold
      importHold = null
      if (hold) await hold.promise
      reportProgress({ done: paths.length, total: paths.length })
    }
    return call(channel, () => {
      add()
      for (const item of store.flatMap((playlist) => playlist.tracks)) {
        const measured = loudnessOnDisk.get(item.filePath)
        if (item.loudness === null && measured !== undefined) item.loudness = measured
      }
    })
  }

  function find(id: number): Playlist {
    const playlist = store.find((item) => item.id === id)
    if (!playlist) throw new Error('Playlist not found.')
    return playlist
  }

  let fullScreen = false
  const fullScreenListeners = new Set<(fullScreen: boolean) => void>()
  function changeFullScreen(on: boolean): void {
    if (fullScreen === on) return
    fullScreen = on
    for (const listener of fullScreenListeners) listener(on)
  }

  const api: DesktopApi = {
    appWindow: {
      setFullScreen: async (on) => changeFullScreen(on),
      onFullScreenChanged: (listener) => {
        fullScreenListeners.add(listener)
        return () => fullScreenListeners.delete(listener)
      },
    },
    getAppInfo: async () => ({ name: 'Playlists', version: '1.0.0', platform: 'darwin' }),
    playlists: {
      list: () => call('playlists:list'),
      create: (input) =>
        call('playlists:create', () => {
          store.push({
            id: nextPlaylistId++,
            title: input.title,
            description: input.description ?? '',
            gradient: 'sage',
            icon: '♫',
            imageVersion: null,
            loudness: null,
            tracks: [],
          })
        }),
      rename: (id, title) =>
        call('playlists:rename', () => {
          find(id).title = title
        }),
      remove: (id) =>
        call('playlists:remove', () => {
          store = store.filter((playlist) => playlist.id !== id)
        }),
      addAudioFiles: (id) => {
        const paths = picked
        picked = []
        return importFiles('playlists:add-audio-files', paths, () => {
          const playlist = find(id)
          for (const path of paths) {
            const title = path
              .split('/')
              .pop()!
              .replace(/\.[^.]+$/, '')
            playlist.tracks.push(track(title, playlist.tracks.length, path))
          }
        })
      },
      // Dropped files are found in /music by name (jsdom's files have no path). Like main, files that aren't audio or
      // are already in the playlist are skipped.
      addDroppedFiles: (id, files) => {
        const audioFiles = files.filter((file) => isAudioFileName(file.name))
        return importFiles(
          'playlists:add-dropped-files',
          audioFiles.map((file) => `/music/${file.name}`),
          () => {
            const playlist = find(id)
            for (const file of audioFiles) {
              const path = `/music/${file.name}`
              if (playlist.tracks.some((item) => item.filePath === path)) continue
              playlist.tracks.push(track(file.name.replace(/\.[^.]+$/, ''), playlist.tracks.length, path))
            }
          },
        )
      },
      addTrack: (playlistId, trackId) =>
        call('playlists:add-track', () => {
          const playlist = find(playlistId)
          const song = store.flatMap((item) => item.tracks).find((item) => item.id === trackId)
          if (!song) throw new Error('Song not found.')
          if (playlist.tracks.some((item) => item.filePath === song.filePath)) return
          // A copy starts at normal speed, like the main process.
          playlist.tracks.push(track({ ...song, tempo: 0 }, playlist.tracks.length, song.filePath))
        }),
      removeTrack: (playlistId, trackId) =>
        call('playlists:remove-track', () => {
          const playlist = find(playlistId)
          playlist.tracks = playlist.tracks.filter((item) => item.id !== trackId)
        }),
      setTrackTempo: (trackId, percent) =>
        call('playlists:set-track-tempo', () => {
          if (!Number.isFinite(percent) || Math.abs(percent) > 10) throw new Error('Invalid tempo.')
          const song = store.flatMap((item) => item.tracks).find((item) => item.id === trackId)
          if (!song) throw new Error('Song not found.')
          song.tempo = Math.round(percent * 10) / 10 || 0
        }),
      djDetails: async (trackId) => {
        calls.push('playlists:dj-details')
        const song = store.flatMap((item) => item.tracks).find((item) => item.id === trackId)
        return song ? structuredClone(djDetails.get(song.filePath) ?? null) : null
      },
      // Like main, measures the playlist's unmeasured songs in the background and sends each result.
      checkLoudness: async (id) => {
        calls.push('playlists:check-loudness')
        const filePaths = find(id).tracks.map((item) => item.filePath)
        setTimeout(() => {
          for (const filePath of filePaths) {
            if (!unmeasuredLoudness.has(filePath)) continue
            const loudness = unmeasuredLoudness.get(filePath)!
            unmeasuredLoudness.delete(filePath)
            for (const item of store.flatMap((playlist) => playlist.tracks)) {
              if (item.filePath === filePath) item.loudness = loudness
            }
            notifyChanged()
          }
        })
      },
      move: (id, toIndex) =>
        call('playlists:move', () => {
          const [moved] = store.splice(store.indexOf(find(id)), 1)
          store.splice(Math.min(toIndex, store.length), 0, moved)
        }),
      moveTrack: (playlistId, trackId, toIndex) =>
        call('playlists:move-track', () => {
          const playlist = find(playlistId)
          const from = playlist.tracks.findIndex((item) => item.id === trackId)
          if (from < 0) throw new Error('Song not found.')
          const [moved] = playlist.tracks.splice(from, 1)
          playlist.tracks.splice(Math.min(toIndex, playlist.tracks.length), 0, moved)
          playlist.tracks.forEach((item, position) => {
            item.position = position
          })
        }),
      // Like main, the picked file becomes the cover only if it is an image; anything else is refused.
      chooseImage: (id) =>
        call('playlists:choose-image', () => {
          const playlist = find(id)
          const [path] = picked
          picked = []
          if (!path) return
          if (!/\.(jpe?g|png)$/i.test(path)) throw new Error('That file couldn’t be opened as an image. Choose a JPEG or PNG.')
          playlist.imageVersion = ++imageVersion
        }),
      removeImage: (id) =>
        call('playlists:remove-image', () => {
          find(id).imageVersion = null
        }),
      onChanged: (listener) => {
        changeListeners.add(listener)
        return () => changeListeners.delete(listener)
      },
      onImportProgress: (listener) => {
        progressListeners.add(listener)
        return () => progressListeners.delete(listener)
      },
    },
  }

  // Saves what was found about a song on every copy of its file, and tells the window, like the main process does.
  function detected(songTitle: string, details: Partial<PlaylistTrack>): void {
    const tracks = store.flatMap((playlist) => playlist.tracks)
    const filePath = tracks.find((item) => item.title === songTitle)!.filePath
    for (const item of tracks) if (item.filePath === filePath) Object.assign(item, details)
    notifyChanged()
  }

  return {
    api,
    saved: snapshot,
    idOf: (songTitle) => [...allTitles].find(([, title]) => title === songTitle)![0],
    titleOf: (songId) => allTitles.get(songId),
    tempoDetected: (songTitle, bpm) => detected(songTitle, { bpm: bpm ?? null }),
    keyDetected: (songTitle, key) => detected(songTitle, { key: key ?? null }),
    djDetailsFound: (songTitle, details) => {
      const song = store.flatMap((playlist) => playlist.tracks).find((item) => item.title === songTitle)!
      djDetails.set(song.filePath, details)
      detected(songTitle, {})
    },
    loudnessMeasured: (songTitle, loudness) => {
      const filePath = store.flatMap((playlist) => playlist.tracks).find((item) => item.title === songTitle)!.filePath
      unmeasuredLoudness.delete(filePath)
      detected(songTitle, { loudness: loudness ?? null })
    },
    setLoudnessNormalisation: (on) => {
      normalising = on
    },
    fileLoudness: (path, loudness) => {
      loudnessOnDisk.set(path, loudness)
    },
    holdNextImport: () => {
      let release = (): void => {}
      const promise = new Promise<void>((resolve) => {
        release = resolve
      })
      importHold = { promise, release }
      let total = 0
      const listener = (progress: ImportProgress): void => {
        total = progress.total
      }
      progressListeners.add(listener)
      return {
        progress: (done) => reportProgress({ done, total }),
        finish: () => {
          progressListeners.delete(listener)
          release()
        },
      }
    },
    pickFiles: (paths) => {
      picked = paths
    },
    failNext: (channel, message) => {
      failure = { channel, message }
    },
    calls,
    isFullScreen: () => fullScreen,
    leaveFullScreen: () => changeFullScreen(false),
  }
}
