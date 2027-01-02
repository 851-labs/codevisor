import { RATE } from "./sound.mjs"

export const TONE_HZ = 400
const SETTLED = RATE / 2

function loudestAt(heard, from) {
  let best = from
  for (let i = from; i < heard.length; i++) if (Math.abs(heard[i]) > Math.abs(heard[best])) best = i
  return best
}

export function loopMs(heard) {
  const first = loudestAt(heard, 0)
  const again = loudestAt(heard, first + RATE / 200)
  const comesBack = Math.abs(heard[again]) > 0.1 * Math.abs(heard[first])
  return comesBack ? ((again - first) * 1000) / RATE : Number.POSITIVE_INFINITY
}

export function breaksIn(heard) {
  const loudest = Math.abs(heard[loudestAt(heard, SETTLED)])
  const turn = 2 * Math.cos((2 * Math.PI * TONE_HZ) / RATE)
  const first = heard.findIndex((sample) => Math.abs(sample) > loudest / 2) + SETTLED
  let breaks = 0
  let last = -RATE
  for (let i = first; i + 1 < heard.length - SETTLED; i++) {
    const off = Math.abs(heard[i + 1] - turn * heard[i] + heard[i - 1])
    if (off > 0.1 * loudest && i - last > RATE / 100) {
      breaks += 1
      last = i
    }
  }
  return loudest > 0.01 ? breaks : Number.POSITIVE_INFINITY
}
