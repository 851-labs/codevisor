const HEADER_BYTES = 44
const BYTES_PER_SAMPLE = 2
const QUIETEST_SPEECH = 300
const PADDING_MS = 120

export const withoutSilence = (pcm: Buffer, sampleRate: number): Buffer => {
  const samples = Math.floor(pcm.length / BYTES_PER_SAMPLE)
  const isSpeech = (sample: number): boolean =>
    Math.abs(pcm.readInt16LE(sample * BYTES_PER_SAMPLE)) >= QUIETEST_SPEECH
  let first = 0
  while (first < samples && !isSpeech(first)) first += 1
  if (first === samples) return Buffer.alloc(0)

  let last = samples - 1
  while (!isSpeech(last)) last -= 1

  const padding = Math.floor((sampleRate * PADDING_MS) / 1_000)
  const start = Math.max(0, first - padding)
  const end = Math.min(samples, last + 1 + padding)
  return pcm.subarray(start * BYTES_PER_SAMPLE, end * BYTES_PER_SAMPLE)
}

export const wavFile = (pcm: Buffer, sampleRate: number): Buffer => {
  const header = Buffer.alloc(HEADER_BYTES)
  header.write("RIFF", 0, "ascii")
  header.writeUInt32LE(HEADER_BYTES - 8 + pcm.length, 4)
  header.write("WAVEfmt ", 8, "ascii")
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * BYTES_PER_SAMPLE, 28)
  header.writeUInt16LE(BYTES_PER_SAMPLE, 32)
  header.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34)
  header.write("data", 36, "ascii")
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}
