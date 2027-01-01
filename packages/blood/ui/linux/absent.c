// What only a Mac or another desktop has. The app asks and hears no.
#include "../ui_host_abi.h"

uint64_t blood_mac_nswindow(uint64_t host) { (void)host; return 0; }

// Windows of other apps inside a pane.
uint64_t blood_mac_pane_arrive(void) { return 0; }
uint64_t blood_mac_pane_start(uint64_t host, uint64_t slot, uint64_t w, uint64_t h, const uint8_t *program, uint64_t program_len, const uint8_t *args, uint64_t args_len) {
    (void)host; (void)slot; (void)w; (void)h; (void)program; (void)program_len; (void)args; (void)args_len;
    return 0;
}
uint64_t blood_mac_pane_place(uint64_t pane, int64_t x, int64_t y, uint64_t w, uint64_t h, uint64_t shown) {
    (void)pane; (void)x; (void)y; (void)w; (void)h; (void)shown;
    return 0;
}
uint64_t blood_mac_pane_focus(uint64_t host, uint64_t pane) { (void)host; (void)pane; return 0; }
uint64_t blood_mac_pane_focused(uint64_t host) { (void)host; return 0; }
uint64_t blood_mac_pane_keys(uint64_t host, const PaneKey *keys, uint64_t count) { (void)host; (void)keys; (void)count; return 0; }
uint64_t blood_mac_pane_own(uint64_t host, const PaneArea *areas, uint64_t count) { (void)host; (void)areas; (void)count; return 0; }
uint64_t blood_mac_pane_picture(uint64_t pane) { (void)pane; return 0; }
uint64_t blood_mac_pane_over(uint64_t pane) { (void)pane; return 0; }
uint64_t blood_mac_pane_title(uint64_t pane, uint8_t *out, uint64_t cap) { (void)pane; (void)out; (void)cap; return 0; }
uint64_t blood_mac_pane_ask_close(uint64_t pane) { (void)pane; return 0; }
uint64_t blood_mac_pane_drop(uint64_t pane) { (void)pane; return 0; }

// The share menu, Quick Look, and views of AppKit.
uint64_t blood_mac_share(uint64_t host, const uint8_t *files, uint64_t len) { (void)host; (void)files; (void)len; return 0; }
uint64_t blood_mac_preview(uint64_t host, uint64_t op, uint64_t ticket, uint64_t at, const uint8_t *files, uint64_t len) {
    (void)host; (void)op; (void)ticket; (void)at; (void)files; (void)len;
    return 0;
}
uint64_t blood_mac_panel_news(uint64_t kind, PanelNews *out, uint64_t cap) { (void)kind; (void)out; (void)cap; return 0; }
uint64_t blood_mac_surface_view(uint64_t host, uint64_t slot, uint64_t view) { (void)host; (void)slot; (void)view; return 0; }
uint64_t blood_mac_surface_keyboard(uint64_t host) { (void)host; return 0; }
uint64_t blood_mac_surface_give_keyboard(uint64_t host, uint64_t slot) { (void)host; (void)slot; return 0; }
uint64_t blood_mac_set_external_texture(uint64_t host, uint64_t slot, uint64_t kind, uint64_t object, uint64_t flags) {
    (void)host; (void)slot; (void)kind; (void)object; (void)flags;
    return 0;
}
uint64_t blood_mac_set_post_pass(uint64_t host, void *pass, void *context) { (void)host; (void)pass; (void)context; return 0; }
uint64_t blood_ui_place_surfaces(uint64_t host, const uint32_t *slots, uint64_t slot_count, const float *geometry, uint64_t len) {
    (void)host; (void)slots; (void)slot_count; (void)geometry; (void)len;
    return 0;
}

// A trackpad that taps back, a Dock icon, and an app that had the keyboard before.
uint64_t blood_ui_haptic(uint64_t host, uint64_t kind) { (void)host; (void)kind; return 0; }
uint64_t blood_ui_set_dock_icon_visible(uint64_t host, uint64_t visible) { (void)host; (void)visible; return 0; }
uint64_t blood_ui_set_screen_share_private(uint64_t host, uint64_t hidden) { (void)host; (void)hidden; return 0; }
int32_t blood_ui_launch_prev_pid(uint64_t host) { (void)host; return 0; }

// The shaders are a part of the program.
uint64_t blood_ui_reload_shaders(uint64_t host, const uint8_t *source, uint64_t len) { (void)host; (void)source; (void)len; return 0; }
uint64_t blood_ui_shader_reload_status(uint64_t host, uint8_t *out, uint64_t cap) { (void)host; (void)out; (void)cap; return 0; }

uint64_t blood_ui_refuse_quit(void) { return 0; }
