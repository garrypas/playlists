// Runs the built app with a throwaway profile and a generated 120 BPM song, shows every visual effect in turn, and
// saves two pictures of each, with its frame rate and how its brightness moved. The tests can't draw, so this is how to
// see a shader that won't compile, looks wrong or flashes. Your own playlists aren't touched.
//
//   npm run build && npx electron scripts/captureEffects.mjs [folder for the pictures]
//
// Exits with 1 if an effect's shader doesn't compile or the app can't be driven.

import { app, BrowserWindow, dialog } from 'electron'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'playlists-effects-'))
const folderArgument = process.argv[process.argv.findIndex((value) => value.endsWith('captureEffects.mjs')) + 1]
const pictures = folderArgument ? resolve(folderArgument) : mkdtempSync(join(tmpdir(), 'playlists-effects-pictures-'))
// Two seconds of the picture's brightness: long enough to count its flashes.
const BRIGHTNESS_SAMPLES = 40
const BRIGHTNESS_GAP_MS = 50

// A kick on every beat, a hi-hat between, and a chord: 60 seconds of 16-bit mono.
function writeSong(path) {
  const rate = 44100
  const samples = rate * 60
  const wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(36 + samples * 2, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++) {
    const time = i / rate
    const beat = time % 0.5
    const kick = 0.6 * Math.sin(2 * Math.PI * 55 * beat + 6 * Math.exp(-40 * beat)) * Math.exp(-9 * beat)
    const hat = 0.15 * (Math.random() - 0.5) * Math.exp(-40 * ((time + 0.25) % 0.5))
    const chord = 0.08 * (Math.sin(2 * Math.PI * 330 * time) + Math.sin(2 * Math.PI * 440 * time))
    wav.writeInt16LE(Math.round((kick + hat + chord) * 32767), 44 + i * 2)
  }
  writeFileSync(path, wav)
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms))

async function capture() {
  while (!BrowserWindow.getAllWindows()[0]) await wait(200)
  const window = BrowserWindow.getAllWindows()[0]
  const problems = []
  window.webContents.setAudioMuted(true)
  window.webContents.on('console-message', ({ message }) => {
    if (message.startsWith('SHADER ')) problems.push(message)
  })
  const run = (code) => window.webContents.executeJavaScript(code, true)
  // Waits for a button (by its accessible name) and clicks it.
  async function click(name) {
    for (let tries = 0; tries < 50; tries++) {
      const clicked = await run(`(() => {
        const button = [...document.querySelectorAll('button')].find((item) =>
          (item.getAttribute('aria-label') ?? item.textContent).trim().startsWith(${JSON.stringify(name)}) && !item.disabled)
        button?.click()
        return Boolean(button)
      })()`)
      if (clicked) return
      await wait(200)
    }
    throw new Error(`No "${name}" button to click.`)
  }
  const effectName = () => run(`document.querySelector('.effects-name').textContent`)
  const picture = async (file) => writeFileSync(join(pictures, file), (await window.webContents.capturePage()).toPNG())

  await click('Add songs')
  await click('Play')
  // The app doesn't report a shader that fails, so listen for it here.
  await run(`{
    const link = WebGLRenderingContext.prototype.linkProgram
    WebGLRenderingContext.prototype.linkProgram = function (program) {
      link.call(this, program)
      if (this.getProgramParameter(program, this.LINK_STATUS)) return
      const logs = this.getAttachedShaders(program).map((shader) => this.getShaderInfoLog(shader))
      console.log('SHADER ' + logs.join(' ') + this.getProgramInfoLog(program))
    }
  }; 0`)
  await click('Visual effects')

  const first = await effectName()
  for (let name = first, number = 1; number === 1 || name !== first; name = await effectName(), number++) {
    const file = `${String(number).padStart(2, '0')}-${name.toLowerCase().replaceAll(' ', '-')}`
    await run(`document.querySelector('audio[data-deck=live]').currentTime = 3`)
    await wait(3000)
    await picture(`${file}-a.png`)
    const area = await run(`(() => {
      const { x, y, width, height } = document.querySelector('#visual-effects').getBoundingClientRect()
      return { x: Math.ceil(x), y: Math.ceil(y), width: Math.floor(width), height: Math.floor(height) }
    })()`)
    const brightness = []
    const start = Date.now()
    for (let i = 0; i < BRIGHTNESS_SAMPLES; i++) {
      await wait(Math.max(0, start + i * BRIGHTNESS_GAP_MS - Date.now()))
      const pixels = (await window.webContents.capturePage(area)).resize({ width: 60 }).toBitmap()
      let total = 0
      for (let p = 0; p < pixels.length; p += 4) total += pixels[p] * 0.07 + pixels[p + 1] * 0.72 + pixels[p + 2] * 0.21
      brightness.push(Math.round(total / (pixels.length / 4)))
    }
    const frames = await run(`new Promise((done) => {
      const start = performance.now()
      let count = 0
      requestAnimationFrame(function next() {
        count++
        if (performance.now() - start < 1000) requestAnimationFrame(next)
        else done(count)
      })
    })`)
    await picture(`${file}-b.png`)
    console.log(`${name}: ${frames} fps, brightness (0–255) ${Math.min(...brightness)}–${Math.max(...brightness)} over 2 s: ${brightness.join(' ')}`)
    await click('Next effect')
    await wait(100)
  }
  for (const problem of problems) console.error(problem)
  console.log(`Pictures: ${pictures}`)
  return problems.length === 0
}

mkdirSync(pictures, { recursive: true })
writeSong(join(work, 'song.wav'))
// Before the app's own code runs, so it never opens the real database or a file dialog.
app.setPath('userData', join(work, 'profile'))
mkdirSync(join(work, 'profile'))
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [join(work, 'song.wav')] })
// Always the built window, even if a dev server's address was left in the environment.
delete process.env.ELECTRON_RENDERER_URL
createRequire(import.meta.url)(join(repo, 'out/main/index.js'))

app.whenReady().then(async () => {
  let worked = false
  try {
    worked = await capture()
  } catch (error) {
    console.error(error)
  }
  // Last of all. The closing app may still write a little of its profile back, which the system clears with its temp files.
  process.on('exit', () => rmSync(work, { recursive: true, force: true }))
  app.exit(worked ? 0 : 1)
})
