# Browser and terminal tabs in Blood

Browser and terminal titles come from the launch snapshot. Terminal activity also refreshes while the terminal tab is selected. The client can display the saved web origin and up to eight distinct verified page icons from the worktree server. Selecting a saved tab for the first time makes no website requests. Installer terminals stay hidden.

## Browser tabs

On macOS in an interactive connection or with `--worktree --live`, press ⌘T and choose **New Private Browser** to open a blank address bar. You can also select an existing browser tab and choose **Open Browser** to visit the saved site’s home page. Both use a private WebKit session in this window. Saved paths and queries stay out of the launch snapshot.

Use ⌘L to enter an HTTP or HTTPS address or search Google, ⌘F to search the page, ⌘[ and ⌘] to navigate, ⌘R to reload or stop loading, ⇧⌘R to reload from the origin, and ⌘+, ⌘− and ⌘0 to zoom or reset.

Switch tabs or workspaces to leave a page open in the background. Each window keeps up to 16 pages, including their form values, page position, and back and forward history. Close the browser, tab, or window to end a private session. Blood also closes a page if the server reports that its workspace or saved browser has been removed or replaced. Cookies and history stay separate from Codevisor’s Chromium profiles. Read-Only mode shows the saved site summary.

In an interactive Mac connection, choose **New Browser with History** to keep sign-ins and site data between visits. These tabs share a WebKit profile on this Mac. The address bar suggests up to three matches from the last 200 pages in that profile. Use ↑ and ↓ to choose a suggestion, then Return or Tab to open it. Escape dismisses the suggestions. **Clear History** removes saved addresses and titles after confirmation. You stay signed in. Use **New Private Browser** for pages you want to keep out of that profile.

The active page can ask for confirmation or a text response. Check the origin shown in the sheet before responding or choosing files for upload. For downloads, choose a new file in the save sheet. Blood shows progress and offers **Cancel** while the file downloads and **Show in Finder** when it finishes. A link or sign-in button can open a separate window that shares the tab’s session. Check its address before continuing. Each browser tab supports up to four such windows. They share the tab’s private session and close with it. Media capture and browser automation remain unavailable.

## Terminal tabs

In an interactive local connection or with `--worktree --live`, press ⌘T and choose **New Terminal…**. Review the default workspace folder and select **Start Terminal** to save a terminal tab and start your default shell there. Blood checks the workspace and checkout before starting. Closing the tab in Blood leaves the shell running. If confirmation fails, check the workspace before starting another terminal.

On Mac, selecting a terminal tab in an interactive connection attaches a Ghostty surface to the existing shell. You can type, select text, copy with ⌘C, paste up to 256 KiB with ⌘V and send control keys such as Ctrl-C. Drop Finder items to insert their individually escaped paths. You can also drop web links or single-line text. Pasting text can execute commands. With the terminal focused, ⌘K clears scrollback for all viewers. At the shell prompt, it also clears the screen and redraws the prompt. Command-click a visible HTTP or HTTPS address to open it in your default browser. Links hidden behind terminal text remain disabled. On Apple silicon with Metal, run `node apps/blood/mac/check-terminal-links.mjs` to check link targeting at both display scales in a hidden terminal. The terminal follows the pane size while focused. Move focus out of the terminal to open the command palette with ⌘K. Use ⌘W to close the tab. Switching tabs keeps up to eight terminal displays connected. Inactive tabs receive output without sending input. A new terminal can take the place of an ended session. Covering the window keeps the terminals connected. Closing, hiding or minimizing the window disconnects idle displays. Return to a terminal to reconnect to the existing shell. If input could not be confirmed, Blood keeps the warning with that tab until you choose Reconnect. Closing a tab leaves its shell running. Read-Only mode shows the activity summary.

On Mac, right-click the terminal and choose **Restart Terminal**. Cancel keeps the shell running. Confirming stops its running commands, disconnects other viewers and starts a shell in the same checkout. When an app inside the terminal handles right-clicks, exit that app to use the menu. After a shell exits, click **Start Terminal** to use the tab again.

If the connection drops, choose **Reconnect**. Blood checks the server, workspace, checkout and terminal again. If input is unconfirmed, check the output before reentering anything. Blood never automatically resends a keystroke or paste after a lost acknowledgement. If no shell is available, **Start Terminal** opens a shell in the tab’s checkout. If one is already running, you reconnect to it.

### Text viewer

On other platforms, or as a fallback after a Mac disconnect, choose **View Terminal Output**. Blood shows a plain text snapshot of the running session. It refreshes while visible and follows new output when scrolled to the bottom. Pause freezes the text, Copy copies the displayed snapshot, and Hide stops watching without closing the shell. The display keeps the most recent 500 lines within 64 KiB.

In the text viewer, choose **Type a Line…** to pause output and edit one line of plain text up to 4 KiB. Input is visible, so keep passwords and secrets out of this field. **Send Line** sends the text followed by Return to the running program, which may be a shell. Escape or Cancel discards the line. Blood checks the terminal and its output again before sending. If the terminal changes, review the new output before trying again. Blood never retries automatically. An acknowledgement confirms delivery to the terminal service only.

Choose **Send Key…** to pause output and send a single arrow key, Tab, Space, Backspace, Esc, Ctrl-C, Ctrl-D or Return. Select the button for the key you want to send. Ctrl-C can interrupt the running command. Ctrl-D can end the shell. Pressing Escape on your keyboard cancels the picker. Sending a key resumes output. If the terminal changes during review, Blood cancels the key press.
