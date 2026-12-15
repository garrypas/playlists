import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  djModeButton,
  djStatus,
  djTrack,
  expectPlaying,
  heard,
  playerButton,
  playTo,
  relaunch,
  renderApp,
  songButton,
  songEnds,
  songLoaded,
} from './test/app'

const library = [{ title: 'Mix', songs: ['One', 'Two'] }]

const effectsButton = () => screen.getByRole('button', { name: 'Visual effects' })
const panel = () => screen.queryByRole('region', { name: 'Visual effects' })
const picture = () => screen.getByRole('img', { name: /moving with the music/ }).getAttribute('aria-label')!
const button = (name: string) => screen.getByRole('button', { name })

describe('visual effects', () => {
  it('opens and closes from the top bar, and starts closed', async () => {
    const { user } = await renderApp(library)
    expect(panel()).not.toBeInTheDocument()
    expect(effectsButton()).toHaveAttribute('aria-pressed', 'false')
    await user.click(effectsButton())
    expect(panel()).toBeInTheDocument()
    expect(effectsButton()).toHaveAttribute('aria-pressed', 'true')
    await user.click(effectsButton())
    expect(panel()).not.toBeInTheDocument()
  })

  it('closes from the panel, returning to the top bar button', async () => {
    const { user } = await renderApp(library)
    await user.click(effectsButton())
    await user.click(button('Close visual effects'))
    expect(panel()).not.toBeInTheDocument()
    expect(effectsButton()).toHaveFocus()
  })

  it('opens with no songs at all', async () => {
    const { user } = await renderApp([])
    await user.click(effectsButton())
    expect(picture()).toMatch(/^Kaleidoscope/)
  })

  it('keeps the music playing as it was when opened and closed', async () => {
    const { user } = await renderApp(library)
    await user.click(songButton('One'))
    const before = heard()
    await user.click(effectsButton())
    expectPlaying('One')
    expect(heard()).toEqual(before)
    await user.click(effectsButton())
    expect(heard()).toEqual(before)
  })

  it('works alongside DJ mode, whichever is turned on first', async () => {
    const { user } = await renderApp(library)
    await user.click(effectsButton())
    await user.click(button('DJ mode'))
    await user.click(songButton('One'))
    expect(heard()).toMatchObject({ One: { volume: 100, bass: true } })
    await user.click(effectsButton())
    await user.click(effectsButton())
    expect(heard()).toMatchObject({ One: { volume: 100, bass: true } })
  })

  it('stays open while moving around the app', async () => {
    const { user } = await renderApp(library)
    await user.click(effectsButton())
    await user.click(button('Explore'))
    expect(panel()).toBeInTheDocument()
  })

  it('cycles through every effect and round again, both ways', async () => {
    const { user } = await renderApp(library)
    await user.click(effectsButton())
    const first = picture()
    const seen = [first]
    await user.click(button('Next effect'))
    while (picture() !== first) {
      seen.push(picture())
      await user.click(button('Next effect'))
    }
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen.length).toBeGreaterThanOrEqual(10)
    await user.click(button('Previous effect'))
    expect(picture()).toBe(seen[seen.length - 1])
  })

  it('remembers the effect between launches', async () => {
    const { user } = await renderApp(library)
    await user.click(effectsButton())
    await user.click(button('Next effect'))
    const chosen = picture()
    const again = await relaunch(library)
    await again.user.click(effectsButton())
    expect(picture()).toBe(chosen)
  })

  it('says so when the computer cannot draw them', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const { user } = await renderApp(library)
    await user.click(effectsButton())
    expect(screen.getByText(/need graphics acceleration/)).toBeInTheDocument()
  })
})

