# A working day on a Mac

The packaged app on virtual Macs with macOS 26.6, a server of its own with scratch data, and a small program that presses, holds and moves the mouse as a hand does. Tools that only drag from one point to another miss what happens in between. Started at `90c8d164e1`, and went on with apps that had the repairs.

## Checked

- [x] **Files out of the app.** Move to the Trash, and the list goes on to the next row. Drag one and several files to the Finder, a picture into TextEdit, and files into the message. Share sheet, save panel, Quick Look and Show in Finder are those of macOS.
- [x] **Drags with the button held.** Tabs, panes and queued messages go to another place. Escape in the middle puts everything back, also when the pointer moves on, and so does letting go outside of the window. A right click during it opens nothing. Tabs scroll at the edge of the sidebar, and the drop lands where its line was.
- [x] **Selecting in a long chat** upwards into older messages and downwards while an answer grows. The thumb of the scroller stays under the pointer while the answer grows.
- [x] **Keys.** Nearly every shortcut of the Shortcuts page, in chats, panes, the editor, Changes, a web page and the settings, with a look at where the keyboard is afterwards.
- [x] **Two windows.** ⌘\` switches between the main window and the settings, ⌘W closes the settings first and ⇧⌘W the main window. A click in the Dock brings it back.
- [x] **Full screen**, and the question before quitting with work under way.
- [x] **Away for a while.** The app was stopped for 75 seconds, as a virtual Mac can't sleep without losing its line. It had everything new within half a second.
- [x] **The inspector's tabs** follow a swipe of two fingers, one at a time in both directions.
- [x] **VoiceOver** names the window, the chat, its messages, links and code, and each button of the message field, with its frame at the right place.
- [x] **A large project** of 80,000 files, 20,000 of them in one folder. The window had its file list 0.6 s after it appeared, the folder opened in 0.3 s, and the app took 171 MB.
- [x] **The screen of another Mac** in a Desktop tab. It connects by itself when somebody sees the tab, and only shows: clicks and keys reach nothing. Control needs a press. Leaving the tab ends control at once, and the other Mac is let go after a minute. Coming back or a restart of the other app connects again, and only to show.
- [x] **Web pages of a second machine** over the relay of a made-up cloud. A page of its localhost and one of the internet both go out from that machine. A WebSocket stays open beside a download of 400 MB, which arrives whole. While the machine is silent the page says so after 13 seconds, and it comes back by itself half a second after the machine does, still signed in. A page that takes 90 seconds still loads.
- [x] **A terminal over the same relay.** A letter is there 50 ms after its key in the middle case. After a restart of the cloud and of the machine the terminal came back by itself, with its shell.
- [x] **The sidebar's menus**, with a right click and with ⌃Return, the arrows and Return: mark as unread, move to a section, close a tab, and the menus of a section and of the empty space.
- [x] **Dragging in a long sidebar** while the wheel scrolls it: a workspace, a tab and a section. The card stays under the pointer, and the drop lands where the line was. When that place is out of sight the line waits at the edge.
- [x] **The glass of a call's panel** above the Finder, with a caption, light and dark. It is one even tone.
- [x] **Which Mac runs sandboxes**, with two machines that can. The form asks, keeps the choice after a restart, and lets nobody save when no connected Mac can.
- [x] **Files of another machine.** Five at once go through the clipboard into the Finder, each byte the same. The viewer shares one at the pointer, and opens it in Quick Look.
- [x] **A pane in a window of its own** comes back where it was after the app was quit and opened again.
- [x] **Japanese in a terminal.** The candidates stand under the caret, and the chosen word arrives alone.
- [x] **A simulator in a split**, on a Mac with an iOS runtime: started in the pane, beside a chat and beside a bot, left and seen again, and after a restart of the app. It is the same phone each time.

## Found and repaired

- Files dragged to the Finder became aliases. Whoever deleted the original had nothing (#3834).
- Saved and downloaded files could be read only by their owner (#3834).
- ⌘W in the developer tools of a page closed the page behind them. After them and after Quick Look no window had the keyboard, and the first click only chose the window (#3877).
- A selection scrolled only once the pointer was outside of the window, so never at the top of a full screen (#3862).
- The line about an agent that goes on lay over the text of the chat, and the bin of a queued message was cut in half (#3871).
- Files could be dropped only on the message field (#3880).
- The list of files didn't scroll while one was held at its edge (#3875).
- A message held at the edge of a long queue didn't scroll it, and the others didn't make room (#3952).
- A web page that was open when the line to its machine ended stayed without it until a reload, and a silent machine left a page loading for 100 seconds (#3939).
- The form of a sandbox provider showed the id of a Mac that was offline (#3990).

## Found and still open

- A Word file says only “Binary file”, where the Swift app shows it.
- A Mac before macOS 26 is offered for Apple Containers.

## Not on a virtual Mac

Two displays and 120 Hz, real sleep, a real trackpad and real sound devices with their echo.
