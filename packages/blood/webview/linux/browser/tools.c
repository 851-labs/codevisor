// Chromium's tools for developers. It opens them only as a window of its own, whatever it is told, and nobody would see
// that here. So their page is one like any other, in the slot that the client keeps for the next popup, and the client
// shows it beside the page that they are for.
//
// They are made to talk through a web socket, as with a browser on another computer. Nobody else may have that line, so
// there is none: a few lines of script stand in for it, and what both say goes through this program. The tools have a
// session of their own with the page, or they would hear what the client asks of it, and take its numbers.
#include "linux.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define FRONT "devtools://devtools/bundled/devtools_app.html?ws=codevisor/page"
#define SAYS "codevisorSays"
#define STAND_IN                                                                                                       \
    "(()=>{const says=window." SAYS ";let line;window.WebSocket=class{constructor(){line=this;"                        \
    "setTimeout(()=>this.onopen?.())}send(m){says(m)}close(){}};window.codevisorHears=m=>line?.onmessage?.({data:m})})()"
#define SESSION ",\"sessionId\":\""

typedef struct Tools {
    struct Tools *next;
    Page *page, *own;
    cef_registration_t *page_ear, *own_ear;
    // The numbers of what we asked, or 0.
    int target, attached, ready, place;
    char *session;
    char *media; // What they said last of how the page shall look. Light or dark is up to the app if they leave it empty.
    bool can_point; // Their model of the page is there.
    int node;       // What they shall show once it is, or 0.
} Tools;
static Tools *all;

static Tools *tools_with(const Page *page) {
    Tools *t = all;
    while (t && !(page && (t->page == page || t->own == page))) t = t->next;
    return t;
}
// The number is kept first: what Chromium answers by itself comes before this is back.
static void ask(const Page *page, int *number, const char *method, const char *params) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    *number = next_number();
    send_method(host, *number, method, params);
    RELEASE(host);
}
static Json *inside(Json *json, const char *name) {
    cef_string_t key = string_of(name, strlen(name));
    Json *found = json->get_dictionary(json, &key);
    cef_string_clear(&key);
    return found;
}

// ---- What both say

