import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DjDetails } from '../shared/djDetails'
import type { Playlist } from '../shared/playlist'
import { openPlaylistDatabase } from './playlistDatabase'
import { mp3 } from './test/mp3'
import { beat, chords, tone } from './test/wav'

type Handler = (...args: unknown[]) => unknown

// A stand-in for Electron that records what the app registers, so tests can drive it like the real runtime would.
const electron = vi.hoisted(() => ({
  userData: '',
  ipcHandlers: new Map<string, Handler>(),
  appListeners: new Map<string, Handler>(),
  windows: [] as { options: { webPreferences: Record<string, unknown> } }[],
  /** Everything the main process has sent to the window unprompted, as [channel, ...args]. */
  sentToWindow: [] as unknown[][],
  permissionRequestHandler: undefined as Handler | undefined,
  permissionCheckHandler: undefined as Handler | undefined,
  openDialogResult: { canceled: true, filePaths: [] as string[] },
  /** The custom protocol handler main registers, so tests can fetch from it like the window does. */
  protocolHandler: undefined as ((request: Request) => Response | Promise<Response>) | undefined,
}))

// Electron's nativeImage needs the Electron runtime, so this stand-in "decodes" PNG files by their header (and nothing
// else, like a file that isn't an image) and "encodes" a JPEG that records the size it was cropped and shrunk to.
interface FakeImage {
  isEmpty: () => boolean
  getSize: () => { width: number; height: number }
  crop: (rect: { x: number; y: number; width: number; height: number }) => FakeImage
  resize: (size: { width: number; height: number }) => FakeImage
  toJPEG: (quality: number) => Buffer
}
function fakeImage(width: number, height: number, crop = ''): FakeImage {
  return {
    isEmpty: () => width === 0,
    getSize: () => ({ width, height }),
    crop: (rect) => fakeImage(rect.width, rect.height, `${rect.x},${rect.y}`),
    resize: (size) => fakeImage(size.width, size.height, crop),
    toJPEG: () => Buffer.from(`jpeg ${width}x${height} from ${crop}`),
  }
}

vi.mock('electron', () => {
  class BrowserWindow {
    static getAllWindows = () => electron.windows
    constructor(public options: { webPreferences: Record<string, unknown> }) {
      electron.windows.push(this)
    }
    static fromWebContents = (contents: unknown) => electron.windows.find((item) => (item as BrowserWindow).webContents === contents)
    listeners = new Map<string, Handler>()
    fullScreen = false
    on = (event: string, listener: Handler) => this.listeners.set(event, listener)
    isDestroyed = () => false
    isFullScreen = () => this.fullScreen
    setFullScreen = (on: boolean) => {
      this.fullScreen = on
      this.listeners.get(on ? 'enter-full-screen' : 'leave-full-screen')?.()
    }
    loadURL = vi.fn(async () => {})
    loadFile = vi.fn(async () => {})
    webContents = { send: (...args: unknown[]) => electron.sentToWindow.push(args) }
  }
  return {
    app: {
      getName: () => 'Playlists',
      getVersion: () => '1.0.0',
      getPath: () => electron.userData,
      whenReady: () => Promise.resolve(),
      on: (event: string, listener: Handler) => electron.appListeners.set(event, listener),
      quit: vi.fn(),
    },
    BrowserWindow,
    dialog: {
      showOpenDialog: vi.fn(async () => electron.openDialogResult),
      showErrorBox: vi.fn(),
    },
    ipcMain: { handle: (channel: string, handler: Handler) => electron.ipcHandlers.set(channel, handler) },
    protocol: {
      registerSchemesAsPrivileged: vi.fn(),
      handle: (_scheme: string, handler: (request: Request) => Response | Promise<Response>) => {
        electron.protocolHandler = handler
      },
    },
    nativeImage: {
      createFromPath: (path: string) => {
        const bytes = readFileSync(path)
        const isPng = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
        return isPng ? fakeImage(bytes.readUInt32BE(16), bytes.readUInt32BE(20)) : fakeImage(0, 0)
      },
    },
    session: {
      defaultSession: {
        setPermissionRequestHandler: (handler: Handler) => {
          electron.permissionRequestHandler = handler
        },
        setPermissionCheckHandler: (handler: Handler) => {
          electron.permissionCheckHandler = handler
        },
      },
    },
  }
})

