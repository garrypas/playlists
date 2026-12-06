import { spawn } from 'node:child_process'
import { ffmpegPath } from './audioDecoding'

// ffmpeg reports this (its gate) for silence; nothing quieter can be measured.
const SILENCE_LUFS = -70

// Songs are measured while the window waits, so a file ffmpeg gets stuck on is given up after this long (a two-hour
// mix takes well under a minute) and left for the background scanner.
const MEASURE_TIMEOUT_MS = 120_000

/** The integrated loudness of `text` from ffmpeg's ebur128 summary, in LUFS, or undefined if it isn't there. */
function parseIntegratedLoudness(text: string): number | undefined {
  const summary = text.slice(text.lastIndexOf('Summary:'))
  const match = /Integrated loudness:\s*I:\s*(-?[\d.]+|-inf)\s*LUFS/.exec(summary)
  if (!match) return undefined
  const value = Number(match[1])
  return Number.isFinite(value) ? value : -Infinity
}

/**
 * Measures how loud a song is over its whole length (integrated loudness, EBU R128 / ITU-R BS.1770, in LUFS) with
 * ffmpeg. Undefined for silence. Throws if the file is missing or can't be decoded, or measuring takes longer than
 * `timeoutMs`.
 */
export function measureLoudness(filePath: string, timeoutMs = MEASURE_TIMEOUT_MS): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    // prettier-ignore
    const ffmpeg = spawn(ffmpegPath(), [
      '-nostdin', '-hide_banner', '-nostats',
      '-i', filePath,
      '-vn', '-af', 'ebur128=framelog=quiet',
      '-f', 'null', '-',
    ])
    let output = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      ffmpeg.kill()
    }, timeoutMs)
    ffmpeg.stdout.resume()
    ffmpeg.stderr.on('data', (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-4000)
    })
    ffmpeg.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    ffmpeg.on('close', (code) => {
      clearTimeout(timer)
      if (timedOut) return reject(new Error('Measuring loudness took too long.'))
      const loudness = parseIntegratedLoudness(output)
      if (code !== 0 || loudness === undefined) {
        return reject(new Error(code !== 0 ? `ffmpeg exited with code ${code}.` : 'No loudness was measured.'))
      }
      resolve(loudness <= SILENCE_LUFS ? undefined : Math.round(loudness * 10) / 10)
    })
  })
}
