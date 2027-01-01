// The browser of the client on Windows: a library that the bootstrap of CEF loads, as only that one can start Chromium
// with its sandbox. The same program is every process of Chromium. The first one talks with the client over the two pipes
// of ../protocol.h, and ends with it.
#include "page.h"

#include <bcrypt.h>
#include <shellapi.h>
#include <shlobj.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#include "include/cef_api_hash.h"
#include "include/cef_sandbox_win.h"

enum { PATH_ROOM = 1024, LONGEST_END_MS = 9000, SETTLED_MS = 90, REFRESH_MS = 250, MOST_ORDER = 1 << 24, NO_PROXY_ERROR = -111, NOT_OPENED_ERROR = -2, MOST_TRIES = 5, RETRY_MS = 100 };
#define PROFILES L"codevisor-browser-"

bool is_trial;
WCHAR profile[PATH_ROOM];
static WCHAR cache[PATH_ROOM];
static HWND inbox;
static HANDLE from_client, to_client, in_use;
static bool is_ending;

// ---- Between the threads

void later(Work *work, void *context) { PostMessageW(inbox, WM_APP, (WPARAM)work, (LPARAM)context); }

void say(uint32_t slot, int32_t kind, const void *head, size_t head_size, const void *bytes, size_t size) {
    const Head about = {slot, kind, (uint32_t)(head_size + size)};
    DWORD done;
    WriteFile(to_client, &about, sizeof about, &done, NULL);
    if (head_size) WriteFile(to_client, head, (DWORD)head_size, &done, NULL);
    if (size) WriteFile(to_client, bytes, (DWORD)size, &done, NULL);
}

// ---- One context of Chromium for each machine, whose pages go through its proxy

struct Route {
    struct Route *next;
    char *machine, *server;
    cef_request_context_t *context;
    bool is_ready;
};
static Route *routes;

static bool prefer(cef_request_context_t *context, const char *name, const char *json) {
    cef_string_t key = string_of(name, strlen(name)), text = string_of(json, strlen(json)), error = {0};
    cef_value_t *value = cef_parse_json(&text, JSON_PARSER_RFC);
    const bool is_set = value && context->base.set_preference(&context->base, &key, value, &error);
    cef_string_clear(&error);
    cef_string_clear(&text);
    cef_string_clear(&key);
    return is_set;
}
static void fail_page(Page *page, int error) {
    News *news = news_of(page);
    news->has_error = true;
    news->error = error;
    send_news();
    drop_page(page);
}
static void create_page(Page *page, cef_request_context_t *context) {
    const cef_window_info_t info = {.size = sizeof info, .style = WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS | WS_TABSTOP,
                                    .bounds = {0, 0, page->width, page->height}, .parent_window = page->parent, .runtime_style = CEF_RUNTIME_STYLE_ALLOY};
    const cef_browser_settings_t settings = {.size = sizeof settings};
    cef_string_t address = string_of(page->link, strlen(page->link));
    if (context) context->base.base.add_ref(&context->base.base);
    cef_browser_t *browser = cef_browser_host_create_browser_sync(&info, &client, &address, &settings, NULL, context);
    cef_string_clear(&address);
    free(page->link);
    page->link = NULL;
    if (!browser) {
        fail_page(page, NOT_OPENED_ERROR);
        return;
    }
    page->browser = browser;
    page->id = browser->get_identifier(browser);
    cef_browser_host_t *host = browser->get_host(browser);
    page->observer = host->add_dev_tools_message_observer(host, &observer);
    RELEASE(host);
    news_of(page)->started = true;
    // The client closed it while Chromium began with it.
    if (page->stage == CLOSED) close_page(page, true);
    else page->stage = OPEN;
    place_page(page);
}
static Page *page_waiting_for(const Route *route) {
    Page *p = pages;
    while (p && p->route != route) p = p->next;
    return p;
}
static void route_ready(void *context) {
    cef_request_context_t *ready = context;
    Route *route = routes;
    for (; route; route = route->next) {
        ready->base.base.add_ref(&ready->base.base);
        if (route->context->is_same(route->context, ready)) break;
    }
    if (route) {
        Text t = {0};
        put(&t, "{\"mode\":\"fixed_servers\",\"bypass_list\":\"<-loopback>\",\"server\":");
        put_quoted(&t, route->server);
        put(&t, "}");
        // Nothing is opened before both are in place: a page must never go around the proxy of its machine.
        route->is_ready = prefer(ready, "proxy", t.text) && prefer(ready, "webrtc.ip_handling_policy", "\"disable_non_proxied_udp\"");
        free(t.text);
        for (Page *page; (page = page_waiting_for(route));) {
            page->route = NULL;
            if (route->is_ready) create_page(page, ready);
            else fail_page(page, NO_PROXY_ERROR);
        }
    }
    ready->base.base.release(&ready->base.base);
}
static void CEF_CALLBACK context_ready(cef_request_context_handler_t *self, cef_request_context_t *context) {
    (void)self;
    // This can come before the function that makes the context is back.
    later(route_ready, context);
}
static cef_request_context_handler_t context_handler = {.base = BASE(cef_request_context_handler_t), .on_request_context_initialized = context_ready};

