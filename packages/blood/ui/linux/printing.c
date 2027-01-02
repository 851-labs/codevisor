// Paper. The portal of the desktop asks the person how, the guest lays its pages out for that, and the portal takes them
// to the printer, or into a file. Where no portal does that, the person gets the pages in their app for PDF files.
#define _GNU_SOURCE
#include "printing.h"
#include "cargo.h"
#include "request.h"
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

uint64_t blood_linux_open_outside(const uint8_t *what, uint64_t len);

#define PRINTER "org.freedesktop.portal.Print"
enum { SMALLEST_MM = 10, LARGEST_MM = 5000, LARGEST_PDF = 1 << 30 };

typedef struct Job {
    struct Job *next;
    Printing of;
    enum { JOB_ASKS, JOB_CHOSEN, JOB_WITHOUT_PORTAL } stage;
    Request *request; // JOB_ASKS
    uint32_t token;   // JOB_CHOSEN: by which the portal knows what the person chose.
} Job;
static Job *jobs;

static void drop(Job *j) {
    Job **at = &jobs;
    while (*at != j) at = &(*at)->next;
    *at = j->next;
    free(j);
}
// One that the person has answered.
static Job *chosen(uint32_t number) {
    Job *j = jobs;
    while (j && (j->of.number != number || j->stage == JOB_ASKS)) j = j->next;
    return j;
}

// ---- What the person chose the last time, for the next dialog

static const char *const lasting[] = { "printer", "use-color", "duplex", "quality", "resolution", "default-source", "media-type", "output-bin" };
enum { LASTING = sizeof lasting / sizeof *lasting };
static struct {
    enum { LAST_NONE, LAST_THERE } state;
    GuestPaper paper;
    char settings[LASTING][128]; // Empty for one that the portal didn't name.
} last;

static void keep(const DBusMessageIter *settings, const GuestPaper *paper) {
    last = (typeof(last)){ .state = LAST_THERE, .paper = *paper };
    for (uint32_t i = 0; i < LASTING; i++) {
        DBusMessageIter at;
        const char *is;
        if (bus_option_of(settings, lasting[i], &at) && bus_text(at, &is) && strlen(is) < sizeof last.settings[i]) strcpy(last.settings[i], is);
    }
}

// ---- The answer

static float millimeters(const DBusMessageIter *paper, const char *name, float usual) {
    DBusMessageIter at;
    double is;
    return bus_option_of(paper, name, &at) && bus_fraction(at, &is) && is >= 0.0 && is <= LARGEST_MM ? (float)is : usual;
}
static GuestPaper paper_of(const DBusMessageIter *setup, const GuestPaper *usual) {
    DBusMessageIter at;
    const char *lies;
    GuestPaper p = {
        .width = millimeters(setup, "Width", usual->width), .height = millimeters(setup, "Height", usual->height),
        .top = millimeters(setup, "MarginTop", usual->top), .right = millimeters(setup, "MarginRight", usual->right),
        .bottom = millimeters(setup, "MarginBottom", usual->bottom), .left = millimeters(setup, "MarginLeft", usual->left), .is_across = usual->is_across,
    };
    if (bus_option_of(setup, "Orientation", &at) && bus_text(at, &lies)) p.is_across = strstr(lies, "landscape") != NULL;
    return p.width - p.left - p.right >= SMALLEST_MM && p.height - p.top - p.bottom >= SMALLEST_MM ? p : *usual;
}
// Such as "0-2,4".
static void take_pages(GuestPrint *to, const char *text) {
    for (int used = 0; to->page_count < MOST_GUEST_PAGES; text += used + 1) {
        GuestPages p;
        const int read = sscanf(text, "%u%n-%u%n", &p.first, &used, &p.last, &used);
        if (read < 1) return;
        if (read == 1) p.last = p.first;
        if (p.last >= p.first) to->pages[to->page_count++] = p;
        if (text[used] != ',') return;
    }
}
static GuestPrint print_of(const DBusMessageIter *results, const GuestPaper *usual) {
    DBusMessageIter settings, setup, at;
    const char *which, *pages;
    GuestPrint how = { .what = GUEST_PRINTS_ALL, .paper = *usual };
    if (bus_option_of(results, "page-setup", &setup)) how.paper = paper_of(&setup, usual);
    if (!bus_option_of(results, "settings", &settings)) return how;
    keep(&settings, &how.paper);
    if (!bus_option_of(&settings, "print-pages", &at) || !bus_text(at, &which)) return how;
    if (!strcmp(which, "selection")) how.what = GUEST_PRINTS_SELECTED;
    if (strcmp(which, "ranges") != 0 || !bus_option_of(&settings, "page-ranges", &at) || !bus_text(at, &pages)) return how;
    take_pages(&how, pages);
    if (how.page_count) how.what = GUEST_PRINTS_PAGES;
    return how;
}
static void answered(void *context, RequestEnd end, const DBusMessageIter *results) {
    Job *j = context;
    const Printing of = j->of;
    DBusMessageIter at;
    int64_t token;
    GuestPrint how = { .what = end == REQUEST_UNKNOWN ? GUEST_PRINTS_ALL : GUEST_PRINTS_NOTHING, .paper = of.usual };
    if (end == REQUEST_UNKNOWN) j->stage = JOB_WITHOUT_PORTAL;
    else if (end == REQUEST_DONE && bus_option_of(results, "token", &at) && bus_number(at, &token)) {
        j->stage = JOB_CHOSEN;
        j->token = (uint32_t)token;
        how = print_of(results, &of.usual);
    } else drop(j);
    guests_print(of.slot, of.number, &how);
}

