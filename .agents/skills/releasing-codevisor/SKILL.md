---
name: releasing-codevisor
description: Use when the user asks to publish, release, promote, or cut a new Codevisor version, to check which Alpha can become Stable, to verify a published release, or to submit the Chrome extension or an iOS beta.
---

# Releasing Codevisor

Stable is a promotion, never a rebuild. Three workflows produce every release:

- `Build` (`build.yml`) is started by `Start Build and Blood checks` after a
  merge: at once when the merge changes what people see in the Mac or iPhone app
  or its title starts with `Repair main:`, otherwise at most once an hour. Blood
  and documents alone start none, and after three hours one starts whatever
  changed. The paths are in `scripts/release/release-paths.json`.
  To get a Build now, run `gh workflow run build.yml --ref main`. It waits for
  the one that runs. It runs the checks in `CI` (`ci.yml`) first, then builds and
  signs the app, server, and iOS artifacts
  only if they pass. While one Build runs, later pushes wait and only the
  newest one runs next, covering every commit since the last Build that
  passed. It starts by tagging its commit `vVERSION-alpha.BUILD`: GitHub lets a
  workflow tag a commit only while main has the same workflow files, which is
  no longer sure when the build ends. A tag without a release is a build that
  was never published. Build never contacts Apple's distribution services.
  An Alpha is published only when something in it changed since the last one, so
  the newest commit of main often has none. Name the Alpha to promote then.
  The server for Intel Macs is made on an Arm Mac and was only ever tried under
  Rosetta, never on a real Intel Mac. When somebody reports a problem on one,
  look there first: `setup-intel-mac` and `scripts/release/try-server.mjs`.
- `Release alpha` (`release-alpha.yml`) runs every 30 minutes or on dispatch
  and ships the newest successful build: it notarizes the app, publishes the
  Alpha Sparkle and server feeds, then turns the build's tag into the
  prerelease with every artifact plus `release-provenance.json`. That
  prerelease is the release record. Its TestFlight job then uploads iOS to the
  internal group and, once Apple has the build in testing, attaches
  `ios-testflight-build.json`; a missing marker is retried on the next run.
  Builds superseded between runs are never published and cannot be promoted.
- `Release stable` (`release-stable.yml`) takes a published Alpha tag, verifies
  it, and ships the same bytes as Stable: tag, Stable Sparkle and server feeds,
  Homebrew, and a versioned Chrome extension package. After that it calls
  `Release browser extension` with `only_if_changed`, which submits the
  extension to the Chrome Web Store only when
  `packages/automation/resources/browser-extension` changed since the newest
  `browser-extension-v<version>` tag, then tags the submitted version.

After publication verification passes, `Release stable` marks the release as
GitHub `latest`. Alpha releases remain prereleases and never advance `latest`.

Public iOS TestFlight publication uses the separate, manually triggered
`Release beta` workflow. Do not dispatch it as part of a normal
macOS/server release; submit an iOS beta only when requested.

Do not create, move, or push a version tag manually. The workflow owns the tag.
The one exception is a Stable release whose Alpha is older than a change to
main's workflow files. `Release stable` then stops before publishing anything
and names the tag to push:

```sh
git push origin "${source_sha}:refs/tags/vVERSION"
```

## Prepare

Require a clean release scope and find the Alpha to promote:

```sh
git status --short
git fetch origin main --tags
git tag --points-at origin/main --list 'v*-alpha.*'
```

If main HEAD has no published Alpha yet, dispatch `release-alpha.yml` (it
publishes the newest successful Build run) and monitor it, or promote an older
published Alpha instead: `gh release list --limit 10` lists them. Record the
Alpha's commit as `source_sha`:

```sh
source_sha="$(git rev-parse 'vVERSION-alpha.BUILD^{commit}')"
```

Generate the prospective Stable notes locally:

```sh
node scripts/release/generate-release-notes.mjs \
  --channel stable \
  --version VERSION \
  --commit "$source_sha" \
  --output /tmp/codevisor-release-notes.md
```

Read the notes. Every non-merge commit since the previous Stable tag must
appear exactly once. Fix the generator or commit subjects before releasing if
coverage is incomplete; never substitute GitHub's automatic notes.

When `scripts/release/notes/VERSION.md` exists on main, the GitHub page shows
that summary and links to the complete notes, which start with it too.

## Promote

Confirm the numeric version and ensure its immutable tag is unused:

```sh
git ls-remote --tags origin refs/tags/vVERSION refs/tags/vVERSION^{}
gh workflow run release-stable.yml --ref main -f version=VERSION
```

Without `alpha_tag`, the workflow promotes the Alpha published for current main
HEAD. To promote an older published Alpha, pass its tag; the workflow tags that
Alpha's commit, not HEAD:

```sh
gh workflow run release-stable.yml --ref main -f version=VERSION -f alpha_tag=vVERSION-alpha.BUILD
```

Monitor the resulting `Release stable` workflow through completion.

## Verify

Verify all of the following before reporting success:

- `vVERSION` points to the original Alpha source SHA (the promoted Alpha's
  commit, which may be behind main HEAD when `alpha_tag` was given).
- The Stable macOS ZIP (`Codevisor-macOS-arm64.zip`, the only architecture
  built) has the same SHA-256 as the Alpha ZIP it was promoted from.
- The GitHub release body lists the changes of the generated changelog with
  their pull requests, or the summary of `scripts/release/notes/VERSION.md` with a
  link to the complete notes, and is non-empty. GitHub allows 125,000 characters; longer
  notes end with a link to the complete ones on the update server.
- The arm64 Sparkle appcast contains the promoted build without an Alpha
  channel, and its enclosure has a valid Ed25519 signature.
- `https://updates.codevisor.dev/server/stable.json` reports `VERSION` and all
  four server targets.
- macOS artifacts are Developer ID signed, notarized, and stapled.
- Homebrew points to the same Stable artifacts and keeps `auto_updates true`.
- The versioned Chrome extension ZIP and checksum are attached to the Stable
  release, and the `submit-browser-extension` job either logged why it skipped
  or pushed `browser-extension-v<VERSION>`. Dispatch `Release browser extension`
  (`release-browser-extension.yml`) by hand only to re-run a submission the
  user asks for; `dry_run` checks the package and Google sign-in without
  submitting.
- GitHub `latest` points to the promoted Stable release, and the download
  URLs under `releases/latest/download` resolve to that release.

If publication fails before tagging, fix `main`, wait for the new HEAD's Alpha
to be published, and dispatch the next unused version. If it fails after tagging, repair the
same release idempotently without moving the tag or rebuilding artifacts.
