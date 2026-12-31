// A window that closes while its edge is dragged leaves the other windows their context menus.
#include "harness.h"

int main(void) {
    @autoreleasepool {
        start();
        uint64_t other = open_window();
        uint8_t empty[1] = { 2u };  // The version of a menu's bytes.
        NSView *view = (NSView *)g_window.firstResponder;
        [view viewWillStartLiveResize];
        CHECK(blood_ui_popup_menu(other, 1u, 0u, 0, 0, 0, 0, empty, 1u) == 0u, "a menu opens during a resize");
        blood_ui_close(g_host);
        [view viewDidEndLiveResize];
        // It opens with the next poll, which never comes here.
        CHECK(blood_ui_popup_menu(other, 2u, 0u, 0, 0, 0, 0, empty, 1u) == 1u, "no window has menus any more");
        puts("ok");
    }
    return 0;
}
