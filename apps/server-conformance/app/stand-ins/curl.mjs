if (!process.argv.at(-1)?.endsWith("/codex/install.ps1")) throw new Error("Unexpected download")

process.stdout.write(`
$ErrorActionPreference = "Stop"
Add-Content -LiteralPath (Join-Path $env:USERPROFILE installs) -Value started
$outcome = Join-Path $env:USERPROFILE outcome
$limit = (Get-Date).AddSeconds(30)
while (!(Test-Path -LiteralPath $outcome)) {
  if ((Get-Date) -ge $limit) { throw "The test did not finish the install" }
  Start-Sleep -Milliseconds 50
}
$result = Get-Content -LiteralPath $outcome
Remove-Item -LiteralPath $outcome
if ($result -ne "works") { Write-Output "no network"; exit 6 }
[IO.File]::WriteAllText((Join-Path $env:USERPROFILE codex), "")
`)
