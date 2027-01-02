export const DICTATION_SAMPLE_RATE = 24_000
export const PAUSE_MS = 600

const BYTES_PER_SAMPLE = 2
const LOUD_ENOUGH = 0.012

export interface SpeechTurns {
  readonly heard: (pcm: Buffer) => "speaking" | "paused"
  readonly isOpen: () => boolean
  readonly close: () => void
}

export const makeSpeechTurns = (): SpeechTurns => {
  let quietMs: number | undefined

  return {
    heard: (pcm) => {
      if (loudness(pcm) >= LOUD_ENOUGH) quietMs = 0
      else if (quietMs !== undefined) quietMs += durationMs(pcm)

      return quietMs !== undefined && quietMs >= PAUSE_MS ? "paused" : "speaking"
    },
    isOpen: () => quietMs !== undefined,
    close: () => {
      quietMs = undefined
    }
  }
}

const durationMs = (pcm: Buffer): number =>
  (pcm.length / BYTES_PER_SAMPLE / DICTATION_SAMPLE_RATE) * 1_000

const loudness = (pcm: Buffer): number => {
  const samples = Math.floor(pcm.length / BYTES_PER_SAMPLE)
  if (samples === 0) return 0

  let sum = 0
  for (let index = 0; index < samples; index += 1) {
    const sample = pcm.readInt16LE(index * BYTES_PER_SAMPLE) / 32_768
    sum += sample * sample
  }
  return Math.sqrt(sum / samples)
}
