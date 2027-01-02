# A working day on Windows

Use a per-user trial install, its own loopback Windows server and a temporary project. The trial redirects shell registration, home and data, and its server has a port of its own. Never use management credentials. Test with a harness executable in the temporary profile. Keep screenshots and binaries out of the source tree.

The rehearsal machine runs Windows Server 2025 x64 with the Microsoft Basic Display Adapter at 1280 × 800. OpenCode 2.7.0 listed free models in standalone mode with an empty profile.

## Checked

- [x] The x64 installer rehearsal opens from Start, forwards a second launch, follows the numeric build pointer, rolls back and leaves the profile after removal. The production registry locations still need a bare desktop.
- [x] Media shows the image and both offline workspace titles fit at reference size in light and dark. The Swift sample has an online VPS. Its thumbnail background is also lighter in light mode and darker in dark mode.
- [x] Windows host tests accepted a workspace link only after the window registered. Eleven notification tests passed with simulated services, including focus, catch-up and read dismissal. Native delivery and playback are separate checks.
- [x] Start from the trial shortcut. Both process paths, the PID owning the loopback port and the navigation response belong to the installed pair. The original launcher hid Git for Windows. Adding just its registered command directory to the server changed health from missing to ready.
- [x] OpenCode found ten models. Big Pickle answered BLUE, remembered the color on a follow-up and answered in lowercase. Switching to New Chat marked a completed background turn unread.
- [x] Ctrl+T → File opened sample.txt. Saved a second line with Ctrl+S, closed the tab and saw both lines after reopening it.
- [x] Ctrl+T → Terminal focused Windows PowerShell. It printed the expected output and read the same two lines from the scratch project.
- [x] A focused chat added no banner. Minimizing the app during a turn produced one completion in Windows notification history. Opening the unread chat cleared that entry and left the test alert alone.
- [x] In an empty client profile, import generated 350 ms WAV, MP3, M4A, CAF and AIFF tones through the file picker. Each Play button responded. All five saved CAFs contained non-silent 44.1 kHz audio and appeared again after restarting. A six-second WAV showed the five-second limit and added no file.
- [x] Alt+F4 closed the trial client twice. The native host test exercises confirmation buttons and the checkbox.
- [x] Reopen the installed client from Start with the same scratch data. The OpenCode chat, sample.txt and PowerShell tabs returned. Change Windows display scaling from 100% to 125% with the chat open. The sidebar and composer fit, Ctrl+K focused Search commands and Escape returned focus to Message. Restore 100%.
- [x] Send another follow-up to the free model, switch to New Chat and minimize. The sidebar marked the conversation unread and Windows recorded one completion for that chat. Closing the client stopped its server. The trial uninstaller removed the application.

