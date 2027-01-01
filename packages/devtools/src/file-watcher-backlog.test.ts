import { expect, it } from "vitest"

import { warnAboutFileWatcherBacklog } from "./file-watcher-backlog.ts"

const watcher = (kilobytes: number) => `${kilobytes} /System/Library/Support/fseventsd`
const xcode = "777360 /Applications/Xcode.app/Contents/MacOS/Xcode"

function warnings(...processes: ReadonlyArray<string>): ReadonlyArray<string> {
  const lines: Array<string> = []
  warnAboutFileWatcherBacklog(
    () => processes.join("\n"),
    (line) => lines.push(line)
  )
  return lines
}

it("says how much an Xcode that falls behind costs", () => {
  const [line, ...others] = warnings(watcher(11_181_520), xcode)

  expect(line).toContain("macOS holds 11 GB of file changes for most likely Xcode")
  expect(others).toEqual([])
})

it("doesn't blame Xcode when it isn't open", () => {
  expect(warnings(watcher(11_181_520))[0]).not.toContain("Xcode")
})

it("says nothing while every watcher keeps up", () => {
  expect(warnings(watcher(40_000), xcode)).toEqual([])
  expect(warnings("")).toEqual([])
})
