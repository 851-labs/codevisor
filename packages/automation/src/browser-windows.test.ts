import { expect, it } from "vitest"

import { windowsBrowserPage, windowsBrowserPaths } from "./browser-windows.js"

it("finds machine and user browsers while leaving service accounts a working managed browser", () => {
  const env = {
    ProgramFiles: "C:\\Program Files",
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
    LOCALAPPDATA: "C:\\Users\\dev\\AppData\\Local"
  }
  const user = windowsBrowserPaths(env)
  expect(
    user.some((path) => path.includes("Program Files (x86)") && path.endsWith("msedge.exe"))
  ).toBe(true)
  expect(
    user.some((path) => path.startsWith(env.LOCALAPPDATA) && path.endsWith("chrome.exe"))
  ).toBe(true)
  const service = windowsBrowserPaths({
    ...env,
    USERPROFILE: "C:\\WINDOWS\\system32\\config\\systemprofile"
  })
  expect(service.some((path) => path.endsWith("msedge.exe"))).toBe(false)
  expect(service.some((path) => path.endsWith("chrome.exe"))).toBe(true)
})

it("opens the browser-specific extension page", () => {
  expect(windowsBrowserPage("C:\\Edge\\msedge.exe", "chrome://extensions/").page).toBe(
    "edge://extensions/"
  )
  expect(windowsBrowserPage("C:\\chrome.exe", "chrome://extensions/").page).toBe(
    "chrome://extensions/"
  )
})
