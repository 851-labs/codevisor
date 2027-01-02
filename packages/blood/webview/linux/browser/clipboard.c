// The clipboard between the system and the pages. Without a display Chromium has one of its own, for which it gives a
// program no way in. But a page may read and write it, and hears when it changes. So one that nobody sees does that for
// us. Only files may do that, and the client opens none.
#include "linux.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Who pastes before it has what was copied elsewhere pastes the wrong thing. So the keys wait for its answer, however busy
// the computer is, and this long only for one that never comes.
enum { PATH_ROOM = 4096, LONGEST_GIVE_MS = 15000 };

// What happens with the clipboard happens in a row, so that what we gave isn't taken for what a page copied.
static const char page_text[] =
    "<!doctype html><meta charset=utf-8><body contenteditable><script>\n"
    "const board = navigator.clipboard, types = {text: 'text/plain', html: 'text/html', png: 'image/png'};\n"
    "let known = '{}', changed = true, wake = () => {}, turn = Promise.resolve(), pause = 0;\n"
    "board.addEventListener('clipboardchange', () => { changed = true; wake(); });\n"
    "const in_turn = work => turn = turn.then(work, work);\n"
    "const base64 = async blob => { const url = await new Promise(done => { const r = new FileReader(); r.onload = () => done(r.result);\n"
    "  r.readAsDataURL(blob); }); return url.slice(url.indexOf(',') + 1); };\n"
    "async function read() { const all = {}; for (const item of await board.read()) for (const name in types) {\n"
    "  if (!item.types.includes(types[name])) continue;\n"
    "  const blob = await item.getType(types[name]); all[name] = name === 'png' ? await base64(blob) : await blob.text(); }\n"
    "  return JSON.stringify(all); }\n"
    // Reading fails while somebody else writes.
    "async function next() { for (;;) { if (!changed) await new Promise(done => { wake = done; });\n"
    "  try { const news = await in_turn(async () => { changed = false; const now = await read(); if (now === known) return ''; return known = now; });\n"
    "    pause = 0; if (news) return news;\n"
    "  } catch { changed = true; pause = Math.min(pause * 2 + 20, 5000); await new Promise(done => setTimeout(done, pause)); } } }\n"
    "const give = all => in_turn(async () => { const parts = {};\n"
    "  for (const name in all) parts[types[name]] = name === 'png' ? await (await fetch('data:image/png;base64,' + all.png)).blob()\n"
    "    : new Blob([all[name]], {type: types[name]});\n"
    "  const write = () => board.write([new ClipboardItem(parts)]);\n"
    "  await write().catch(() => { delete parts['image/png']; return write(); }); known = await read(); });\n"
    "</script>\n";

static struct {
    enum { BRIDGE_NONE, BRIDGE_COMES, BRIDGE_READY, BRIDGE_FAILED } state;
    cef_browser_t *browser;
    cef_registration_t *observer;
    int next, give; // The numbers of what it was asked, or 0.
    char *waits; // What to give it as soon as it is ready.
    uint32_t round; // Of giving, for the one that takes too long.
} bridge;
typedef struct Held { struct Held *next; Head about; uint8_t *bytes; } Held;
static Held *held;
static bool is_busy(void) { return bridge.give || bridge.waits; }

// ---- Asking it

static int ask_bridge(const char *expression) {
    Text t = {0};
    put(&t, "{\"awaitPromise\":true,\"userGesture\":true,\"returnByValue\":true,\"expression\":");
    put_quoted(&t, expression);
    put(&t, "}");
    const int number = next_number();
    cef_browser_host_t *host = bridge.browser->get_host(bridge.browser);
    const bool is_sent = send_method(host, number, "Runtime.evaluate", t.text);
    RELEASE(host);
    free(t.text);
    return is_sent ? number : 0;
}
static void let_through(void) {
    bridge.give = 0;
    free(bridge.waits);
    bridge.waits = NULL;
    for (Held *one; !is_busy() && (one = held);) {
        held = one->next;
        Page *page = page_in(one->about.slot);
        if (page && page->browser) obey_here(page, one->about.kind, one->bytes, one->about.size);
        free(one->bytes);
        free(one);
    }
}
static void gave_too_long(void *round) { if (is_busy() && bridge.round == (uint32_t)(uintptr_t)round) let_through(); }
static void give_now(void) {
    bridge.give = bridge.state == BRIDGE_READY && bridge.waits ? ask_bridge(bridge.waits) : 0;
    free(bridge.waits);
    bridge.waits = NULL;
    if (!bridge.give) let_through();
}

