// What somebody drags over a page or out of it. The client has the pointer and the other programs, so it says what comes,
// and carries on what a page lends.
#include "linux.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

// What a page lends. Another page, or the same, gets it back with all that only Chromium knows of it.
static struct {
    cef_drag_data_t *data; // NULL: nothing.
    int page;              // By its number in Chromium, which no later one gets.
    cef_drag_operations_mask_t allowed;
    // A page of ours was the last that it was over, and would take it so.
    bool is_over;
    cef_drag_operations_mask_t taken;
} loan;

static uint32_t ways_of(cef_drag_operations_mask_t operations) {
    // Chromium calls it generic where the receiver shall choose.
    const uint32_t all = operations & DRAG_OPERATION_GENERIC ? GUEST_COPY | GUEST_MOVE : 0;
    return all | (operations & DRAG_OPERATION_COPY ? GUEST_COPY : 0) | (operations & DRAG_OPERATION_MOVE ? GUEST_MOVE : 0) | (operations & DRAG_OPERATION_LINK ? GUEST_LINK : 0);
}
static cef_drag_operations_mask_t operations_of(uint32_t ways) {
    return (ways & GUEST_COPY ? DRAG_OPERATION_COPY : 0) | (ways & GUEST_MOVE ? DRAG_OPERATION_MOVE : 0) | (ways & GUEST_LINK ? DRAG_OPERATION_LINK : 0);
}
// What a page may choose from. One that doesn't say what it wants gets a copy only where everything is allowed, and else
// it would move what was dragged: text would go from its editor. The client makes a copy of a way that isn't there.
static cef_drag_operations_mask_t allowed_by(const GuestDrag *drag, bool is_loan) {
    enum { BOTH = GUEST_COPY | GUEST_MOVE };
    const uint32_t lent = is_loan ? ways_of(loan.allowed) & BOTH : 0;
    // The system may know no links, but the page that lent it does.
    if (is_loan && (drag->ways & lent) == lent) return loan.allowed;
    return (drag->ways & BOTH) == BOTH ? DRAG_OPERATION_EVERY : operations_of(drag->ways);
}
static cef_mouse_event_t place_in(const Page *page, float x, float y) {
    const Corner corner = corner_of(page);
    const double scale = scale_of(page);
    return (cef_mouse_event_t){(int)floor(x - corner.x / scale), (int)floor(y - corner.y / scale), EVENTFLAG_LEFT_MOUSE_BUTTON};
}

// ---- Over a page

// Chromium answers every step, and what is let go before it knows that the page wants it, it opens as an address. So it
// lands with the last answer.
static struct {
    uint32_t slot; // Of the page that it is over.
    int unanswered;
    bool is_landing;
    cef_mouse_event_t at;
} over;
static void land(const Page *page) {
    over.is_landing = false;
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->drag_target_drop(host, &over.at);
    RELEASE(host);
}

static cef_drag_data_t *data_of(const Load *load, const char *at) {
    cef_drag_data_t *data = cef_drag_data_create();
    if (!data) return NULL;
    void (CEF_CALLBACK *const set[])(cef_drag_data_t *, const cef_string_t *) = {data->set_fragment_text, data->set_fragment_html, data->set_link_url};
    const uint32_t sizes[] = {load->text, load->html, load->link};
    for (size_t i = 0; i < COUNT_OF(set); at += sizes[i++]) {
        if (!sizes[i]) continue;
        cef_string_t part = string_of(at, sizes[i]);
        set[i](data, &part);
        cef_string_clear(&part);
    }
    for (const char *path = at, *end = at + load->files; path < end;) {
        const char *zero = memchr(path, 0, (size_t)(end - path));
        if (!zero) break;
        const char *slash = memrchr(path, '/', (size_t)(zero - path)), *last = slash ? slash + 1 : path;
        cef_string_t whole = string_of(path, (size_t)(zero - path)), name = string_of(last, (size_t)(zero - last));
        data->add_file(data, &whole, &name);
        cef_string_clear(&name);
        cef_string_clear(&whole);
        path = zero + 1;
    }
    return data;
}
static cef_drag_data_t *loan_again(void) {
    cef_drag_data_t *data = loan.data->clone(loan.data);
    // Chromium takes no file that it gave itself.
    if (data) data->reset_file_contents(data);
    return data;
}
void drag(Page *page, const void *bytes, size_t size) {
    Dragged about;
    if (size < sizeof about) return;
    memcpy(&about, bytes, sizeof about);
    const Load *load = &about.load;
    if ((uint64_t)load->text + load->html + load->link + load->files != size - sizeof about) return;
    const bool is_loan = about.drag.is_own && loan.data;
    const cef_mouse_event_t at = place_in(page, about.drag.x, about.drag.y);
    const cef_drag_operations_mask_t allowed = allowed_by(&about.drag, is_loan);
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    switch ((GuestDragAct)about.drag.act) {
    case GUEST_DRAG_COMES: {
        cef_drag_data_t *data = is_loan ? loan_again() : data_of(load, (const char *)bytes + sizeof about);
        loan.taken = DRAG_OPERATION_NONE;
        over = (typeof(over)){.slot = page->slot, .unanswered = data ? 2 : 1};
        if (data) host->drag_target_drag_enter(host, data, &at, allowed);
        host->drag_target_drag_over(host, &at, allowed);
        break;
    }
    case GUEST_DRAG_MOVES:
        over.unanswered++;
        host->drag_target_drag_over(host, &at, allowed);
        break;
    case GUEST_DRAG_LEAVES: host->drag_target_drag_leave(host); break;
    case GUEST_DRAG_LANDS:
        over.at = at;
        over.is_landing = true;
        if (!over.unanswered) land(page);
        break;
    }
    loan.is_over = about.drag.act != GUEST_DRAG_LEAVES;
    RELEASE(host);
    touch_page(page);
}
void CEF_CALLBACK drag_answered(cef_render_handler_t *self, cef_browser_t *browser, cef_drag_operations_mask_t operation) {
    (void)self;
    const Page *page = page_of(browser);
    const uint32_t ways = ways_of(operation);
    loan.taken = operation;
    if (page) say(page->slot, SAY_TAKES, &ways, sizeof ways, NULL, 0);
    if (page && page->slot == over.slot) {
        if (over.unanswered) over.unanswered--;
        if (!over.unanswered && over.is_landing) land(page);
    }
    RELEASE(browser);
}

