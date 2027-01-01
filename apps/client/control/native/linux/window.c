#define _GNU_SOURCE
#include "../../../../../packages/blood/ui/linux/x11.h"
#include "../mac/window.h"
#include <xcb/xcbext.h>
#include <stdlib.h>

uint64_t cv_control_query(uint64_t host) {
    BORROW(w, host);
    if (!w || w->desktop != &x11_desktop || !w->native) return 0;
    const Native *n = w->native;
    unsigned sequence = xcb_translate_coordinates(x11.c, n->id, x11.screen->root, 0, 0).sequence;
    xcb_flush(x11.c);
    return (uint64_t)sequence + 1;
}

void cv_control_cancel(uint64_t cookie) {
    if (cookie) xcb_discard_reply(x11.c, (unsigned)(cookie - 1));
}

uint64_t cv_control_read(uint64_t host, uint64_t cookie, double *out, uint64_t count) {
    if (!cookie) return UNAVAILABLE;
    void *data = NULL;
    xcb_generic_error_t *error = NULL;
    if (!xcb_poll_for_reply(x11.c, (unsigned)(cookie - 1), &data, &error)) return PENDING_WINDOW;
    free(error);
    if (!data) return UNAVAILABLE;
    xcb_translate_coordinates_reply_t position = *(xcb_translate_coordinates_reply_t *)data;
    free(data);
    BORROW(w, host);
    if (!w || w->desktop != &x11_desktop || !w->native || count != FIELDS) return UNAVAILABLE;
    const Native *n = w->native;
    out[LEFT] = position.dst_x / w->scale + frame_margin(w);
    out[TOP] = position.dst_y / w->scale + frame_margin(w);
    out[WIDTH] = w->w_16 / 16.;
    out[HEIGHT] = w->h_16 / 16.;
    out[ACTIVE] = w->focus == WINDOW_FOCUSED;
    out[HIDDEN_WINDOW] = n->seen == SEEN_BY_NOBODY;
    out[FULL] = w->fill == FILLS_SCREEN;
    return OK_WINDOW;
}

uint64_t cv_control_apply(uint64_t host, uint64_t action, double *frame, uint64_t count) {
    BORROW(w, host);
    if (!w || w->desktop != &x11_desktop || !w->native || count != 4) return UNAVAILABLE;
    const Native *n = w->native;
    switch (action) {
        case FOCUS:
        case RESTORE:
            if (n->seen == SEEN_BY_NOBODY) xcb_map_window(x11.c, n->id);
            if (action == FOCUS) w->desktop->raise(w, "");
            break;
        case MINIMIZE: w->desktop->minimize(w); break;
        case ENTER_FULL:
        case EXIT_FULL: w->desktop->fill(w, action == ENTER_FULL ? FILLS_SCREEN : FILLS_NOTHING); break;
        case FRAME: {
            DisplayMetrics m;
            if (!w->desktop->display(w, false, &m)) return UNAVAILABLE;
            frame[WIDTH] = fmax(w->min_w, frame[WIDTH]);
            frame[HEIGHT] = fmax(w->min_h, frame[HEIGHT]);
            for (int i = 0; i < 2; i++) {
                if (frame[i] < m.visible[i] || frame[i] + frame[i+2] > m.visible[i] + m.visible[i+2]) return OUTSIDE;
            }
            uint32_t values[4];
            for (int i = 0; i < 4; i++) {
                double margin = frame_margin(w) * (i < 2 ? -1 : 2);
                values[i] = (uint32_t)lround((frame[i] + margin) * w->scale);
            }
            xcb_configure_window(x11.c, n->id, XCB_CONFIG_WINDOW_X | XCB_CONFIG_WINDOW_Y |
                                 XCB_CONFIG_WINDOW_WIDTH | XCB_CONFIG_WINDOW_HEIGHT, values);
            break;
        }
        default: return UNAVAILABLE;
    }
    xcb_flush(x11.c);
    return OK_WINDOW;
}
