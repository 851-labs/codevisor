// The scheme `codevisor-file`, by which the client shows a file of a workspace as a page with no network origin behind
// it: nothing of a server can be reached from such a page, and each one has a store of its own by its host. A page at
// `codevisor-file://<host>/<path>` gets the file under the folder that the client named for that host, and the files that
// lie beside it. The handler reads only below that folder, never above it. The client tells the host and its folder in
// the session of the page (orders.c `begin_session`). mac/page.m does the same with WKURLSchemeHandler.
#include "system.h"

#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "include/capi/cef_scheme_capi.h"

#define FILE_SCHEME "codevisor-file"
// Nobody reads a larger page, as with the client's own limit.
enum { MOST_FILE_BYTES = 16 * 1024 * 1024 };

// Which folder each host may show, newest first. A preview opens once and asks a few times, so this stays small; its
// nodes live as long as the program, so a request on the IO thread never races a new preview on the main thread.
typedef struct FileHost { struct FileHost *next; char *host; char *root; } FileHost;
static _Atomic(FileHost *) file_hosts;

void remember_file_host(const char *host, const char *root) {
    FileHost *node = calloc(1, sizeof *node);
    if (!node) return;
    node->host = copy_of(host);
    node->root = copy_of(root);
    node->next = atomic_load(&file_hosts);
    while (!atomic_compare_exchange_weak(&file_hosts, &node->next, node)) {}
}
static const char *root_of(const char *host) {
    for (const FileHost *node = atomic_load(&file_hosts); node; node = node->next)
        if (!strcmp(node->host, host)) return node->root;
    return NULL;
}

// The mime that a browser needs for a file, by its ending, as the client's own serving has it.
static const char *mime_of(const char *path) {
    const char *dot = strrchr(path, '.');
    if (!dot) return "application/octet-stream";
    struct { const char *end, *mime; } kinds[] = {
        {"html", "text/html"}, {"htm", "text/html"}, {"css", "text/css"}, {"js", "text/javascript"},
        {"mjs", "text/javascript"}, {"json", "application/json"}, {"svg", "image/svg+xml"}, {"wasm", "application/wasm"},
        {"ico", "image/x-icon"}, {"woff2", "font/woff2"}, {"woff", "font/woff"}, {"ttf", "font/ttf"},
        {"otf", "font/otf"}, {"png", "image/png"}, {"jpg", "image/jpeg"}, {"jpeg", "image/jpeg"}, {"gif", "image/gif"},
        {"webp", "image/webp"}, {"avif", "image/avif"}, {"txt", "text/plain"}, {"map", "application/json"},
    };
    for (size_t i = 0; i < COUNT_OF(kinds); i++) if (!strcmp(dot + 1, kinds[i].end)) return kinds[i].mime;
    return "application/octet-stream";
}

// The path of the url after its host, percent-decoded, or NULL for one that could lead out of the folder. No part is `.`
// or `..`, none has a backslash or a zero, as the client's `file_path` has it.
static char *safe_path(const char *encoded) {
    Text t = {0};
    for (const char *c = encoded; *c; c++) {
        if (*c == '%' && c[1] && c[2]) {
            char hex[3] = {c[1], c[2], 0}, *end = NULL;
            long v = strtol(hex, &end, 16);
            if (end == hex + 2) { char b = (char)v; put_bytes(&t, &b, 1); c += 2; continue; }
        }
        put_bytes(&t, c, 1);
    }
    char *path = t.text ? t.text : copy_of("");
    bool bad = path[0] != '/' || strchr(path, '\\') || strchr(path, '\0') != path + strlen(path);
    for (char *seg = path; !bad && seg;) {
        char *slash = strchr(seg + 1, '/');
        size_t len = slash ? (size_t)(slash - seg - 1) : strlen(seg + 1);
        if ((len == 1 && seg[1] == '.') || (len == 2 && seg[1] == '.' && seg[2] == '.')) bad = true;
        seg = slash;
    }
    if (bad) { free(path); return NULL; }
    return path;
}

// ---- The handler of one request. It reads the whole file at once, which no page of ours is too large for.

typedef struct {
    cef_resource_handler_t handler;
    atomic_int references;
    int status;
    const char *mime;
    uint8_t *bytes;
    size_t size, sent;
} FileRequest;

static void load(FileRequest *f, const char *root, const char *path) {
    f->status = 404;
    f->mime = "text/plain";
    Text full = {0};
    put(&full, root);
    put(&full, path);
    FILE *file = full.text ? fopen(full.text, "rb") : NULL;
    free(full.text);
    if (!file) return;
    if (!fseek(file, 0, SEEK_END)) {
        long size = ftell(file);
        if (size >= 0 && size <= MOST_FILE_BYTES && !fseek(file, 0, SEEK_SET)) {
            f->bytes = malloc((size_t)size + 1);
            if (f->bytes && fread(f->bytes, 1, (size_t)size, file) == (size_t)size) {
                f->size = (size_t)size;
                f->status = 200;
                f->mime = mime_of(path);
            } else {
                free(f->bytes);
                f->bytes = NULL;
            }
        }
    }
    fclose(file);
}