// The name of a machine never becomes a part of a path.
static bool folder_of(const char *machine, WCHAR out[static PATH_ROOM]) {
    uint8_t digest[32];
    WCHAR name[2 * sizeof digest + 1];
    if (BCryptHash(BCRYPT_SHA256_ALG_HANDLE, NULL, 0, (uint8_t *)machine, (ULONG)strlen(machine), digest, sizeof digest)) return false;
    for (size_t i = 0; i < sizeof digest; i++) swprintf_s(name + 2 * i, 3, L"%02x", digest[i]);
    return swprintf_s(out, PATH_ROOM, L"%ls\\%ls", cache, name) > 0 && (CreateDirectoryW(out, NULL) || GetLastError() == ERROR_ALREADY_EXISTS);
}
static Route *route_to(const char *machine, const char *server) {
    Route *route = routes;
    while (route && (strcmp(route->machine, machine) || strcmp(route->server, server))) route = route->next;
    WCHAR folder[PATH_ROOM];
    if (route || !folder_of(machine, folder) || !(route = calloc(1, sizeof *route))) return route;
    cef_request_context_settings_t settings = {.size = sizeof settings, .persist_session_cookies = 1};
    cef_string_from_wide(folder, wcslen(folder), &settings.cache_path);
    *route = (Route){.next = routes, .machine = _strdup(machine), .server = _strdup(server)};
    routes = route;
    route->context = cef_request_context_create_context(&settings, &context_handler);
    cef_string_clear(&settings.cache_path);
    return route->context ? route : NULL;
}
// `{"machine","endpoint","username","password"}`
static Route *begin_session(Page *page, const void *bytes, size_t size) {
    Json *json = json_of(bytes, size);
    if (!json) return NULL;
    Route *route = NULL;
    char *machine = json_text(json, "machine"), *endpoint = json_text(json, "endpoint");
    cef_string_t address = string_of(endpoint, strlen(endpoint));
    cef_urlparts_t parts = {.size = sizeof parts};
    if (*machine && cef_parse_url(&address, &parts)) {
        char *scheme = utf8_of(&parts.scheme), *host = utf8_of(&parts.host), *port = utf8_of(&parts.port), server[512];
        const bool is_secure = !strcmp(scheme, "https");
        const int number = *port ? atoi(port) : is_secure ? 443 : 80;
        if (*host && (is_secure || !strcmp(scheme, "http")) && snprintf(server, sizeof server, "%s://%s:%d", scheme, host, number) < (int)sizeof server &&
            (page->session = calloc(1, sizeof *page->session))) {
            *page->session = (Session){.user = json_text(json, "username"), .password = json_text(json, "password"), .host = _strdup(host), .port = number};
            route = route_to(machine, server);
        }
        free(port);
        free(host);
        free(scheme);
    }
    cef_string_t *const all[] = {&parts.spec, &parts.scheme, &parts.username, &parts.password, &parts.host, &parts.port, &parts.origin, &parts.path, &parts.query, &parts.fragment};
    for (size_t i = 0; i < ARRAYSIZE(all); i++) cef_string_clear(all[i]);
    cef_string_clear(&address);
    free(endpoint);
    free(machine);
    RELEASE(json);
    return route;
}

