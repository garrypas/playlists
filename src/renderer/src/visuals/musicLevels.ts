// Turns the spectrum of what's playing into the few numbers the visual effects move to: how strong the lows, mids and
// highs are, how lively the passage is, and a pulse on each beat. Everything is judged against the loudest the music
// has been lately, so a quietly mastered song still fills the screen, and a quiet passage in a loud one calms it.

export interface MusicLevels {
  /** Strength of the lows, mids and highs, 0–1, smoothed so fast music doesn't flicker them. */
  bass: number
  mid: number
  treble: number
  /** How lively the passage is, 0–1. Moves over a second or so, so quiet passages ease the effects off. */
  energy: number
  /** Jumps up on a beat (higher in livelier passages) and fades before the next, 0–1. */
  beat: number
}

export interface MusicFollower {
  /**
   * Takes the latest spectrum (decibels per bin, as from `getFloatFrequencyData`), each bin's width in Hz, the player's
   * volume (0–1, undone so turning the music down doesn't dull the effects), and the seconds since the last call.
   */
  update(spectrum: Float32Array, binWidth: number, volume: number, seconds: number): MusicLevels
}

/**
 * The shortest time between two beat pulses (seconds). More than three flashes a second can trigger seizures in people
 * with photosensitive epilepsy, so this must stay above a third of a second. Faster music pulses on every other beat.
 */
export const MIN_BEAT_GAP = 0.35

const BANDS = { bass: [30, 150], mid: [150, 2500], treble: [2500, 12000] } as const
type Band = keyof typeof BANDS
const BAND_NAMES = Object.keys(BANDS) as Band[]

/** Below this (dB), it's silence however quiet the music has been. */
const SILENCE_DB = -62
/** How fast the remembered loudest level sinks (dB a second): slow enough that a breakdown still counts as quiet. */
const PEAK_FALL = 0.15
/** How far below the loudest level a band reads zero, and a whole passage reads calm (dB). */
const BAND_RANGE = 26
const PASSAGE_RANGE = 18
/**
 * How quickly a band's level rises and falls (seconds). They light parts of the picture, so they're slow enough that fast
 * drums or hi-hats hold them up rather than flickering them; only `beat`, which is limited, is sharp.
 */
const BAND_RISE = 0.1
const BAND_FALL = 0.7
/** How far a band must jump above where it just was to be a beat, as a share of its loudest. */
const BEAT_JUMP: Partial<Record<Band, number>> = { bass: 0.22, mid: 0.4 }

const clamp = (value: number): number => Math.min(1, Math.max(0, value))
/** How much of the way to a new value to move in `seconds`, when it takes about `time` to get there. */
const approach = (seconds: number, time: number): number => 1 - Math.exp(-seconds / time)

export function createMusicFollower(): MusicFollower {
  const levels: MusicLevels = { bass: 0, mid: 0, treble: 0, energy: 0, beat: 0 }
  const peaks: Record<Band | 'all', number> = { bass: SILENCE_DB, mid: SILENCE_DB, treble: SILENCE_DB, all: SILENCE_DB }
  // Each band's recent loudness (amplitude), which a beat has to jump above.
  const recent: Record<Band, number> = { bass: 0, mid: 0, treble: 0 }
  // Power averaged over a beat or so, so the gaps between drum hits don't read as quiet.
  let passagePower = 0
  let sinceBeat = MIN_BEAT_GAP

  // Where a level sits between `range` below the loudest lately (0) and the loudest (1).
  function relative(name: Band | 'all', db: number, range: number, seconds: number): number {
    peaks[name] = Math.max(db, peaks[name] - PEAK_FALL * seconds, SILENCE_DB)
    return db <= SILENCE_DB ? 0 : clamp(1 + (db - peaks[name]) / range)
  }

  return {
    update(spectrum, binWidth, volume, seconds) {
      const undoVolume = volume > 0 ? 1 / volume ** 2 : 0
      let total = 0
      let onBeat = false
      for (const name of BAND_NAMES) {
        const [from, to] = BANDS[name]
        let power = 0
        const last = Math.min(spectrum.length - 1, Math.floor(to / binWidth))
        for (let bin = Math.ceil(from / binWidth); bin <= last; bin++) power += 10 ** (spectrum[bin] / 10)
        power *= undoVolume
        total += power
        const target = relative(name, 10 * Math.log10(power), BAND_RANGE, seconds)
        levels[name] += (target - levels[name]) * approach(seconds, target > levels[name] ? BAND_RISE : BAND_FALL)

        const amplitude = Math.sqrt(power)
        const jump = BEAT_JUMP[name]
        const audible = target > 0
        if (jump && audible && amplitude - recent[name] > jump * 10 ** (peaks[name] / 20)) onBeat = true
        recent[name] += (amplitude - recent[name]) * approach(seconds, 0.09)
      }
      passagePower += (total - passagePower) * approach(seconds, 0.5)
      const passage = relative('all', 10 * Math.log10(passagePower), PASSAGE_RANGE, seconds)
      levels.energy += (passage - levels.energy) * approach(seconds, passage > levels.energy ? 0.5 : 1.4)

      sinceBeat += seconds
      levels.beat *= Math.exp(-seconds / 0.16)
      if (onBeat && sinceBeat >= MIN_BEAT_GAP) {
        sinceBeat = 0
        levels.beat = 0.25 + 0.75 * levels.energy
      }
      return { ...levels }
    },
  }
}