// ---- Out of a page

// A file of the page comes through a stream.
static size_t CEF_CALLBACK add_bytes(cef_write_handler_t *self, const void *bytes, size_t size, size_t count);
static int CEF_CALLBACK seek(cef_write_handler_t *self, int64_t to, int from) { (void)self; (void)to; (void)from; return -1; }
static int64_t CEF_CALLBACK tell(cef_write_handler_t *self);
static int CEF_CALLBACK flush(cef_write_handler_t *self) { (void)self; return 0; }
static int CEF_CALLBACK may_block(cef_write_handler_t *self) { (void)self; return 0; }
static Text content;
static cef_write_handler_t sink = {.base = BASE(cef_write_handler_t), .write = add_bytes, .seek = seek, .tell = tell, .flush = flush, .may_block = may_block};
static size_t CEF_CALLBACK add_bytes(cef_write_handler_t *self, const void *bytes, size_t size, size_t count) {
    (void)self;
    put_bytes(&content, bytes, size * count);
    return count;
}
static int64_t CEF_CALLBACK tell(cef_write_handler_t *self) { (void)self; return (int64_t)content.size; }
static void read_content(cef_drag_data_t *data) {
    content.size = 0;
    cef_stream_writer_t *writer = data->get_file_contents(data, NULL) ? cef_stream_writer_create_for_handler(&sink) : NULL;
    if (writer) data->get_file_contents(data, writer);
}
static void *picture_of(const Page *page, cef_drag_data_t *data, Lending *about) {
    cef_image_t *image = data->has_image(data) ? data->get_image(data) : NULL;
    int width = 0, height = 0;
    const float scale = (float)scale_of(page);
    cef_binary_value_t *bitmap = image ? image->get_as_bitmap(image, scale, CEF_COLOR_TYPE_BGRA_8888, CEF_ALPHA_TYPE_PREMULTIPLIED, &width, &height) : NULL;
    const size_t size = bitmap ? bitmap->get_size(bitmap) : 0;
    void *pixels = size && size == (size_t)width * (size_t)height * 4 ? malloc(size) : NULL;
    if (pixels) {
        const cef_point_t spot = data->get_image_hotspot(data);
        bitmap->get_data(bitmap, pixels, size, 0);
        about->width = (uint32_t)width;
        about->height = (uint32_t)height;
        about->x = -(int32_t)lroundf((float)spot.x * scale);
        about->y = -(int32_t)lroundf((float)spot.y * scale);
    }
    if (bitmap) RELEASE(bitmap);
    if (image) RELEASE(image);
    return pixels;
}
static void say_lends(const Page *page, cef_drag_data_t *data) {
    char *text = take_utf8(data->get_fragment_text(data)), *html = take_utf8(data->get_fragment_html(data)), *link = take_utf8(data->get_link_url(data));
    char *name = take_utf8(data->get_file_name(data));
    read_content(data);
    if (!content.size) *name = 0;
    Lending about = {
        .ways = ways_of(loan.allowed), .load = {.text = (uint32_t)strlen(text), .html = (uint32_t)strlen(html), .link = (uint32_t)strlen(link)},
        .name = (uint32_t)strlen(name), .bytes = (uint32_t)content.size,
    };
    void *picture = picture_of(page, data, &about);
    Text all = {0};
    put(&all, text);
    put(&all, html);
    put(&all, link);
    put(&all, name);
    put_bytes(&all, content.text, content.size);
    put_bytes(&all, picture, (size_t)about.width * about.height * 4);
    say(page->slot, SAY_LENDS, &about, sizeof about, all.text, all.size);
    free(all.text);
    free(picture);
    free(content.text);
    content = (Text){0};
    free(name);
    free(link);
    free(html);
    free(text);
}
static void drop_loan(void) {
    if (loan.data) RELEASE(loan.data);
    loan = (typeof(loan)){0};
}
int CEF_CALLBACK drag_begins(cef_render_handler_t *self, cef_browser_t *browser, cef_drag_data_t *data, cef_drag_operations_mask_t allowed, int x, int y) {
    (void)self;
    (void)x;
    (void)y;
    const Page *page = page_of(browser);
    const bool goes = page && !loan.data;
    if (goes) {
        loan = (typeof(loan)){.data = data, .page = browser->get_identifier(browser), .allowed = allowed};
        say_lends(page, data);
    } else RELEASE(data);
    RELEASE(browser);
    return goes;
}
void lent(const void *bytes, size_t size) {
    LentEnd end;
    Page *page = pages;
    while (page && !(page->browser && page->id == loan.page)) page = page->next;
    if (size == sizeof end && loan.data && page) {
        memcpy(&end, bytes, sizeof end);
        const cef_mouse_event_t at = place_in(page, end.x, end.y);
        cef_browser_host_t *host = page->browser->get_host(page->browser);
        host->drag_source_ended_at(host, at.x, at.y, loan.is_over && end.way ? loan.taken : operations_of(end.way));
        host->drag_source_system_drag_ended(host);
        RELEASE(host);
    }
    drop_loan();
}
void drop_drags(const Page *page) { if (loan.data && page->id == loan.page) drop_loan(); }