// ---- What the client wants

typedef struct { Head about; uint8_t bytes[]; } Order;

static char *text_of(const void *bytes, size_t size) {
    char *text = calloc(1, size + 1);
    if (text && size) memcpy(text, bytes, size);
    return text;
}
static void open_page(const Order *order) {
    Opening opening;
    if (order->about.size < sizeof opening) return;
    memcpy(&opening, order->bytes, sizeof opening);
    const size_t rest = order->about.size - sizeof opening;
    if (opening.address_size > rest) return;
    const uint8_t *address = order->bytes + sizeof opening;
    Page *page = add_page(order->about.slot, (HWND)(uintptr_t)opening.place.window, opening.place.width, opening.place.height);
    if (!page) return;
    page->link = text_of(address, opening.address_size);
    if (rest == opening.address_size) { create_page(page, NULL); return; }
    Route *route = begin_session(page, address + opening.address_size, rest - opening.address_size);
    if (!route) fail_page(page, NO_PROXY_ERROR);
    else if (route->is_ready) create_page(page, route->context);
    else page->route = route;
}
static void adopt_page(uint32_t slot, const Place *place) {
    Page *page = page_in(slot);
    if (!page || !page->opener || !page->browser) {
        static const char gone[] = "{\"closed\":true}";
        say(slot, SAY_UPDATE, NULL, 0, gone, sizeof gone - 1);
        say(slot, SAY_GONE, NULL, 0, NULL, 0);
        return;
    }
    Page *opener = page_in(page->opener);
    if (opener && opener->offer == slot) opener->offer = 0;
    const HWND parked = page->parent;
    page->opener = 0;
    page->is_parked = false;
    page->parent = (HWND)(uintptr_t)place->window;
    page->width = place->width;
    page->height = place->height;
    SetParent(window_of(page), page->parent);
    DestroyWindow(parked);
    place_page(page);
}
static void visit(Page *page, const Order *order) {
    cef_frame_t *frame = page->browser->get_main_frame(page->browser);
    if (!frame) return;
    cef_string_t address = string_of((const char *)order->bytes, order->about.size);
    frame->load_url(frame, &address);
    cef_string_clear(&address);
    RELEASE(frame);
}
static void search(Page *page, const Order *order) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    const int action = order->about.kind;
    if (action == ACTION_END_FIND) host->stop_finding(host, 1);
    else {
        cef_string_t text = string_of((const char *)order->bytes, order->about.size);
        host->find(host, &text, action != ACTION_FIND_BEFORE, 0, action != ACTION_FIND);
        cef_string_clear(&text);
    }
    RELEASE(host);
}
static void zoom(Page *page, int action) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->zoom(host, action == ACTION_ZOOM_IN ? CEF_ZOOM_COMMAND_IN : action == ACTION_ZOOM_OUT ? CEF_ZOOM_COMMAND_OUT : CEF_ZOOM_COMMAND_RESET);
    RELEASE(host);
    // All pages of a site have the same.
    for (Page *p = pages; p; p = p->next) if (p->browser) publish_zoom(p);
}
static void open_tools(Page *page) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    static cef_client_t tools = {.base = BASE(cef_client_t)};
    cef_window_info_t info = {.size = sizeof info, .style = WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN | WS_VISIBLE, .runtime_style = CEF_RUNTIME_STYLE_ALLOY,
                              .bounds = {CW_USEDEFAULT, CW_USEDEFAULT, 1000, 700}};
    const cef_browser_settings_t settings = {.size = sizeof settings};
    cef_string_from_wide(L"Developer Tools", 15, &info.window_name);
    host->show_dev_tools(host, &info, &tools, &settings, NULL);
    cef_string_clear(&info.window_name);
    RELEASE(host);
}
static void set_state(Page *page, bool is_frozen) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    send_method(host, next_number(), "Page.setWebLifecycleState", is_frozen ? "{\"state\":\"frozen\"}" : "{\"state\":\"active\"}");
    RELEASE(host);
}
static void give_focus(Page *page) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->set_focus(host, 1);
    RELEASE(host);
}
static void resize_page(Page *page, const Place *place) {
    page->width = place->width;
    page->height = place->height;
    place_page(page);
    touch_page(page);
}

