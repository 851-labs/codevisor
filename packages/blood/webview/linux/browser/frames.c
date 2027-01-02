// The pictures of a page, which Chromium draws into memory that the client has too. See Frames in ../../protocol.h.
#include "linux.h"

#include <fcntl.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

enum { FIRST_WIDTH = 960, FIRST_HEIGHT = 600, EACH_SECOND = 60, LONGEST_PICTURE_MS = 2000, NEXT_LOOK_MS = 50, MOST_LOOKS = 40 };

typedef struct {
    Frames *shared;
    size_t room; // For the pixels of one frame.
    uint32_t own, last; // The frame that is ours to write, and the one written last, which has everything.
    uint32_t width, height;
    bool is_anew; // Nothing of it has been written at this size.
    GuestPart behind[FRAMES]; // Where each is older than the last one.
    GuestPart changed; // Since the one that the client took.
    // What a page opens over itself, such as the list of a choice. It is drawn into the frames.
    struct { bool shows; cef_rect_t at; uint8_t *pixels; int width, height; } popup;
    bool is_unseen;
    uint32_t looks; // How often it was still to be drawn at the size that it has now.
} Sight;
static Sight *sight_of(Page *page) { return page->view ? page->view : (page->view = calloc(1, sizeof(Sight))); }

// ---- Parts

static GuestPart both(GuestPart a, GuestPart b) {
    if (a.width <= 0 || a.height <= 0) return b;
    if (b.width <= 0 || b.height <= 0) return a;
    const int32_t x = a.x < b.x ? a.x : b.x, y = a.y < b.y ? a.y : b.y;
    const int32_t right = a.x + a.width > b.x + b.width ? a.x + a.width : b.x + b.width, low = a.y + a.height > b.y + b.height ? a.y + a.height : b.y + b.height;
    return (GuestPart){x, y, right - x, low - y};
}
static GuestPart within(GuestPart p, int32_t width, int32_t height) {
    const int32_t x = p.x > 0 ? p.x : 0, y = p.y > 0 ? p.y : 0;
    const int32_t right = p.x + p.width < width ? p.x + p.width : width, low = p.y + p.height < height ? p.y + p.height : height;
    return right > x && low > y ? (GuestPart){x, y, right - x, low - y} : (GuestPart){0};
}
static uint8_t *pixels_of(const Sight *s, uint32_t frame) { return (uint8_t *)s->shared + FRAMES_ROOM + frame * s->room; }
static void copy_part(const Sight *s, uint8_t *to, const uint8_t *from, GuestPart part) {
    const size_t row = (size_t)s->width * 4;
    for (int32_t y = part.y; y < part.y + part.height; y++) memcpy(to + (size_t)y * row + (size_t)part.x * 4, from + (size_t)y * row + (size_t)part.x * 4, (size_t)part.width * 4);
}

// ---- The memory

