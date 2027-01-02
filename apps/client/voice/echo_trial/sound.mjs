import { execFileSync } from "node:child_process"

export const RATE = 16_000
export const WINDOW = 512
export const HOP = 256

export function read(path) {
  const raw = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", path, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"],
    { maxBuffer: 2 ** 30 }
  )
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
}

export function transform(re, im) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    for (let k = 0; k < size / 2; k++) {
      const turn = (-2 * Math.PI * k) / size
      const [c, s] = [Math.cos(turn), Math.sin(turn)]
      for (let i = k; i < n; i += size) {
        const j = i + size / 2
        const [x, y] = [re[j] * c - im[j] * s, re[j] * s + im[j] * c]
        re[j] = re[i] - x
        im[j] = im[i] - y
        re[i] += x
        im[i] += y
      }
    }
  }
}

export function correlation(a, b) {
  const n = 2 ** Math.ceil(Math.log2(a.length + b.length))
  const [ar, ai, br, bi] = Array.from({ length: 4 }, () => new Float64Array(n))
  ar.set(a)
  br.set(b)
  transform(ar, ai)
  transform(br, bi)
  for (let i = 0; i < n; i++) {
    const [x, y] = [ar[i] * br[i] + ai[i] * bi[i], ai[i] * br[i] - ar[i] * bi[i]]
    ar[i] = x
    ai[i] = -y
  }
  transform(ar, ai)
  return (lag) => ar[((lag % n) + n) % n] / n
}

export function bestLag(at, from, to, rate = (x) => Math.abs(x)) {
  let best = from
  for (let lag = from; lag <= to; lag++) if (rate(at(lag)) > rate(at(best))) best = lag
  return best
}

export const loudness = (x, from = 0, to = x.length) => {
  let sum = 0
  for (let i = Math.max(from, 0); i < Math.min(to, x.length); i++) sum += x[i] ** 2
  return Math.sqrt(sum / Math.max(to - from, 1))
}

export function envelope(x) {
  const step = RATE / 100
  const out = Float32Array.from({ length: Math.floor(x.length / step) }, (_, k) =>
    loudness(x, k * step, (k + 1) * step)
  )
  const mean = out.reduce((sum, v) => sum + v, 0) / out.length
  return out.map((v) => v - mean)
}

const HANN = Float64Array.from(
  { length: WINDOW },
  (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW)
)

export function spectrum(x, from) {
  const re = Float64Array.from(HANN, (h, i) => h * (x[from + i] ?? 0))
  const im = new Float64Array(WINDOW)
  transform(re, im)
  return { re, im }
}