static void end_all(void) {
    if (is_ending) return;
    is_ending = true;
    for (Page *p = pages, *next; p; p = next) {
        next = p->next;
        if (p->browser) close_page(p, true);
        else if (!p->opener) drop_page(p);
    }
    SetTimer(inbox, 0, LONGEST_END_MS, NULL);
    end_if_done();
}
void end_if_done(void) {
    const Page *p = pages;
    while (p && !p->browser) p = p->next;
    if (is_ending && !p) cef_quit_message_loop();
}

static void act(Page *page, const Order *order) {
    cef_browser_t *b = page->browser;
    const void *bytes = order->bytes;
    const size_t size = order->about.size;
    switch (order->about.kind) {
    case ACTION_VISIT: visit(page, order); break;
    case ACTION_BACK: b->go_back(b); break;
    case ACTION_FORWARD: b->go_forward(b); break;
    case ACTION_RELOAD: b->reload(b); break;
    case ACTION_LOAD_ANEW: b->reload_ignore_cache(b); break;
    case ACTION_STOP: b->stop_load(b); break;
    case ACTION_FOCUS: give_focus(page); break;
    case ACTION_CLOSE: close_page(page, true); break;
    case ACTION_ASK_CLOSE: close_page(page, false); break;
    case ACTION_CAPTURE: take_picture(page); break;
    case ACTION_END_FIND: case ACTION_FIND: case ACTION_FIND_NEXT: case ACTION_FIND_BEFORE: search(page, order); break;
    case ACTION_ZOOM_IN: case ACTION_ZOOM_OUT: case ACTION_ZOOM_RESET: zoom(page, order->about.kind); break;
    case ACTION_ANSWER: answer_dialog(page, bytes, size); break;
    case ACTION_CANCEL_FILE: case ACTION_OPEN_FILE: case ACTION_REVEAL_FILE: case ACTION_CLEAR_FILE: act_on_file(page, order->about.kind, bytes, size); break;
    case ACTION_TOOLS: open_tools(page); break;
    case ACTION_CHECK: check_page(page, bytes, size); break;
    case ACTION_FREEZE: case ACTION_THAW: set_state(page, order->about.kind == ACTION_FREEZE); break;
    case ACTION_DEVICE: set_device(page, bytes, size); break;
    case ACTION_FETCH: fetch_page(page, bytes, size); break;
    case ASK_TOUCHED: touch_page(page); break;
    default: break;
    }
}
static void obey(void *context) {
    Order *order = context;
    const uint32_t slot = order->about.slot;
    Page *page = page_in(slot);
    Place place = {0};
    if (order->about.size >= sizeof place) memcpy(&place, order->bytes, sizeof place);
    if (is_ending && order->about.kind != ASK_MORE) { free(order); return; }
    switch (order->about.kind) {
    case ASK_OPEN: open_page(order); break;
    case ASK_ADOPT: adopt_page(slot, &place); break;
    case ASK_END: end_all(); break;
    case ASK_SIZE: if (page) resize_page(page, &place); break;
    case ASK_MORE:
        if (page) page->is_waiting = false;
        send_news();
        break;
    case ACTION_OFFER:
        if (page) {
            char *number = text_of(order->bytes, order->about.size);
            page->offer = (uint32_t)strtoul(number, NULL, 10);
            free(number);
        }
        break;
    default:
        if (page && page->browser) act(page, order);
        // Chromium hasn't begun with it. It ends as soon as it has.
        else if (page && order->about.kind == ACTION_CLOSE) page->route ? drop_page(page) : (void)(page->stage = CLOSED);
    }
    free(order);
}
static void client_gone(void *unused) { (void)unused; end_all(); }

static bool read_all(void *out, size_t size) {
    for (DWORD done; size; size -= done, out = (uint8_t *)out + done)
        if (!ReadFile(from_client, out, (DWORD)size, &done, NULL) || !done) return false;
    return true;
}
static DWORD WINAPI hear(void *unused) {
    (void)unused;
    Head about;
    while (read_all(&about, sizeof about) && about.size <= MOST_ORDER) {
        Order *order = malloc(sizeof *order + about.size);
        if (!order) break;
        order->about = about;
        if (!read_all(order->bytes, about.size)) { free(order); break; }
        later(obey, order);
    }
    later(client_gone, NULL);
    return 0;
}

