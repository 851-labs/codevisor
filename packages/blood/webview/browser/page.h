// A program of its own that runs Chromium for the client, as it sees the client's pages. Everything here runs on the
// thread of Chromium's windows, unless it says so. system.h has what differs between the systems.
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "../protocol.h"
#include "include/capi/cef_app_capi.h"
#include "include/capi/cef_client_capi.h"
#include "include/capi/cef_devtools_message_observer_capi.h"
#include "include/capi/cef_parser_capi.h"
#include "include/capi/cef_permission_handler_capi.h"
#include "include/capi/cef_request_context_handler_capi.h"
#include "include/capi/cef_urlrequest_capi.h"

#define RELEASE(x) ((x)->base.release(&(x)->base))
#define COUNT_OF(all) (sizeof(all) / sizeof *(all))

// ---- text.c

// UTF-8 that grows. `text` always ends with a zero.
typedef struct { char *text; size_t size, room; } Text;
void put(Text *t, const char *more);
void put_bytes(Text *t, const void *bytes, size_t size);
void put_number(Text *t, long long number);
// As a string of JSON, with its quotes.
void put_quoted(Text *t, const char *utf8);
char *copy_of(const char *text);
// The caller frees what these give.
char *utf8_of(const cef_string_t *s);
char *take_utf8(cef_string_userfree_t s);
char *base64_of(const void *bytes, size_t size);
void *bytes_of(const char *base64, size_t length, size_t *size);
// The caller clears it with cef_string_clear.
cef_string_t string_of(const char *utf8, size_t length);
// SHA-256, as 64 letters and a zero.
enum { DIGEST_LETTERS = 65 };
void digest_of(const void *bytes, size_t size, char out[static DIGEST_LETTERS]);

typedef cef_dictionary_value_t Json;
// Nothing unless it is an object. The caller releases it.
Json *json_of(const void *utf8, size_t size);
char *json_text(Json *json, const char *name);
double json_number(Json *json, const char *name);
bool json_flag(Json *json, const char *name);

// ---- later.c

// Calls `work(context)` on the thread of Chromium's windows, soon or after so many milliseconds. On any thread.
typedef void Work(void *context);
void later(Work *work, void *context);
void later_by(int64_t ms, Work *work, void *context);

// ---- page.c

// A row of a list in an update. A later one with the same `id` takes its place, unless `id` is 0.
typedef struct Row { struct Row *next; uint32_t id; char *json; } Row;
typedef enum { PICTURE_NONE, PICTURE_TAKEN, PICTURE_FAILED } PictureNews;
// What the client hasn't heard yet: the latest of each. native.blood names the same fields.
typedef struct {
    bool is_new, started, finished, closed, changed, has_history, has_error, has_dismissed;
    PictureNews picture;
    int back, forward, error, matches, match_index, zoom;
    uint32_t dismissed, tools;
    // Each is JSON, or NULL.
    char *title, *address, *icon, *dialog, *activity, *resize, *response, *menu, *files, *hint, *evaluated, *suggested;
    Row *links, *downloads;
} News;

typedef struct Transfer {
    struct Transfer *next;
    uint32_t id;
    char *path;
    // While it runs.
    cef_download_item_callback_t *callback;
    bool is_announced; // To whoever drives the page.
} Transfer;
typedef struct { uint32_t width, height; double ratio; bool is_mobile, has_touch; } Device;
typedef struct { uint64_t id; int first, last; } Ask;
typedef struct { char *user, *password, *host; int port; } Session;

// A way to a machine: see orders.c.
typedef struct Route Route;
typedef struct Order Order;
typedef enum { OPENING, OPEN, CLOSING, CLOSED } Stage;
// A document stays at its address, and the page of a plugin at its origin.
typedef enum { AT_ADDRESS, AT_ORIGIN } HomeKind;
typedef struct Page {
    struct Page *next;
    uint32_t slot;
    Stage stage;
    // In the client, or for a popup that nobody took yet where park_page put it.
    Place place;
    bool is_parked;
    void *view; // What the system keeps for it.
    cef_browser_t *browser;
    int id;
    News news;
    bool is_waiting;
    cef_registration_t *observer;
    // The number of a request to Chromium, or 0.
    int picture, icon, evaluation;
    char *icon_link; // Where that icon is. Chromium says so several times while a page loads.
    Ask check, resize;
    bool has_device;
    bool is_photographed; // The client has a picture of it with this device, as it lay in sight.
    Device device;
    cef_jsdialog_callback_t *dialog;
    uint32_t question;
    Transfer *transfers;
    Session *session;
    // What it waits for before Chromium may begin with it.
    const Route *route;
    // What the client asked of it meanwhile, the first before the others.
    Order *kept;
    bool is_searched; // Somebody looks for something in what it shows now.
    bool has_hint; // The client shows what the page says about the place under the pointer.
    // In milliseconds, and how often somebody did something to it.
    uint64_t next_refresh;
    uint32_t touches;
    // The slot that the client keeps for the next popup of this page.
    uint32_t offer;
    // For a popup until the client takes it.
    uint32_t opener;
    int opener_id, popup_id;
    // Where the client shows the tools for developers as a page: whether this is one, and the slot of those that it has.
    bool is_tools;
    uint32_t tools;
    bool is_driven; // A chat has spoken to it over the protocol for developers, and hears what it does.
    // What the client hears of the popup once it is there. For any other page the address, until Chromium begins with it.
    char *link;
    // Where a page has to stay that has no address bar, or nothing. The client opens what somebody clicks in it.
    char *home;
    HomeKind home_kind;
    // What runs in it and in its frames before anything of their own, or nothing. Chromium only has it in time for the
    // second page that it shows, so such a page begins empty, and `goes_to` is its own address until it gets there.
    char *script, *goes_to;
    int install;
} Page;

