// What the desktop shows for a window: dialogs for files, and notices. See portal.c.
#pragma once
#include "desktop.h"

// Opens the dialog of ../menu_host.blood's `files_wire`. What the person chose comes with EV_MENU, and portal_chosen()
// has it, each path after its length. Without `out` that only says how long it is.
bool portal_files(Window *w, uint32_t token, const uint8_t *wire, size_t len);
size_t portal_chosen(uint64_t host, uint32_t token, uint8_t *out, size_t cap);
void portal_forget(uint64_t host); // The window closes.
// A notice outside of the window. A click on it brings the window to the front.
bool portal_notice(Window *w, const uint8_t *text, size_t len);
enum { ASK_BANNER = 9, ASK_WITHDRAW, ASK_OPENED, ASK_CLOSED, ASK_FAILED, ASK_PLAY, ASK_SENT };
uint64_t portal_alert(Window *w, uint64_t kind, uint64_t key, const uint8_t *wire, size_t len);
