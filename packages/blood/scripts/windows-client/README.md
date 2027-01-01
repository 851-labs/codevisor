# Per-user Windows desktop setup

This is an unsigned, offline rehearsal. Keep the output local. Build it in a Visual Studio 2022 developer shell for the target architecture with Clang, LLD, the Windows SDK including C++/WinRT and NSIS 3.13 on PATH. Run the commands from the checkout root.

Run `./b package` first. The installer takes Codevisor.exe, screen_channel.dll and the license files together from `build/packages/Codevisor`. Use `-Client` to point at a different unpacked portable build. Supply the following three directories from the matching server and updater builds with `-App`.

- `bin` holds codevisor-server.exe, codevisor-sandbox.exe, codevisor-processes.exe, codevisor-desktop.exe, codevisor-browser-host.exe and vcruntime140.dll.
- `libexec` holds codevisor-runner.exe, codevisor-update.exe and vcruntime140.dll.
- `terminal` holds the terminal resources.

```powershell
$tools = 'packages/blood/scripts/windows-client'
& "$tools/package.ps1" -App build/app -Out build/trial -Version 0.1.0 -Build 100 -Arch x64 -Trial
& "$tools/rehearse.ps1" build/trial
```

The client, the launcher, setup and the uninstaller share `apps/client/installed/windows/Codevisor.ico`. `node packages/blood/scripts/windows-client/icon.mjs` draws it again from the artwork of the Mac app.

Use a fresh output directory. Use `-Arch arm64` in the native ARM64 tools environment with a matching payload. Setup checks the architecture of every executable and DLL before packaging.

The trial requires the drive tool at build/tools/drive.exe. It uses a private shortcut, a disposable registry subtree and synthetic profiles. With only Windows on PATH, expect the Git setup screen. The trial checks the local server snapshot behind it. It also opens a sample window and sends a workspace link from a second launch to that same window.

The second build is the same payload with a new number. The trial changes the pointer directly and checks fallback, direct launch by the guard's relative path, rollback, removal and data retention. It does not exercise a download, signing or the updater's health guard.

## App update contract

Start, codevisor:// and optional login launch all use the top-level Codevisor.exe. Login stays off unless setup receives /STARTATLOGIN. The selector reads windows-build and starts Codevisor.exe in the selected version. Inside that folder, the bootstrap handles activation, starts bin\Codevisor.exe and starts its app-owned server.

Give Place.Pointer the path to windows-build, the versions directory and the original versions\windows-<build> directory as installed. Give Runs.Program the relative path Codevisor.exe and no arguments. The client must exit before the guard restarts it. Each version has BUILD.json with a string version and numeric buildNumber, libexec\codevisor-update.exe and a copy of vcruntime140.dll in each program directory. The standalone server keeps its own layout and pointer.

Without `-Trial`, CodevisorSetup.exe installs under %LOCALAPPDATA%\Programs\Codevisor, registers codevisor:// and Installed Apps under HKCU and creates one current-user Start shortcut. It refuses an existing installation or protocol. The stable launcher and uninstaller stay at the root. The installer writes versions\windows-<build> including BUILD.json, then renames the numeric windows-build pointer. Like Place.Pointer in apps/updater-blood, the launcher accepts a newer number only if the destination manifest agrees. Removing the pointer restores the installed build. Keep this original version for rollback.

The local launcher isolates the profile under %LOCALAPPDATA%\Codevisor Local, uses a separate server on an assigned loopback port and disables the real Cloud. Uninstall after quitting. The versions, launcher and shell integration go away. User data stays. The rehearsal identity is Codevisor.Desktop.Local.

Before distribution, agree on the release identity and profile handoff, obtain publisher Authenticode signing access and a timestamp service, and sign the payload, launcher, generated uninstaller and outer setup in that order. Check signatures and the install on a bare Windows 11 desktop for each architecture. This local package does not replace a previous desktop installation.

## Optional signing

Leave both signing arguments out for local builds. With publisher approval, pass both `-CertificateThumbprint` (40 hex digits identifying the current user's personal certificate) and `-TimestampUrl` (the RFC 3161 endpoint) to `package.ps1`. Put the Windows SDK's SignTool on PATH. The script signs and verifies the staged executables and screen channel, stable launcher, NSIS uninstaller and setup. It leaves the input builds and Microsoft redistributables intact. A failed signature, timestamp or verification stops the build. Hosted Artifact Signing still needs its own provider configuration.