describe('visual effects in full screen', () => {
  async function openFullScreen() {
    const app = await renderApp(library)
    await app.user.click(songButton('One'))
    await app.user.click(effectsButton())
    await app.user.click(button('Full screen'))
    return app
  }

  it('fills the screen, and goes back to the panel with the music still playing', async () => {
    const { user, desktop } = await openFullScreen()
    expect(desktop.isFullScreen()).toBe(true)
    await user.click(button('Exit full screen'))
    expect(desktop.isFullScreen()).toBe(false)
    expect(button('Full screen')).toBeInTheDocument()
    expectPlaying('One')
  })

  it('goes back to the panel with Escape', async () => {
    const { user, desktop } = await openFullScreen()
    await user.keyboard('{Escape}')
    expect(desktop.isFullScreen()).toBe(false)
    expect(panel()).toBeInTheDocument()
  })

  it('goes back to the panel when the window leaves full screen another way', async () => {
    const { desktop } = await openFullScreen()
    act(() => desktop.leaveFullScreen())
    expect(button('Full screen')).toBeInTheDocument()
  })

  it('leaves full screen when closed', async () => {
    const { user, desktop } = await openFullScreen()
    await user.click(button('Close visual effects'))
    expect(desktop.isFullScreen()).toBe(false)
    expect(panel()).not.toBeInTheDocument()
  })

  it('changes effect with the arrow keys', async () => {
    const { user } = await openFullScreen()
    const first = picture()
    await user.keyboard('{ArrowRight}')
    expect(picture()).not.toBe(first)
    await user.keyboard('{ArrowLeft}')
    expect(picture()).toBe(first)
  })

  it('puts the covered app out of reach until it ends', async () => {
    const { user } = await openFullScreen()
    expect(playerButton('Pause').closest('[inert]')).not.toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(playerButton('Pause').closest('[inert]')).toBeNull()
    await user.click(playerButton('Pause'))
    expect(playerButton('Play')).toBeInTheDocument()
  })
})

describe('random visual effects', () => {
  const randomButton = () => button('Random')

  it('is off at first, so a new song keeps the effect', async () => {
    const { user } = await renderApp(library)
    await user.click(songButton('One'))
    await user.click(effectsButton())
    expect(randomButton()).toHaveAttribute('aria-pressed', 'false')
    const before = picture()
    await user.click(playerButton('Next'))
    expectPlaying('Two')
    expect(picture()).toBe(before)
  })

  it('shows a different effect for each new song, however it starts', async () => {
    const { user } = await renderApp(library)
    await user.click(songButton('One'))
    await user.click(effectsButton())
    await user.click(randomButton())
    const first = picture()
    songEnds()
    expectPlaying('Two')
    const second = picture()
    expect(second).not.toBe(first)
    await user.click(songButton('One'))
    expect(picture()).not.toBe(second)
  })

  it('keeps the effect while a song is paused, resumed or restarted', async () => {
    const { user } = await renderApp(library)
    await user.click(songButton('One'))
    await user.click(effectsButton())
    await user.click(randomButton())
    const before = picture()
    await user.click(playerButton('Pause'))
    await user.click(playerButton('Play'))
    playTo(30)
    await user.click(playerButton('Previous'))
    expect(picture()).toBe(before)
  })

  it('is remembered between launches', async () => {
    const { user } = await renderApp(library)
    await user.click(effectsButton())
    await user.click(randomButton())
    const again = await relaunch(library)
    await again.user.click(effectsButton())
    expect(randomButton()).toHaveAttribute('aria-pressed', 'true')
  })

  describe('in a DJ mix', () => {
    const one = { title: 'One', bpm: 120, key: 'Am', durationSeconds: 260, dj: djTrack(120, { bars: 128 }) }
    const two = { title: 'Two', bpm: 120, key: 'Am', durationSeconds: 300, dj: djTrack(120, { bars: 140 }) }

    // Plays One up to the start of its 32-bar blend into Two, which runs from 192 s to 256 s and swaps at 224 s.
    async function startMix() {
      const app = await renderApp([{ title: 'Set', songs: [one, two] }])
      await app.user.click(djModeButton())
      await app.user.click(effectsButton())
      await app.user.click(randomButton())
      await app.user.click(playerButton('Play'))
      songLoaded(260)
      await waitFor(() => expect(djStatus()).toBe('DJ: 32-bar blend into Two at 3:12'))
      const before = picture()
      playTo(192)
      await waitFor(() => expect(djStatus()).toMatch(/^DJ: mixing into Two/))
      return { ...app, before }
    }

    it('hands over to the next effect with the song, and keeps it when the mix ends', async () => {
      const { before } = await startMix()
      expect(picture()).toBe(before)
      playTo(224)
      await waitFor(() => expectPlaying('Two'))
      const after = picture()
      expect(after).not.toBe(before)
      playTo(64.01)
      await waitFor(() => expect(Object.keys(heard())).toEqual(['Two']))
      expect(picture()).toBe(after)
    })

    it('stays with the old effect if the mix is called off', async () => {
      const { user, before } = await startMix()
      await user.click(djModeButton())
      expectPlaying('One')
      expect(picture()).toBe(before)
    })

    it('keeps an effect chosen by hand during the mix', async () => {
      const { user } = await startMix()
      await user.click(button('Next effect'))
      const chosen = picture()
      playTo(224)
      await waitFor(() => expectPlaying('Two'))
      playTo(64.01)
      await waitFor(() => expect(Object.keys(heard())).toEqual(['Two']))
      expect(picture()).toBe(chosen)
    })
  })
})
