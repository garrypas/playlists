import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { measureLoudness } from './trackLoudness'
import { silence, tone } from './test/wav'

let music: string
const file = (name: string): string => join(music, name)

beforeAll(() => {
  music = mkdtempSync(join(tmpdir(), 'playlists-loudness-'))
  writeFileSync(file('loud.wav'), tone(1000, 0.5))
  writeFileSync(file('quiet.wav'), tone(1000, 0.125))
  writeFileSync(file('silence.wav'), silence())
  writeFileSync(file('not-audio.wav'), 'This is not audio.')
})

afterAll(() => rmSync(music, { recursive: true, force: true }))

describe('measuring how loud a song is', () => {
  it('finds the loudness of a song in LUFS', async () => {
    // A mono 1 kHz sine at -6 dBFS peak is about -9 LUFS (BS.1770 weights 1 kHz at about +0.7 dB, mono counts once).
    const loudness = await measureLoudness(file('loud.wav'))
    expect(loudness).toBeGreaterThan(-12)
    expect(loudness).toBeLessThan(-6)
  })

  it('measures a quarter of the level as 12 dB quieter', async () => {
    const loud = (await measureLoudness(file('loud.wav')))!
    const quiet = (await measureLoudness(file('quiet.wav')))!
    expect(loud - quiet).toBeCloseTo(12, 0)
  })

  it('finds no loudness in silence', async () => {
    expect(await measureLoudness(file('silence.wav'))).toBeUndefined()
  })

  it('gives up on a file that takes too long to measure', async () => {
    await expect(measureLoudness(file('loud.wav'), 1)).rejects.toThrow('Measuring loudness took too long.')
  })

  it('fails for a file that is not audio or does not exist', async () => {
    await expect(measureLoudness(file('not-audio.wav'))).rejects.toThrow()
    await expect(measureLoudness(file('missing.wav'))).rejects.toThrow()
  })
})