// ---- A page that somebody scrolls or types in looks different afterwards, and the client wants a new picture

static void settled(Page *page) {
    if (page->has_device) refresh_device(page);
    news_of(page)->changed = true;
}
void touch_page(Page *page) {
    const ULONGLONG now = GetTickCount64();
    if (now >= page->next_refresh && !page->picture) {
        page->next_refresh = now + REFRESH_MS;
        news_of(page)->changed = true;
    }
    SetTimer(inbox, page->slot, SETTLED_MS, NULL);
}
static LRESULT CALLBACK watch_input(int code, WPARAM is_taken, LPARAM context) {
    const MSG *message = (const MSG *)context;
    const UINT m = code == HC_ACTION && is_taken == PM_REMOVE ? message->message : 0;
    if (m == WM_MOUSEWHEEL || m == WM_MOUSEHWHEEL || m == WM_LBUTTONUP || m == WM_KEYUP || m == WM_POINTERUP || m == WM_POINTERWHEEL)
        for (HWND window = message->hwnd; window; window = GetAncestor(window, GA_PARENT))
            for (Page *p = pages; p; p = p->next) if (p->browser && p->parent == window) touch_page(p);
    return CallNextHookEx(NULL, code, is_taken, context);
}
static LRESULT CALLBACK inbox_proc(HWND window, UINT message, WPARAM wp, LPARAM lp) {
    if (message == WM_APP) {
        ((Work *)wp)((void *)lp);
        return 0;
    }
    if (message == WM_TIMER) {
        KillTimer(window, wp);
        Page *page = wp ? page_in((uint32_t)wp) : NULL;
        if (page && page->browser) settled(page);
        // A page that doesn't let go must not keep the client waiting.
        if (!wp) ExitProcess(1);
        return 0;
    }
    return DefWindowProcW(window, message, wp, lp);
}

// ---- The profile, which goes with the program

