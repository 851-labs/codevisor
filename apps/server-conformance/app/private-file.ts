import { execFileSync } from "node:child_process"
import { chmodSync, statSync } from "node:fs"
import { join } from "node:path"

import { expect } from "vitest"

const owner = `
$ErrorActionPreference = "Stop"
$acl = Get-Acl -LiteralPath $env:PRIVATE_FILE
$sid = [System.Security.Principal.SecurityIdentifier]
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
`

const checkAccess = `
if ($acl.GetOwner($sid) -ne $user) { throw "Wrong file owner" }
if (!$acl.AreAccessRulesProtected) { throw "File inherits permissions" }
$rules = $acl.GetAccessRules($true, $true, $sid)
if ($rules.Count -ne 1 -or $rules[0].IdentityReference -ne $user) { throw "File is not private" }
if ($rules[0].AccessControlType -ne "Allow" -or $rules[0].FileSystemRights -ne "FullControl") {
  throw "File owner does not have full access"
}
`

export function expectPrivateFile(file: string) {
  if (process.platform !== "win32") {
    const info = statSync(file)
    expect(info.mode & 0o777).toBe(info.isDirectory() ? 0o700 : 0o600)
    return
  }
  run(file, checkAccess)
}

export function makePrivate(file: string) {
  if (process.platform !== "win32") return chmodSync(file, 0o600)
  run(
    file,
    `
$acl.SetAccessRuleProtection($true, $false)
$acl.SetOwner($user)
$acl.SetAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($user, "FullControl", "Allow"))
Set-Acl -LiteralPath $env:PRIVATE_FILE -AclObject $acl
`
  )
  expectPrivateFile(file)
}

function run(file: string, script: string) {
  const shell = join(
    process.env["SystemRoot"] ?? "C:\\Windows",
    "System32/WindowsPowerShell/v1.0/powershell.exe"
  )
  execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command", owner + script], {
    env: { ...process.env, PRIVATE_FILE: file },
    windowsHide: true
  })
}
