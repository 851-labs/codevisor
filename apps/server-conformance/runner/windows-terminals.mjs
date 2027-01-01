import { existsSync } from "node:fs"
import { join } from "node:path"

export function windowsTerminalTools() {
  const folders = (process.env.PATH ?? "").split(";").filter(Boolean)
  if (process.env.ProgramFiles) folders.push(join(process.env.ProgramFiles, "Git", "cmd"))
  for (const folder of folders) {
    const bin = join(folder, "..", "usr", "bin")
    if (
      existsSync(join(folder, "git.exe")) &&
      existsSync(join(bin, "sh.exe")) &&
      existsSync(join(bin, "stty.exe"))
    )
      return bin
  }
  throw new Error("These terminal fixtures need Git for Windows on PATH")
}

export function windowsTerminalEnvironment(home, bin) {
  return {
    TEST_NODE: process.execPath,
    PATH: bin + ";" + process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    ComSpec: process.env.ComSpec,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TEMP: home,
    TMP: home
  }
}

const run = (program) => `exec "$TEST_NODE" -e '${program}'`

export const observeSize = run(`
  let last = ""
  let sequence = 0
  setInterval(() => {
    process.stdout._refreshSize()
    const size = process.stdout.rows + " " + process.stdout.columns
    if (last === size) return
    last = size
    sequence++
    console.log("resize" + sequence + "=" + size + "!")
  }, 25)
`)

export const flood = run(`
  process.stdin.setRawMode(true)
  let input = ""
  process.stdin.on("data", data => {
    input += data
    if (input.length < 300000) return
    if (input !== "0123456789".repeat(30000)) process.exit(1)
    process.stdin.pause()
    for (let i = 0; i < 30000; i++) console.log("line " + i)
    console.log("finished")
  })
  console.log("ready")
`)

export const childProgram = `"$TEST_NODE" -e 'console.log("child " + process.pid);setInterval(()=>{},10000)' & wait`

export async function queryProgramStatus(terminals, until) {
  let answer = ""
  const handle = terminals.registerExternalTerminal(
    { terminalId: "probe", sessionId: "run:probe" },
    {
      write(data) {
        answer += data
      },
      resize() {},
      kill() {},
      async stop() {}
    }
  )
  try {
    handle.output("\x1b]7501;?\x07")
    await until(() => answer.endsWith("auth\x07"), "program status reply")
    return answer
  } finally {
    handle.exit(0)
  }
}