static void run_in(const Page *own, Text *code) {
    cef_frame_t *frame = own->browser->get_main_frame(own->browser);
    if (frame) {
        cef_string_t script = string_of(code->text, code->size);
        frame->execute_java_script(frame, &script, NULL, 0);
        cef_string_clear(&script);
        RELEASE(frame);
    }
    free(code->text);
}
static void tell_tools(const Tools *t, const char *message, size_t size) {
    char *text = calloc(1, size + 1);
    if (!text) return;
    Text code = {0};
    put(&code, "codevisorHears(");
    put_quoted(&code, memcpy(text, message, size));
    put(&code, ")");
    free(text);
    run_in(t->own, &code);
}
void choose_in_tools(const Page *own, int number) {
    Text code = {0};
    put(&code, "DevToolsAPI.contextMenuItemSelected(");
    put_number(&code, number);
    put(&code, ")");
    run_in(own, &code);
}
// The end of a message is where Chromium puts the session that it belongs to, and where the tools put it.
static const char *session_at_end(const char *message, size_t size, size_t *length) {
    const size_t mark = sizeof SESSION - 1;
    if (size < mark + 3 || memcmp(message + size - 2, "\"}", 2)) return NULL;
    const char *end = message + size - 2, *from = end;
    while (from > message && from[-1] != '"') from--;
    if ((size_t)(from - message) < mark || memcmp(from - mark, SESSION, mark)) return NULL;
    *length = (size_t)(end - from);
    return from;
}
static int CEF_CALLBACK page_says(cef_dev_tools_message_observer_t *self, cef_browser_t *browser, const void *message, size_t size) {
    (void)self;
    const Tools *t = tools_with(page_of(browser));
    RELEASE(browser);
    size_t length;
    const char *session = t && t->session ? session_at_end(message, size, &length) : NULL;
    if (!session) return 0;
    const size_t before = (size_t)(session - (const char *)message) - (sizeof SESSION - 1);
    if (length != strlen(t->session) || memcmp(session, t->session, length)) tell_tools(t, message, size); // Of a worker, or a frame of another site.
    else {
        char *rest = malloc(before + 1);
        if (rest) {
            memcpy(rest, message, before);
            rest[before] = '}';
            tell_tools(t, rest, before + 1);
        }
        free(rest);
    }
    return 1;
}
static void point_at_node(Tools *t) {
    if (!t->node || !t->can_point) return;
    char event[96];
    const int size = snprintf(event, sizeof event, "{\"method\":\"Overlay.inspectNodeRequested\",\"params\":{\"backendNodeId\":%d}}", t->node);
    t->node = 0;
    tell_tools(t, event, (size_t)size);
}
static void pass_on(const Tools *t, const char *message) {
    size_t size = strlen(message), length;
    if (!t->session || !size || message[size - 1] != '}') return;
    Text whole = {0};
    // A page is what the app is, and not what the system is, as long as the tools don't say one of the two.
    static const char unset[] = "{\"name\":\"prefers-color-scheme\",\"value\":\"";
    const char *scheme = strstr(message, unset), *from = message;
    if (scheme && scheme[sizeof unset - 1] == '"') {
        from = scheme + sizeof unset - 1;
        put_bytes(&whole, message, (size_t)(from - message));
        put(&whole, color_scheme());
    }
    put_bytes(&whole, from, size - 1 - (size_t)(from - message));
    if (!session_at_end(message, size, &length)) {
        put(&whole, SESSION);
        put(&whole, t->session);
        put(&whole, "\"");
    }
    put(&whole, "}");
    cef_browser_host_t *host = t->page->browser->get_host(t->page->browser);
    host->send_dev_tools_message(host, whole.text, whole.size);
    RELEASE(host);
    free(whole.text);
}
static void tools_say(Tools *t, const char *message) {
    if (strstr(message, "\"method\":\"Emulation.setEmulatedMedia\"")) {
        free(t->media);
        t->media = copy_of(message);
    }
    pass_on(t, message);
    if (t->can_point || !strstr(message, "\"method\":\"Overlay.enable\"")) return;
    t->can_point = true;
    point_at_node(t);
    // Nobody shall get back to the empty page that they came from.
    int unheard;
    ask(t->own, &unheard, "Page.resetNavigationHistory", "{}");
}
static void CEF_CALLBACK tools_event(cef_dev_tools_message_observer_t *self, cef_browser_t *browser, const cef_string_t *method, const void *params, size_t size) {
    (void)self;
    Tools *t = tools_with(page_of(browser));
    RELEASE(browser);
    char *name = utf8_of(method);
    Json *json = t && name && !strcmp(name, "Runtime.bindingCalled") ? json_of(params, size) : NULL;
    free(name);
    if (!json) return;
    char *message = json_text(json, "payload");
    if (message) tools_say(t, message);
    free(message);
    RELEASE(json);
}
static cef_dev_tools_message_observer_t page_ear = {.base = BASE(cef_dev_tools_message_observer_t), .on_dev_tools_message = page_says};
static cef_dev_tools_message_observer_t own_ear = {.base = BASE(cef_dev_tools_message_observer_t), .on_dev_tools_event = tools_event};

// ---- From the first to the last