// The worker thread loads the built analysisWorker.js, which only exists after `npm run build`, so tests detect tempos,
// DJ details and keys on the test's own thread instead. Detection itself is real.
vi.mock('./backgroundAnalysis', async (importOriginal) => {
  const original = await importOriginal<typeof import('./backgroundAnalysis')>()
  const { detectRhythm } = await import('./trackRhythm')
  const { detectKey } = await import('./trackKey')
  return {
    ...original,
    analyseInWorker: (_workerPath: string, kind: string, filePath: string) =>
      kind === 'key' ? detectKey(filePath) : detectRhythm(filePath),
  }
})

function invoke<T = Playlist[]>(channel: string, ...args: unknown[]): Promise<T> {
  const handler = electron.ipcHandlers.get(channel)
  if (!handler) throw new Error(`No handler for ${channel}`)
  return Promise.resolve().then(() => handler({}, ...args) as T)
}

// Real audio files with tags, for the dialog to "pick".
let music: string
const tagged = (): string => join(music, 'tagged.mp3')
const untagged = (): string => join(music, '04 untagged.mp3')
const savedEarlier = (): string => join(music, 'saved-earlier.mp3')
const beat124 = (): string => join(music, 'beat-124.wav')
const beat100 = (): string => join(music, 'beat-100.wav')
const inAMinor = (): string => join(music, 'a-minor.wav')
const keyTagged = (): string => join(music, 'key-tagged.mp3')
const loudTone = (): string => join(music, 'loud.wav')
const softTone = (): string => join(music, 'soft.wav')
const whisperTone = (): string => join(music, 'whisper.wav')

const songIn = (playlists: Playlist[], filePath: string) =>
  playlists.flatMap((playlist) => playlist.tracks).find((track) => track.filePath === filePath)

beforeAll(async () => {
  electron.userData = mkdtempSync(join(tmpdir(), 'playlists-main-'))
  music = mkdtempSync(join(tmpdir(), 'playlists-music-'))
  writeFileSync(
    tagged(),
    mp3({ title: 'Nightcall', artist: 'Kavinsky', album: 'OutRun', albumArtist: 'Kavinsky', track: '3/12', disc: '1/2' }),
  )
  writeFileSync(untagged(), mp3())
  writeFileSync(savedEarlier(), mp3({ title: 'Wait', artist: 'M83', album: 'Hurry Up, We’re Dreaming' }))
  writeFileSync(beat124(), beat(124))
  writeFileSync(beat100(), beat(100))
  // Am, Dm, E, Am, as MIDI notes.
  writeFileSync(inAMinor(), chords([[45, 57, 60, 64], [50, 57, 62, 65], [52, 56, 59, 64], [45, 57, 60, 64]]))
  writeFileSync(keyTagged(), mp3({ title: 'Teardrop', key: 'D#m' }))
  // About -9, -15 and -29 LUFS.
  writeFileSync(loudTone(), tone(1000, 0.5))
  writeFileSync(softTone(), tone(1000, 0.25))
  writeFileSync(whisperTone(), tone(1000, 0.05))
  // Songs saved by a version that didn't read tags, tempos or keys: real files, and one that has since been deleted.
  const earlier = await openPlaylistDatabase(electron.userData)
  earlier.addAudioFiles(earlier.list()[3].id, [savedEarlier(), join(music, 'deleted.mp3'), beat100(), keyTagged()])
  earlier.close()
  await import('./index')
  await vi.waitFor(() => expect(electron.windows).toHaveLength(1))
})

afterAll(() => {
  electron.appListeners.get('before-quit')?.()
  rmSync(electron.userData, { recursive: true, force: true })
  rmSync(music, { recursive: true, force: true })
})

beforeEach(() => {
  electron.openDialogResult = { canceled: true, filePaths: [] }
})

