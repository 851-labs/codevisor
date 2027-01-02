# The app in apt and dnf

A plan, decided on 2 January 2027 and not built yet. `./b package` already makes a `.deb`, an `.rpm` and a package for Arch, and [CI installs them on ten systems](../../packages/blood/scripts/linux/try-package.sh). Nothing is published, so a person can't get them.

## What a person does

**Download and open.** The website offers the `.deb` and the `.rpm` for their processor, and the app store of the system installs it. Nobody types anything. The package sets up our feed, so the next versions come with the updates of the system. Chrome and VS Code do it the same way. The download page says so in one sentence, and `/etc/default/codevisor` switches it off. Removing the package takes the feed and its key away again.

**Or in a terminal,** once. On Debian and Ubuntu:

```sh
sudo curl -fsSLo /etc/apt/sources.list.d/codevisor.sources https://updates.codevisor.dev/linux/codevisor.sources
sudo apt update && sudo apt install codevisor
```

On Fedora and Rocky Linux, and on openSUSE with the same file and `zypper addrepo`:

```sh
sudo curl -fsSLo /etc/yum.repos.d/codevisor.repo https://updates.codevisor.dev/linux/codevisor.repo
sudo dnf install codevisor
```

`codevisor.sources` has our public key in it, which [apt reads since 2.4](https://manpages.debian.org/trixie/apt/apt-secure.8.en.html), so on Debian 12 and Ubuntu 22.04 and later. Debian 11 would need the key as a file of its own. A key that is only named there counts for our feed alone, never for the rest of the system.

Arch has no such way for everybody: its users take such programs from the AUR, and that needs an account. Until somebody wants to have one there, Arch gets the download.

## Where the feed is

At `updates.codevisor.dev/linux`, in the storage that has the updates of the app and the servers. No new account and no new address.

| Path           | What it has                                                                     |
| -------------- | ------------------------------------------------------------------------------- |
| `linux/apt`    | One suite, `stable`, for x64 and ARM: `InRelease`, `Packages`, and the packages |
| `linux/rpm`    | A folder for each processor: `repodata`, and the packages                       |
| `linux/*.repo` | The two files above, and the public key                                         |

Only Stable is in it. Whoever wants Alpha chooses it in the app, as on a Mac. The last three versions stay, so that an older one can be installed by hand.

Packages never change under their name and are uploaded first. The lists of them are uploaded last and never kept by a cache. Somebody who looks in between still finds everything that the older list names, as apt asks for a list by its hash.

## Who signs

**A new key, only for this.** The key of our update feed can't be used: apt and rpm want OpenPGP. RSA with 4096 bits is what Fedora uses itself, and the oldest systems should read it too. The test on the ten systems shows it.

- The main key is made once, by the owner, on their own computer. It stays off GitHub, in their password manager. Until then everything is tried with a made-up key.
- It signs a second key that can only sign, and that lasts two years. That one is a secret of the release job, beside the key of the update feed. When it leaks or runs out, the main key makes another, and nobody has to type anything again.
- For apt the job signs the list, `InRelease`, and that covers each package by its hash. For rpm it signs each package. The list for rpm is signed as well, but `codevisor.repo` doesn't ask for that: on Fedora such a question made GNOME's app store [hang for minutes](https://bugzilla.redhat.com/show_bug.cgi?id=2458182).

## How updates come

**The app goes on updating itself,** as on a Mac: it looks by itself, pauses the chats, keeps a copy of the databases, and goes back when the new version doesn't start ([how](UPDATE-PATH.md)). Updates of the system have none of that. So the feed isn't the usual way to a new version. It is there for the first installation, for computers where the app is rarely open, and for what only the system may replace: the starter, the service, and the helper of the web pages.

- The newer of the two always starts, whether it came from the app or from the system. That is how it works today.
- **An update of the system never ends anybody's work.** People run `apt upgrade` without thinking of their chats. The package ends nothing by itself. It asks the server to pause, and the new version starts when all chats have paused, as with an update in the app. If that isn't possible at once, the old version goes on and the new one waits for the next start. This has to work, with a busy chat and a queued message on Debian and Fedora, before the feed goes out. Today the package restarts the server at once.
- A version that the app took and that is older than the package never starts again, and 800 MB stay. The package should delete it, unless the app still runs from it.

## In the release job

1. Alpha builds the packages for x64 and ARM once, from the same programs as the archive of the app's own updates. They go through the ten systems before anything is published.
2. Stable takes the same files, as it does for everything else, signs them, writes the lists and uploads all of it.
3. Then the job installs the app from the real feed on Debian and Fedora, and updates it from the version before.

`nfpm`, which makes the packages, can sign them too. The lists come from `apt-ftparchive` and `createrepo_c`, both of which Ubuntu has.

Steps 1 to 3 change the workflows, so they wait until those are open again. What can be made before, with a made-up key and a folder instead of the storage, is the script that writes the lists, and its test on the ten systems.
