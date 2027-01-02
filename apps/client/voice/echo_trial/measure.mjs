import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
  bestLag,
  correlation,
  envelope,
  HOP,
  loudness,
  RATE,
  read,
  spectrum,
  WINDOW
} from "./sound.mjs"

const BANDS = [150, 300, 500, 750, 1000, 1400, 1900, 2500, 3200, 4000, 5000, 6500].map((hz) =>
  Math.round((hz * WINDOW) / RATE)
)
const BLOCK = 2 * RATE
const NEARLY_LOST = 10 ** (-15 / 20)
const db = (ratio) => 20 * Math.log10(Math.max(ratio, 1e-6))

export function follow(heard, words) {
  const step = RATE / 100
  const coarse = correlation(envelope(heard), envelope(words))
  const middle =
    bestLag(coarse, -Math.floor(words.length / step), Math.floor(heard.length / step), (x) => x) *
    step
  const lags = []
  let last = middle
  for (let from = 0; from + BLOCK <= words.length; from += BLOCK) {
    const part = words.subarray(from, from + BLOCK)
    if (loudness(part) < 0.3 * loudness(words)) {
      lags.push(last)
      continue
    }
    const reach = 0.05 * RATE
    const start = from + last - reach
    const there = Float32Array.from({ length: BLOCK + 2 * reach }, (_, i) => heard[start + i] ?? 0)
    last += bestLag(correlation(there, part), 0, 2 * reach) - reach
    lags.push(last)
  }
  return (at) => lags[Math.min(Math.floor(at / BLOCK), lags.length - 1)]
}

export function kept(heard, words, lagAt) {
  const frames = []
  for (let at = 0; at + WINDOW <= words.length; at += HOP) {
    const [x, p] = [spectrum(heard, at + lagAt(at)), spectrum(words, at)]
    let [same, all] = [0, 1e-9]
    for (let b = 0; b + 1 < BANDS.length; b++) {
      let [re, im] = [0, 0]
      for (let k = BANDS[b]; k < BANDS[b + 1]; k++) {
        re += x.re[k] * p.re[k] + x.im[k] * p.im[k]
        im += x.im[k] * p.re[k] - x.re[k] * p.im[k]
        all += p.re[k] ** 2 + p.im[k] ** 2
      }
      same += Math.hypot(re, im)
    }
    frames.push({ at, share: same / all, energy: all })
  }
  return frames
}

const level = (x, at) => loudness(x, at, at + WINDOW)

export function compare({ words, alone, run }) {
  const alonePlace = follow(alone.sent, words)
  const reference = kept(alone.sent, words, alonePlace)
  const place = follow(run.sent, words)
  const inRoom = follow(run.microphone, words)
  const now = kept(run.sent, words, place)
  const usual = loudness(words)
  const botUsual = loudness(run.played)
  const speaks = (at) => level(words, at) > 0.3 * usual
  const quietAround = (at) => loudness(words, at - 0.3 * RATE, at + 0.3 * RATE) < 0.02 * usual
  const botSpeaks = (at) => level(run.played, at + inRoom(at)) > 0.3 * botUsual
  const gain = Math.sqrt(mean(reference.filter((f) => speaks(f.at)).map((f) => f.share ** 2)))

  const both = now
    .map((f, i) => ({ ...f, before: reference[i].share }))
    .filter((f) => speaks(f.at) && botSpeaks(f.at))
  const wanted = both.reduce((sum, f) => sum + f.energy * f.before ** 2, 0)
  const got = both.reduce((sum, f) => sum + f.energy * Math.min(f.share, 4 * f.before) ** 2, 0)
  const botAlone = now.filter((f) => quietAround(f.at) && botSpeaks(f.at))
  const echo = Math.sqrt(mean(botAlone.map((f) => level(run.microphone, f.at + inRoom(f.at)) ** 2)))
  const left = Math.sqrt(mean(botAlone.map((f) => level(run.sent, f.at + place(f.at)) ** 2)))
  return {
    echoAgainstPerson: db(echo / usual),
    echoDown: db(echo / (left / gain)),
    person: db(Math.sqrt(got / wanted)),
    nearlyLost: both.filter((f) => f.share < NEARLY_LOST * f.before).length,
    moments: both.length
  }
}

const mean = (values) => values.reduce((sum, v) => sum + v, 0) / Math.max(values.length, 1)

function load(folder) {
  const sounds = ["sent", "played", "microphone"].map((name) => [
    name,
    read(join(folder, `${name}.wav`))
  ])
  return Object.fromEntries(sounds)
}

function main([sounds, ...apps]) {
  if (!sounds || apps.length === 0) {
    console.error(
      "usage: node measure.mjs SOUNDS APP...\nEach APP is a folder with alone, loud and quiet, and each of those has sent.wav, played.wav and microphone.wav."
    )
    process.exitCode = 2
    return
  }
  const words = read(join(sounds, "person.wav"))
  for (const app of apps) {
    const alone = load(join(app, "alone"))
    for (const echo of ["loud", "quiet"].filter((name) => existsSync(join(app, name)))) {
      const r = compare({ words, alone, run: load(join(app, echo)) })
      const share = ((100 * r.nearlyLost) / Math.max(r.moments, 1)).toFixed(0)
      console.log(
        `${app} ${echo}: the echo is at ${r.echoAgainstPerson.toFixed(1)} dB of the person and goes down by ${r.echoDown.toFixed(1)} dB. ` +
          `While both speak, the person loses ${(-r.person).toFixed(1)} dB and ${share} % of ${r.moments} moments nearly all.`
      )
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2))