describe('window security', () => {
  it('opens the app window isolated from Node and sandboxed', () => {
    expect(electron.windows[0].options.webPreferences).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    })
  })

  function fakeWebContents(url: string) {
    const listeners = new Map<string, Handler>()
    let windowOpenHandler: Handler = () => ({ action: 'allow' })
    const contents = {
      getURL: () => url,
      on: (event: string, listener: Handler) => listeners.set(event, listener),
      setWindowOpenHandler: (handler: Handler) => {
        windowOpenHandler = handler
      },
    }
    electron.appListeners.get('web-contents-created')?.({}, contents)
    return { listeners, openWindow: (target: string) => windowOpenHandler({ url: target }) }
  }

  it('blocks pop-up windows', () => {
    expect(fakeWebContents('app://index.html').openWindow('https://example.com')).toEqual({ action: 'deny' })
  })

  it('blocks navigating away from the app, but allows reloading it', () => {
    const { listeners } = fakeWebContents('app://index.html')
    const away = { preventDefault: vi.fn() }
    const reload = { preventDefault: vi.fn() }
    listeners.get('will-navigate')?.(away, 'https://example.com')
    listeners.get('will-navigate')?.(reload, 'app://index.html')
    expect(away.preventDefault).toHaveBeenCalled()
    expect(reload.preventDefault).not.toHaveBeenCalled()
  })

  it('blocks embedded webviews', () => {
    const event = { preventDefault: vi.fn() }
    fakeWebContents('app://index.html').listeners.get('will-attach-webview')?.(event)
    expect(event.preventDefault).toHaveBeenCalled()
  })

  it('refuses every permission request, such as camera or microphone', () => {
    const callback = vi.fn()
    electron.permissionRequestHandler?.({}, 'media', callback)
    expect(callback).toHaveBeenCalledWith(false)
    expect(electron.permissionCheckHandler?.({}, 'geolocation')).toBe(false)
  })
})

describe('full screen', () => {
  interface FakeWindow {
    webContents: unknown
    isFullScreen: () => boolean
    setFullScreen: (on: boolean) => void
  }
  const appWindow = () => electron.windows[0] as unknown as FakeWindow
  const ask = (value: unknown) =>
    electron.ipcHandlers.get('window:set-full-screen')!({ sender: appWindow().webContents }, value)

  it('fills the screen when asked, puts the window back, and tells the window both times', () => {
    electron.sentToWindow.length = 0
    ask(true)
    expect(appWindow().isFullScreen()).toBe(true)
    ask(false)
    expect(appWindow().isFullScreen()).toBe(false)
    expect(electron.sentToWindow).toEqual([
      ['window:full-screen-changed', true],
      ['window:full-screen-changed', false],
    ])
  })

  it('leaves a window the user had already made full screen as it was', () => {
    appWindow().setFullScreen(true)
    ask(true)
    ask(false)
    expect(appWindow().isFullScreen()).toBe(true)
    appWindow().setFullScreen(false)
  })

  it('refuses anything but on or off', () => {
    expect(() => ask('yes')).toThrow('Invalid full screen setting.')
    expect(() => ask(undefined)).toThrow('Invalid full screen setting.')
    expect(appWindow().isFullScreen()).toBe(false)
  })
})

