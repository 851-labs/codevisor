# codevisor-update

A small program that takes a computer from one version of Codevisor to the next, and back when the next one doesn't
work. It is separate from the app and the server because it has to live on while either of them is replaced.

```
codevisor-update keep-early <plan>         copy this version while the new one is downloaded; prepare uses the copy
codevisor-update prepare <plan> <record>   keep this version and leave a guard behind
codevisor-update watch <record>            follow the change to its end; one guard works at a time
codevisor-update resume <record>           start the guard again if the change isn't over, after a power cut for example
codevisor-update restore <record>          go back to the kept version because the person wants to
codevisor-update go-back <record>          the same, for the version that runs: the guard ends it and does the rest
codevisor-update tidy <record>             give up the kept version when its time is over
codevisor-update status <record>           say where the change stands
codevisor-update check <source>            say whether there is a newer version, and change nothing
codevisor-update fetch <source>            get the newest version ready, without installing it
codevisor-update hand-over <wish>          give the place of the app that runs to another version, for good
codevisor-update page <frame> <app> <process> <look>  the page of an update, until the app has a new window (Mac)
codevisor-update rights <plan>             say in one line of JSON what an administrator has to allow before prepare; also with the record, before go-back
codevisor-update allow <plan> <reason>     the same with a question of its own, for a terminal; 78 when somebody cancels
```

## How it goes

1. The old version stops its server and calls `prepare`. That copies the whole version and both databases, writes the
   record, copies this program beside the record and starts it from there. If any of that fails, nothing changes.
2. The new version takes the place of the old one. Sparkle does that on a Mac; elsewhere the guard does. In between, the
   guard copies the databases once more, with what the old version wrote at its end. A new app that Sparkle opened says
   `waiting` and opens no database until that is done.
3. The new version writes `first-launch.json` before anything else and counts up while it works. The guard reads it.
4. `healthy` ends the change. A crash, a minute of silence or a report of failure brings the old version back.
   Where neither systemd nor macOS looks after the old version, the guard starts it again if it ends right away.

`state.blood` holds every state and every step between them. `update.json` is that state on disk, and only the guard
writes it.

## Rules that keep it safe

- **The version changes last and in one step.** Databases go back first. When the power goes in between, the new version
  is still in place, starts again and calls the guard, which goes on. The old version couldn't do that.
- **Copies stay until the old version is back**, so that going back can happen twice. Then the guard removes them.
- **The first copy counts until the second one is complete.** They have different names, and the record says which one
  counts. Without room for the second one the first one stays, and `copies` in the record says why.
- **Nothing is copied once the new version can have opened the data**, because then it could be damaged already.
- **A database is copied before its journal**, and again if SQLite wrote to it in between. The `-shm` file is never
  copied. A damaged database isn't deleted: it stays beside the good one as `<name>.damaged-<build>`.
- **The guard counts its own waiting** and never asks a clock, so a computer that slept doesn't look like a version that
  hangs.
- **Without room there is no change.** A disk that can't clone needs room for real copies and 1 GB more. Otherwise
  `prepare` says so, and the old version stays.
- **Only programs that run from the version's own folder are ended**, found by their path.

## Where only an administrator may replace the app

For somebody who isn't an administrator, an app in /Applications can only be exchanged by root. The guard stays a program
of the person, and a second `codevisor-update`, the root mode, makes the exchange for it (`live/root.blood`).

- `rights` answers `"none"`, `"ask"` or `{"impossible":{"why":"…"}}`. To ask, the app has the system show its question for
  an administrator, with a command that the app makes by itself. The updater inside the app is a file, and where the app
  belongs to the person, their programs could change it. `prepare` and `go-back` refuse with 77 until somebody has allowed
  it.
- **Root starts only a copy that it has checked.** The command copies this program from the app into a folder of root,
  has `codesign` check the copy, and starts that. Whatever the person's programs did to the app, they can't get root.
- It changes only an app directly in `/Applications`, and installs only a whole app with our signature and the build that
  was named in the question (`is_whole_app`). Plans and versions are files that every program of the person can change.
- Each copy gets a room of its own that root just made, and the old app stays in its room until the guard says that it's over. Only after a restart the copy of the guard counts.
- It waits two hours for the first guard, stays as long as that one works and one minute longer, and never longer than a
  day. Then it ends by itself.

`power_cut_tests.blood` copies the disk before every step of the guard and goes on from each copy.

## Linux

When systemd stops a service, it ends everything that was ever started from it. So the guard of a service gets a service
of its own through `systemd-run`. `service.test.mjs` updates a made-up server from inside its own service. It runs where
systemd answers for this account.

The app on a desktop (`desktop` in the plan) starts its server itself, and that one can be a service of the person. Then
the guard stops the service first, and gets a service of its own too, with the runtime folder and the names of the screen from the app. The app
that it starts gets a scope, so that it doesn't end with the guard. `packages/blood/scripts/linux/try-update.mjs` goes
through it with the real package.

An update of the package through apt, dnf or pacman has no guard, so there is no way back and no copy of the databases.

## Windows

Windows can't replace a program that runs, and can't exchange two folders in one step. There each version has its own
folder `server-updates/windows-<build>`, and the file `windows-build` has the number of the one that starts, as in every
update of today. The installed version stays for good, because it has the launcher.

A Blood program for Windows needs `vcruntime140.dll`, which a fresh Windows doesn't have. The package has to bring it
beside the program, and the guard takes it along.

## What it keeps, and how long

The record, the old version and the copies are in `~/.codevisor/update`. A server without the app has them in `update` in
its data folder, and its old version beside the new one. They go after 7 days, or as soon as less than 5 GB of the disk
is free, and on the first day only below 1 GB. They never go before the new version has shown that it works.
`keeping.blood` has these numbers. The Blood server calls `tidy` every hour.

## Work on it

`node ../../scripts/blood.mjs test .` in this folder. The tests use real folders and processes in a temporary directory
and never an installed Codevisor.

`node --test trial.test.mjs` goes through whole changes with the built program and a feed of its own. It needs
`openssl`. The `curl` of Windows leaves out `CURL_CA_BUNDLE`, so there the updater hands that file over.