// Leaves only what somebody still holds.
static void delete_folder(const WCHAR *folder) {
    WCHAR path[PATH_ROOM];
    WIN32_FIND_DATAW found;
    if (swprintf_s(path, PATH_ROOM, L"%ls\\*", folder) < 0) return;
    const HANDLE search = FindFirstFileW(path, &found);
    if (search == INVALID_HANDLE_VALUE) return;
    do {
        if (!wcscmp(found.cFileName, L".") || !wcscmp(found.cFileName, L"..")) continue;
        if (_snwprintf_s(path, PATH_ROOM, _TRUNCATE, L"%ls\\%ls", folder, found.cFileName) < 0) continue;
        const bool is_folder = (found.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && !(found.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT);
        if (is_folder) delete_folder(path);
        else DeleteFileW(path);
    } while (FindNextFileW(search, &found));
    FindClose(search);
    RemoveDirectoryW(folder);
}
// A browser that couldn't tidy up left its folder behind. Nobody holds the file in it any more.
static void delete_old(const WCHAR *temporary) {
    WCHAR path[PATH_ROOM];
    WIN32_FIND_DATAW found;
    swprintf_s(path, PATH_ROOM, L"%ls" PROFILES L"*", temporary);
    const HANDLE search = FindFirstFileW(path, &found);
    if (search == INVALID_HANDLE_VALUE) return;
    do {
        swprintf_s(path, PATH_ROOM, L"%ls%ls\\in-use", temporary, found.cFileName);
        if (!DeleteFileW(path) && GetLastError() != ERROR_FILE_NOT_FOUND) continue;
        swprintf_s(path, PATH_ROOM, L"%ls%ls", temporary, found.cFileName);
        delete_folder(path);
    } while (FindNextFileW(search, &found));
    FindClose(search);
}
static bool make_profile(void) {
    WCHAR temporary[MAX_PATH + 1], file[PATH_ROOM];
    if (!GetTempPathW(ARRAYSIZE(temporary), temporary)) return false;
    delete_old(temporary);
    swprintf_s(profile, PATH_ROOM, L"%ls" PROFILES L"%lu-%llu", temporary, GetCurrentProcessId(), GetTickCount64());
    swprintf_s(cache, PATH_ROOM, L"%ls\\Chromium-v2", profile);
    swprintf_s(file, PATH_ROOM, L"%ls\\in-use", profile);
    if (!CreateDirectoryW(profile, NULL) || !CreateDirectoryW(cache, NULL)) return false;
    in_use = CreateFileW(file, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_FLAG_DELETE_ON_CLOSE, NULL);
    return in_use != INVALID_HANDLE_VALUE;
}

static bool take_pipes(const WCHAR *line) {
    const WCHAR *at = wcsstr(line, PIPES_SWITCH);
    unsigned long long from, to;
    if (!at || swscanf_s(at + wcslen(PIPES_SWITCH), L"%llu,%llu", &from, &to) != 2) return false;
    from_client = (HANDLE)(uintptr_t)from;
    to_client = (HANDLE)(uintptr_t)to;
    // The other processes of Chromium must not hold them, or the client would never notice an end.
    return SetHandleInformation(from_client, HANDLE_FLAG_INHERIT, 0) && SetHandleInformation(to_client, HANDLE_FLAG_INHERIT, 0);
}
static bool make_inbox(HINSTANCE instance) {
    const WNDCLASSW kind = {.lpfnWndProc = inbox_proc, .hInstance = instance, .lpszClassName = L"CodevisorBrowserInbox"};
    RegisterClassW(&kind);
    inbox = CreateWindowExW(0, kind.lpszClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, NULL, instance, NULL);
    return inbox != NULL;
}
static cef_app_t app = {.base = BASE(cef_app_t)};

static int run(HINSTANCE instance, const cef_main_args_t *args, void *sandbox) {
    const WCHAR *line = GetCommandLineW();
    if (!take_pipes(line) || !make_profile() || !make_inbox(instance)) return 1;
    is_trial = wcsstr(line, TRIAL_SWITCH) != NULL;
    // Its own windows, such as the tools for developers, belong to the button of the app in the taskbar.
    SetCurrentProcessExplicitAppUserModelID(L"dev.codevisor.Codevisor");
    cef_settings_t settings = {.size = sizeof settings, .log_severity = LOGSEVERITY_WARNING};
    WCHAR log[PATH_ROOM];
    swprintf_s(log, PATH_ROOM, L"%ls\\chromium.log", profile);
    cef_string_from_wide(cache, wcslen(cache), &settings.root_cache_path);
    cef_string_from_wide(log, wcslen(log), &settings.log_file);
    const bool is_started = cef_initialize(args, &settings, &app, sandbox);
    cef_string_clear(&settings.root_cache_path);
    cef_string_clear(&settings.log_file);
    if (!is_started) return 1;
    SetWindowsHookExW(WH_GETMESSAGE, watch_input, NULL, GetCurrentThreadId());
    const HANDLE ear = CreateThread(NULL, 0, hear, NULL, 0, NULL);
    if (ear) CloseHandle(ear);
    cef_run_message_loop();
    for (Route *route; (route = routes);) {
        routes = route->next;
        if (route->context) route->context->base.base.release(&route->context->base.base);
        free(route->machine);
        free(route->server);
        free(route);
    }
    cef_shutdown();
    CloseHandle(in_use);
    // The other processes of Chromium take a moment to let go. It holds a file with its statistics itself until the very
    // end. The next start deletes that one.
    for (int i = 0; i < MOST_TRIES && GetFileAttributesW(profile) != INVALID_FILE_ATTRIBUTES; i++) {
        if (i) Sleep(RETRY_MS);
        delete_folder(profile);
    }
    return 0;
}

CEF_BOOTSTRAP_EXPORT int RunWinMain(HINSTANCE instance, LPWSTR line, int show, void *sandbox, cef_version_info_t *version) {
    (void)line;
    (void)show;
    (void)version;
    const char *hash = cef_api_hash(CEF_API_VERSION, 0);
    if (!hash || strcmp(hash, CEF_API_HASH_PLATFORM)) return 1;
    const cef_main_args_t args = {instance};
    const int code = cef_execute_process(&args, &app, sandbox);
    return code >= 0 ? code : run(instance, &args, sandbox);
}
