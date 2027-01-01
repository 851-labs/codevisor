# Rehearsal of the change from the Swift app to the Blood app

Takes the published app with data in it, lets it update itself to the last Swift version and from there to the Blood
client, or to a small stand-in written in Blood that has the same identity, and checks that data, Keychain items and
permissions survived. One feed offers both versions, as the real one will. It runs only inside a virtual Mac: every
script and the stand-in itself refuse to start anywhere else. Only the test for servers runs elsewhere.

## Parts

- `standin/`: an app that shows which permissions, Keychain items and settings of the old app it can use. It behaves as
  `~/rehearsal/behavior` says: `works`, `slow`, `crashes`, `hangs`, `damages-first-page`, `damages-middle` or
  `cuts-off-data`. Damage is found by the real server inside, and the stand-in only passes on what that says.
- `scripts/make-standin.mjs`: lays out and signs the stand-in on a Mac that has the Developer ID certificate, and
  compares its designated requirement with the published app's. Leave `.app` out of the folder's name there: macOS would
  list it as a second Codevisor. `REAL_CLIENT` names a program to pack instead, such as the one that
  `./b build client.main` makes. Never open the result on a Mac in use: it has the identity of the installed app and
  takes its data.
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
- `scripts/skip-last-swift.sh <results> <signed Blood app>`: puts the Blood app in the place of an older Swift version by
  hand, as Homebrew does, and waits until the last Swift version has come and gone by itself.
- `scripts/spoil.sh <case>`: the real client has no behavior to choose, so this spoils its first launch from outside.
  `case.sh` starts it when `REAL_CLIENT` is set. It knows `crashes` and `hangs`, which begin after the first report,
  `crashes-at-once` and `hangs-at-once`, and the three kinds of damage to the server's database. `damages-own-first-page`
  and `damages-own-middle` damage what the app itself keeps.

## Power cut

`CUT_POWER_AT=<state> scripts/case.sh <case> <results>` restarts the Mac without warning as soon as the change gets to
that state. The programs of the change are frozen first, so that none of them sees the system go down around it, and what
is still in memory is lost. Go on with
`scripts/after-power-cut.sh <case> <results>` once somebody is logged in again.

## A server without the app

`server.test.mjs` starts the server that people have today, as it was published. It takes the last TypeScript version
first and from there the Blood server, goes back, gets three versions that damage the data, each in another way, and one
that doesn't start, and goes forward again. Then the Blood server updates itself from the feed that is signed, here with a
made-up key, and comes back from a version that doesn't start. That part doesn't run on Windows yet. It has its own folder, port and data, and needs no virtual machine on a Mac. On Linux the server is a
service of this account, so it refuses to start where there is a Codevisor already.
`.github/workflows/rehearse-server-update.yml` shows how to get the published server, build the other two and serve the
feed it needs.

### A heavy data folder

`scripts/heavy-folder.mjs` makes the home folder of somebody who uses Codevisor a lot, with made-up
content. The released server creates it, its own database code writes every row, and it adds worktrees,
archives and attachments while it runs. Without other numbers that's 1,700 archived chats, six of them
with 5,400 messages, 11,000 calls that wait for machines that are gone, seven bots and 140 worktrees.

```sh
node scripts/heavy-folder.mjs <unpacked released server> <new home> [GB] [chats]   # 6.5 GB take about an hour
node scripts/watch-server.mjs <home> <minutes> <report.json> <server program>      # when it answers, and how fast
node scripts/compare-folders.mjs <home before> <home after>                        # every row and every file
```

`watch-server.mjs` starts the server on that home, asks two questions all the time and opens what an
app opens. Servers started this way report nothing and join no account.

| Variable           | What it names                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `PUBLISHED_SERVER` | The unpacked archive that `https://updates.codevisor.dev/server/stable.json` names for this system |
| `LAST_SERVER`      | A TypeScript server of this repository with a build number above the published one                 |
| `NEW_SERVER`       | A Blood server with the guard and a higher number                                                  |
| `FEED_FOLDER`      | The folder that `scripts/feed.mjs` serves. The test writes the archives and their checksums there  |
| `FEED_AUTHORITY`   | The certificate that the feed's one for `updates.codevisor.dev` comes from                         |

On Windows, run the published server's own `scripts/setup-windows.ps1` in the unpacked folder first. It brings the
runtime and the dependencies.

On Windows x64 the Blood server needs `libexec/codevisor-update.exe` with its runtime DLL. Keep the Windows launcher,
setup scripts, and the build metadata in `apps/server/dist` in all three. The test routes the update host to loopback for
the test server only. The published install stays in place, because it has the launcher, and every later version gets a
numbered folder beside the data. Going back must select the number of the last TypeScript version again.

## What to look at

`difference.txt` has everything that is lost, changed or new. `timeline.log` has the states with their times.
`standin.json` has what the stand-in could use. Values are compared by fingerprint, because they can hold what somebody
wrote.