describe('playlist requests from the window', () => {
  it('lists the saved playlists', async () => {
    expect((await invoke('playlists:list')).map((playlist) => playlist.title)).toContain('Late night drive')
  })

  it('creates, renames and deletes playlists, returning the updated list each time', async () => {
    const created = (await invoke('playlists:create', { title: 'Road trip' })).at(-1)!
    expect(created.title).toBe('Road trip')
    expect((await invoke('playlists:rename', created.id, 'Long way round')).at(-1)?.title).toBe('Long way round')
    expect((await invoke('playlists:remove', created.id)).map((playlist) => playlist.id)).not.toContain(created.id)
  })

  it.each([
    [null, 'Invalid playlist details.'],
    ['Road trip', 'Invalid playlist details.'],
    [{ title: 42 }, 'Invalid playlist name.'],
    [{ title: 'Road trip', description: 42 }, 'Invalid playlist description.'],
  ])('rejects malformed playlist details %j', async (input, message) => {
    await expect(invoke('playlists:create', input)).rejects.toThrow(message)
  })

  it.each(['1', 1.5, 0, -1, null, Number.MAX_SAFE_INTEGER + 1])('rejects the playlist ID %j', async (id) => {
    await expect(invoke('playlists:rename', id, 'Name')).rejects.toThrow('Invalid playlist ID.')
    await expect(invoke('playlists:remove', id)).rejects.toThrow('Invalid playlist ID.')
    await expect(invoke('playlists:add-audio-files', id)).rejects.toThrow('Invalid playlist ID.')
  })

  it('rejects a malformed song ID when removing a song', async () => {
    const playlist = (await invoke('playlists:list'))[0]
    await expect(invoke('playlists:remove-track', playlist.id, '7')).rejects.toThrow('Invalid track ID.')
  })

  it('adds a saved song to another playlist', async () => {
    const [first, second] = await invoke('playlists:list')
    electron.openDialogResult = { canceled: false, filePaths: ['/music/Shared.mp3'] }
    const song = (await invoke('playlists:add-audio-files', first.id))[0].tracks.find(
      (track) => track.title === 'Shared',
    )!
    const updated = await invoke('playlists:add-track', second.id, song.id)
    expect(updated[1].tracks.map((track) => track.filePath)).toContain('/music/Shared.mp3')
  })

  it.each([
    ['/music/a.mp3', 1, 'Invalid playlist ID.'],
    [1, '/music/a.mp3', 'Invalid track ID.'],
    [1, 0, 'Invalid track ID.'],
  ])('rejects adding to playlist %j the song %j', async (playlistId, trackId, message) => {
    await expect(invoke('playlists:add-track', playlistId, trackId)).rejects.toThrow(message)
  })

  it('moves a song within its playlist', async () => {
    const playlist = (await invoke('playlists:list'))[0]
    electron.openDialogResult = { canceled: false, filePaths: ['/music/Move A.mp3', '/music/Move B.mp3'] }
    const songA = (await invoke('playlists:add-audio-files', playlist.id))[0].tracks.find(
      (track) => track.title === 'Move A',
    )!
    const tracks = (await invoke('playlists:move-track', playlist.id, songA.id, 99))[0].tracks
    expect(tracks.at(-1)?.title).toBe('Move A')
  })

  it('moves a playlist to a new place in the list', async () => {
    const [first] = await invoke('playlists:list')
    const updated = await invoke('playlists:move', first.id, 1)
    expect(updated[1].id).toBe(first.id)
    await invoke('playlists:move', first.id, 0)
  })

  it.each(['1', 1.5, -1, null, Number.MAX_SAFE_INTEGER + 1])(
    'rejects the playlist position %j when moving a playlist',
    async (position) => {
      const playlist = (await invoke('playlists:list'))[0]
      await expect(invoke('playlists:move', playlist.id, position)).rejects.toThrow('Invalid playlist position.')
    },
  )

  it.each(['1', 1.5, -1, null, Number.MAX_SAFE_INTEGER + 1])(
    'rejects the song position %j when moving a song',
    async (position) => {
      const playlist = (await invoke('playlists:list'))[0]
      await expect(invoke('playlists:move-track', playlist.id, 1, position)).rejects.toThrow('Invalid song position.')
    },
  )

  it('rejects a name that is not text when renaming', async () => {
    const playlist = (await invoke('playlists:list'))[0]
    await expect(invoke('playlists:rename', playlist.id, { name: 'x' })).rejects.toThrow('Invalid playlist name.')
  })
})

describe('adding songs', () => {
  it('adds the files the user picks in the system file dialog', async () => {
    const playlist = (await invoke('playlists:list'))[0]
    electron.openDialogResult = { canceled: false, filePaths: ['/music/Picked.mp3'] }
    const updated = await invoke('playlists:add-audio-files', playlist.id)
    expect(updated[0].tracks.map((track) => track.filePath)).toContain('/music/Picked.mp3')
  })

  it("saves each song's title, artist, album, album artist, track and disc from its tags", async () => {
    const playlist = (await invoke('playlists:list'))[2]
    electron.openDialogResult = { canceled: false, filePaths: [tagged()] }
    const song = (await invoke('playlists:add-audio-files', playlist.id))[2].tracks.find(
      (track) => track.filePath === tagged(),
    )
    expect(song).toMatchObject({
      title: 'Nightcall',
      artist: 'Kavinsky',
      album: 'OutRun',
      albumArtist: 'Kavinsky',
      trackNumber: 3,
      discNumber: 1,
    })
  })

  it('names a song without tags after its file', async () => {
    const playlist = (await invoke('playlists:list'))[2]
    electron.openDialogResult = { canceled: false, filePaths: [untagged()] }
    const song = (await invoke('playlists:add-audio-files', playlist.id))[2].tracks.find(
      (track) => track.filePath === untagged(),
    )
    expect(song).toMatchObject({ title: '04 untagged', artist: 'Unknown artist', album: '', trackNumber: null })
  })

  it('changes nothing when the user cancels the dialog', async () => {
    const before = await invoke('playlists:list')
    expect(await invoke('playlists:add-audio-files', before[0].id)).toEqual(before)
  })

  it('ignores file paths sent by the window itself', async () => {
    const playlist = (await invoke('playlists:list'))[1]
    const updated = await invoke('playlists:add-audio-files', playlist.id, ['/etc/passwd'])
    expect(updated[1].tracks).toEqual(playlist.tracks)
  })
})

