// Paper. Chromium lays the page out for a sheet and writes a PDF. Which sheet, and which of the pages, the person chooses in
// a dialog of the desktop, which the client opens and gives the PDF to.
#include "asks.h"

#include <fcntl.h>
#include <langinfo.h>
#include <locale.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

enum { DOTS = 300, MARGIN_MM = 10 };
#define MM_IN_INCH 25.4f

// What the person's country writes on.
static GuestPaper usual_paper(void) {
    GuestPaper p = {.width = 210, .height = 297, .top = MARGIN_MM, .right = MARGIN_MM, .bottom = MARGIN_MM, .left = MARGIN_MM};
    const locale_t theirs = newlocale(LC_PAPER_MASK, "", 0);
    if (!theirs) return p;
    // These two aren't text, but the number itself.
    const intptr_t width = (intptr_t)nl_langinfo_l(_NL_PAPER_WIDTH, theirs), height = (intptr_t)nl_langinfo_l(_NL_PAPER_HEIGHT, theirs);
    freelocale(theirs);
    if (width > 0 && height > 0) {
        p.width = (float)(int)width;
        p.height = (float)(int)height;
    }
    return p;
}
static int dots(float mm) { return (int)lroundf(mm / MM_IN_INCH * DOTS); }
static void lay_out(cef_print_settings_t *settings, const GuestPaper *p) {
    const cef_size_t sheet = {dots(p->width), dots(p->height)};
    const cef_rect_t inside = {dots(p->left), dots(p->top), dots(p->width - p->left - p->right), dots(p->height - p->top - p->bottom)};
    cef_string_t name = string_of("Paper", 5);
    settings->set_dpi(settings, DOTS);
    settings->set_orientation(settings, p->is_across != 0);
    settings->set_printer_printable_area(settings, &sheet, &inside, 1);
    // Without the name of a printer Chromium ends.
    settings->set_device_name(settings, &name);
    cef_string_clear(&name);
}

static void CEF_CALLBACK begins(cef_print_handler_t *self, cef_browser_t *browser) {
    (void)self;
    RELEASE(browser);
}
static void CEF_CALLBACK settings_change(cef_print_handler_t *self, cef_browser_t *browser, cef_print_settings_t *settings, int wants_usual) {
    (void)self;
    const GuestPaper usual = usual_paper();
    if (wants_usual) lay_out(settings, &usual);
    RELEASE(settings);
    RELEASE(browser);
}
static char *title_of(cef_browser_t *browser) {
    cef_browser_host_t *host = browser->get_host(browser);
    cef_navigation_entry_t *now = host->get_visible_navigation_entry(host);
    char *title = now ? take_utf8(now->get_title(now)) : NULL;
    if (now) RELEASE(now);
    RELEASE(host);
    return title;
}
// The number of the browser, which its pages have too when they are done. The page can be gone by then.
static int CEF_CALLBACK asks_how(cef_print_handler_t *self, cef_browser_t *browser, int has_selected, cef_print_dialog_callback_t *callback) {
    (void)self;
    const Page *page = page_of(browser);
    const bool is_asked = page && !asks_print(page) && remember(page, (Asked){.print = callback});
    if (is_asked) {
        const PrintQuestion question = {.number = (uint32_t)page->id, .has_selected = has_selected != 0, .usual = usual_paper()};
        char *title = title_of(browser);
        say(page->slot, SAY_PRINTS, &question, sizeof question, title, title ? strlen(title) : 0);
        free(title);
    } else RELEASE(callback);
    RELEASE(browser);
    return is_asked;
}
void print_as(const Page *page, const void *bytes, size_t size) {
    PrintAnswer answer;
    if (size != sizeof answer) return;
    memcpy(&answer, bytes, sizeof answer);
    Asked *a = take_print(page);
    if (!a) return;
    if (answer.how.what != GUEST_PRINTS_NOTHING) {
        cef_print_settings_t *settings = cef_print_settings_create();
        cef_range_t pages[MOST_GUEST_PAGES];
        const uint32_t count = answer.how.page_count <= MOST_GUEST_PAGES ? answer.how.page_count : 0;
        for (uint32_t i = 0; i < count; i++) pages[i] = (cef_range_t){answer.how.pages[i].first, answer.how.pages[i].last};
        lay_out(settings, &answer.how.paper);
        settings->set_selection_only(settings, answer.how.what == GUEST_PRINTS_SELECTED);
        if (answer.how.what == GUEST_PRINTS_PAGES) settings->set_page_ranges(settings, count, pages);
        a->print->cont(a->print, settings);
        RELEASE(a->print);
        a->print = NULL;
    }
    let_go(a);
}
// Chromium deletes the file after this, and who has it open still reads it.
static int CEF_CALLBACK is_laid_out(cef_print_handler_t *self, cef_browser_t *browser, const cef_string_t *title, const cef_string_t *path, cef_print_job_callback_t *done) {
    (void)self;
    char *name = utf8_of(title), *at = utf8_of(path);
    const int file = at ? open(at, O_RDONLY | O_CLOEXEC) : -1;
    const uint32_t number = (uint32_t)browser->get_identifier(browser);
    Text about = {0};
    put_bytes(&about, &number, sizeof number);
    if (name) put(&about, name);
    if (file >= 0) {
        say_file(0, SAY_PRINTED, about.text, about.size, file);
        close(file);
    }
    done->cont(done);
    free(about.text);
    free(name);
    free(at);
    RELEASE(done);
    RELEASE(browser);
    return 1;
}
static void CEF_CALLBACK ends(cef_print_handler_t *self, cef_browser_t *browser) {
    (void)self;
    RELEASE(browser);
}
cef_print_handler_t printing = {
    .base = BASE(cef_print_handler_t), .on_print_start = begins, .on_print_settings = settings_change, .on_print_dialog = asks_how, .on_print_job = is_laid_out, .on_print_reset = ends,
};