// ---- The question

// The caller frees it. It comes from a page, and a bus takes only good text.
static char *text_of(const char *title) {
    char *text = words_copy((Words){ title, strlen(title) });
    return text ? text : strdup("Web Page");
}

static void put_settings(DBusMessageIter *to, const GuestPaper *paper) {
    DBusMessageIter all;
    (void)dbus_message_iter_open_container(to, DBUS_TYPE_ARRAY, "{sv}", &all);
    bus_option(&all, "orientation", DBUS_TYPE_STRING, &(const char *){ paper->is_across ? "landscape" : "portrait" });
    for (uint32_t i = 0; i < LASTING; i++) if (last.settings[i][0]) bus_option(&all, lasting[i], DBUS_TYPE_STRING, &(const char *){ last.settings[i] });
    (void)dbus_message_iter_close_container(to, &all);
}
// A dialog has the usual sheets by these names, and any other one is the person's own.
static const char *name_of(const GuestPaper *p) {
    static const struct { float width, height; const char *name; } sheets[] = {
        { 210.0f, 297.0f, "A4" }, { 215.9f, 279.4f, "Letter" }, { 215.9f, 355.6f, "Legal" }, { 297.0f, 420.0f, "A3" }, { 148.0f, 210.0f, "A5" },
    };
    for (uint32_t i = 0; i < sizeof sheets / sizeof *sheets; i++) if (fabsf(sheets[i].width - p->width) < 1.0f && fabsf(sheets[i].height - p->height) < 1.0f) return sheets[i].name;
    return NULL;
}
static void put_paper(DBusMessageIter *to, const GuestPaper *paper) {
    const struct { const char *name; double is; } sides[] = {
        { "Width", paper->width }, { "Height", paper->height }, { "MarginTop", paper->top }, { "MarginRight", paper->right }, { "MarginBottom", paper->bottom }, { "MarginLeft", paper->left },
    };
    const char *known = name_of(paper), *name = known ? known : "Custom";
    DBusMessageIter all;
    (void)dbus_message_iter_open_container(to, DBUS_TYPE_ARRAY, "{sv}", &all);
    if (known) bus_option(&all, "PPDName", DBUS_TYPE_STRING, &known);
    bus_option(&all, "Name", DBUS_TYPE_STRING, &name);
    bus_option(&all, "DisplayName", DBUS_TYPE_STRING, &name);
    for (uint32_t i = 0; i < sizeof sides / sizeof *sides; i++) bus_option(&all, sides[i].name, DBUS_TYPE_DOUBLE, &sides[i].is);
    bus_option(&all, "Orientation", DBUS_TYPE_STRING, &(const char *){ paper->is_across ? "landscape" : "portrait" });
    (void)dbus_message_iter_close_container(to, &all);
}
// A dialog also prints into a file, and what it gets from us is always a PDF.
static void put_formats(DBusMessageIter *all) {
    DBusMessageIter pair, box, list;
    (void)dbus_message_iter_open_container(all, DBUS_TYPE_DICT_ENTRY, NULL, &pair);
    bus_puts(&pair, "supported_output_file_formats");
    (void)dbus_message_iter_open_container(&pair, DBUS_TYPE_VARIANT, "as", &box);
    (void)dbus_message_iter_open_container(&box, DBUS_TYPE_ARRAY, "s", &list);
    bus_puts(&list, "pdf");
    (void)dbus_message_iter_close_container(&box, &list);
    (void)dbus_message_iter_close_container(&pair, &box);
    (void)dbus_message_iter_close_container(all, &pair);
}
void printing_asks(Window *w, const Printing *what, const char *title, bool has_selected) {
    printing_ends(what->slot);
    // The guest never gave the pages of that one.
    Job *old = chosen(what->number);
    if (old) drop(old);
    Job *j = calloc(1, sizeof *j);
    if (!j) { guests_print(what->slot, what->number, &(GuestPrint){ .what = GUEST_PRINTS_NOTHING }); return; }
    *j = (Job){ .next = jobs, .of = *what, .request = request_new(answered, j) };
    jobs = j;
    if (!j->request) { answered(j, REQUEST_UNKNOWN, NULL); return; }
    const GuestPaper *paper = last.state == LAST_THERE ? &last.paper : &what->usual;
    DBusMessage *call = dbus_message_new_method_call(PORTAL, PORTAL_PATH, PRINTER, "PreparePrint");
    DBusMessageIter at, all;
    char *text = text_of(title);
    dbus_message_iter_init_append(call, &at);
    bus_puts(&at, w->desktop->foreign(w));
    bus_puts(&at, text ? text : "");
    free(text);
    put_settings(&at, paper);
    put_paper(&at, paper);
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_ARRAY, "{sv}", &all);
    request_name(j->request, &all);
    put_formats(&all);
    bus_option(&all, "has_selected_pages", DBUS_TYPE_BOOLEAN, &(dbus_bool_t){ has_selected });
    (void)dbus_message_iter_close_container(&at, &all);
    request_send(j->request, call);
}
void printing_ends(uint32_t slot) {
    for (Job *j = jobs, *next; j; j = next) {
        next = j->next;
        if (j->of.slot != slot || j->stage != JOB_ASKS) continue;
        request_drop(j->request);
        drop(j);
    }
}