describe('playlist cover images', () => {
  // A PNG header saying how big the image is: all the fake nativeImage reads.
  function png(name: string, width: number, height: number): string {
    const header = Buffer.alloc(24)
    Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(header)
    header.writeUInt32BE(width, 16)
    header.writeUInt32BE(height, 20)
    writeFileSync(join(music, name), header)
    return join(music, name)
  }

  async function coverOf(playlistId: number): Promise<string | number> {
    const response = await electron.protocolHandler!(new Request(`playlist-audio://playlist-image/${playlistId}`))
    return response.status === 200 ? Buffer.from(await response.arrayBuffer()).toString() : response.status
  }

  it('saves the image the user picks, cropped to a centred square and shrunk to 512 pixels', async () => {
    const playlist = (await invoke('playlists:list'))[0]
    electron.openDialogResult = { canceled: false, filePaths: [png('wide.png', 1200, 800)] }
    const updated = await invoke('playlists:choose-image', playlist.id)
    expect(updated[0].imageVersion).toEqual(expect.any(Number))
    expect(await coverOf(playlist.id)).toBe('jpeg 512x512 from 200,0')
  })

  it('keeps a small image at its own size', async () => {
    const playlist = (await invoke('playlists:list'))[1]
    electron.openDialogResult = { canceled: false, filePaths: [png('small.png', 300, 400)] }
    await invoke('playlists:choose-image', playlist.id)
    expect(await coverOf(playlist.id)).toBe('jpeg 300x300 from 0,50')
  })

  it('refuses a file that is not an image, keeping the cover as it was', async () => {
    const playlist = (await invoke('playlists:list'))[2]
    electron.openDialogResult = { canceled: false, filePaths: [join(music, 'not-an-image.png')] }
    writeFileSync(join(music, 'not-an-image.png'), 'hello')
    await expect(invoke('playlists:choose-image', playlist.id)).rejects.toThrow(
      'That file couldn’t be opened as an image. Choose a JPEG or PNG.',
    )
    electron.openDialogResult = { canceled: false, filePaths: [join(music, 'missing.png')] }
    await expect(invoke('playlists:choose-image', playlist.id)).rejects.toThrow('couldn’t be opened as an image')
    expect(await coverOf(playlist.id)).toBe(404)
  })

  it('refuses an image too large in pixels to open safely, without decoding it', async () => {
    const playlist = (await invoke('playlists:list'))[2]
    electron.openDialogResult = { canceled: false, filePaths: [png('huge.png', 30000, 30000)] }
    await expect(invoke('playlists:choose-image', playlist.id)).rejects.toThrow(
      'That image is too large. Choose one under 8000 pixels across.',
    )
    expect(await coverOf(playlist.id)).toBe(404)
  })

  it('changes nothing when the user cancels the dialog', async () => {
    const before = await invoke('playlists:list')
    expect(await invoke('playlists:choose-image', before[3].id)).toEqual(before)
  })

  it('removes a chosen image', async () => {
    const playlist = (await invoke('playlists:list'))[3]
    electron.openDialogResult = { canceled: false, filePaths: [png('square.png', 600, 600)] }
    await invoke('playlists:choose-image', playlist.id)
    const updated = await invoke('playlists:remove-image', playlist.id)
    expect(updated[3].imageVersion).toBeNull()
    expect(await coverOf(playlist.id)).toBe(404)
  })

  it('ignores file paths sent by the window itself', async () => {
    const playlist = (await invoke('playlists:list'))[2]
    const updated = await invoke('playlists:choose-image', playlist.id, png('sneaky.png', 600, 600))
    expect(updated[2].imageVersion).toBeNull()
  })

  it.each(['1', 1.5, 0, null])('rejects the playlist ID %j', async (id) => {
    await expect(invoke('playlists:choose-image', id)).rejects.toThrow('Invalid playlist ID.')
    await expect(invoke('playlists:remove-image', id)).rejects.toThrow('Invalid playlist ID.')
  })
})

