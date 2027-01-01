import { existsSync, readdirSync } from "node:fs"
import { basename, dirname, join } from "node:path"

import { expect } from "vitest"

import { shaped } from "./reading.js"

export const checkLongCommands = async (url: string, home: string) => {
  const execute = async (script: string, timeout: number) => {
    const request = await fetch(`${url}/v1/exec`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        command: `$text = '${"x".repeat(40000)}'\n${script}`,
        cwd: home,
        timeout
      })
    })
    expect(request.status).toBe(200)
    const result = shaped<{ outputPath: string }>(await request.json())
    expect(existsSync(result.outputPath + ".ps1")).toBe(false)
    expect(readdirSync(join(home, "tmp")).filter((file) => file.endsWith(".ps1"))).toEqual([])
    return result
  }
  const ran = await execute('[Console]::Write("long \u2713 " + $text.Length)\nexit 7', 30000)
  expect(ran).toMatchObject({ exitCode: 7, output: "long \u2713 40000", timedOut: false })
  const timed = await execute("Start-Sleep -Seconds 30", 500)
  expect(timed).toMatchObject({ timedOut: true })
  expect(readdirSync(dirname(ran.outputPath)).toSorted()).toEqual(
    [basename(ran.outputPath), basename(timed.outputPath)].toSorted()
  )
}

export const powershellCommands = {
  greeting: '[Console]::Write("hi`n" + $PWD.Path + "`n")',
  waitFor: (path: string) =>
    `while (!(Test-Path -LiteralPath '${path.replaceAll("'", "''")}')) { Start-Sleep -Milliseconds 100 }`,
  streams:
    '[Console]::Write("out`n"); [Console]::Error.Write("err`n"); [Console]::Write($PWD.Path + "`n"); exit 3',
  long: '[Console]::Write(([string][char]233) * 40000 + "`nlast line`n")',
  background: '[Console]::Write("first`nsecond`n"); Start-Sleep 30',
  folder: '[Console]::Write($PWD.Path + "`n")',
  build: 'Start-Sleep 1; [Console]::Write("built`n"); exit 2',
  timeout: 4_000,
  child: (path: string) =>
    `$env:MARKER = '${path.replaceAll("'", "''")}'
Start-Process -WindowStyle Hidden -FilePath "$PSHOME\\powershell.exe" -ArgumentList '-NoProfile -Command "Set-Content ($env:MARKER + ''.pid'') $PID; Start-Sleep 10; New-Item -ItemType File -Path $env:MARKER"'
Start-Sleep 30`
}
