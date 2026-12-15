import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Dices, Maximize2, Minimize2, X } from 'lucide-react'
import { anotherEffect, beatFlash, mixShare, type MixMoment } from './visuals/blend'
import { EFFECTS } from './visuals/effects'
import { createEffectsRenderer, WAVE_SAMPLES } from './visuals/effectsRenderer'
import { createMotion } from './visuals/motion'
import { createMusicFollower } from './visuals/musicLevels'

const EFFECT_KEY = 'visualEffect'
const RANDOM_KEY = 'visualEffectRandom'
/** How quickly one effect gives way to another (seconds, roughly): when changed by hand or with the song, and in a mix. */
const CHANGE_TIME = 0.3
const CUT_TIME = 0.05
/** How long the controls stay up in full screen after the pointer or a key last moved (ms). */
const CONTROLS_HIDE_MS = 2500

// The effect shown last time, or the first one.
function savedEffect(): number {
  try {
    return Math.max(0, EFFECTS.findIndex((effect) => effect.id === localStorage.getItem(EFFECT_KEY)))
  } catch {
    return 0
  }
}

function savedRandom(): boolean {
  try {
    return localStorage.getItem(RANDOM_KEY) === 'on'
  } catch {
    return false
  }
}

interface VisualEffectsProps {
  /** The current song's file, and the file DJ mode is mixing in while a mix can be heard. */
  song: string | undefined
  mixingInto: string | null
  /** Where that mix has got to right now; null when there isn't one. Read every frame. */
  mixMoment: () => MixMoment | null
  /** Hears everything that's playing; null if the platform can't, and the effects just drift. */
  analyser: AnalyserNode | null
  /** The volume as heard, 0–1 (0 while muted). */
  volume: number
  fullScreen: boolean
  onFullScreenChange: (fullScreen: boolean) => void
  onClose: () => void
}