// ---- What it says

static void say_copied(const char *news) {
    Json *json = json_of(news, strlen(news));
    if (!json) return;
    char *text = json_text(json, "text"), *html = json_text(json, "html"), *png = json_text(json, "png");
    size_t png_size = 0;
    void *picture = png && *png ? bytes_of(png, strlen(png), &png_size) : NULL;
    const Copied about = {.text = text ? (uint32_t)strlen(text) : 0, .html = html ? (uint32_t)strlen(html) : 0, .png = (uint32_t)png_size};
    Text all = {0};
    put_bytes(&all, text, about.text);
    put_bytes(&all, html, about.html);
    put_bytes(&all, picture, png_size);
    say(0, SAY_CLIPBOARD, &about, sizeof about, all.text, all.size);
    free(all.text);
    free(picture);
    free(png);
    free(html);
    free(text);
    RELEASE(json);
}
// `{"result":{"type":"string","value":"…"}}`
static char *value_in(const void *bytes, size_t size) {
    Json *json = bytes ? json_of(bytes, size) : NULL;
    cef_string_t name = string_of("result", 6);
    Json *result = json ? json->get_dictionary(json, &name) : NULL;
    char *value = result ? json_text(result, "value") : NULL;
    if (result) RELEASE(result);
    if (json) RELEASE(json);
    cef_string_clear(&name);
    return value;
}
static void CEF_CALLBACK answered(cef_dev_tools_message_observer_t *self, cef_browser_t *browser, int number, int is_good, const void *bytes, size_t size) {
    (void)self;
    RELEASE(browser);
    if (number && number == bridge.give) {
        bridge.give = 0;
        if (bridge.waits) give_now();
        else let_through();
    }
    if (!number || number != bridge.next) return;
    char *news = value_in(is_good ? bytes : NULL, size);
    if (news && *news) say_copied(news);
    // One that fails at once would be asked for ever.
    bridge.next = news && *news ? ask_bridge("next()") : 0;
    free(news);
}
static cef_dev_tools_message_observer_t ear = {.base = BASE(cef_dev_tools_message_observer_t), .on_dev_tools_method_result = answered};

// ---- The page

static void CEF_CALLBACK loading_changed(cef_load_handler_t *self, cef_browser_t *browser, int is_loading, int can_go_back, int can_go_forward) {
    (void)self;
    (void)can_go_back;
    (void)can_go_forward;
    if (!is_loading && bridge.browser && bridge.state == BRIDGE_COMES) {
        cef_browser_host_t *host = browser->get_host(browser);
        send_method(host, next_number(), "Emulation.setFocusEmulationEnabled", "{\"enabled\":true}");
        send_method(host, next_number(), "Browser.grantPermissions", "{\"origin\":\"file:///\",\"permissions\":[\"clipboardReadWrite\",\"clipboardSanitizedWrite\"]}");
        RELEASE(host);
        bridge.state = BRIDGE_READY;
        bridge.next = ask_bridge("next()");
        give_now();
    }
    RELEASE(browser);
}
static void CEF_CALLBACK view_rect(cef_render_handler_t *self, cef_browser_t *browser, cef_rect_t *rect) {
    (void)self;
    *rect = (cef_rect_t){0, 0, 16, 16};
    RELEASE(browser);
}
static void CEF_CALLBACK before_close(cef_life_span_handler_t *self, cef_browser_t *browser) {
    (void)self;
    RELEASE(browser);
    if (bridge.observer) RELEASE(bridge.observer);
    if (bridge.browser) RELEASE(bridge.browser);
    bridge.observer = NULL;
    bridge.browser = NULL;
    bridge.next = 0;
    bridge.state = BRIDGE_NONE;
    let_through();
    end_if_done();
}
// It answers nothing any more. The next copy starts another one.
static void CEF_CALLBACK program_ended(cef_request_handler_t *self, cef_browser_t *browser, cef_termination_status_t how, int code, const cef_string_t *reason) {
    (void)self;
    (void)how;
    (void)code;
    (void)reason;
    cef_browser_host_t *host = browser->get_host(browser);
    host->close_browser(host, 1);
    RELEASE(host);
    RELEASE(browser);
}
static cef_request_handler_t requests = {.base = BASE(cef_request_handler_t), .on_render_process_terminated = program_ended};
static cef_load_handler_t loads = {.base = BASE(cef_load_handler_t), .on_loading_state_change = loading_changed};
static cef_render_handler_t sights = {.base = BASE(cef_render_handler_t), .get_view_rect = view_rect};
static cef_life_span_handler_t lives = {.base = BASE(cef_life_span_handler_t), .on_before_close = before_close};
static cef_load_handler_t *CEF_CALLBACK get_loads(cef_client_t *self) { (void)self; return &loads; }
static cef_render_handler_t *CEF_CALLBACK get_sights(cef_client_t *self) { (void)self; return &sights; }
static cef_life_span_handler_t *CEF_CALLBACK get_lives(cef_client_t *self) { (void)self; return &lives; }
static cef_request_handler_t *CEF_CALLBACK get_requests(cef_client_t *self) { (void)self; return &requests; }
static cef_client_t its_client = {.base = BASE(cef_client_t), .get_request_handler = get_requests, .get_load_handler = get_loads, .get_render_handler = get_sights, .get_life_span_handler = get_lives};