extern Page *pages;
Page *page_in(uint32_t slot);
Page *page_of(cef_browser_t *browser);
// The same, but none while it is empty. The client hears nothing of that.
Page *begun_page(cef_browser_t *browser);
Page *add_page(uint32_t slot, const Place *place);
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

// How large the page is in its place, in pixels, and how much smaller than in real life a made-up device is then.
typedef struct { int width, height; double device_scale; } Fit;
Fit fit_of(const Page *page);
// Chromium has begun with it. The page takes the browser.
void join_page(Page *page, cef_browser_t *browser);
// One that can be light or dark is what the app is, also where the person chose something else than the system has.
void dress_pages(bool is_dark);
void dress(const Page *page);
void close_page(Page *page, bool at_once);
bool send_method(cef_browser_host_t *host, int number, const char *method, const char *params);
void set_device(Page *page, const void *json, size_t size);
// Chromium can lose the size of a made-up device when it takes a picture.
void repeat_device(Page *page);
void check_page(Page *page, const void *json, size_t size);
void evaluate(Page *page, const char *script);
void fetch_page(Page *page, const void *json, size_t size);
void fetch_icon(Page *page, cef_string_list_t urls);
void drop_icon(Page *page);
void publish_zoom(Page *page);
// A message of Chromium's protocol for developers, as whoever drives the page wrote it. With `is_point` it names a place in
// the page, which a made-up device shows smaller.
void speak_to(Page *page, const void *json, size_t size, bool is_point);
void answer_dialog(Page *page, const void *json, size_t size);
void clear_dialog(Page *page);
// Somebody scrolled or typed in it. It looks different then, and the client wants a new picture.
void touch_page(Page *page);
extern cef_dev_tools_message_observer_t observer;

// ---- downloads.c

void act_on_file(Page *page, int action, const void *text, size_t size);
void drop_transfers(Page *page);
extern cef_download_handler_t downloads;

// What an event of a download says to whoever drives the page. It hears of a file piece by piece, as it may be elsewhere.
void tell_of_file(Page *page, Transfer *one, cef_download_item_t *item, int state);

// ---- handlers.c

// A row of the links that the client opens, as JSON. `popup` is the slot of one that is there already, or 0.
char *link_json(const cef_string_t *address, bool is_behind, uint32_t popup);
// The client of every page. A system adds what only it has.
extern cef_client_t client;
extern cef_display_handler_t display;
extern cef_focus_handler_t focus;
// Base of every handler that lives as long as the program.
void CEF_CALLBACK stay(cef_base_ref_counted_t *self);
int CEF_CALLBACK keep(cef_base_ref_counted_t *self);
int CEF_CALLBACK is_alive(cef_base_ref_counted_t *self);
#define BASE(T) {sizeof(T), stay, keep, keep, is_alive}

// ---- homes.c

// Scheme, host and port, or nothing for an address without a host. The caller frees it.
char *origin_of(const cef_string_t *address);
int CEF_CALLBACK before_visit(cef_request_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_request_t *request, int by_person, int is_redirect);
// Of a plugin.
bool is_guest(cef_browser_t *browser);
// Only for the page of a plugin.
void trim_menu(cef_browser_t *browser, cef_menu_model_t *model);
// Where Chromium shows both itself.
extern cef_context_menu_handler_t plain_menus;
extern cef_dialog_handler_t plain_files;

// ---- orders.c

// Chromium begins with the page, at `page->link`. Without a context it goes its own way, and not that of a machine.
void create_page(Page *page, cef_request_context_t *context);
// What the client wants. `bytes` are those after the head, and it frees them. On any thread.
void take_order(Head about, uint8_t *bytes);
void drop_orders(Order *first);
// Nobody is at the other end any more. On any thread.
void client_gone(void);
// Ends the program if that was asked for and no page is left.
void end_if_done(void);
// Where the folders of the machines go, as UTF-8.
extern char cache[];
// After the last page.
void drop_routes(void);
