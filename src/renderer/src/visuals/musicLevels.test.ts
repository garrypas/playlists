import { describe, expect, it } from 'vitest'
import { createMusicFollower, type MusicLevels } from './musicLevels'

const FRAME = 1 / 60
const BIN = 48000 / 2048

interface Music {
  bpm?: number
  /** How loud it is, in decibels relative to a loud song. */
  db?: number
  volume?: number
}

// Plays a drum beat (a kick that dies away over a steady bed of sound) and returns the levels at every frame.
function play(follower: ReturnType<typeof createMusicFollower>, seconds: number, { bpm = 120, db = 0, volume = 1 }: Music = {}): MusicLevels[] {
  return Array.from({ length: Math.round(seconds / FRAME) }, (_, frame) => {
    const sinceKick = (frame * FRAME) % (60 / bpm)
    const spectrum = Float32Array.from({ length: 1024 }, (_, bin) => {
      const level = bin * BIN < 150 ? -18 - sinceKick * 90 : -50
      return level + db + (volume > 0 ? 20 * Math.log10(volume) : -Infinity)
    })
    return follower.update(spectrum, BIN, volume, FRAME)
  })
}

const beats = (levels: MusicLevels[]): number =>
  levels.filter((level, index) => index > 0 && level.beat > levels[index - 1].beat).length
const last = (levels: MusicLevels[]): MusicLevels => levels[levels.length - 1]

describe('following the music', () => {
  it('pulses once on every beat', () => {
    // Ten seconds, starting between two beats.
    const levels = play(createMusicFollower(), 14.25, { bpm: 120 })
    expect(beats(levels.slice(4.25 * 60))).toBe(20)
  })

  it('never pulses more than three times a second, however fast the music', () => {
    for (const bpm of [174, 200, 260, 400]) {
      const follower = createMusicFollower()
      play(follower, 4, { bpm })
      expect(beats(play(follower, 10, { bpm }))).toBeLessThanOrEqual(30)
    }
  })

  it('does not flicker with drums faster than three a second', () => {
    for (const bpm of [200, 300, 400]) {
      const levels = play(createMusicFollower(), 10, { bpm }).slice(5 * 60)
      for (const band of ['bass', 'mid', 'treble'] as const) {
        const values = levels.map((level) => level[band])
        expect(Math.max(...values) - Math.min(...values)).toBeLessThan(0.2)
      }
    }
  })

  it('eases off in a quiet passage and picks up again afterwards', () => {
    const follower = createMusicFollower()
    const loud = last(play(follower, 10)).energy
    const quiet = last(play(follower, 10, { db: -15 })).energy
    expect(loud).toBeGreaterThan(0.7)
    expect(quiet).toBeLessThan(loud / 2)
    expect(last(play(follower, 5)).energy).toBeGreaterThan(0.7)
  })

  it('is as lively with the volume turned down, or for a quietly recorded song', () => {
    const energy = (music: Music): number => last(play(createMusicFollower(), 10, music)).energy
    expect(energy({ volume: 0.1 })).toBeCloseTo(energy({}), 3)
    expect(energy({ db: -12 })).toBeCloseTo(energy({}), 1)
  })

  it('settles to stillness when the music stops or is muted', () => {
    const follower = createMusicFollower()
    play(follower, 5)
    const still = last(play(follower, 12, { volume: 0 }))
    for (const level of Object.values(still)) expect(level).toBeLessThan(0.01)
  })
})