static void drop_sheet(Sight *s) {
    if (s->shared) munmap(s->shared, FRAMES_ROOM + FRAMES * s->room);
    s->shared = NULL;
    s->room = 0;
}
static bool make_sheet(const Page *page, Sight *s, size_t need) {
    drop_sheet(s);
    // A window that grows needs no new one for each step.
    const size_t page_size = (size_t)sysconf(_SC_PAGESIZE), room = (need + need / 4 + page_size - 1) / page_size * page_size, whole = FRAMES_ROOM + FRAMES * room;
    const int file = room <= UINT32_MAX ? memfd_create("codevisor-page", MFD_CLOEXEC | MFD_ALLOW_SEALING) : -1;
    // The client reads what lies there. Nobody may take it away below it.
    const bool is_ready = file >= 0 && ftruncate(file, (off_t)whole) == 0 && fcntl(file, F_ADD_SEALS, F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_SEAL) == 0;
    void *at = is_ready ? mmap(NULL, whole, PROT_READ | PROT_WRITE, MAP_SHARED, file, 0) : MAP_FAILED;
    if (at != MAP_FAILED) {
        s->shared = at;
        s->room = room;
        s->own = 0;
        s->width = s->height = 0;
        atomic_store(&s->shared->middle, 1);
        say_file(page->slot, SAY_SHEET, &(Sheet){.room = (uint32_t)room}, sizeof(Sheet), file);
    }
    if (file >= 0) close(file);
    return at != MAP_FAILED;
}
static bool prepare(const Page *page, Sight *s, int width, int height) {
    const size_t need = (size_t)width * (size_t)height * 4;
    if (need > s->room && !make_sheet(page, s, need)) return false;
    if (s->width == (uint32_t)width && s->height == (uint32_t)height) return true;
    s->width = (uint32_t)width;
    s->height = (uint32_t)height;
    s->is_anew = true;
    return true;
}
static void publish(const Page *page, Sight *s, GuestPart part) {
    const Corner corner = corner_of(page);
    if (!(atomic_load(&s->shared->middle) & FRESH)) s->changed = (GuestPart){0};
    s->changed = both(s->changed, part);
    s->shared->frames[s->own] = (Frame){.width = s->width, .height = s->height, .x = corner.x, .y = corner.y, .changed = s->changed};
    for (uint32_t i = 0; i < FRAMES; i++) if (i != s->own) s->behind[i] = both(s->behind[i], part);
    s->behind[s->own] = (GuestPart){0};
    s->last = s->own;
    const uint32_t before = atomic_exchange(&s->shared->middle, s->own | FRESH);
    s->own = before & ~(uint32_t)FRESH;
    if (!(before & FRESH)) say(page->slot, SAY_FRAME, NULL, 0, NULL, 0);
}

// ---- Drawing

static GuestPart popup_part(const Page *page, const Sight *s) {
    const double scale = scale_of(page);
    return (GuestPart){(int32_t)lround(s->popup.at.x * scale), (int32_t)lround(s->popup.at.y * scale), s->popup.width, s->popup.height};
}
static void draw_popup(const Page *page, const Sight *s, uint8_t *to) {
    if (!s->popup.shows || !s->popup.pixels) return;
    const GuestPart all = popup_part(page, s), seen = within(all, (int32_t)s->width, (int32_t)s->height);
    for (int32_t y = seen.y; y < seen.y + seen.height; y++)
        memcpy(to + ((size_t)y * s->width + (size_t)seen.x) * 4, s->popup.pixels + ((size_t)(y - all.y) * (size_t)all.width + (size_t)(seen.x - all.x)) * 4, (size_t)seen.width * 4);
}
static void set_seen(const Page *page, bool is_seen) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->was_hidden(host, !is_seen);
    RELEASE(host);
}
static void picture_done(Page *page) {
    if (!page->picture) return;
    page->picture = 0;
    news_of(page)->picture = PICTURE_TAKEN;
    if (sight_of(page)->is_unseen) set_seen(page, false);
}
static void paint_page(Page *page, Sight *s, GuestPart part, const uint8_t *pixels, int width, int height) {
    if (!prepare(page, s, width, height)) return;
    part = s->is_anew ? (GuestPart){0, 0, width, height} : within(part, width, height);
    s->is_anew = false;
    uint8_t *to = pixels_of(s, s->own);
    copy_part(s, to, pixels, within(both(part, s->behind[s->own]), width, height));
    draw_popup(page, s, to);
    publish(page, s, part);
    picture_done(page);
}
static void paint_popup(const Page *page, Sight *s, const uint8_t *pixels, int width, int height) {
    const size_t size = (size_t)width * (size_t)height * 4;
    uint8_t *copy = realloc(s->popup.pixels, size);
    if (!copy) return;
    s->popup.pixels = memcpy(copy, pixels, size);
    s->popup.width = width;
    s->popup.height = height;
    if (!s->shared || !s->width || s->is_anew) return;
    uint8_t *to = pixels_of(s, s->own);
    copy_part(s, to, pixels_of(s, s->last), within(s->behind[s->own], (int32_t)s->width, (int32_t)s->height));
    draw_popup(page, s, to);
    publish(page, s, within(popup_part(page, s), (int32_t)s->width, (int32_t)s->height));
}
static void CEF_CALLBACK painted(cef_render_handler_t *self, cef_browser_t *browser, cef_paint_element_type_t kind, size_t count, const cef_rect_t *parts,
                                 const void *pixels, int width, int height) {
    (void)self;
    Page *page = page_of(browser);
    Sight *s = page && width > 0 && height > 0 ? sight_of(page) : NULL;
    GuestPart part = {0};
    for (size_t i = 0; i < count; i++) part = both(part, (GuestPart){parts[i].x, parts[i].y, parts[i].width, parts[i].height});
    if (s && kind == PET_VIEW) paint_page(page, s, part, pixels, width, height);
    else if (s) paint_popup(page, s, pixels, width, height);
    RELEASE(browser);
}
static void repaint(Page *page) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->invalidate(host, PET_VIEW);
    RELEASE(host);
}
static void CEF_CALLBACK popup_shown(cef_render_handler_t *self, cef_browser_t *browser, int shows) {
    (void)self;
    Page *page = page_of(browser);
    Sight *s = page ? sight_of(page) : NULL;
    if (s) {
        s->popup.shows = shows;
        free(s->popup.pixels);
        s->popup.pixels = NULL;
        if (!shows) repaint(page);
    }
    RELEASE(browser);
}
static void CEF_CALLBACK popup_sized(cef_render_handler_t *self, cef_browser_t *browser, const cef_rect_t *at) {
    (void)self;
    Page *page = page_of(browser);
    Sight *s = page ? sight_of(page) : NULL;
    if (s) {
        s->popup.at = *at;
        repaint(page);
    }
    RELEASE(browser);
}

