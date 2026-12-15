import type { MusicLevels } from './musicLevels'

/**
 * How the picture moves. This is where the energy comes from, rather than flashing. It has limits too: bold patterns
 * passing a point more than about three times a second flicker, so check any faster movement by eye.
 */
export interface Motion {
  /** A clock that barely ticks in quiet passages and races in lively ones, leaping on on each beat. */
  phase: number
  /** A push towards the viewer on each beat, 0–1. */
  kick: number
  /** A sway that goes the other way on each beat, about -1 to 1. */
  swing: number
  /** How far out the last beat's shock wave has got (1 is the picture's shorter edge), and how strong it still is, 0–1. */
  ripple: number
  rippleStrength: number
}

export interface MotionFollower {
  /** `calmer` is for people who've asked their computer for less motion. */
  update(levels: MusicLevels, seconds: number, calmer: boolean): Motion
}

export function createMotion(): MotionFollower {
  // Starts partway in, where every effect has got going.
  const motion: Motion = { phase: 20, kick: 0, swing: 0, ripple: 0, rippleStrength: 0 }
  let lastBeat = 0
  let swingTo = 0
  let side = 1

  return {
    update({ beat, energy }, seconds, calmer) {
      if (calmer) {
        motion.phase += seconds * (0.05 + 0.3 * energy)
        return { ...motion, kick: 0, swing: 0, rippleStrength: 0 }
      }
      if (beat > lastBeat) {
        side = -side
        swingTo = side * beat
        motion.ripple = 0
        motion.rippleStrength = beat
      }
      lastBeat = beat
      motion.phase += seconds * (0.12 + 1.7 * energy ** 1.5 + 2.6 * beat)
      motion.kick += (beat - motion.kick) * (1 - Math.exp(-seconds / 0.03))
      // Without a beat to swing to, it comes back to rest.
      swingTo *= Math.exp(-seconds / 1.5)
      motion.swing += (swingTo - motion.swing) * (1 - Math.exp(-seconds / 0.16))
      motion.ripple += seconds * 2.6
      motion.rippleStrength *= Math.exp(-seconds / 0.3)
      return { ...motion }
    },
  }
}
