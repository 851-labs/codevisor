import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { breaksIn, loopMs, TONE_HZ } from "./check.mjs"
import { read } from "./sound.mjs"

const ECHOES = { alone: 0, loud: 1, quiet: 0.25 }
const MOST_DELAY_MS = 150
const SYSTEMS = {
  darwin: {
    from: (name) => ["-f", "avfoundation", "-i", `:${name}`],
    to: (index) => ["-f", "audiotoolbox", "-audio_device_index", index, "-"]
  },
  linux: {
    from: (name) => ["-f", "pulse", "-fragment_size", String(values.buffer * 48), "-i", name],
    to: (name) => ["-f", "pulse", "-buffer_duration", values.buffer, "-device", name, "echo-trial"]
  }
}

const { values } = parseArgs({
  options: {
    played: { type: "string" },
    microphone: { type: "string" },
    echo: { type: "string" },
    sounds: { type: "string", default: "build/echo-trial" },
    out: { type: "string" },
    seconds: { type: "string", default: "75" },
    buffer: { type: "string", default: "20" }
  }
})
const system = SYSTEMS[process.platform]
const isCheck = values.echo === "check"
const isKnown = isCheck || values.echo in ECHOES
if (!system || !isKnown || !values.played || !values.microphone || !values.out) {
  console.error(
    "usage: node room.mjs --played DEVICE --microphone DEVICE --echo alone|loud|quiet|check --out FOLDER"
  )
  process.exit(2)
}
mkdirSync(values.out, { recursive: true })
const made = (sound) => ["-f", "lavfi", "-i", sound]

if (isCheck) check()
else {
  const inside = ["person", "room"].flatMap((name) => ["-i", join(values.sounds, `${name}.wav`)])
  play(inside, ECHOES[values.echo], values.seconds)
}

function check() {
  const plain = made("aevalsrc='eq(n,0)':s=48000:d=0.25")
  play(made("aevalsrc='0.9*eq(n,96000)':s=48000:d=6").concat(plain), 0.5, "6")
  const delay = loopMs(read(join(values.out, "played.wav")))
  play(made(`sine=frequency=${TONE_HZ}:sample_rate=48000:duration=12`).concat(plain), 0, "12")
  const breaks = breaksIn(read(join(values.out, "played.wav")))
  console.log(
    `The room answers after ${delay.toFixed(0)} ms, and a tone breaks ${breaks} times in it.`
  )
  if (delay <= MOST_DELAY_MS && breaks === 0) return
  console.error(
    `It has to answer within ${MOST_DELAY_MS} ms without a break. Else the trial says more about the room than about the apps.`
  )
  process.exit(1)
}

function play(inside, echo, seconds) {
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
  if (status !== 0) process.exit(status ?? 1)
}