// ---- How large a page is, in points

// Chromium asks while it still makes the browser. It is for the page that window_info_of() was asked for last.
static uint32_t newest;
static const Page *asked_page(cef_browser_t *browser) {
    const Page *page = page_of(browser);
    return page ? page : page_in(newest);
}
static cef_rect_t size_of(const Page *page) {
    const Fit fit = fit_of(page);
    const double scale = scale_of(page);
    return (cef_rect_t){0, 0, (int)fmax(1, ceil(fit.width / scale - 0.01)), (int)fmax(1, ceil(fit.height / scale - 0.01))};
}
static void CEF_CALLBACK view_rect(cef_render_handler_t *self, cef_browser_t *browser, cef_rect_t *rect) {
    (void)self;
    const Page *page = asked_page(browser);
    *rect = page ? size_of(page) : (cef_rect_t){0, 0, FIRST_WIDTH, FIRST_HEIGHT};
    RELEASE(browser);
}
static int CEF_CALLBACK screen_point(cef_render_handler_t *self, cef_browser_t *browser, int x, int y, int *screen_x, int *screen_y) {
    (void)self;
    *screen_x = x;
    *screen_y = y;
    RELEASE(browser);
    return 1;
}
// The page is all of the screen for it, so it opens no list past its edge.
static int CEF_CALLBACK screen_info(cef_render_handler_t *self, cef_browser_t *browser, cef_screen_info_t *info) {
    const Page *page = asked_page(browser);
    cef_rect_t rect;
    browser->base.add_ref(&browser->base);
    view_rect(self, browser, &rect);
    info->device_scale_factor = page ? (float)scale_of(page) : 1.0f;
    info->depth = 24;
    info->depth_per_component = 8;
    info->rect = info->available_rect = rect;
    RELEASE(browser);
    return 1;
}
cef_render_handler_t rendering = {
    .base = BASE(cef_render_handler_t), .get_view_rect = view_rect, .get_screen_point = screen_point, .get_screen_info = screen_info, .on_popup_show = popup_shown,
    .on_popup_size = popup_sized, .on_paint = painted, .on_ime_composition_range_changed = composition_moved, .on_virtual_keyboard_requested = writing_changed,
    .start_dragging = drag_begins, .update_drag_cursor = drag_answered, .on_text_selection_changed = selection_changed,
    .get_touch_handle_size = grip_measured, .on_touch_handle_state_changed = grip_changed,
};