// ---- The pages

typedef struct { char *title; int file; } Pages;
static void drop_pages(Pages *p) {
    close(p->file);
    free(p->title);
    free(p);
}
static void *open_outside(void *path) {
    (void)blood_linux_open_outside(path, strlen(path));
    free(path);
    return NULL;
}
static void show(Pages *p) {
    enum { LONGEST_NAME = 150 };
    struct stat is;
    const size_t size = fstat(p->file, &is) == 0 && is.st_size > 0 && is.st_size < LARGEST_PDF ? (size_t)is.st_size : 0u;
    uint8_t *bytes = size ? malloc(size) : NULL;
    char name[LONGEST_NAME + 8], path[4096];
    const size_t length = strlen(p->title);
    (void)snprintf(name, sizeof name, "%.*s.pdf", (int)ui_utf8_clamp((const uint8_t *)p->title, length, length < LONGEST_NAME ? length : LONGEST_NAME), p->title);
    const bool is_written = bytes && pread(p->file, bytes, size, 0) == (ssize_t)size && write_promised(name, bytes, size, path, sizeof path);
    char *copy = is_written ? strdup(path) : NULL;
    pthread_t thread;
    if (copy && pthread_create(&thread, NULL, open_outside, copy) == 0) pthread_detach(thread);
    else free(copy);
    free(bytes);
    drop_pages(p);
}
static void sent(void *context, RequestEnd end, const DBusMessageIter *results) {
    (void)results;
    // Nobody has them yet, and the person wanted them.
    if (end == REQUEST_UNKNOWN || end == REQUEST_FAILED) show(context);
    else drop_pages(context);
}
void printing_sends(uint32_t number, const char *title, int file) {
    Job *j = chosen(number);
    Pages *p = j ? calloc(1, sizeof *p) : NULL;
    if (p) *p = (Pages){ .title = text_of(title), .file = file };
    const bool has_portal = j && j->stage == JOB_CHOSEN;
    const dbus_uint32_t token = has_portal ? j->token : 0u;
    if (j) drop(j);
    if (!p || !p->title) { close(file); free(p); return; }
    Request *r = has_portal ? request_new(sent, p) : NULL;
    if (!r) { show(p); return; }
    DBusMessage *call = dbus_message_new_method_call(PORTAL, PORTAL_PATH, PRINTER, "Print");
    DBusMessageIter at, all;
    dbus_message_iter_init_append(call, &at);
    bus_puts(&at, "");
    bus_puts(&at, p->title);
    (void)dbus_message_iter_append_basic(&at, DBUS_TYPE_UNIX_FD, &p->file);
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_ARRAY, "{sv}", &all);
    request_name(r, &all);
    bus_option(&all, "token", DBUS_TYPE_UINT32, &token);
    (void)dbus_message_iter_close_container(&at, &all);
    request_send(r, call);
}