describe('dropping files on the window', () => {
  const dropped = (name: string): string => join(music, 'dropped', name)

  beforeAll(() => {
    mkdirSync(join(music, 'dropped', 'Folder.mp3'), { recursive: true })
    writeFileSync(dropped('Song.mp3'), mp3({ title: 'Digital Love', artist: 'Daft Punk' }))
    writeFileSync(dropped('Loud.FLAC'), mp3())
    writeFileSync(dropped('cover.jpg'), 'not audio')
  })

  async function newPlaylist(title: string): Promise<number> {
    return (await invoke('playlists:create', { title })).find((playlist) => playlist.title === title)!.id
  }

  const titlesIn = (playlists: Playlist[], id: number): string[] =>
    playlists.find((playlist) => playlist.id === id)!.tracks.map((track) => track.title)

  it('adds dropped audio files to the end of the playlist, with their tags', async () => {
    const id = await newPlaylist('Dropped')
    const updated = await invoke('playlists:add-dropped-files', id, [dropped('Song.mp3'), dropped('Loud.FLAC')])
    expect(titlesIn(updated, id)).toEqual(['Digital Love', 'Loud'])
    expect(songIn(updated, dropped('Song.mp3'))).toMatchObject({ artist: 'Daft Punk' })
  })

  it.each([
    ['a file that is not audio', () => dropped('cover.jpg')],
    ['a missing file', () => dropped('Gone.mp3')],
    ['a folder', () => dropped('Folder.mp3')],
    ['a relative path', () => 'Song.mp3'],
  ])('skips %s', async (label, path) => {
    const id = await newPlaylist(`Skips ${label}`)
    const updated = await invoke('playlists:add-dropped-files', id, [path(), dropped('Song.mp3')])
    expect(updated.find((playlist) => playlist.id === id)!.tracks.map((track) => track.filePath)).toEqual([
      dropped('Song.mp3'),
    ])
  })

  it('adds a file once however often it is dropped', async () => {
    const id = await newPlaylist('Once')
    await invoke('playlists:add-dropped-files', id, [dropped('Song.mp3'), dropped('Song.mp3')])
    const updated = await invoke('playlists:add-dropped-files', id, [dropped('Song.mp3')])
    expect(titlesIn(updated, id)).toEqual(['Digital Love'])
  })

  it.each([
    ['one path instead of a list', () => dropped('Song.mp3')],
    ['a list with a number', () => [1]],
    ['nothing', () => null],
    ['more than 5000 files', () => Array.from({ length: 5001 }, () => '/music/a.mp3')],
  ])('rejects dropped files sent as %s', async (_label, paths) => {
    const id = await newPlaylist('Rejects')
    await expect(invoke('playlists:add-dropped-files', id, paths())).rejects.toThrow('Invalid dropped files.')
  })

  it('rejects a malformed playlist ID', async () => {
    await expect(invoke('playlists:add-dropped-files', '1', [dropped('Song.mp3')])).rejects.toThrow(
      'Invalid playlist ID.',
    )
  })
})

describe('songs saved before tags were read', () => {
  it('get their tags when the app starts', async () => {
    const songs = (await invoke('playlists:list'))[3].tracks
    expect(songs.find((track) => track.filePath === savedEarlier())).toMatchObject({
      title: 'Wait',
      artist: 'M83',
      album: 'Hurry Up, We’re Dreaming',
    })
  })

  it('keep their file name when the file is missing', async () => {
    const songs = (await invoke('playlists:list'))[3].tracks
    expect(songs.find((track) => track.filePath.endsWith('deleted.mp3'))).toMatchObject({
      title: 'deleted',
      artist: 'Unknown artist',
    })
  })
})

