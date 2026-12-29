# Blood builds

## Codevisor Blood for Mac

[Blood for Mac](../../../.github/workflows/release-blood-mac.yml) builds a separate client for Apple silicon on macOS 15 or later. It can connect to the local server managed by Codevisor or open the offline sample. See the [connection choices](../README.md#mac-app-with-local-workspaces). The bundle ID is `com.851labs.Codevisor.Blood`.

Choose **Run workflow** on protected main. The default checks the app without publishing. Enable publication to produce the Developer ID signed, notarized and stapled ZIP and a checksum on a `blood-local-*` prerelease. This workflow does not change the Swift apps or their update feeds.

1. Build the app with the locked SDK. Test the reader against temporary local server fixtures. Package the ten files in fixed order, then unpack and exercise them again.
2. A clean signing runner checks the digest, build identity, metadata, file types, Mac architecture, platform and system imports. Only the fixed file list can be written. Sign the image library and reader before sealing the app. Use the hardened runtime without extra entitlements. No step on the signing runner launches downloaded code.
3. Submit the ZIP, staple the ticket and check the reopened archive with Gatekeeper. On a fresh Mac runner without signing credentials, check the digest and run the installed signature check, two headless captures, development flag rejections and isolated reader exercises.
4. The publication job checks the ZIP digest and reconciles a draft against the target commit and asset checksums before making it public.

## Standalone preview builds

[Blood preview](../../../.github/workflows/release-blood.yml) builds for macOS on Apple silicon and Windows x64 after changes on main. GitHub-hosted runners use Node from `.node-version`, a fresh SDK cache and a SHA-256 pinned Blood release. CI rejects a changed lockfile. It lints the app, runs package and native tests, compiles the optimized `codevisor.preview.main` entry and packages only the executable, app metadata and notices.

Both jobs re-open the archive, inspect native imports and render an example chat and UI Playground in an isolated temporary folder without stdin. The preview rejects the development reader and snapshot flags. Its chat data and preferences live in memory. It does not send prompts to a harness, read workspace data or register a background service.

The Windows job opens the unpacked offline app and checks native hit testing at the current monitor scale. It verifies the sidebar controls, drag area, resize edge and all three caption buttons. The probe only targets the preview process it starts.

The Linux job builds the same preview on Ubuntu x64 with Mesa software Vulkan. It exercises the shader fallback contract, runs the native tests, checks workspace and Playground pixels, then opens the client inside a private Xvfb and Openbox session. It drags the frame, sends a sample message, toggles the sidebar and Bots/Code controls, resizes, and closes the window. The job saves the screenshots for review. Linux is currently a build and interaction check only. The two release archives are unchanged.

## Publish

Choose **Run workflow** on protected main and enable **Sign, notarize and publish**. The default runs the checks only. Distribution requires both platforms to pass. The Windows build is unsigned. Keep the short-lived Mac signing input internal.

1. A new Mac runner verifies the archive digest, file manifest, Mach-O format, original build number and bundle ID. It never runs the downloaded binary. It signs only this bundle, with the team's Developer ID Application certificate, a secure timestamp and the hardened runtime. There are no added entitlements. The keychain and credentials are temporary.
2. The notarization step submits the signed ZIP to Apple. It requires acceptance, staples and validates the ticket, then checks the signature, ticket and Gatekeeper assessment again from the final ZIP. A failed check stops publication.
3. A separate job gets release write permission. It verifies the platform digests, uploads both archives and SHA256SUMS as a draft, and checks the reported asset digests before publishing. The workflow owns the `blood-preview-<run id>` tag. These prereleases remain separate from Codevisor Alpha, Stable, Sparkle, Homebrew and TestFlight.

The signing step uses the existing `APPLE_TEAM_ID`, `APPLE_CERTIFICATE_BASE64` and `APPLE_CERTIFICATE_PASSWORD` secrets. Notarization uses the same team ID with `APP_STORE_CONNECT_API_KEY_BASE64`, `APP_STORE_CONNECT_API_KEY_ID` and `APP_STORE_CONNECT_ISSUER_ID`. No credential is required to build. See [Apple's notarization guidance](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).

If infrastructure fails, re-run the failed jobs with the original artifacts. Signing inputs expire after a day. A matching, complete draft or published release can be verified again. Incomplete uploads and conflicting tags fail closed. Inspect any leftover draft before starting another run.

## Check downloads

Download SHA256SUMS and compare the matching line with the output on your machine.

```sh
shasum -a 256 Codevisor-Blood-macOS-arm64.zip
```

```powershell
Get-FileHash -Algorithm SHA256 Codevisor-Blood-Windows-x64.zip
```

The Mac bundle ID is `com.851labs.Codevisor.Blood.Preview`. Verify a downloaded app with `codesign --verify --strict --deep "Codevisor Blood.app"` and `spctl --assess --type execute --verbose=2 "Codevisor Blood.app"` before opening.

## Local verification

Run `node apps/blood/dev.mjs preview --build-only` to compile just the preview. The CI staging scripts expect fresh checkout and output directories, all SDK notices, an absolute `BLOOD_BIN`, `BLOOD_CACHE_DIR`, and positive `GITHUB_RUN_NUMBER` and `GITHUB_RUN_ATTEMPT` values. Use the CI workflow for actual distribution. Keep downloaded SDK archives and signing material outside the repository.

## App artwork

Edit [Preview.svg](../brand/Preview.svg), then run `node apps/blood/brand/generate.mjs` at the checkout root on macOS with the repository dependencies installed. Commit the source and both generated icons together. The generator uses Sharp and the system `iconutil`. CI uses the checked-in files.

The Mac signing job compares the packaged icon with the one in the release commit. On Windows the preview build decodes each PNG, embeds the ten resolutions in the executable, checks the resources and loads each size through the OS. Only the executable and its normal runtime files ship.
