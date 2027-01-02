// What differs between the systems. windows/browser and linux/browser each have all of it, and the rest of the program is
// here. Everything runs on the thread of Chromium's windows, unless it says so.
#pragma once
#include "page.h"

#include <stdio.h>

// To the client. On any thread.
void say(uint32_t slot, int32_t kind, const void *head, size_t head_size, const void *bytes, size_t size);
extern bool is_trial;
extern char profile[]; // Its own folder.
// An order that only this system has. The page has a browser.
void obey_here(Page *page, int32_t kind, const uint8_t *bytes, size_t size);
// What Chromium's protocol for developers says to a request of this system's. `json` is NULL if it failed.
void hear_here(Page *page, int number, const char *json, size_t size);

// ---- Where a page shows. It may have no browser yet, or none any more.

// How Chromium makes the browser of the page.
cef_window_info_t window_info_of(const Page *page);
void adapt(const Page *page, cef_browser_settings_t *settings);
// A place out of sight for a popup that the client hasn't taken yet.
bool park_page(Page *page);
// The client has taken it, and it goes to `place`.
void move_page(Page *page, const Place *place);
// `place`, or how large the device is that it plays, changed.
void place_page(Page *page);
void forget_place(Page *page);
// Chromium is about to close it. True if it has to wait until the system took its window away.
bool clear_place(Page *page);
double scale_of(const Page *page);
// Chromium's tools for developers: they open, or close if the page has them already and the client shows them.
void turn_tools(Page *page);
// Whether they say light or dark for the page, which then doesn't follow the app.
bool tools_choose_look(const Page *page);
// The client is done. False if something of the system's own still has to end, which then calls end_if_done().
bool end_here(void);
// This program is gone then, whatever Chromium is doing, also when nothing runs its tasks any more.
void end_within(int ms);

// ---- The keyboard

// The client gets a key that the page doesn't have, or has no use for.
void hand_over(Page *page, const cef_key_event_t *key, cef_event_handle_t event);
// Tab went past the last thing in the page, or before the first. It goes on in the app.
void CEF_CALLBACK keyboard_left(cef_focus_handler_t *self, cef_browser_t *browser, int next);

// ---- Files. All paths are UTF-8.

extern const char path_separator;
bool make_folder(const char *path);
bool is_there(const char *path);
FILE *open_to_read(const char *path);
// "" without one. The caller frees it.
char *downloads_folder(void);
void open_file(const char *path);
void show_file(const char *path);
