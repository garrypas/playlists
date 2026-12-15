import { describe, expect, it } from 'vitest'
import { createMotion, type Motion } from './motion'

// Ten seconds at 120 BPM with a passage's energy, as `MusicFollower` reports it.
function move(energy: number, calmer = false): Motion[] {
  const motion = createMotion()
  let beat = 0
  return Array.from({ length: 600 }, (_, frame) => {
    beat = frame % 30 === 0 && energy > 0 ? 0.25 + 0.75 * energy : beat * Math.exp(-1 / 60 / 0.16)
    return motion.update({ bass: energy, mid: energy, treble: energy, energy, beat }, 1 / 60, calmer)
  })
}
const distance = (moves: Motion[]): number => moves[moves.length - 1].phase - moves[0].phase

describe('moving with the music', () => {
  it('moves several times faster when the music gets going than in a quiet passage', () => {
    expect(distance(move(1))).toBeGreaterThan(4 * distance(move(0.2)))
  })

  it('never quite stops, even in silence', () => {
    expect(distance(move(0))).toBeGreaterThan(0)
  })

  it('kicks on the beat and swings the other way each time', () => {
    const moves = move(1)
    expect(Math.max(...moves.map(({ kick }) => kick))).toBeGreaterThan(0.6)
    const swings = [10, 11, 12, 13].map((beat) => Math.sign(moves[beat * 30 + 25].swing))
    expect(swings).toEqual([swings[0], -swings[0], swings[0], -swings[0]])
  })

  it('only drifts for someone who wants less motion', () => {
    const moves = move(1, true)
    expect(distance(moves)).toBeLessThan(distance(move(1)) / 4)
    for (const { kick, swing, rippleStrength } of moves) expect([kick, swing, rippleStrength]).toEqual([0, 0, 0])
  })
})
