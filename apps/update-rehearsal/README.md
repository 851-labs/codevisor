# Rehearsal of the change from the Swift app to the Blood app

Takes the published app with data in it, lets it update itself to the last Swift version and from there to a small
stand-in written in Blood that has the same identity, and checks that data, Keychain items and permissions survived. One
feed offers both versions, as the real one will. It runs only inside a virtual Mac: every script
and the stand-in itself refuse to start anywhere else. Only the test for servers runs elsewhere.

## Parts

- `standin/`: an app that shows which permissions, Keychain items and settings of the old app it can use. It behaves as
  `~/rehearsal/behavior` says: `works`, `slow`, `crashes`, `hangs` or `damages-data`.
- `scripts/make-standin.mjs`: lays out and signs the stand-in on a Mac that has the Developer ID certificate, and
  compares its designated requirement with the published app's. Leave `.app` out of the folder's name there: macOS would
  list it as a second Codevisor.
- `scripts/make-last-swift.mjs`: puts the Swift code of this repository and the guard into the published app, and signs
  that. It takes an app that `scripts/release/build-macos-xcode.sh` built.
- `scripts/pack-update.mjs`: packs a version as an update, signed with a test key, and adds it to the feed. The Blood
  version gets the mark that switches the app's guard step on.
- `scripts/feed.mjs`: the update server. The published app has its feed address built in, so `setup.sh` points that name
  at this Mac, makes a certificate for it, and starts the feed as a daemon that is back after a power cut.
- `scripts/setup.sh`, `scripts/seed.sh`: prepare the virtual Mac and put a project, a bot and a chat into the app.
- `scripts/start-over.sh save`: keeps the app and its data as the starting point of every case. Permissions and Keychain
  items stay with macOS.
- `scripts/take-last-swift.sh <results> <build>`: the first of the two updates. Its end is the starting point from then on.
- `scripts/case.sh <case> <results>`: goes back to that point, asks the app to update, writes a timeline, and compares
  everything before and after.
- `scripts/go-back.sh <results>`: goes back by choice from a version that works.

## Power cut

`CUT_POWER_AT=<state> scripts/case.sh <case> <results>` restarts the Mac without warning as soon as the change gets to
that state. Programs aren't asked to end, and what is still in memory is lost. Go on with
`scripts/after-power-cut.sh <case> <results>` once somebody is logged in again.

## A server without the app

`server.test.mjs` takes today's server to the Blood server, back, into a version that doesn't start, and forward again.
It has its own folder, port and data, and needs no virtual machine on a Mac. On Linux the server is a service of this
account, so it refuses to start where there is a Codevisor already. `.github/workflows/rehearse-server-update.yml` shows
how to build both servers and the feed it needs.

On Windows x64, set `OLD_SERVER` to a staged TypeScript release (build 7) and `NEW_SERVER` to a staged Blood
release (build 8) with `libexec/codevisor-update.exe` and its runtime DLL. Keep the Windows launcher, setup scripts,
and the build metadata in `apps/server/dist` in both releases. The test writes the local archive and checksum
to `FEED_FOLDER`. Run `scripts/feed.mjs` with that folder, a local certificate for `updates.codevisor.dev` and
its test key. Set `FEED_AUTHORITY` to the certificate and run `node --test apps/update-rehearsal/server.test.mjs`.
The test routes the update host to loopback for the test server only. The rehearsal starts on a numbered update to an older install. The original install remains in place
when a numbered version takes over. Going back to that install clears the selection. Going back to an earlier
numbered release must restore its build number, even when the original install directory is unknown.

## What to look at

`difference.txt` has everything that is lost, changed or new. `timeline.log` has the states with their times.
`standin.json` has what the stand-in could use. Values are compared by fingerprint, because they can hold what somebody
wrote.