describe('song tempo', () => {
  it('is detected in the background after a song is added, and sent to the window', async () => {
    const playlist = (await invoke('playlists:list'))[1]
    electron.openDialogResult = { canceled: false, filePaths: [beat124()] }
    expect(songIn(await invoke('playlists:add-audio-files', playlist.id), beat124())?.bpm).toBeNull()
    await vi.waitFor(async () => expect(songIn(await invoke('playlists:list'), beat124())?.bpm).toBeCloseTo(124, 0), {
      timeout: 10_000,
    })
    const [channel, playlists] = electron.sentToWindow.at(-1)!
    expect(channel).toBe('playlists:changed')
    expect(songIn(playlists as Playlist[], beat124())?.bpm).toBeCloseTo(124, 0)
  })

  it('is detected at launch for songs saved before tempos were', async () => {
    await vi.waitFor(async () => expect(songIn(await invoke('playlists:list'), beat100())?.bpm).toBeCloseTo(100, 0), {
      timeout: 10_000,
    })
  })

  it('stays unknown for a song without a beat or a missing file', async () => {
    await vi.waitFor(async () => expect(songIn(await invoke('playlists:list'), beat100())?.bpm).not.toBeNull(), {
      timeout: 10_000,
    })
    const playlists = await invoke('playlists:list')
    expect(songIn(playlists, savedEarlier())?.bpm).toBeNull()
    expect(songIn(playlists, join(music, 'deleted.mp3'))?.bpm).toBeNull()
  })
})

describe('song DJ details', () => {
  it('are read by the window for a song whose beat has been found', async () => {
    await vi.waitFor(async () => expect(songIn(await invoke('playlists:list'), beat100())?.bpm).not.toBeNull(), {
      timeout: 10_000,
    })
    const song = songIn(await invoke('playlists:list'), beat100())!
    const details = await invoke<DjDetails | null>('playlists:dj-details', song.id)
    expect(details?.grid?.bpm).toBeCloseTo(100, 0)
  })

  it('are unknown for a song that isn’t saved', async () => {
    expect(await invoke('playlists:dj-details', 99_999)).toBeNull()
  })

  it.each(['7', 0, 1.5])('rejects the song %j', async (trackId) => {
    await expect(invoke('playlists:dj-details', trackId)).rejects.toThrow('Invalid track ID.')
  })
})

describe('song tempo change', () => {
  it('is saved for one song in one playlist', async () => {
    const playlist = (await invoke('playlists:list'))[3]
    const [first, second] = playlist.tracks
    const updated = await invoke('playlists:set-track-tempo', first.id, 2.5)
    const saved = updated.find((item) => item.id === playlist.id)!.tracks
    expect(saved.find((track) => track.id === first.id)?.tempo).toBe(2.5)
    expect(saved.find((track) => track.id === second.id)?.tempo).toBe(0)
  })

  it.each([
    ['7', 1, 'Invalid track ID.'],
    [1, '2.5', 'Invalid tempo.'],
    [1, 11, 'Invalid tempo.'],
    [1, Number.POSITIVE_INFINITY, 'Invalid tempo.'],
  ])('rejects the song %j at tempo %j', async (trackId, percent, message) => {
    await expect(invoke('playlists:set-track-tempo', trackId, percent)).rejects.toThrow(message)
  })
})

describe('song key', () => {
  it('is detected in the background after a song is added, and sent to the window', async () => {
    const playlist = (await invoke('playlists:list'))[1]
    electron.openDialogResult = { canceled: false, filePaths: [inAMinor()] }
    expect(songIn(await invoke('playlists:add-audio-files', playlist.id), inAMinor())?.key).toBeNull()
    await vi.waitFor(async () => expect(songIn(await invoke('playlists:list'), inAMinor())?.key).toBe('Am'), {
      timeout: 10_000,
    })
    const [channel, playlists] = electron.sentToWindow.at(-1)!
    expect(channel).toBe('playlists:changed')
    expect(songIn(playlists as Playlist[], inAMinor())?.key).toBe('Am')
  })

  it('is found at launch for songs saved before keys were, using the key in the song’s tags', async () => {
    await vi.waitFor(async () => expect(songIn(await invoke('playlists:list'), keyTagged())?.key).toBe('Ebm'), {
      timeout: 10_000,
    })
  })

  it('stays unknown for a song with no key or a missing file', async () => {
    await vi.waitFor(async () => expect(songIn(await invoke('playlists:list'), keyTagged())?.key).not.toBeNull(), {
      timeout: 10_000,
    })
    const playlists = await invoke('playlists:list')
    expect(songIn(playlists, savedEarlier())?.key).toBeNull()
    expect(songIn(playlists, join(music, 'deleted.mp3'))?.key).toBeNull()
  })
})