static cef_registration_t *listen(const Page *page, cef_dev_tools_message_observer_t *ear) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    cef_registration_t *registration = host->add_dev_tools_message_observer(host, ear);
    RELEASE(host);
    return registration;
}
static Tools *open_tools(Page *page) {
    Page *own = page->offer && page->stage == OPEN && !page->is_tools && !page_in(page->offer) ? add_page(page->offer, &page->place) : NULL;
    Tools *t = own ? calloc(1, sizeof *t) : NULL;
    if (!t) {
        if (own) drop_page(own);
        return NULL;
    }
    own->opener = page->slot;
    own->is_tools = true;
    own->link = copy_of("about:blank");
    park_page(own);
    create_page(own, NULL);
    if (!own->browser) {
        free(t);
        return NULL;
    }
    *t = (Tools){.next = all, .page = page, .own = own, .page_ear = listen(page, &page_ear), .own_ear = listen(own, &own_ear)};
    all = t;
    news_of(page)->tools = page->tools = own->slot;
    ask(page, &t->target, "Target.getTargetInfo", "{}");
    return t;
}
static void attach(Tools *t, Json *said) {
    Json *about = inside(said, "targetInfo");
    char *target = about ? json_text(about, "targetId") : NULL;
    Text params = {0};
    put(&params, "{\"flatten\":true,\"targetId\":");
    put_quoted(&params, target);
    put(&params, "}");
    ask(t->page, &t->attached, "Target.attachToTarget", params.text);
    free(params.text);
    free(target);
    if (about) RELEASE(about);
}
static void prepare(Tools *t) {
    int unheard;
    // Without these two neither would outlast the way to the tools' own address.
    ask(t->own, &unheard, "Runtime.enable", "{}");
    ask(t->own, &unheard, "Page.enable", "{}");
    ask(t->own, &unheard, "Runtime.addBinding", "{\"name\":\"" SAYS "\"}");
    ask(t->own, &t->ready, "Page.addScriptToEvaluateOnNewDocument", "{\"source\":\"" STAND_IN "\"}");
}
static void load(const Tools *t) {
    cef_frame_t *frame = t->own->browser->get_main_frame(t->own->browser);
    if (!frame) return;
    cef_string_t address = string_of(FRONT, sizeof FRONT - 1);
    frame->load_url(frame, &address);
    cef_string_clear(&address);
    RELEASE(frame);
}
void hear_here(Page *page, int number, const char *bytes, size_t size) {
    Tools *t = tools_with(page);
    Json *said = t && bytes ? json_of(bytes, size) : NULL;
    if (!said) return;
    if (number == t->target) attach(t, said);
    if (number == t->attached) {
        free(t->session);
        t->session = json_text(said, "sessionId");
        prepare(t);
    }
    if (number == t->ready) load(t);
    if (number == t->place) {
        t->node = (int)json_number(said, "backendNodeId");
        point_at_node(t);
    }
    RELEASE(said);
}
void drop_tools(const Page *page) {
    Tools *t = tools_with(page);
    if (!t) return;
    Tools **at = &all;
    while (*at != t) at = &(*at)->next;
    *at = t->next;
    // A page that they hold at a line of its script goes on then.
    if (t->session && page == t->own && t->page->browser) {
        Text params = {0};
        put(&params, "{\"sessionId\":");
        put_quoted(&params, t->session);
        put(&params, "}");
        int unheard;
        ask(t->page, &unheard, "Target.detachFromTarget", params.text);
        free(params.text);
        // What they set goes with them, and the color scheme too.
        cef_browser_host_t *host = t->page->browser->get_host(t->page->browser);
        dress(host);
        RELEASE(host);
    }
    if (t->page_ear) RELEASE(t->page_ear);
    if (t->own_ear) RELEASE(t->own_ear);
    free(t->media);
    free(t->session);
    free(t);
}

void dressed(const Page *page) {
    const Tools *t = tools_with(page);
    // What they set would count again with the next page.
    if (t && t->page == page && t->media) pass_on(t, t->media);
}
void turn_tools(Page *page) {
    Page *own = page->tools ? page_in(page->tools) : NULL;
    if (own) close_page(own, true);
    else open_tools(page);
}
void inspect(Page *page, int x, int y) {
    Tools *t = page->tools ? tools_with(page) : open_tools(page);
    if (!t) return;
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    const double zoom = pow(1.2, host->get_zoom_level(host));
    RELEASE(host);
    char at[96];
    snprintf(at, sizeof at, "{\"x\":%d,\"y\":%d,\"includeUserAgentShadowDOM\":true}", (int)lround(x / zoom), (int)lround(y / zoom));
    ask(page, &t->place, "DOM.getNodeForLocation", at);
}
