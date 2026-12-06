import { act, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  djModeButton,
  djStatus,
  djTrack,
  expectPlaying,
  heard,
  loudnessMeasured,
  openExplore,
  dropFiles,
  openPlaylist,
  playlistSongsArea,
  player,
  playerButton,
  playTo,
  renderApp,
  songButton,
  songLoaded,
  volumeLeftAt,
} from './test/app'

// "Loud" is 6 dB louder than "Quiet", so in a playlist together it plays at half the level.
const loud = { title: 'Loud', loudness: -8 }
const quiet = { title: 'Quiet', loudness: -14 }

describe('loudness normalisation', () => {
  it('turns louder songs down to the quietest song in the playlist, so 100% volume is its level', async () => {
    const { user } = await renderApp([{ title: 'Mix', songs: [loud, quiet] }])
    await user.click(songButton('Loud'))
    expect(player()).toMatchObject({ song: 'Loud', volume: 50 })
    await user.click(songButton('Quiet'))
    expect(player()).toMatchObject({ song: 'Quiet', volume: 100 })
  })

  it('scales with the volume slider, which still reads as the user set it', async () => {
    volumeLeftAt(50)
    const { user } = await renderApp([{ title: 'Mix', songs: [loud, quiet] }])
    await user.click(songButton('Loud'))
    expect(screen.getByRole('slider', { name: 'Volume' })).toHaveAttribute('aria-valuetext', '50%')
    expect(player().volume).toBe(25)
  })

  it('turns songs down no further than -18 LUFS, leaving quieter songs as they are', async () => {
    const { user } = await renderApp([{ title: 'Mix', songs: [loud, { title: 'Whisper', loudness: -30 }] }])
    await user.click(songButton('Loud'))
    expect(player().volume).toBe(32)
    await user.click(songButton('Whisper'))
    expect(player().volume).toBe(100)
  })

  it('plays a song at full level until its loudness is known, then turns it down', async () => {
    const { user } = await renderApp([{ title: 'Mix', songs: [{ title: 'Loud' }, quiet] }])
    await user.click(songButton('Loud'))
    expect(player().volume).toBe(100)
    loudnessMeasured('Loud', -8)
    expect(player()).toMatchObject({ song: 'Loud', playing: true, volume: 50 })
  })

  it('measures songs that haven’t been measured when their playlist is opened', async () => {
    const { user } = await renderApp([
      { title: 'Other', songs: ['Elsewhere'] },
      { title: 'Mix', songs: [{ ...loud, measured: false }, quiet] },
    ])
    await openPlaylist(user, 'Mix')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await user.click(songButton('Loud'))
    await waitFor(() => expect(player()).toMatchObject({ song: 'Loud', volume: 50 }))
  })

  it('sets each playlist’s level from its own songs', async () => {
    const { user } = await renderApp([
      { title: 'Mix', songs: [loud, quiet] },
      { title: 'Bangers', songs: [loud] },
    ])
    await openPlaylist(user, 'Bangers')
    await user.click(songButton('Loud'))
    expect(player().volume).toBe(100)
  })

  it('plays songs as they are from Explore, which isn’t a playlist', async () => {
    const { user } = await renderApp([{ title: 'Mix', songs: [loud, quiet] }])
    await openExplore(user)
    await user.click(songButton('Loud'))
    expectPlaying('Loud')
    expect(player().volume).toBe(100)
  })

  it('plays every song at full level when it is switched off', async () => {
    const { desktop, user } = await renderApp([{ title: 'Mix', songs: [loud, quiet] }])
    desktop.setLoudnessNormalisation(false)
    loudnessMeasured('Quiet', -14)
    await user.click(songButton('Loud'))
    expect(player().volume).toBe(100)
  })

  it('keeps each song at its own level through a DJ-mode mix', async () => {
    const one = { title: 'One', bpm: 120, durationSeconds: 260, dj: djTrack(120, { bars: 128 }), loudness: -14 }
    const two = { title: 'Two', bpm: 122, durationSeconds: 300, dj: djTrack(122, { bars: 140, firstBeat: 0.5 }) }
    const { user } = await renderApp([
      { title: 'Set', songs: [{ ...one, key: 'Am' }, { ...two, key: 'Em', loudness: -8 }] },
    ])
    await user.click(djModeButton())
    await user.click(playerButton('Play'))
    songLoaded(260)
    await waitFor(() => expect(djStatus()).toBe('DJ: 32-bar blend into Two at 3:12'))
    playTo(192)
    await waitFor(() => expect(djStatus()).toBe('DJ: mixing into Two (32-bar blend)'))
    playTo(208)
    // Two comes in at half the level it would without normalisation (38%).
    expect(heard()).toMatchObject({ One: { volume: 92 }, Two: { volume: 19 } })
    playTo(224)
    await waitFor(() => expectPlaying('Two'))
    playTo(0.5 + 64 * (120 / 122) + 0.01)
    await waitFor(() => expect(heard()).toEqual({ Two: { volume: 50, speed: 98.4, bass: true } }))
  })
})

