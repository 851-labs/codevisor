import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { RATE, read } from "./sound.mjs"

const ECHOES = { alone: 0, loud: 1, quiet: 0.25, check: 0.5 }
const MOST_DELAY_MS = 100
const SYSTEMS = {
  darwin: {
    from: (name) => ["-f", "avfoundation", "-i", `:${name}`],
    to: (index) => ["-f", "audiotoolbox", "-audio_device_index", index, "-"]
  },
  linux: {
    from: (name) => ["-f", "pulse", "-fragment_size", "960", "-i", name],
    to: (name) => ["-f", "pulse", "-buffer_duration", "20", "-device", name, "echo-trial"]
  }
}

const { values } = parseArgs({
  options: {
    played: { type: "string" },
    microphone: { type: "string" },
    echo: { type: "string" },
    sounds: { type: "string", default: "build/echo-trial" },
    out: { type: "string" },
    seconds: { type: "string" }
  }
})
const system = SYSTEMS[process.platform]
const echo = ECHOES[values.echo]
if (!system || echo === undefined || !values.played || !values.microphone || !values.out) {
  console.error(
    "usage: node room.mjs --played DEVICE --microphone DEVICE --echo alone|loud|quiet|check --out FOLDER"
  )
  process.exit(2)
}
const isCheck = values.echo === "check"
const seconds = values.seconds ?? (isCheck ? "6" : "75")
const inside = isCheck
  ? [
      "-f",
      "lavfi",
      "-i",
      "aevalsrc='0.9*eq(n,96000)':s=48000:d=6",
      "-f",
      "lavfi",
      "-i",
      "aevalsrc='eq(n,0)':s=48000:d=0.25"
    ]
  : ["-i", join(values.sounds, "person.wav"), "-i", join(values.sounds, "room.wav")]
mkdirSync(values.out, { recursive: true })
const help = execFileSync("ffmpeg", ["-v", "error", "-h", "filter=afir"], { encoding: "utf8" })
const asItIs = help.includes("irnorm") ? "irnorm=-1" : "gtype=none"
const filter = [
  "[0:a]aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=mono,asplit[kept][heard]",
  `[heard][2:a]afir=${asItIs}:irgain=1:minp=256,volume=${echo}[echo]`,
  "[echo][1:a]amix=inputs=2:normalize=0:duration=first,asplit[app][copy]"
].join(";")
const record = ["-v", "error", "-y", "-thread_queue_size", "4096"].concat(
  system.from(values.played),
  inside,
  ["-filter_complex", filter],
  ["-map", "[kept]", "-t", seconds, join(values.out, "played.wav")],
  ["-map", "[copy]", "-t", seconds, join(values.out, "microphone.wav")],
  ["-map", "[app]", "-t", seconds, "-c:a", "pcm_s16le"],
  system.to(values.microphone)
)
const { status } = spawnSync("ffmpeg", record, { stdio: "inherit" })
if (status !== 0 || !isCheck) process.exit(status ?? 1)

const delay = loopMs(read(join(values.out, "played.wav")))
console.log(`The room answers after ${delay.toFixed(0)} ms.`)
if (!(delay <= MOST_DELAY_MS)) {
  console.error(
    `A real room answers at once. Above ${MOST_DELAY_MS} ms this trial would say more about the room than about the apps.`
  )
  process.exit(1)
}

function loopMs(heard) {
  const loudest = (from, to) => {
    let best = from
    for (let i = from; i < Math.min(to, heard.length); i++)
      if (Math.abs(heard[i]) > Math.abs(heard[best])) best = i
    return best
  }
  const first = loudest(0, heard.length)
  const again = loudest(first + RATE / 200, heard.length)
  return Math.abs(heard[again]) > 0.1 * Math.abs(heard[first])
    ? ((again - first) * 1000) / RATE
    : Number.POSITIVE_INFINITY
}
