// What only the Linux part of the program has. Here Chromium draws each page into memory (frames.c), since no window of
// another program can lie in one of the client's on Wayland. So the pointer and the keys come over the socket too
// (input.c), and the clipboard (clipboard.c), and what Chromium would open a window for goes to the client (asks.c).
#pragma once
#include "../../browser/system.h"
#include "include/capi/cef_print_handler_capi.h"
#include "include/capi/cef_render_process_handler_capi.h"
#include "include/capi/cef_v8_capi.h"

// Where the package of the client puts the helper of Chromium's sandbox.
#define PACKAGE_HELPER "/usr/lib/codevisor/browser/chrome-sandbox"

// ---- main.c

// The same as say(), with an open file.
void say_file(uint32_t slot, int32_t kind, const void *head, size_t size, int file);

// ---- frames.c

// Where the page lies in its place, in pixels. A made-up device is smaller than that, and in the middle.
typedef struct { int x, y; } Corner;
Corner corner_of(const Page *page);
void see_page(Page *page, bool is_seen);
// Says PICTURE_TAKEN once there is a frame that shows the page as it is now.
void take_picture(Page *page);
extern cef_render_handler_t rendering;

// ---- input.c

void point(Page *page, const GuestPointer *to);
void touch(Page *page, const GuestFinger *is);
void press(Page *page, const GuestKey *key);
void key_page(Page *page, bool has);
extern cef_frame_handler_t frames;
void type_text(Page *page, const void *text, size_t size);
void mark_text(Page *page, const void *bytes, size_t size);
void CEF_CALLBACK composition_moved(cef_render_handler_t *self, cef_browser_t *browser, const cef_range_t *selected, size_t count, const cef_rect_t *places);
void CEF_CALLBACK writing_changed(cef_render_handler_t *self, cef_browser_t *browser, cef_text_input_mode_t mode);
int CEF_CALLBACK cursor_changed(cef_display_handler_t *self, cef_browser_t *browser, cef_cursor_handle_t handle, cef_cursor_type_t type, const cef_cursor_info_t *own);

// ---- clipboard.c: Chromium has a clipboard of its own here, which a page that nobody sees reads and writes for us

// Somebody does something in a page, so a page can copy from now on.
void begin_clipboard(void);
// False if there is nothing to give, or no way.
bool give_clipboard(const void *bytes, size_t size);
// True while Chromium doesn't have yet what was given. Then `bytes` are kept, and obey_here() hears them afterwards.
bool wait_for_clipboard(uint32_t slot, int32_t kind, const uint8_t *bytes, size_t size);

// ---- pages.c

extern cef_render_process_handler_t in_page;
// What can be asked of the part of a page that has the keyboard.
#define PAGE_WRITES "writes"     // writes_there() hears it.
#define PAGE_SELECTED "selected" // selected_there() does.
void ask_page(const Page *page, const char *what);
cef_process_message_t *message_named(const char *name);
// Only in the process of the page, in `context`: runs `body` with `given` as what it calls `name`.
void call_in(cef_v8_context_t *context, const char *name, cef_v8_value_t *given, const char *body);
int CEF_CALLBACK page_answered(cef_client_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_process_id_t from, cef_process_message_t *message);
void writes_there(const Page *page, bool is_secret);

// ---- lists.c

#define PAGE_SUGGESTS "suggests" // A frame says it, and suggested_there() hears it.
#define PAGE_TAKES "takes"       // The frame hears the value of a row.
void CEF_CALLBACK frame_begins(cef_render_process_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_v8_context_t *context);
void CEF_CALLBACK frame_ends(cef_render_process_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_v8_context_t *context);
void take_told(const cef_string_t *value);
// `told_rows` is empty once there is no list any more.
void suggested_there(Page *page, cef_frame_t *frame, const char *told_rows, cef_list_value_t *parts);
// The value of the row that the person took.
void take_row(const Page *page, const void *value, size_t size);
void drop_list(const Page *page);

// ---- selected.c

// Empty for a secret.
void selected_there(const Page *page, const char *text);

void select_by_pointer(const Page *page, bool is_down);
void select_by_key(const Page *page);
void CEF_CALLBACK selection_changed(cef_render_handler_t *self, cef_browser_t *browser, const cef_string_t *text, const cef_range_t *range);
// The middle button goes down right after this.
void paste_selected(const Page *page, const void *bytes, size_t size);
void release_middle(const Page *page, const cef_mouse_event_t *at);
void drop_selected(const Page *page);

// ---- drags.c

void drag(Page *page, const void *bytes, size_t size);
void lent(const void *bytes, size_t size);
void drop_drags(const Page *page);
int CEF_CALLBACK drag_begins(cef_render_handler_t *self, cef_browser_t *browser, cef_drag_data_t *data, cef_drag_operations_mask_t allowed, int x, int y);
void CEF_CALLBACK drag_answered(cef_render_handler_t *self, cef_browser_t *browser, cef_drag_operations_mask_t operation);

// ---- tools.c

// What is at this place of the page, in its own pixels. The tools open if the page doesn't have them yet.
void inspect(Page *page, int x, int y);
// What somebody chose in a menu of theirs. CEF knows only the ones that aren't in a submenu, and only thirty.
void choose_in_tools(const Page *own, int number);
// The page is going, or the tools are.
void drop_tools(const Page *page);

// ---- asks/

extern cef_context_menu_handler_t menus;
extern cef_dialog_handler_t choosers;
int CEF_CALLBACK hint_changed(cef_display_handler_t *self, cef_browser_t *browser, cef_string_t *text);
// After a press it stays away until the pointer comes back.
void hide_hint(Page *page);
void choose(Page *page, const void *json, size_t size);
void choose_files(Page *page, const void *json, size_t size);
void drop_asks(const Page *page);
void drop_menus(const Page *page);
// Whether it is a menu of the page that has the keyboard from now on, and not the page.
bool menu_takes_keyboard(const Page *page);
extern cef_print_handler_t printing;
// Whether the person is being asked how to print the page.
bool asks_print(const Page *page);
#define PAGE_FOLDER "folder" // A number, and the paths in a folder as JSON. hear_folder() takes them, and folder_heard() the number.
void hear_folder(cef_frame_t *frame, const cef_string_t *paths);
void folder_heard(int id);
void drop_folders(const Page *page);
void print_as(const Page *page, const void *bytes, size_t size);