static int CEF_CALLBACK open_request(cef_resource_handler_t *self, cef_request_t *request, int *handle_request, cef_callback_t *callback) {
    (void)callback;
    FileRequest *f = (FileRequest *)self;
    *handle_request = 1;
    cef_string_userfree_t url = request->get_url(request);
    cef_urlparts_t parts = {.size = sizeof parts};
    if (url && cef_parse_url(url, &parts)) {
        char *host = utf8_of(&parts.host), *encoded = utf8_of(&parts.path);
        const char *root = host ? root_of(host) : NULL;
        char *path = encoded ? safe_path(encoded) : NULL;
        if (root && path) load(f, root, path);
        free(path);
        free(encoded);
        free(host);
    }
    cef_string_t *const all[] = {&parts.spec, &parts.scheme, &parts.username, &parts.password, &parts.host,
                                 &parts.port, &parts.origin, &parts.path, &parts.query, &parts.fragment};
    for (size_t i = 0; i < COUNT_OF(all); i++) cef_string_clear(all[i]);
    if (url) cef_string_userfree_free(url);
    RELEASE(request);
    return 1;
}

static void CEF_CALLBACK headers_of(cef_resource_handler_t *self, cef_response_t *response, int64_t *length, cef_string_t *redirect) {
    (void)redirect;
    FileRequest *f = (FileRequest *)self;
    response->set_status(response, f->status);
    cef_string_t mime = string_of(f->mime, strlen(f->mime));
    response->set_mime_type(response, &mime);
    cef_string_clear(&mime);
    static const char *const always[][2] = {{"Cache-Control", "no-store"}, {"Referrer-Policy", "no-referrer"}, {"X-Content-Type-Options", "nosniff"}};
    for (size_t i = 0; i < COUNT_OF(always); i++) {
        cef_string_t name = string_of(always[i][0], strlen(always[i][0])), value = string_of(always[i][1], strlen(always[i][1]));
        response->set_header_by_name(response, &name, &value, 1);
        cef_string_clear(&name);
        cef_string_clear(&value);
    }
    *length = (int64_t)f->size;
}

static int CEF_CALLBACK read_request(cef_resource_handler_t *self, void *out, int room, int *read, cef_resource_read_callback_t *callback) {
    (void)callback;
    FileRequest *f = (FileRequest *)self;
    size_t left = f->size - f->sent;
    size_t take = left < (size_t)room ? left : (size_t)room;
    if (take) memcpy(out, f->bytes + f->sent, take);
    f->sent += take;
    *read = (int)take;
    return take > 0;
}

static int CEF_CALLBACK skip_request(cef_resource_handler_t *self, int64_t bytes, int64_t *skipped, cef_resource_skip_callback_t *callback) {
    (void)callback;
    FileRequest *f = (FileRequest *)self;
    int64_t left = (int64_t)(f->size - f->sent);
    int64_t take = bytes < left ? bytes : left;
    f->sent += (size_t)take;
    *skipped = take;
    return take > 0;
}

static void CEF_CALLBACK cancel_request(cef_resource_handler_t *self) { (void)self; }

static void CEF_CALLBACK request_kept(cef_base_ref_counted_t *self) { atomic_fetch_add(&((FileRequest *)self)->references, 1); }
static int CEF_CALLBACK request_dropped(cef_base_ref_counted_t *self) {
    FileRequest *f = (FileRequest *)self;
    if (atomic_fetch_sub(&f->references, 1) != 1) return 0;
    free(f->bytes);
    free(f);
    return 1;
}
static int CEF_CALLBACK request_is_last(cef_base_ref_counted_t *self) { return atomic_load(&((FileRequest *)self)->references) == 1; }

static cef_resource_handler_t *CEF_CALLBACK make_handler(cef_scheme_handler_factory_t *self, cef_browser_t *browser, cef_frame_t *frame,
                                                         const cef_string_t *scheme, cef_request_t *request) {
    (void)self;
    (void)scheme;
    if (browser) RELEASE(browser);
    if (frame) RELEASE(frame);
    RELEASE(request);
    FileRequest *f = calloc(1, sizeof *f);
    if (!f) return NULL;
    f->handler = (cef_resource_handler_t){
        .base = {sizeof(cef_resource_handler_t), request_kept, request_dropped, request_is_last, is_alive},
        .open = open_request, .get_response_headers = headers_of, .read = read_request, .skip = skip_request, .cancel = cancel_request};
    atomic_init(&f->references, 1);
    return &f->handler;
}

static cef_scheme_handler_factory_t files_factory = {.base = BASE(cef_scheme_handler_factory_t), .create = make_handler};

// Called in every process, before anything of Chromium. A standard, secure scheme with a real origin of its own (so a
// page may store things), that other origins can fetch from, but with no network and no place of its own in the browser.
void register_file_scheme(cef_scheme_registrar_t *registrar) {
    cef_string_t name = string_of(FILE_SCHEME, strlen(FILE_SCHEME));
    registrar->add_custom_scheme(registrar, &name, CEF_SCHEME_OPTION_STANDARD | CEF_SCHEME_OPTION_SECURE | CEF_SCHEME_OPTION_CORS_ENABLED);
    cef_string_clear(&name);
}

// After the browser process is up, on the global context. Every request of the scheme, at any host, comes to the factory.
void serve_file_scheme(void) {
    cef_string_t name = string_of(FILE_SCHEME, strlen(FILE_SCHEME));
    // A null domain makes the factory match every host of this standard scheme.
    cef_register_scheme_handler_factory(&name, NULL, &files_factory);
    cef_string_clear(&name);
}

// A page of a file has a context of its own (a store by its host), and a factory lives on one context. So each context
// that the client opens gets it too.
void serve_file_on(cef_request_context_t *context) {
    cef_string_t name = string_of(FILE_SCHEME, strlen(FILE_SCHEME));
    context->register_scheme_handler_factory(context, &name, NULL, &files_factory);
    cef_string_clear(&name);
}
