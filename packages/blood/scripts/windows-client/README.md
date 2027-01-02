# Per-user Windows setup

`package.ps1` makes the setup of the Windows app and the archive that updates bring. Nothing here is signed or published by itself. Use a Visual Studio 2022 developer shell for the target architecture with Clang, LLD, the Windows SDK and NSIS 3.13 on PATH, and run the commands from the checkout root.

Run `./b package` first. The installer takes Codevisor.exe, Codevisor.names, report-build.json, screen_channel.dll, the browser and the license files together from `build/packages/Codevisor`. Use `-Client` to point at a different unpacked portable build. Supply these three directories from the matching server and updater builds with `-App`.

- `bin` holds codevisor-server.exe, codevisor-sandbox.exe, codevisor-processes.exe, codevisor-desktop.exe, codevisor-browser-host.exe and vcruntime140.dll.
- `libexec` holds codevisor-runner.exe, codevisor-update.exe and vcruntime140.dll.
- `terminal` holds the terminal resources.

```powershell
$tools = 'packages/blood/scripts/windows-client'
& "$tools/package.ps1" -App build/app -Out build/trial -Version 0.1.0 -Build 100 -Arch x64 -Trial
```

Use a fresh output directory. Use `-Arch arm64` in the native ARM64 tools environment with a matching payload. Setup checks the architecture of every executable and DLL before packaging.

The client, the starter, setup and the uninstaller share `apps/client/installed/windows/Codevisor.ico`. `node packages/blood/scripts/windows-client/icon.mjs` draws it again from the artwork of the Mac app.

## What setup does

"The app on Windows" in docs/blood/UPDATE-PATH.md has the layout. Without `-Trial`, CodevisorSetup.exe installs under %LOCALAPPDATA%\Programs\Codevisor, registers codevisor:// and Installed Apps under HKCU, creates one Start shortcut and opens the app. Start at login stays off unless setup receives /STARTATLOGIN. The person can change it in Settings.

Over an installation of its own, setup adds its version and makes it the one that starts. It asks to quit the app only when that very version is there already. It refuses a folder or a link association that isn't its own.

The uninstaller asks to quit the app, ends its server and removes the versions, the starter and the shell integration. What the person has in %USERPROFILE%\.codevisor and %LOCALAPPDATA%\Codevisor stays.

## Try it

A package made with `-Trial` installs into its own output folder, with a shortcut and a registry subtree of its own. The trial gives it a made-up person, with their own profile folders, and a signed feed of this computer. It opens real windows, so use a computer where that is fine. Make the package with the key of the trial.

```powershell
node "$tools/try-key.mjs" build/trial-keys
$env:CODEVISOR_SPARKLE_PUBLIC_KEY = (Get-Content build/trial-keys/feed-key.json | ConvertFrom-Json).publicKey
& "$tools/package.ps1" -App build/app -Out build/trial -Version 0.1.0 -Build 100 -Trial
node "$tools/try-app.mjs" build/trial build/trial-keys
```

It installs the app, opens it, starts it a second time, opens a link, takes an update that works and one that crashes, installs over the newer version and removes everything.

### A window of ours over another program

`presses.ps1` shows what another program gets while a window of ours floats over it, such as the panel of a call. It opens a plain window that writes each press and each text to a file, and presses the real mouse for you.

```powershell
Start-Process powershell -ArgumentList '-NoProfile', '-File', "$tools/presses.ps1", '-Log', 'build/presses.log'
& "$tools/presses.ps1" -Press 170,80                          # between two parts of the panel: the log gets a line
& "$tools/presses.ps1" -Press 235,110 -From 170,150 -After 5  # on a button, 5 ms after the pointer was beside it
```

The button has to do its work and the log stays as it was. `text` lines tell whether the other program kept the keyboard. At 125 % and above, give places as they would be at 100 %.

## Optional signing

Before distribution, obtain publisher Authenticode signing access and a timestamp service, and check signatures and the install on a bare Windows 11 desktop for each architecture.

Leave both signing arguments out for local builds. With publisher approval, pass both `-CertificateThumbprint` (40 hex digits identifying the current user's personal certificate) and `-TimestampUrl` (the RFC 3161 endpoint) to `package.ps1`. Put the Windows SDK's SignTool on PATH. The script signs and verifies the staged executables and screen channel, the starter, the NSIS uninstaller and setup. It leaves the input builds and Microsoft redistributables intact. A failed signature, timestamp or verification stops the build. Hosted Artifact Signing still needs its own provider configuration.