describe('song loudness', () => {
  // Waits until every song in the last playlist has been measured.
  const allMeasured = () =>
    vi.waitFor(
      async () => {
        const tracks = (await invoke('playlists:list')).at(-1)!.tracks
        expect(tracks.every((track) => track.loudness !== null)).toBe(true)
      },
      { timeout: 10_000 },
    )

  it('is measured while songs are added, turning louder songs down to the quietest, and reports progress', async () => {
    const playlist = (await invoke('playlists:create', { title: 'Loudness' })).at(-1)!
    electron.openDialogResult = { canceled: false, filePaths: [loudTone(), softTone()] }
    const sentBefore = electron.sentToWindow.length
    const measured = (await invoke('playlists:add-audio-files', playlist.id)).at(-1)!
    const [loud, soft] = measured.tracks
    expect(loud.loudness! - soft.loudness!).toBeCloseTo(6, 0)
    expect(measured.loudness).toBe(soft.loudness)
    expect(loud.gain).toBeCloseTo(0.5, 1)
    expect(soft.gain).toBe(1)
    const progress = electron.sentToWindow
      .slice(sentBefore)
      .filter(([channel]) => channel === 'playlists:import-progress')
      .map(([, value]) => value)
    expect(progress[0]).toEqual({ done: 0, total: 2 })
    expect(progress.at(-1)).toEqual({ done: 2, total: 2 })
  })

  it('is measured while dropped songs are added', async () => {
    const playlist = (await invoke('playlists:create', { title: 'Dropped loudness' })).at(-1)!
    const added = (await invoke('playlists:add-dropped-files', playlist.id, [loudTone()])).at(-1)!
    expect(added.tracks[0].loudness).not.toBeNull()
  })

  it('still adds songs it can’t measure, leaving them at full level', async () => {
    const playlist = (await invoke('playlists:create', { title: 'Unmeasurable' })).at(-1)!
    electron.openDialogResult = { canceled: false, filePaths: [join(music, 'nowhere.mp3')] }
    const added = (await invoke('playlists:add-audio-files', playlist.id)).at(-1)!
    expect(added.tracks[0]).toMatchObject({ loudness: null, gain: 1 })
  })

  it('turns songs down no further than -18 LUFS', async () => {
    const playlist = (await invoke('playlists:create', { title: 'Quiet one' })).at(-1)!
    electron.openDialogResult = { canceled: false, filePaths: [softTone(), whisperTone()] }
    await invoke('playlists:add-audio-files', playlist.id)
    await allMeasured()
    const measured = (await invoke('playlists:list')).at(-1)!
    expect(measured.loudness).toBe(-18)
    expect(measured.tracks.map((track) => track.gain)).toEqual([expect.closeTo(0.71, 1), 1])
  })

  it('is checked when the window opens a playlist', async () => {
    const playlist = (await invoke('playlists:list'))[3]
    await expect(invoke('playlists:check-loudness', playlist.id)).resolves.toBeUndefined()
    await vi.waitFor(async () => expect(songIn(await invoke('playlists:list'), beat100())?.loudness).not.toBeNull(), {
      timeout: 10_000,
    })
  })

  it.each(['1', 1.5, 0, null])('rejects checking the playlist %j', async (id) => {
    await expect(invoke('playlists:check-loudness', id)).rejects.toThrow('Invalid playlist ID.')
  })

  it('rejects checking a playlist that does not exist', async () => {
    await expect(invoke('playlists:check-loudness', 99_999)).rejects.toThrow('Playlist not found.')
  })
})
