# A working day on Linux

Everything about the system is in `packages/blood/ui/linux`, and the renderer that isn't Metal in `packages/blood/ui/renderer`. Windows uses that one too. `packages/blood/docs/TOOLS.md` says how to run, test and package it. Try a change of the window on GNOME, on a small Wayland desktop such as sway, and on X11, because each tells a window other things.

The trials ran on Ubuntu 24.04 in a container with an NVIDIA GPU and without a screen: the real GNOME Shell 46 without a monitor, sway, and Xvfb with Openbox. CI opens the package on Debian 12 and 13, Ubuntu 22.04 and 24.04, Fedora, Rocky Linux 9, openSUSE Tumbleweed and Arch, and on ARM on Debian 12 and Fedora.

## Checked

- [x] The window opens on Wayland and X11 with the same glass, materials and letters as on a Mac. `apps/client/docs/REFERENCE.md` lists what is different on purpose.
- [x] GNOME: start from the app menu, a second start that brings the window forward, dark mode, tiling, full screen, 150 % scaling and the file dialog.
- [x] KDE Plasma 5.27 and 6 on Wayland: window frame, shadow, dark mode, maximize, tiling, 125 % and 150 %, KDE's file dialog, Korean with Fcitx5, and a notification with our name and icon whose click brings the window back.
- [x] Typing with dead keys, and Korean and Chinese with ibus and Fcitx5. Return confirms marked text and doesn't send the message.
- [x] Background mode: the app goes on without a window, with an icon and its menu in the tray of KDE, and of GNOME with the extension that Ubuntu brings. Without a tray another start brings the window. It takes 7 MB then and never wakes up.
- [x] Open at login, on every desktop that starts programs then. Switched off in the desktop's settings, it is off in ours too.
- [x] Shortcuts with Alt, and on a French keyboard. Alt and a letter type nothing.
- [x] A terminal: Alt with letters and signs in bash, such as Alt+F and Alt+., Control on a French keyboard, and Korean, also on a server without a language.
- [x] Hebrew and Arabic, alone and in one line with English: names, buttons, fields, the caret and the selection.
- [x] Pictures, links and words from Chrome and Firefox, dragged or copied into a message, and words from a field into a page. Files to and from file managers.
- [x] Links, folders and saved files open in the apps of the system, which come to the front, also when the browser was open already. On small desktops such as sway, where a link's program is the browser itself, a second link opens too.
- [x] Web pages in a pane, on Wayland and X11, at 100, 150 and 200 %: links, new tabs, pop-ups, forms, menus, tooltips, the questions of a page, downloads, files for a page, full screen, copy and paste with other programs, files, words and pictures dragged into a page and out of it, Chinese with an input method, and the tools for developers. The app's shortcuts work in a page, and Tab goes into it and out again. The package brings Chromium with its sandbox. Pages that can be dark are so while the app is. `browser.md` says how it works.
- [x] Who signs in on a web page stays signed in after a restart of the app, a logout and a crash, separately for each machine. Settings → Delete app data removes it too. Only the installed app keeps anything, and a trial begins empty each time.
- [x] Sign in to the Codevisor account in the browser of the system, which opens the app again with the answer. The sign-in stays after a restart, in files that only this person can read, and signing out takes it away. Tried with a made-up cloud.
- [x] Emoji in color, from a font of pictures as in Ubuntu and from one of shapes as in Fedora.
- [x] A window that was on a larger screen before, and a first one, fit a small screen with their top in sight.
- [x] Window buttons on the left or the right, as GNOME's setting says.
- [x] One install brings app and server. The first window connects to its server, and the server goes on when the window closes. A server that the person had before is used instead. Removing the package ends ours and leaves the data.
- [x] The app updates itself: it fetches a newer version, ends, and is back with everything in its place, or with the old version when the new one crashes. App and server change together. A server that the person installed stays as it is then, and takes its own newer versions the same way. Another device can ask for both. Settings → Updates goes back to the version before, and what was made since then stays. Tried with a made-up feed, as nothing is published yet.

## Left

What people see every day comes first.

