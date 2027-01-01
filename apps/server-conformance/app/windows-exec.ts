import { existsSync, readdirSync } from "node:fs"
import { basename, dirname } from "node:path"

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
