# Package Codevisor Rust Alpha for local testing

Use a full checkout, Node 22 with `node:zlib.crc32` or newer, and an already built, trusted Cargo client. Packaging works offline on Windows, macOS and Linux for any supported target. It never runs, signs or patches the executable. Optional features must already be compiled in.

From the repository root, package a Windows x64 cargo xwin build with this command.

```sh
node apps/desktop/dev.mjs package --target x86_64-pc-windows-msvc --binary apps/desktop/target/x86_64-pc-windows-msvc/release/codevisor-desktop.exe
```

For native builds without a target subdirectory, pass the exact binary path.

```sh
node apps/desktop/dev.mjs package --target aarch64-apple-darwin --binary apps/desktop/target/release/codevisor-desktop
node apps/desktop/dev.mjs package --target x86_64-unknown-linux-gnu --binary apps/desktop/target/debug/codevisor-desktop
```

`dev.mjs package` forwards arguments to `node apps/desktop/packaging/package.mjs`. Use either `x86_64` or `aarch64` with each of those three target suffixes. See `--help` for the full list. Paths resolve from the caller's working directory. Point `--binary` at the regular file, including when using a custom Cargo target directory. The packager checks the filename, executable format, architecture and entry point. It accepts thin macOS Mach-O, GNU/Linux ELF64 and Windows GUI PE32+ executables. Headers cannot prove build provenance, compiler, enabled features or compatibility with a particular machine.

The packager prints the application folder and its ZIP on separate lines. They live under `apps/desktop/.artifacts/packages/<target>/` by default. Use `--out PATH` to change the parent of the target directory. Choose a fresh, single-line path for a repeat build. An existing target directory is never reused. Each ZIP has one app root, fixed timestamps and Unix file permissions. Use an extractor that preserves executable permissions for macOS and Linux. Packages must fit in ZIP32 (under 4 GiB).

## What goes into the package

Only the named executable, platform resources below and explicitly listed notices are staged. Packaging never scans the binary's siblings or runs icon generation tools. The checkout supplies the original PNGs read-only. Their dimensions, format and chunk checksums are checked before use.

The client embeds terminal fonts, harness marks, file icons and bot artwork. Each package carries the repository `LICENSE`, the JetBrains Mono and Nerd Fonts Symbols licenses from the iOS resources, the harness notices and Lobe Icons license from the macOS resources, the PDFium font and Adobe character map notices for PDF previews, and CodevisorUI's `FileIcons/NOTICE.md` and `FileIcons/vscode-icons-MIT.txt`. These live in `Contents/Resources` on macOS and beside the executable elsewhere. They cover the listed assets only. Packaging does not inventory transitive Rust dependency licenses.

### macOS

The client is `Codevisor Rust Alpha.app/Contents/MacOS/Codevisor Rust Alpha`. The shared Rust plist retains bundle ID `com.851labs.Codevisor.Rust.Alpha`, the bundled callback, local network and microphone usage descriptions, and a web-content-only transport exception for WebKit.

`CFBundleIconFile` points to `Contents/Resources/AppIcon.icns`. Its single `ic08` image is the unmodified 256 px Dock export at `apps/www/public/codevisor-icon.png`, rendered from the Swift app icon by `scripts/sync-web-icon.sh`. macOS scales that image for other sizes. The package includes `Contents/Resources/audio-input.plist` for a separate signing step. Its presence alone grants no microphone entitlement or access.

### Linux

Keep the entire `Codevisor Rust Alpha` directory together. The launcher at `share/applications/dev.codevisor.desktop.alpha.desktop` matches the GPUI window ID. It passes the launcher's location (`%k`) as a separate argument to `/bin/sh` and resolves `../../codevisor-desktop` from the launcher's directory. It requires a local absolute filename for `%k`. Launch the executable directly on desktops that pass a URI or omit the location.

The icon name resolves through the hicolor theme under `share/icons/hicolor/<size>x<size>/apps/`. The 32, 64, 128 and 256 px images come from `apps/cloud/assets/icons/codevisor-<size>.png`. A desktop that does not search the package's `share` directory may show a generic icon. To use this directory for a single GIO launch, start in the extracted app root with a disposable profile and no inherited server or token settings.

```sh
CODEVISOR_DESKTOP_PICK_SERVER=1 CODEVISOR_DESKTOP_CLOUD="" \
XDG_DATA_DIRS="$PWD/share:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}" \
  gio launch "$PWD/share/applications/dev.codevisor.desktop.alpha.desktop"
```

The launcher registers no login item or URI handler. Provide the native dependencies including GTK 3 and WebKitGTK 4.1 (2.42 or newer). X11 embeds pages in the workspace. Wayland opens them in a companion window.

### Windows

The client is `Codevisor Rust Alpha/codevisor-desktop.exe`. WebView2 must be available for the browser. A separate `codevisor-desktop.ico` contains the same four original PNGs as Linux. The UTF-16LE `desktop.ini` references the ICO by relative path for Explorer folder customization. Explorer may ignore it after extraction because packaging leaves folder attributes alone. The ICO can also be used for a shortcut. The executable's embedded icon, version information and signature stay unchanged.

## Development launcher

The `bundle` command and worktree-specific macOS app use the same icon and notice resources as packaged copies. The development launcher preserves each worktree’s app name, bundle identifier, private launch record and callback scheme.

## Developer checks on the target machine

The package contains no runtime, server, credentials, updater or installer. The packager performs no registration. For the focused offline archive checks, use `node --test apps/desktop/packaging/package.test.mjs`.

The default local data directory is named `Codevisor Rust Alpha`. Multiple packaged copies share it and the `codevisor-dev-d45f39c0ae` callback. Use a disposable absolute `CODEVISOR_DESKTOP_DATA` path for separate tests. On Windows and Linux, enable Browser Sign-In in General or Account settings to handle links for that profile. Packaging leaves this choice to the user.

For direct testing, clear inherited server and token settings, set `CODEVISOR_DESKTOP_PICK_SERVER=1`, and set `CODEVISOR_DESKTOP_CLOUD` to an empty string or a development Cloud origin in the launch environment. Leaving Cloud unset in a release build selects the client's production default. Packaging does not change startup behavior.

Open at login is deliberately unavailable in staging, worktree and debug builds or with a custom data path. For an eligible release copy the settings code expects an Applications directory on macOS 13+, the exact Alpha folder on a local Windows drive, or an eligible Linux path such as `/opt/Codevisor Rust Alpha/codevisor-desktop`. The packager performs no installation.