- [ ] (M) Web pages with a screen reader. It reads the buttons around a page, and nothing in it.
- [x] (S) The suggestions of a field in a page (`<datalist>`). Chromium doesn't give them to us without a window, so a script in each frame finds what fits (`lists.js`), and the client draws it.
- [x] (S) Upload a whole folder to a page, with the names of the folders in it. Chromium would ask in a window of its own first, and ends when it can't open one. So the page gets the files, and `folders.js` tells it the names. A script of the page that makes a form of its own out of them has to give the names itself, which Chromium otherwise does.
- [x] The middle button in web pages: it pastes what was selected last in any program, and what somebody selects in a page can be pasted elsewhere the same way, but never a password. On a link it opens a tab.
- [x] (M) Use the whole app with a finger on a touchscreen, on Wayland. A tap is a click, a second one close to it a double click. Moving scrolls and glides on, and two fingers zoom. Resting and letting go opens the menu, and resting and then moving drags or selects. The window moves by its toolbar and grows at its edges. Web pages get the fingers themselves. Hold a word there to copy it, a link for its menu, or a field to paste. Before, no finger did anything, in the app or in a page.
- [x] (S) Use the window on a tablet without a keyboard. It looked inactive there, and its rows took no click.
- [x] (S) The same touch on X11, in the app and in web pages. Window managers there move a window only with the pointer, so it follows the finger by itself, and one that fills the screen gets its size back on the way. Tried with the window managers of GNOME and KDE and with Openbox, on an X server with a made-up touchscreen. Edges of the screen don't catch a window that a finger moves.
- [ ] (S) Handles at both ends of a selection in a web page, to make it longer with a finger.
- [x] (S) Print a web page: with Ctrl+P, from its menu, or with a button of the page. The dialog is the desktop's own, for all pages, some of them or what is selected, and remembers the printer and the paper. Where a desktop has none, the page opens as a PDF. Seen with GTK's dialog on X11 and Wayland, printing to a file. No machine here has a real printer.
- [ ] (M) A real screen with 120 Hz, and one with 240. A frame takes about 2 ms with an NVIDIA card and 20 to 35 without one, but nobody has seen it on such a screen.
- [x] Messages in Hebrew and Arabic, on every system: bold words, code, links, lists and wrapped lines are in the order in which people read them, in the transcript, the message field and the sidebar, with selection and caret.
- [ ] (S) Scroll with a real touchpad on X11. It is smooth and glides there, and a finger should move the page as far as on Wayland, but no machine here has one.
- [ ] (M) Present on Wayland with NVIDIA's driver. The trial machine's driver couldn't, so there the client used software. X11 works with it.
- [x] (S) Compare text and glass with the Mac at 200 %, in 172 pictures of each. Text, glass, icons and places match, also the size of emoji above 13 pt. Two small differences stay: the dot of a list is 2.7 pt wide and not 3.8, because it is Inter's, and small grey text has a little less ink, in dark colours about a tenth.
- [ ] (S) Measure the start and the memory again once glass is compiled ahead. Before: 315 ms to the window and 392 to the first picture with a GPU, 359 and 385 without, and 74 and 131 MB of its own.
- [ ] (S) Save a speed baseline for a Linux machine, so that `./b speed` can tell when something gets slower.
- [ ] (M) Packages from our own feed for apt and dnf, or from the distributions. Until then a person downloads the first one. [The plan](../LINUX-FEED.md)
- [x] (S) Remove the newer versions in `~/.codevisor/versions`, about 800 MB each, when the package goes. The person's data and a server of `install.sh` stay.
- [ ] (S) Build the packages and the archive of the feed in the release job. So far `./b package` makes the packages by hand, and nothing is published. [The plan](../LINUX-FEED.md)
- [x] (S) The command `codevisor` in the package, for people who use it in a terminal. `install.sh` gives it to servers.

## Later

- [ ] (S) Build the client on Linux without Rust. It needs two finished libraries, the small wgpu and the networking library: the release job could upload them beside GhosttyKit under `dev-artifacts`, named by the hash of what they are made from, and only a checkout without Rust would take them. For now `./b` says in one sentence how to install Rust, because that is one command and no user of the app notices the difference.
