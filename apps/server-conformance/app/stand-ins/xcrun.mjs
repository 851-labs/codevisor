import { execFileSync } from "node:child_process"
import { appendFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

const words = process.argv.slice(2)
const home = process.env.HOME
const mac = JSON.parse(readFileSync(join(home, "mac.json"), "utf8"))
appendFileSync(join(home, "xcrun.log"), `${JSON.stringify(words)}\n`)

const after = (flag) => words[words.indexOf(flag) + 1]

const fail = (message) => {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

const simctl = ([verb, ...rest]) => {
  if (verb === "list") process.stdout.write(JSON.stringify(mac.list))
  if (verb === "create") process.stdout.write(`${mac.created}\n`)
  if (verb === "ui" && rest.length === 2)
    process.stdout.write(`${mac.ui[rest[1]] ?? "unsupported"}\n`)
  if (verb === "io") writeFileSync(rest.at(-1), "png bytes")
  if (mac.refuses?.includes(verb)) fail(`${verb} was refused`)
}

const refusalOfDeviceControl = (about) =>
  [
    `ERROR: Failed to set the device's ${about}. (com.apple.dt.CoreDeviceError error 21031 (0x5227))`,
    "       ----------------------------------------",
    `           Changing ${about} is not supported on`,
    "           this device. (com.apple.dt.CoreDeviceError error 21049 (0x5239))"
  ].join("\n")

const devicectl = (rest) => {
  const about = rest[0] === "list" ? rest[1] : rest[2]
  if (rest[1] === "settings" && mac.refuses?.includes(about)) fail(refusalOfDeviceControl(about))
  const result = rest[1] === "settings" ? {} : mac.device?.[about]
  if (result === undefined) fail(`no ${about}`)
  writeFileSync(rest.at(-1), JSON.stringify({ result }))
}

const xcodebuild = () => {
  if (words.includes("archive")) {
    if (mac.archiveError !== undefined) fail(mac.archiveError)
    mkdirSync(after("-archivePath"), { recursive: true })
    return
  }
  const output = after("-exportPath")
  mkdirSync(output, { recursive: true })
  cpSync(after("-exportOptionsPlist"), join(home, "export-options.plist"))
  execFileSync("/usr/bin/ditto", [
    "-c",
    "-k",
    "--keepParent",
    join(home, "Payload"),
    join(output, "App.ipa")
  ])
}

const find = () =>
  process.stdout.write(`${dirname(home)}/Xcode.app/Contents/Developer/usr/bin/${words[1]}\n`)

const commands = {
  "--find": find,
  simctl: () => simctl(words.slice(1)),
  devicectl: () => devicectl(words.slice(1)),
  xcdevice: () => process.stdout.write(JSON.stringify(mac.devices)),
  xcodebuild
}
commands[words[0]]()