static bool write_page(const char *path) {
    FILE *f = fopen(path, "we");
    const bool is_written = f && fwrite(page_text, 1, sizeof page_text - 1, f) == sizeof page_text - 1;
    return f && !fclose(f) && is_written;
}
void begin_clipboard(void) {
    if (bridge.state != BRIDGE_NONE) return;
    char path[PATH_ROOM], url[PATH_ROOM + 8];
    bridge.state = BRIDGE_FAILED;
    if (snprintf(path, sizeof path, "%s/clipboard.html", profile) >= (int)sizeof path || !write_page(path)) return;
    snprintf(url, sizeof url, "file://%s", path);
    cef_string_t address = string_of(url, strlen(url));
    const cef_window_info_t info = {.size = sizeof info, .windowless_rendering_enabled = 1, .runtime_style = CEF_RUNTIME_STYLE_ALLOY};
    const cef_browser_settings_t settings = {.size = sizeof settings, .windowless_frame_rate = 1};
    bridge.state = BRIDGE_COMES;
    bridge.browser = cef_browser_host_create_browser_sync(&info, &its_client, &address, &settings, NULL, NULL);
    cef_string_clear(&address);
    if (!bridge.browser) { bridge.state = BRIDGE_FAILED; return; }
    cef_browser_host_t *host = bridge.browser->get_host(bridge.browser);
    bridge.observer = host->add_dev_tools_message_observer(host, &ear);
    host->was_hidden(host, 1);
    RELEASE(host);
}
bool give_clipboard(const void *bytes, size_t size) {
    Copied about;
    if (size < sizeof about) return false;
    memcpy(&about, bytes, sizeof about);
    const size_t whole = (size_t)about.text + about.html + about.png;
    begin_clipboard();
    if (whole != size - sizeof about || !whole || bridge.state == BRIDGE_FAILED) return false;
    const char *at = (const char *)bytes + sizeof about;
    const struct { const char *name; uint32_t size; } parts[] = {{"text", about.text}, {"html", about.html}, {"png", about.png}};
    Text t = {0};
    put(&t, "give({");
    for (size_t i = 0; i < COUNT_OF(parts); at += parts[i++].size) {
        if (!parts[i].size) continue;
        char *copy = i == 2 ? base64_of(at, parts[i].size) : calloc(1, parts[i].size + 1);
        if (copy && i != 2) memcpy(copy, at, parts[i].size);
        put(&t, parts[i].name);
        put(&t, ":");
        put_quoted(&t, copy);
        put(&t, ",");
        free(copy);
    }
    put(&t, "}).then(() => 'given')");
    free(bridge.waits);
    bridge.waits = t.text;
    later_by(LONGEST_GIVE_MS, gave_too_long, (void *)(uintptr_t)++bridge.round);
    if (bridge.state == BRIDGE_READY) give_now();
    return true;
}
bool wait_for_clipboard(uint32_t slot, int32_t kind, const uint8_t *bytes, size_t size) {
    if (!is_busy()) return false;
    Held *one = calloc(1, sizeof *one);
    if (!one || !(one->bytes = malloc(size ? size : 1))) { free(one); return false; }
    one->about = (Head){slot, kind, (uint32_t)size};
    if (size) memcpy(one->bytes, bytes, size);
    Held **at = &held;
    while (*at) at = &(*at)->next;
    *at = one;
    return true;
}
bool end_here(void) {
    if (!bridge.browser) return true;
    cef_browser_host_t *host = bridge.browser->get_host(bridge.browser);
    host->close_browser(host, 1);
    RELEASE(host);
    return false;
}
