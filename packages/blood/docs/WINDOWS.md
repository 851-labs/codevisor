# Ten minutes on Windows 11

Use a current x64 or Arm64 build with the matching processor. Start with `./b client --samples` in a developer shell. Leave `UI_GPU` unset. Use made-up text and an empty local folder. Have Japanese Microsoft IME and US-International ready, and two displays at different scales if available.

| Minutes | Try | What to check |
| --- | --- | --- |
| 0–2 | Hover Maximize, choose a Snap Layout, then use Win+Z. Drag by the empty toolbar, double-click it, and try the caption buttons. | Windows offers layouts. Moving, resizing and restoring leave the toolbar usable without flashes or a second title bar. |
| 2–3 | Move between 100% and 150% monitors while resizing. Switch Windows between light and dark. | Text and icons sharpen at the new scale, the pointer still hits the right row and all three system buttons remain clear of the inspector. |
| 3–5 | Open search with Ctrl+K. With US-International type apostrophe then e. Switch to Japanese, type `nihon`, press Space, change the candidate and press Enter. Repeat with Escape. | One é appears. The candidate list follows the caret, Enter commits once, and Escape cancels composition without running a command. |
| 5–6 | Try Ctrl+A, C, X and V in search with an emoji from Win+period. Close search. Use F10, Alt and arrow keys in the menus, then Ctrl+B and Ctrl+Alt+B. | Emoji stay intact, accelerators agree with the menus and focus returns to the window. |
| 6–8 | Scroll a long review with the touchpad, drag a split, then try a tap, pan, hold and drag on a touchscreen. Drop a disposable file into Files. Open and cancel the file picker. | Movement follows the hand. Scrolling never clicks a row. The picker returns focus and the drop has one destination. |
| 8–10 | Turn Narrator on with Win+Ctrl+Enter. Navigate the sidebar and search by keyboard. Minimize and restore, then turn Narrator off. | Hear the control name, role and selection once. Focus stays visible and returns to the same control. |

Record the Windows build, processor, display scales and GPU, the first failing step and what happened. Mark unavailable devices or commands as untested. Repeat on the other processor. For hardware speed, separately run `./b speed` on AC power and keep the machine details with the results.