- [x] A morning on a scratch server with the made-up agent (`./b server --fake-agent`): chats, a split with PowerShell, editing and saving a file, a review, a bot, a feed post with a picture, settings, Ctrl+K, and a stretch with the keyboard alone. After a restart the tabs, the split, the appearance and the switches were as before. A repository without a pull request says so.
- [x] The tab of a terminal says PowerShell or Command Prompt instead of the path of the program, also for a terminal that another computer opened.
- [x] In New Chat, Alt+1 to Alt+3 open the machine, the project and the location. Bots and Code moved to Alt+Shift+1 and Alt+Shift+2. Ctrl+Tab leaves an editor instead of typing a tab.
- [x] The taskbar, the notifications, the launcher and setup show the Codevisor icon, and Windows calls the program Codevisor.
- [x] Clicking the banner of a finished chat restored the minimized window and opened that chat. Windows delivers the click to the multithreaded apartment, which used to end before.
- [x] Notification area mode: the icon stays when the window closes, a click opens the window again, and its menu has Open, Settings and Quit. Quit asks first, also without a window. The menu key opens the menu of a row.
- [x] Asked to end as at a sign-out, with a message half written, the app ended by itself after about 0.1 s and had the message after the next start.
- [x] The main window and the settings come back where they were, with their size and maximized if they were. The floating call controls move into view when their display goes away. The host test plays both, as the rehearsal machine has one display.
- [x] The installed app opens from Start, keeps to one copy, and runs its own server, which goes on when the app ends. A link opens its workspace in the open window. Settings → General has "Open at login", and Windows lists Codevisor under Apps > Startup.
- [x] The app updates itself from a signed feed, goes back from a version that crashes, can be installed over, and leaves only the person's data when it is removed (`packages/blood/scripts/windows-client/try-app.mjs`). No console window shows up in all of that.
- [x] A test notification arrives with our icon, and clicking it leaves the view alone. With notifications turned off for Codevisor in Windows, the settings say so and lead to the right page, and after allowing them there the hint goes away.
- [x] With "System" as the appearance each window opens in the theme of Windows, and follows when it changes.
- [x] Web pages open in tabs, splits and windows of their own, and move between them with what was typed. Links, popups with a form, questions, downloads, choosing a file, find, zoom, developer tools and the app's shortcuts work from inside a page. When Chromium ends by itself the page says so, and Try Again or Ctrl+R brings it back.
- [x] Several windows: a pane in its own window keeps working when the main one closes, and goes back to its place when its own closes. It comes back after a restart. Ctrl+Q asks once in the window in front, and Ctrl+, opens the settings from each. Nothing uses the processor while nobody does anything.
- [x] The Notifications page has the sections, the order and the controls of the Mac's in both themes. Only what it says about permission is Windows' own.
- [x] A screenshot, files copied in Explorer and files out of a ZIP can be pasted into a chat and a post, or dropped there. A photo from a phone stands upright. Copying a picture gives other programs the file, a PNG and a bitmap.
- [x] Update from Settings with a chat open and its agent at work, in packages with the release programs and a signed feed of the rehearsal machine. The chat pauses and goes on by itself, the unsent message stays, and the new window is in front after about eight seconds. Go Back does the same in four.
- [x] Who signs in on a web page stays signed in after a restart of the browser and after a crash, separately for each machine. `page_test.c` signs in, ends the browser with its app and by force, and is still signed in, also while 16 busy programs share the 8 cores.
- [x] The Codevisor account, in the installed app with a made-up cloud and relay and a second server on the same machine: sign in through Edge, which brings the app back in front, see the other machine come into the list by itself, read and continue its chats and use its PowerShell, and be signed in after a restart. Signing out ends both lines and takes the other machine's chats away.
- [x] Web pages of the other machine open in a tab, with a WebSocket and a download of 200 MB beside it. After a cut in the line an open page comes back by itself, still signed in, and its WebSocket with its own next try. A machine that is frozen is noticed after 15 seconds, and its page comes back a second after the machine does.
- [x] Three downloads of 100 MB each over the relay keep a WebSocket beside them waiting for 0.1 s at most, and leave no closed sockets behind for Windows to remember.
- [x] The client signs in and reaches its relay through the proxy of Windows: fixed, by kind, with exceptions or from a script. A proxy that wants a password doesn't work yet.
- [x] Edit files as Windows has them: CRLF, a byte order mark and the UTF-16 of PowerShell stay as they were, a read-only file says so, and so does one that another program holds open, which can be saved once that one lets go. Text in an old code page still counts as a binary file.

## Left

- [ ] Listen to the previews and the test alert on hardware with an audio device.
- [ ] Really sign out with the app open. The trial used the Restart Manager, which sends the same messages.
- [ ] Check 150% on a larger display and move the window between screens of different scales. The single 1280 × 800 display offered only 100% and 125% in Windows Settings.
- [ ] On hardware, resume from sleep and continue the chat. On the VM, `powercfg /a` reports no standby state and no hibernation.
- [ ] Check the fresh install on bare Windows 11 x64 and Arm64 with hardware graphics.
