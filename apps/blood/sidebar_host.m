#import "../desktop/native/SidebarMenu.m"

extern void *blood_mac_nswindow(uint64_t host);

uint64_t codevisor_blood_sidebar(uint64_t host, float x, float y, const uint8_t *data, uint64_t length) {
    @autoreleasepool {
        if (!host || !NSThread.isMainThread) return 0;
        NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
        return codevisor_sidebar_menu((__bridge void *)window.contentView, x, y, data, length);
    }
}