describe('adding songs', () => {
  function importDialog(): HTMLElement | null {
    return screen.queryByRole('dialog', { name: /^Adding/ })
  }

  it('measures new songs before they can be played, showing progress and blocking the window meanwhile', async () => {
    const { desktop, user } = await renderApp([{ title: 'Mix', songs: [quiet] }])
    desktop.fileLoudness('/music/Loud.mp3', -8)
    desktop.pickFiles(['/music/Loud.mp3', '/music/Other.mp3'])
    const hold = desktop.holdNextImport()
    await user.click(screen.getByRole('button', { name: 'Add songs' }))

    expect(importDialog()).toHaveAccessibleName('Adding 2 songs…')
    expect(screen.getByRole('progressbar', { name: 'Songs measured' })).toHaveAttribute('aria-valuetext', '0 of 2')
    act(() => hold.progress(1))
    expect(screen.getByRole('progressbar', { name: 'Songs measured' })).toHaveAttribute('aria-valuetext', '1 of 2')

    await act(async () => hold.finish())
    await waitFor(() => expect(importDialog()).toBeNull())
    await user.click(songButton('Loud'))
    expect(player()).toMatchObject({ song: 'Loud', volume: 50 })
  })

  it('can’t be dismissed with Esc while songs are being measured', async () => {
    const { desktop, user } = await renderApp([{ title: 'Mix', songs: [quiet] }])
    desktop.pickFiles(['/music/Loud.mp3'])
    const hold = desktop.holdNextImport()
    await user.click(screen.getByRole('button', { name: 'Add songs' }))
    const dialog = importDialog()!
    expect(dialog).toHaveAccessibleName('Adding 1 song…')
    const cancel = new Event('cancel', { cancelable: true })
    dialog.dispatchEvent(cancel)
    expect(cancel.defaultPrevented).toBe(true)
    await act(async () => hold.finish())
    await waitFor(() => expect(importDialog()).toBeNull())
  })

  it('shows nothing when the user cancels the file picker', async () => {
    const { user } = await renderApp([{ title: 'Mix', songs: [quiet] }])
    await user.click(screen.getByRole('button', { name: 'Add songs' }))
    expect(importDialog()).toBeNull()
  })

  it('measures dropped songs before they can be played too', async () => {
    const { desktop, user } = await renderApp([{ title: 'Mix', songs: [quiet] }])
    desktop.fileLoudness('/music/Loud.mp3', -8)
    await dropFiles(playlistSongsArea('Mix'), ['Loud.mp3'])
    await waitFor(() => expect(importDialog()).toBeNull())
    await user.click(songButton('Loud'))
    expect(player()).toMatchObject({ song: 'Loud', volume: 50 })
  })

  it('closes the progress when adding fails', async () => {
    const { desktop, user } = await renderApp([{ title: 'Mix', songs: [quiet] }])
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    desktop.pickFiles(['/music/Loud.mp3'])
    desktop.failNext('playlists:add-audio-files', 'Disk full.')
    await user.click(screen.getByRole('button', { name: 'Add songs' }))
    await waitFor(() => expect(alert).toHaveBeenCalled())
    expect(importDialog()).toBeNull()
    alert.mockRestore()
  })
})
