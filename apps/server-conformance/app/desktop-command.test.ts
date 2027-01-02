import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"

import { shellText } from "@codevisor/server/src/desktop/desktop-packages.js"
import { packageFamilies } from "@codevisor/server/src/desktop/package-managers.js"
import { describe, expect, it } from "vitest"

import { writeStart } from "./command-line.js"
import { account, linuxMachine, startOnLinux } from "./linux-machine.js"
import { setForTest } from "./stand-in-server.js"

const binary = process.env["CODEVISOR_BLOOD_SERVER"] ?? ""
const RELEASES = {
  apt: 'PRETTY_NAME="Ubuntu 24.04"\nID=ubuntu\nID_LIKE=debian\n',
  dnf: 'PRETTY_NAME="Fedora Linux 42"\nID=fedora\n',
  pacman: 'PRETTY_NAME="Arch Linux"\nID=arch\n',
  zypper: 'PRETTY_NAME="openSUSE Tumbleweed"\nID=opensuse-tumbleweed\nID_LIKE="opensuse suse"\n'
} as const

const commandFor =
  (port: number, data: string) =>
  async (
    ...words: ReadonlyArray<string>
  ): Promise<{ code: number | null; out: string; err: string }> => {
    await writeStart(port, data)
    return new Promise((done) => {
      const child = spawn(binary, ["cli", "desktop", ...words, "--port", String(port)], {
        env: { ...process.env, CODEVISOR_DATA_DIR: data },
        stdio: ["ignore", "pipe", "pipe"]
      })
      const said = { out: "", err: "" }
      child.stdout.on("data", (chunk: Buffer) => (said.out += chunk.toString()))
      child.stderr.on("data", (chunk: Buffer) => (said.err += chunk.toString()))
      child.once("close", (code) => done({ code, ...said }))
    })
  }

const asked = (commands: ReadonlyArray<ReadonlyArray<string>>, rerun: string): string =>
  [
    "Installing packages needs an administrator. Ask one to run:",
    ...commands.map((command) => `  ${shellText(command)}`),
    `then run \`${rerun}\` again.`,
    ""
  ].join("\n")

describe("the codevisor desktop command", () => {
  it("sets up, reports, and removes a desktop", async () => {
    setForTest("STAND_IN_SUDO", "passwordless")
    const machine = linuxMachine()
    const { server, data, home } = await startOnLinux(machine, ["Xvnc"])
    const desktop = commandFor(server.port, data)

    const none = await desktop("status")
    const set = await desktop("setup")
    const running = await desktop("status")
    const unsure = await desktop("remove")
    const removed = await desktop("remove", "--yes")

    expect(none).toEqual({
      code: 0,
      err: "",
      out: "No desktop on this machine. Set one up with: codevisor desktop setup\n"
    })
    expect(set).toEqual({
      code: 0,
      err: "",
      out:
        "==> Checking this machine\n    Debian GNU/Linux 13 (trixie), no desktop set up\n==> Installing Xfce and TigerVNC with apt (about 640 MB)\n" +
        `==> Starting the desktop as ${account}\n==> The desktop is ready. Open it from this machine in Codevisor.\n`
    })
    expect(running.out).toContain(
      `The desktop is running as ${account} on display :1.\nIt starts when the Codevisor server starts, not by itself at boot.\nLog: `
    )
    expect(unsure).toMatchObject({
      code: 1,
      err: "Remove the desktop? This closes everything open in it.\nRun this in a terminal to answer, or pass --yes.\n"
    })
    expect(removed).toEqual({
      code: 0,
      err: "",
      out: "The desktop is removed. Its packages stay installed.\n"
    })
    expect(existsSync(join(data, "screen-sharing.json"))).toBe(false)
    expect(existsSync(join(home, ".codevisor"))).toBe(false)
  })

  it.each(packageFamilies.map((family) => [family.manager, family] as const))(
    "asks an administrator for the same %s commands as before",
    async (manager, family) => {
      setForTest("STAND_IN_SUDO", "password")
      const machine = linuxMachine()
      const { server, data } = await startOnLinux(
        machine,
        ["Xvnc", "X0tigervnc", "notify-send"],
        [],
        [family.program]
      )
      machine.becomes(RELEASES[manager])
      const desktop = commandFor(server.port, data)

      const wholeDesktop = await desktop("setup")
      const realScreen = await desktop("setup", "--screen")

      expect(wholeDesktop).toMatchObject({
        code: 1,
        err: asked(family.commands, "codevisor desktop setup")
      })
      expect(realScreen).toMatchObject({
        code: 1,
        err: asked(
          family.screenCommands(["x0vncserver", "notify-send"]),
          "codevisor desktop setup --screen"
        )
      })
    }
  )
})
