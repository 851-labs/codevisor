import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const FROM = "https://archive.org/download/nonfiction052_1710_librivox"
const VOICES = {
  bot: {
    file: "snf052_christandsocrates_rousseau_cc_128kb.mp3",
    sha256: "539352d394f6eab425e241938d85c239e9804b56902867d40ab6ed1d455e727c",
    start: 30,
    wait: 0
  },
  person: {
    file: "snf052_eatinginberlin_cobb_vfkabt_128kb.mp3",
    sha256: "3277d39266232fc7cd0989135a9c068231a21f7f504c65cd9109ef115c31f7db",
    start: 30,
    wait: 15
  }
}
const SECONDS = 75
const RATE = 48_000

const folder = process.argv[2] ?? "build/echo-trial"
mkdirSync(folder, { recursive: true })

for (const [name, voice] of Object.entries(VOICES)) {
  const original = join(folder, voice.file)
  if (!existsSync(original)) {
    const answer = await fetch(`${FROM}/${voice.file}`)
    if (!answer.ok) throw new Error(`${voice.file}: ${answer.status}`)
    writeFileSync(original, Buffer.from(await answer.arrayBuffer()))
  }
  const sum = createHash("sha256").update(readFileSync(original)).digest("hex")
  if (sum !== voice.sha256)
    throw new Error(`${voice.file} is not the recording that was chosen: ${sum}`)
  const spoken = SECONDS - voice.wait
  const filter = `atrim=${voice.start}:${voice.start + spoken},asetpts=PTS-STARTPTS,loudnorm=I=-23:TP=-3:LRA=7,aresample=${RATE},adelay=${voice.wait * 1000}:all=1`
  ffmpeg(
    "-i",
    original,
    "-af",
    filter,
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    join(folder, `${name}.wav`)
  )
}
writeFileSync(join(folder, "room.raw"), room())
ffmpeg(
  "-f",
  "f32le",
  "-ar",
  RATE,
  "-ac",
  "1",
  "-i",
  join(folder, "room.raw"),
  "-c:a",
  "pcm_f32le",
  join(folder, "room.wav")
)
console.log(`The voices and the room are in ${folder}`)

function ffmpeg(...args) {
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args.map(String)], { stdio: "inherit" })
}

function room() {
  const samples = new Float32Array(RATE * 0.25)
  let state = 2_463_534_242
  let energy = 0
  for (let i = 0; i < samples.length; i++) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    samples[i] = (state / 2 ** 31) * Math.exp(-i / (RATE * 0.04))
    energy += samples[i] ** 2
  }
  return Buffer.from(samples.map((sample) => sample / Math.sqrt(energy)).buffer)
}