// ---- What the shared part asks

double scale_of(const Page *page) { return page->place.scale > 0 ? page->place.scale : 1; }
static int rate_of(const Page *page) { return page->place.each_second >= 1 ? (int)lround(page->place.each_second) : EACH_SECOND; }
Corner corner_of(const Page *page) {
    const Fit fit = fit_of(page);
    return (Corner){(page->place.width - fit.width) / 2, (page->place.height - fit.height) / 2};
}
cef_window_info_t window_info_of(const Page *page) {
    newest = page->slot;
    return (cef_window_info_t){.size = sizeof(cef_window_info_t), .windowless_rendering_enabled = 1, .runtime_style = CEF_RUNTIME_STYLE_ALLOY};
}
void adapt(const Page *page, cef_browser_settings_t *settings) {
    settings->windowless_frame_rate = rate_of(page);
    settings->background_color = 0xFFFFFFFF;
}
bool park_page(Page *page) {
    const Page *opener = page_in(page->opener);
    const float scale = opener ? (float)scale_of(opener) : 1;
    page->place = (Place){.width = (int32_t)lroundf(FIRST_WIDTH * scale), .height = (int32_t)lroundf(FIRST_HEIGHT * scale), .scale = scale,
                          .each_second = opener ? opener->place.each_second : 0};
    return page->is_parked = true;
}
void move_page(Page *page, const Place *place) { page->place = *place; }
// After a page has another size, Chromium can stop at a picture of the one before, if nothing in the page changes by itself.
static void look_at_size(void *slot) {
    Page *page = page_in((uint32_t)(uintptr_t)slot);
    Sight *s = page && page->browser ? page->view : NULL;
    if (!s || !s->looks) return;
    const cef_rect_t size = size_of(page);
    const double scale = scale_of(page);
    const bool is_right = fabs(s->width - size.width * scale) <= 1 && fabs(s->height - size.height * scale) <= 1;
    s->looks = is_right || s->is_unseen ? 0 : s->looks - 1;
    if (!s->looks) return;
    repaint(page);
    later_by(NEXT_LOOK_MS, look_at_size, slot);
}
static void watch_size(Page *page) {
    Sight *s = sight_of(page);
    if (s && !s->looks) later_by(NEXT_LOOK_MS, look_at_size, (void *)(uintptr_t)page->slot);
    if (s) s->looks = MOST_LOOKS;
}
void place_page(Page *page) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->notify_screen_info_changed(host);
    host->was_resized(host);
    if (host->get_windowless_frame_rate(host) != rate_of(page)) host->set_windowless_frame_rate(host, rate_of(page));
    RELEASE(host);
    watch_size(page);
}
void forget_place(Page *page) {
    Sight *s = page->view;
    drop_asks(page);
    drop_drags(page);
    drop_selected(page);
    drop_grips(page);
    drop_tools(page);
    if (!s) return;
    drop_sheet(s);
    free(s->popup.pixels);
    free(s);
    page->view = NULL;
}
bool clear_place(Page *page) {
    (void)page;
    return false;
}
void see_page(Page *page, bool is_seen) {
    Sight *s = sight_of(page);
    if (s) s->is_unseen = !is_seen;
    // A picture that somebody waits for needs the page awake.
    if (is_seen || !page->picture) set_seen(page, is_seen);
    if (is_seen) watch_size(page);
}
static void picture_late(void *number) {
    Page *page = pages;
    while (page && page->picture != (int)(intptr_t)number) page = page->next;
    if (!page || !page->browser) return;
    const Sight *s = sight_of(page);
    if (s && s->shared && s->width) picture_done(page);
    else {
        page->picture = 0;
        news_of(page)->picture = PICTURE_FAILED;
    }
}
void take_picture(Page *page) {
    const int number = page->picture = next_number();
    set_seen(page, true);
    // Chromium can draw at once, and then there is nothing to wait for any more.
    repaint(page);
    if (page->picture == number) later_by(LONGEST_PICTURE_MS, picture_late, (void *)(intptr_t)number);
}
