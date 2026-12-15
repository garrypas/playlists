import { EFFECTS } from './effects'

/** Where DJ mode has got to in mixing one song into the next. */
export interface MixMoment {
  /** 0 when the mix starts to be heard, 1 when it's over. */
  progress: number
  /** Beats since it started, and how long each lasts (seconds); null when there's no beat to count. */
  beats: { count: number; seconds: number } | null
}

/** Cuts come no faster than this (seconds), for the same reason as `MIN_BEAT_GAP`. */
const MIN_CUT_GAP = 0.35
/** Which beats of each four show the incoming effect: more of them as the mix goes on. */
const CUTS = [
  { until: 0.4, beats: [3] },
  { until: 0.65, beats: [1, 3] },
  { until: 1, beats: [1, 2, 3] },
]

const smooth = (from: number, to: number, value: number): number => {
  const x = Math.min(1, Math.max(0, (value - from) / (to - from)))
  return x * x * (3 - 2 * x)
}

/**
 * How much of the incoming effect to show (0–1) during a mix: a fade from one to the other, with cuts back and forth
 * on the beat through the middle. The first and last eighth only fade. `calmer` leaves the cuts out.
 */
export function mixShare({ progress, beats }: MixMoment, calmer = false): number {
  const fade = smooth(0, 1, progress)
  if (!beats || calmer || beats.count === 0) return fade
  const length = beats.seconds < MIN_CUT_GAP ? 2 : 1
  const step = Math.floor(beats.count / length)
  // Decided by where the mix was when this beat began, so the pattern only ever changes on a beat.
  const begun = progress * ((step * length) / beats.count)
  if (begun < 0.125) return fade
  const showIncoming = CUTS.find(({ until }) => begun <= until)?.beats.includes(step % 4) ?? true
  return showIncoming ? fade + (1 - fade) * 0.85 : fade * (0.15 + 0.85 * smooth(0.8, 0.95, progress))
}

/**
 * How brightly to flash a beat (0–1). Not at all during a mix with cuts: the cuts and the beats heard can fall at
 * different moments, and together they'd flash more than three times a second.
 */
export function beatFlash(beat: number, moment: MixMoment | null): number {
  return moment?.beats ? 0 : beat
}

/** Any effect but this one. */
export function anotherEffect(current: number): number {
  return (current + 1 + Math.floor(Math.random() * (EFFECTS.length - 1))) % EFFECTS.length
}