// Kaleidoscope-like pictures that move with the music, in a panel under the top bar or filling the screen.
export function VisualEffects({
  song,
  mixingInto,
  mixMoment,
  analyser,
  volume,
  fullScreen,
  onFullScreenChange,
  onClose,
}: VisualEffectsProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [effect, setEffect] = useState(savedEffect)
  const [random, setRandom] = useState(savedRandom)
  // In Random, the effect a DJ mix is bringing in with the next song.
  const [incoming, setIncoming] = useState<number | null>(null)
  // The song the effect was last settled for.
  const settledFor = useRef(song)
  const [unavailable, setUnavailable] = useState(false)
  const [controlsShown, setControlsShown] = useState(true)
  // What the drawing loop reads each frame, so changing them doesn't restart it.
  const latest = useRef({ effect, incoming, volume, mixMoment })
  latest.current = { effect, incoming, volume, mixMoment }
  // Halfway through a mix, when the next song takes over, its effect does too.
  const shown = incoming !== null && song === mixingInto ? incoming : effect

  function step(by: 1 | -1): void {
    setEffect((shown + by + EFFECTS.length) % EFFECTS.length)
    // Choosing by hand during a mix stands for the song being mixed in.
    if (mixingInto !== null) settledFor.current = mixingInto
    setIncoming(null)
  }
  const stepRef = useRef(step)
  stepRef.current = step

  // Random: another effect for each new song. In a DJ mix it comes in with the song, and stays if the song does.
  useEffect(() => {
    if (mixingInto !== null) {
      if (random && incoming === null && settledFor.current !== mixingInto) setIncoming(anotherEffect(effect))
      else if (!random) setIncoming(null)
      return
    }
    if (song !== settledFor.current) {
      settledFor.current = song
      if (incoming !== null) setEffect(incoming)
      else if (random) setEffect(anotherEffect(effect))
    }
    setIncoming(null)
  }, [song, mixingInto, random])

  useEffect(() => {
    try {
      localStorage.setItem(RANDOM_KEY, random ? 'on' : 'off')
    } catch {
      // Not remembering Random is fine.
    }
  }, [random])

  useEffect(() => {
    try {
      localStorage.setItem(EFFECT_KEY, EFFECTS[effect].id)
    } catch {
      // Not remembering the effect is fine.
    }
  }, [effect])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let renderer = createEffectsRenderer(canvas)
    if (!renderer) return setUnavailable(true)
    // The graphics card can drop everything (e.g. after sleep); start afresh when it comes back.
    const lose = (event: Event): void => {
      event.preventDefault()
      renderer = null
    }
    const restore = (): void => {
      renderer = createEffectsRenderer(canvas)
    }
    canvas.addEventListener('webglcontextlost', lose)
    canvas.addEventListener('webglcontextrestored', restore)

    const calmer = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const follower = createMusicFollower()
    const spectrum = new Float32Array(analyser?.frequencyBinCount ?? 0).fill(-Infinity)
    const sound = new Float32Array(analyser?.fftSize ?? 0)
    const wave = new Float32Array(WAVE_SAMPLES)
    const motion = createMotion()
    let wavePeak = 0.1
    // How much of each effect shows. Only the two strongest are drawn.
    const shares = EFFECTS.map((_, index): number => (index === latest.current.effect ? 1 : 0))
    let last = performance.now()
    let frame = requestAnimationFrame(function draw(now) {
      frame = requestAnimationFrame(draw)
      const seconds = Math.min(0.1, Math.max(0.001, (now - last) / 1000))
      last = now
      const heard = latest.current.volume
      analyser?.getFloatFrequencyData(spectrum)
      analyser?.getFloatTimeDomainData(sound)
      const levels = follower.update(spectrum, analyser ? analyser.context.sampleRate / analyser.fftSize : 1, heard, seconds)
      // Like the levels, the wave is drawn relative to how loud it's been, so the volume doesn't flatten it.
      wavePeak = Math.max(0.02, wavePeak * Math.exp(-seconds / 8))
      for (let i = 0; i < WAVE_SAMPLES && sound.length; i++) {
        wave[i] = heard > 0 ? sound[i * 2] / heard : 0
        wavePeak = Math.max(wavePeak, Math.abs(wave[i]))
      }
      for (let i = 0; i < WAVE_SAMPLES; i++) wave[i] *= levels.energy / wavePeak
      const calm = calmer?.matches ?? false
      if (calm) levels.beat = 0

      const { effect: settled, incoming: arriving } = latest.current
      const moment = arriving === null ? null : latest.current.mixMoment()
      const arrived = moment ? mixShare(moment, calm) : 0
      const speed = 1 - Math.exp(-seconds / (moment?.beats && !calm ? CUT_TIME : CHANGE_TIME))
      shares.forEach((share, index) => {
        const target = index === arriving ? arrived : index === settled ? 1 - arrived : 0
        shares[index] = Math.abs(target - share) < 0.004 ? target : share + (target - share) * speed
      })
      const [first, second] = shares.map((share, index) => ({ share, index })).sort((a, b) => b.share - a.share)
      renderer?.draw(
        {
          first: first.index,
          // Both effects of a mix keep being drawn, so their trails are there when it cuts to them.
          second: second.share > 0 ? second.index : null,
          share: second.share / (first.share + second.share),
        },
        // The movement still follows every beat.
        { ...levels, ...motion.update(levels, seconds, calm), beat: beatFlash(levels.beat, moment), seconds },
        wave,
      )
    })
    return () => {
      cancelAnimationFrame(frame)
      canvas.removeEventListener('webglcontextlost', lose)
      canvas.removeEventListener('webglcontextrestored', restore)
      renderer?.dispose()
    }
  }, [analyser])

  // In full screen: ←/→ change the effect, Esc goes back to the panel, and the controls hide until something moves.
  const fullScreenChange = useRef(onFullScreenChange)
  fullScreenChange.current = onFullScreenChange
  useEffect(() => {
    setControlsShown(true)
    if (!fullScreen) return
    let timer: ReturnType<typeof setTimeout>
    function wake(): void {
      setControlsShown(true)
      clearTimeout(timer)
      timer = setTimeout(() => setControlsShown(false), CONTROLS_HIDE_MS)
    }
    function handleKey(event: KeyboardEvent): void {
      wake()
      if (event.key === 'Escape') fullScreenChange.current(false)
      else if (event.key === 'ArrowRight') stepRef.current(1)
      else if (event.key === 'ArrowLeft') stepRef.current(-1)
    }
    wake()
    window.addEventListener('keydown', handleKey)
    window.addEventListener('pointermove', wake)
    window.addEventListener('pointerdown', wake)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', handleKey)
      window.removeEventListener('pointermove', wake)
      window.removeEventListener('pointerdown', wake)
    }
  }, [fullScreen])

  const { name } = EFFECTS[shown]
  return (
    <section
      id="visual-effects"
      className={`effects-panel ${fullScreen ? 'effects-full-screen' : ''} ${controlsShown ? '' : 'effects-idle'}`}
      aria-label="Visual effects"
    >
      {unavailable ? (
        <p className="effects-unavailable">
          Visual effects need graphics acceleration, which isn’t available on this computer.
        </p>
      ) : (
        <canvas ref={canvasRef} className="effects-canvas" role="img" aria-label={`${name} moving with the music`} />
      )}
      <div className="effects-controls">
        <div className="effects-picker">
          <button className="icon-button" aria-label="Previous effect" title="Previous effect" onClick={() => step(-1)}>
            <ChevronLeft size={18} />
          </button>
          <span className="effects-name" role="status">
            {name}
          </span>
          <button className="icon-button" aria-label="Next effect" title="Next effect" onClick={() => step(1)}>
            <ChevronRight size={18} />
          </button>
          <button
            className={`icon-button ${random ? 'effects-button-on' : ''}`}
            aria-label="Random"
            aria-pressed={random}
            title={random ? 'Stop changing effect with each song' : 'Random: change effect with each song'}
            onClick={() => setRandom(!random)}
          >
            <Dices size={17} />
          </button>
        </div>
        <div className="effects-picker">
          <button
            className="icon-button"
            aria-label={fullScreen ? 'Exit full screen' : 'Full screen'}
            title={fullScreen ? 'Exit full screen (Esc)' : 'Full screen'}
            onClick={() => onFullScreenChange(!fullScreen)}
          >
            {fullScreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
          <button
            className="icon-button"
            aria-label="Close visual effects"
            title="Close visual effects"
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </div>
      </div>
    </section>
  )
}
