import { EFFECTS, SHADER_END, SHADER_START, VERTEX_SHADER } from './effects'
import type { Motion } from './motion'
import type { MusicLevels } from './musicLevels'

/** How many samples of the sound wave the effects can see. */
export const WAVE_SAMPLES = 256
/** The most pixels drawn per frame; bigger pictures are drawn smaller and stretched, so any computer keeps up. */
const MAX_PIXELS = 1_600_000

export interface EffectsRenderer {
  /**
   * Draws the next frame: one effect, or two with `share` (0–1) of the second over the first. `wave` holds
   * `WAVE_SAMPLES` values from -1 to 1.
   */
  draw(
    effects: { first: number; second: number | null; share: number },
    inputs: MusicLevels & Motion & { seconds: number },
    wave: Float32Array,
  ): void
  dispose(): void
}

/** Draws effects on a canvas with WebGL. Returns null where that isn't available. */
export function createEffectsRenderer(canvas: HTMLCanvasElement): EffectsRenderer | null {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false })
  if (!gl) return null

  function shader(type: number, source: string): WebGLShader {
    const result = gl!.createShader(type)!
    gl!.shaderSource(result, source)
    gl!.compileShader(result)
    return result
  }

  const vertex = shader(gl.VERTEX_SHADER, VERTEX_SHADER)
  function program(body: string): WebGLProgram | null {
    const result = gl!.createProgram()!
    const fragment = shader(gl!.FRAGMENT_SHADER, body)
    gl!.attachShader(result, vertex)
    gl!.attachShader(result, fragment)
    gl!.bindAttribLocation(result, 0, 'corner')
    gl!.linkProgram(result)
    gl!.deleteShader(fragment)
    return gl!.getProgramParameter(result, gl!.LINK_STATUS) ? result : null
  }

  function texture(): WebGLTexture {
    const result = gl!.createTexture()!
    gl!.bindTexture(gl!.TEXTURE_2D, result)
    for (const side of [gl!.TEXTURE_WRAP_S, gl!.TEXTURE_WRAP_T]) gl!.texParameteri(gl!.TEXTURE_2D, side, gl!.CLAMP_TO_EDGE)
    for (const way of [gl!.TEXTURE_MIN_FILTER, gl!.TEXTURE_MAG_FILTER]) gl!.texParameteri(gl!.TEXTURE_2D, way, gl!.LINEAR)
    return result
  }

  const show = program(
    'precision mediump float; uniform sampler2D first, second; uniform vec2 size; uniform float share;' +
      'void main() { vec2 p = gl_FragCoord.xy / size;' +
      ' gl_FragColor = vec4(mix(texture2D(first, p).rgb, texture2D(second, p).rgb, share), 1.0); }',
  )
  if (!show) return null
  // Compiled the first time each effect is shown.
  const programs = new Map<number, WebGLProgram | null>()

  // One triangle that covers the whole picture.
  const corners = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, corners)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

  // Each effect being shown keeps two frames of its own, so each new one can be drawn from the one before, and two
  // effects can be mixed without their trails running into each other.
  type Frame = { texture: WebGLTexture; target: WebGLFramebuffer }
  const shown = new Map<number, Frame[]>()
  const soundWave = texture()
  const waveBytes = new Uint8Array(WAVE_SAMPLES)
  let width = 0
  let height = 0

  function framesFor(effect: number): Frame[] {
    let frames = shown.get(effect)
    if (!frames) {
      frames = [0, 1].map(() => {
        const frame = { texture: texture(), target: gl!.createFramebuffer()! }
        gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, width, height, 0, gl!.RGBA, gl!.UNSIGNED_BYTE, null)
        gl!.bindFramebuffer(gl!.FRAMEBUFFER, frame.target)
        gl!.framebufferTexture2D(gl!.FRAMEBUFFER, gl!.COLOR_ATTACHMENT0, gl!.TEXTURE_2D, frame.texture, 0)
        return frame
      })
      shown.set(effect, frames)
    }
    return frames
  }

  function forget(effect: number): void {
    for (const frame of shown.get(effect) ?? []) {
      gl!.deleteTexture(frame.texture)
      gl!.deleteFramebuffer(frame.target)
    }
    shown.delete(effect)
  }

  function fitToCanvas(): void {
    const ratio = window.devicePixelRatio || 1
    const wide = Math.max(1, canvas.clientWidth * ratio)
    const high = Math.max(1, canvas.clientHeight * ratio)
    const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (wide * high)))
    const newWidth = Math.max(1, Math.round(wide * scale))
    const newHeight = Math.max(1, Math.round(high * scale))
    if (newWidth === width && newHeight === height) return
    canvas.width = width = newWidth
    canvas.height = height = newHeight
    gl!.viewport(0, 0, width, height)
    // Frames of the old size can't be reused.
    for (const effect of [...shown.keys()]) forget(effect)
  }

  function useTexture(using: WebGLProgram, name: string, unit: number, from: WebGLTexture): void {
    gl!.activeTexture(gl!.TEXTURE0 + unit)
    gl!.bindTexture(gl!.TEXTURE_2D, from)
    gl!.uniform1i(gl!.getUniformLocation(using, name), unit)
  }

  function paint(using: WebGLProgram, target: WebGLFramebuffer | null): void {
    gl!.bindFramebuffer(gl!.FRAMEBUFFER, target)
    gl!.uniform2f(gl!.getUniformLocation(using, 'size'), width, height)
    gl!.drawArrays(gl!.TRIANGLES, 0, 3)
  }

  // Draws an effect's next frame off screen and returns it.
  function nextFrame(effect: number, inputs: Record<string, number>): WebGLTexture {
    const frames = framesFor(effect)
    if (!programs.has(effect)) programs.set(effect, program(SHADER_START + EFFECTS[effect].shader + SHADER_END))
    const drawing = programs.get(effect)
    if (!drawing) return frames[0].texture
    gl!.useProgram(drawing)
    for (const [name, value] of Object.entries(inputs)) gl!.uniform1f(gl!.getUniformLocation(drawing, name), value)
    useTexture(drawing, 'lastFrame', 0, frames[0].texture)
    useTexture(drawing, 'soundWave', 1, soundWave)
    paint(drawing, frames[1].target)
    frames.reverse()
    return frames[0].texture
  }

  return {
    draw({ first, second, share }, inputs, wave) {
      fitToCanvas()
      for (const effect of [...shown.keys()]) if (effect !== first && effect !== second) forget(effect)
      for (let i = 0; i < WAVE_SAMPLES; i++) waveBytes[i] = Math.min(255, Math.max(0, Math.round((wave[i] + 1) * 127.5)))
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, soundWave)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, WAVE_SAMPLES, 1, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, waveBytes)

      const under = nextFrame(first, { ...inputs })
      const over = second === null ? under : nextFrame(second, { ...inputs })
      gl.useProgram(show)
      useTexture(show, 'first', 0, under)
      useTexture(show, 'second', 1, over)
      gl.uniform1f(gl.getUniformLocation(show, 'share'), second === null ? 0 : share)
      paint(show, null)
    },
    // Frees what was made, but not the canvas's WebGL itself: the same canvas can be given a new renderer.
    dispose() {
      for (const effect of [...shown.keys()]) forget(effect)
      gl.deleteTexture(soundWave)
      gl.deleteBuffer(corners)
      gl.deleteShader(vertex)
      gl.deleteProgram(show)
      for (const made of programs.values()) gl.deleteProgram(made)
    },
  }
}
