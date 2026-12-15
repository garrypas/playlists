import { describe, expect, it } from 'vitest'
import { anotherEffect, beatFlash, mixShare } from './blend'
import { EFFECTS } from './effects'

// The share of the incoming effect at every 20th of a beat through a mix.
function mix(beats: number, bpm: number, calmer = false): number[] {
  return Array.from({ length: beats * 20 + 1 }, (_, i) =>
    mixShare({ progress: i / (beats * 20), beats: { count: i / 20, seconds: 60 / bpm } }, calmer),
  )
}
// Where the picture jumps from mostly one effect to mostly the other, in beats.
const cuts = (shares: number[]): number[] =>
  shares.flatMap((share, i) => (i > 0 && Math.abs(share - shares[i - 1]) > 0.1 ? [i / 20] : []))

describe('changing effect with a DJ mix', () => {
  it('goes from the old effect to the new one', () => {
    const shares = mix(128, 125)
    expect(shares[0]).toBe(0)
    expect(shares.at(-1)).toBe(1)
  })

  it('cuts back and forth in the middle, on the beat', () => {
    const moments = cuts(mix(128, 125))
    expect(moments.length).toBeGreaterThan(20)
    for (const beat of moments) expect(beat).toBe(Math.round(beat))
  })

  it('shows more of the new effect as it goes on', () => {
    const shares = mix(128, 125)
    const average = (from: number, to: number): number => {
      const part = shares.slice(from * 20, to * 20)
      return part.reduce((total, share) => total + share, 0) / part.length
    }
    const quarters = [average(0, 32), average(32, 64), average(64, 96), average(96, 128)]
    expect([...quarters].sort((a, b) => a - b)).toEqual(quarters)
  })

  it('never cuts more than three times a second, however fast the music', () => {
    for (const bpm of [90, 128, 174, 200]) {
      const moments = cuts(mix(128, bpm)).map((beat) => (beat * 60) / bpm)
      moments.slice(1).forEach((time, i) => expect(time - moments[i]).toBeGreaterThan(1 / 3))
    }
  })

  it('leaves the flashing to the cuts while it cuts, and flashes on the beat otherwise', () => {
    expect(beatFlash(1, { progress: 0.5, beats: { count: 64, seconds: 0.5 } })).toBe(0)
    expect(beatFlash(1, { progress: 0.5, beats: null })).toBe(1)
    expect(beatFlash(1, null)).toBe(1)
  })

  it('only fades when there is no beat to cut to, or for someone who wants less motion', () => {
    expect(cuts(mix(128, 125, true))).toEqual([])
    expect(mixShare({ progress: 0.5, beats: null })).toBeCloseTo(0.5)
  })

  it('always picks a different effect', () => {
    EFFECTS.forEach((_, current) => {
      for (let i = 0; i < 50; i++) {
        const next = anotherEffect(current)
        expect(next).not.toBe(current)
        expect(EFFECTS[next]).toBeDefined()
      }
    })
  })
})
