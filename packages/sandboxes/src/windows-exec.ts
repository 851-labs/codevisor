import { Buffer } from "node:buffer"

import type { ExecRequest } from "./provider.js"

export const powerShellValue = (value: string): string =>
  "([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" +
  Buffer.from(value).toString("base64") +
  "')))"

export const windowsPayload = (request: ExecRequest): string =>
  Buffer.from(JSON.stringify({ script: request.script, stdin: request.stdin ?? "" })).toString(
    "base64"
  )

const command = (lines: ReadonlyArray<string>): string => {
  const encoded = Buffer.from(
    [
      "$ErrorActionPreference = 'Stop'",
      "$ProgressPreference = 'SilentlyContinue'",
      "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
      "try {",
      ...lines,
      "} catch {",
      "  [Console]::Error.WriteLine($_.Exception.Message)",
      "  exit 1",
      "}"
    ].join("\n"),
    "utf16le"
  ).toString("base64")
  return (
    "powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -OutputFormat Text -EncodedCommand " +
    encoded
  )
}

const runPayload = [
  "$json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload))",
  "$request = ConvertFrom-Json -InputObject $json",
  "[Console]::SetIn([IO.StringReader]::new($request.stdin))",
  "& ([ScriptBlock]::Create($request.script))"
]

export const stdinWindowsCommand = (): string =>
  command(["$payload = [Console]::In.ReadToEnd()", ...runPayload])

export const uploadedWindowsCommand = (path: string): string =>
  command([
    "$file = [IO.Path]::Combine([IO.Path]::GetTempPath(), " + powerShellValue(path) + ")",
    "try { $payload = [IO.File]::ReadAllText($file) } finally { [IO.File]::Delete($file) }",
    ...runPayload
  ])
