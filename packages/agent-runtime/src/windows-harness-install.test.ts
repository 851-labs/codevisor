import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, onTestFinished } from "vitest"

import { windowsInstallers } from "./windows-harness-install.js"

const system = `${process.env.SystemRoot}/System32`

const openMachine = () => {
  const home = mkdtempSync(join(tmpdir(), "codevisor-install-"))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  const run = (id: string, standIns: string) => {
    const ended = spawnSync(
      `${system}/WindowsPowerShell/v1.0/powershell.exe`,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `${standIns}\n${windowsInstallers[id]?.command}`
      ],
      {
        encoding: "utf8",
        env: {
          SystemRoot: process.env.SystemRoot,
          PATH: system,
          PATHEXT: ".EXE;.CMD",
          LOCALAPPDATA: home
        },
        windowsHide: true
      }
    )
    return { code: ended.status, said: `${ended.stdout}${ended.stderr}`.replaceAll(/\s+/g, " ") }
  }
  const downloads = () =>
    existsSync(join(home, "calls"))
      ? readFileSync(join(home, "calls"), "utf8").trim().split("\n")
      : []
  return { downloads, home, run }
}
type Machine = ReturnType<typeof openMachine>

const release = (machine: Machine) => {
  const made = join(machine.home, "made/goose-package")
  mkdirSync(made, { recursive: true })
  writeFileSync(join(made, "goose.exe"), "a program")
  const zip = join(machine.home, "goose.zip")
  execFileSync(`${system}/tar.exe`, ["-a", "-cf", zip, "-C", join(machine.home, "made"), "."])
  const sha256 = createHash("sha256").update(readFileSync(zip)).digest("hex")
  return `
function Invoke-RestMethod { [pscustomobject]@{ assets = @([pscustomobject]@{ name = 'goose-x86_64-pc-windows-msvc.zip'; browser_download_url = 'https://example.test/goose.zip'; digest = 'sha256:${sha256}' }) } }
function curl.exe { Add-Content -LiteralPath '${machine.home}/calls' -Value $args[-1]; Copy-Item -LiteralPath '${zip}' -Destination $args[-2]; $global:LASTEXITCODE = 0 }`
}

describe.runIf(process.platform === "win32")("the installers for Windows", () => {
  it("fetch a release once, also when the installation fails after that", () => {
    const machine = openMachine()
    const standIns = release(machine)
    const failed = machine.run(
      "goose",
      `${standIns}\nfunction tar.exe { $global:LASTEXITCODE = 1 }`
    )
    expect(failed).toMatchObject({
      code: 1,
      said: expect.stringContaining("Invalid release archive")
    })
    expect(machine.downloads()).toHaveLength(1)

    expect(machine.run("goose", standIns)).toMatchObject({ code: 0 })
    expect(machine.downloads()).toHaveLength(1)
    const program = join(machine.home, "Codevisor/harnesses/goose/goose-package/goose.exe")
    expect(readFileSync(program, "utf8")).toBe("a program")
    expect(existsSync(join(machine.home, "Codevisor/downloads/goose"))).toBe(false)
  })

  it("fetch a release again that isn't whole, and drop those of older versions", () => {
    const machine = openMachine()
    const standIns = release(machine)
    const kept = join(machine.home, "Codevisor/downloads/goose")
    mkdirSync(kept, { recursive: true })
    const sha256 = /sha256:(\w+)/.exec(standIns)?.[1]
    writeFileSync(join(kept, `${sha256}.zip`), "half of it")
    writeFileSync(join(kept, "older.zip"), "an older version")

    machine.run("goose", `${standIns}\nfunction tar.exe { $global:LASTEXITCODE = 1 }`)
    expect(machine.downloads()).toHaveLength(1)
    expect(existsSync(join(kept, "older.zip"))).toBe(false)
    expect(existsSync(join(kept, `${sha256}.zip`))).toBe(true)
  })

  it("download nothing for Kiro where Windows would refuse its package", () => {
    const machine = openMachine()
    const refusing = `
function Get-ItemProperty { [pscustomobject]@{ DisableMSI = 2 } }
function Invoke-RestMethod { Add-Content -LiteralPath '${machine.home}/calls' -Value manifest }
function curl.exe { Add-Content -LiteralPath '${machine.home}/calls' -Value package }`
    expect(machine.run("kiro", refusing)).toMatchObject({
      code: 1,
      said: expect.stringContaining("lets only administrators install packages")
    })
    expect(machine.downloads()).toEqual([])
  })

  it("hand Kiro's package to Windows, and keep it when that fails", () => {
    const machine = openMachine()
    const sha256 = createHash("sha256").update("a package").digest("hex")
    const standIns = (code: number) => `
function Get-ItemProperty { [pscustomobject]@{ DisableMSI = 0 } }
function Invoke-RestMethod { [pscustomobject]@{ packages = @([pscustomobject]@{ os = 'windows'; architecture = 'x86_64'; kind = 'msi'; variant = 'full'; download = '1/kiro.msi'; sha256 = '${sha256}' }, [pscustomobject]@{ os = 'windows'; architecture = 'x86_64'; kind = 'msi'; variant = 'system' }) } }
function curl.exe { Add-Content -LiteralPath '${machine.home}/calls' -Value $args[-1]; [IO.File]::WriteAllText($args[-2], 'a package'); $global:LASTEXITCODE = 0 }
function Start-Process { [pscustomobject]@{ ExitCode = ${code} } }`
    expect(machine.run("kiro", standIns(1603))).toMatchObject({
      code: 1,
      said: expect.stringContaining("Windows Installer ended with code 1603")
    })
    expect(machine.run("kiro", standIns(0))).toMatchObject({ code: 0 })
    expect(machine.downloads()).toEqual(["https://prod.download.cli.kiro.dev/stable/1/kiro.msi"])
    expect(existsSync(join(machine.home, "Codevisor/downloads/kiro"))).toBe(false)
  })
})
