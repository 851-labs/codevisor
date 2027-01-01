// The browser program's own view of a page. Everything here runs on the thread of Chromium's windows, unless it says so.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <windows.h>

#include "../protocol.h"
#include "include/capi/cef_app_capi.h"
#include "include/capi/cef_client_capi.h"
#include "include/capi/cef_devtools_message_observer_capi.h"
#include "include/capi/cef_parser_capi.h"
#include "include/capi/cef_request_context_handler_capi.h"
#include "include/capi/cef_urlrequest_capi.h"

#define RELEASE(x) ((x)->base.release(&(x)->base))

// ---- text.c

// UTF-8 that grows. `text` always ends with a zero.
typedef struct { char *text; size_t size, room; } Text;
void put(Text *t, const char *more);
void put_bytes(Text *t, const void *bytes, size_t size);
void put_number(Text *t, long long number);
// As a string of JSON, with its quotes.
void put_quoted(Text *t, const char *utf8);
// The caller frees what these give.
char *utf8_of(const cef_string_t *s);
char *take_utf8(cef_string_userfree_t s);
char *base64_of(const void *bytes, size_t size);
void *bytes_of(const char *base64, size_t length, size_t *size);
// The caller clears it with cef_string_clear.
cef_string_t string_of(const char *utf8, size_t length);

typedef cef_dictionary_value_t Json;
// Nothing unless it is an object. The caller releases it.
Json *json_of(const void *utf8, size_t size);
char *json_text(Json *json, const char *name);
double json_number(Json *json, const char *name);
bool json_flag(Json *json, const char *name);

// ---- page.c

// A row of a list in an update. A later one with the same `id` takes its place, unless `id` is 0.
typedef struct Row { struct Row *next; uint32_t id; char *json; } Row;
typedef enum { PICTURE_NONE, PICTURE_TAKEN, PICTURE_FAILED } PictureNews;
// What the client hasn't heard yet: the latest of each. native.blood names the same fields.
typedef struct {
    bool is_new, started, finished, closed, changed, has_history, has_error, has_dismissed;
    PictureNews picture;
    int back, forward, error, matches, match_index, zoom;
    uint32_t dismissed;
    // Each is JSON, or NULL.
    char *title, *address, *icon, *dialog, *activity, *resize, *response;
    Row *links, *downloads;
} News;

typedef struct Transfer {
    struct Transfer *next;
    uint32_t id;
    WCHAR *path;
    // While it runs.
    cef_download_item_callback_t *callback;
} Transfer;
typedef struct { uint32_t width, height; double ratio; bool is_mobile, has_touch; } Device;
typedef struct { uint64_t id; int first, last; } Ask;
typedef struct { char *user, *password, *host; int port; } Session;

// A way to a machine: see main.c.
typedef struct Route Route;
typedef enum { OPENING, OPEN, CLOSING, CLOSED } Stage;
typedef struct Page {
    struct Page *next;
    uint32_t slot;
    Stage stage;
    // The client's window, or for a popup that nobody took yet one of ours.
    HWND parent;
    bool is_parked;
    int width, height;
    cef_browser_t *browser;
    int id;
    News news;
    bool is_waiting;
    cef_registration_t *observer;
    // The number of a request to Chromium, or 0.
    int picture, icon;
    Ask check, resize;
    bool has_device;
    Device device;
    cef_jsdialog_callback_t *dialog;
    uint32_t question;
    Transfer *transfers;
    Session *session;
    // What it waits for before Chromium may begin with it.
    const Route *route;
    // In milliseconds since the computer started.
    uint64_t next_refresh;
    // The slot that the client keeps for the next popup of this page.
    uint32_t offer;
    // For a popup until the client takes it.
    uint32_t opener;
    int popup_id;
    // What the client hears of the popup once it is there. For any other page the address, until Chromium begins with it.
    char *link;
} Page;

extern Page *pages;
Page *page_in(uint32_t slot);
Page *page_of(cef_browser_t *browser);
Page *add_page(uint32_t slot, HWND parent, int width, int height);
// Tells the client that Chromium is done with it.
void drop_page(Page *page);
int next_number(void);

// The news of a page, which goes to the client soon.
News *news_of(Page *page);
// The page begins anew, and what it said before doesn't count any more. Links and downloads do.
void begin_news(Page *page);
// Each takes `json`.
void set_json(char **field, char *json);
void add_row(Row **rows, uint32_t id, char *json);
void send_news(void);

HWND window_of(Page *page);
void place_page(Page *page);
void close_page(Page *page, bool at_once);
bool send_method(cef_browser_host_t *host, int number, const char *method, const char *params);
void take_picture(Page *page);
void set_device(Page *page, const void *json, size_t size);
// After the pane got another size.
void refresh_device(Page *page);
void check_page(Page *page, const void *json, size_t size);
void fetch_page(Page *page, const void *json, size_t size);
void fetch_icon(Page *page, cef_string_list_t urls);
void publish_zoom(Page *page);
void answer_dialog(Page *page, const void *json, size_t size);
void clear_dialog(Page *page);
void act_on_file(Page *page, int action, const void *text, size_t size);
extern cef_dev_tools_message_observer_t observer;
extern cef_download_handler_t downloads;

// ---- handlers.c

extern cef_client_t client;
// Base of every handler that lives as long as the program.
void CEF_CALLBACK stay(cef_base_ref_counted_t *self);
int CEF_CALLBACK keep(cef_base_ref_counted_t *self);
int CEF_CALLBACK is_alive(cef_base_ref_counted_t *self);
#define BASE(T) {sizeof(T), stay, keep, keep, is_alive}

// ---- picture.c

// Reads a PNG. On any thread. The caller frees the pixels, which are RGBA.
uint8_t *read_png(const void *png, size_t size, uint32_t *width, uint32_t *height);

// ---- main.c

extern bool is_trial;
extern WCHAR profile[];
// On any thread.
void say(uint32_t slot, int32_t kind, const void *head, size_t head_size, const void *bytes, size_t size);
// Calls `work(context)` on the thread of Chromium's windows, soon. On any thread.
typedef void Work(void *context);
void later(Work *work, void *context);
// Somebody did something in the page.
void touch_page(Page *page);
// Ends the program if that was asked for and no page is left.
void end_if_done(void);
