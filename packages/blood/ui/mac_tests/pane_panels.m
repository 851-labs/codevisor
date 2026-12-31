// The share sheet and Quick Look of an app in a pane, which the process with the window shows for it.
#include "panes.h"
#import <Quartz/Quartz.h>

uint64_t blood_mac_share(uint64_t host, const uint8_t *bytes, uint64_t len);
uint64_t blood_mac_preview(uint64_t host, uint64_t op, uint64_t ticket, uint64_t at, const uint8_t *bytes, uint64_t len);
uint64_t blood_mac_panel_news(uint64_t kind, PanelNews *out, uint64_t cap);
enum { SHARE = PANEL_SHARE, PREVIEW = PANEL_PREVIEW, SHOW = PREVIEW_SHOW, TURN = PREVIEW_TURN, CLOSE = PREVIEW_CLOSE };

static NSData *files(uint32_t count, const char *const *paths) {
    NSMutableData *out = [NSMutableData dataWithBytes:&count length:4];
    for (uint32_t i = 0; i < count; i++) {
        LentFile file = { .x = 10.0f, .y = 20.0f, .w = 30.0f, .h = 40.0f, .path_bytes = (uint32_t)strlen(paths[i]) };
        [out appendBytes:&file length:sizeof file];
        [out appendBytes:paths[i] length:file.path_bytes];
    }
    return out;
}

// Each letter is a call, and the title tells the news.
static int run_app(void) {
    uint64_t host = open_window(), ticket = 0u;
    NSMutableString *told = [NSMutableString stringWithString:@"ready"];
    say(host, told);
    const char *const two[] = { "/usr/bin/true", "/usr/bin/false" };
    for (;;) {
        @autoreleasepool {
            HostEvent some[64];
            uint64_t n = blood_ui_poll(host, 1000u, some, 64u);
            PanelNews news;
            for (uint64_t i = 0u; i < n; i++) {
                if (some[i].kind == GOT_QUIT) { blood_ui_close(host); return 0; }
                if (some[i].kind != GOT_TEXT) continue;
                NSData *one = files(1u, two), *both = files(2u, two), *none = files(0u, two);
                switch (some[i].b) {
                    case 'o': ticket = blood_mac_preview(host, SHOW, 0u, 1u, both.bytes, both.length); break;
                    case 't': (void)blood_mac_preview(host, TURN, ticket, 0u, one.bytes, one.length); break;
                    case 'c': (void)blood_mac_preview(host, CLOSE, ticket, 0u, none.bytes, none.length); break;
                    case 's': ticket = blood_mac_share(host, both.bytes, both.length); break;
                    case 'x': abort();
                    default: break;
                }
                [told appendFormat:@" %c", some[i].b];
            }
            for (uint64_t kind = SHARE; kind <= PREVIEW; kind++) while (blood_mac_panel_news(kind, &news, 1u)) {
                [told appendFormat:@" %llu:%llu,%llu%s", kind, news.what, news.number, news.ticket == ticket ? "" : "?"];
            }
            say(host, told);
        }
    }
}

// The engine loads the framework with the first look.
static QLPreviewPanel *panel(void) {
    Class c = NSClassFromString(@"QLPreviewPanel");
    return [c sharedPreviewPanelExists] ? [c sharedPreviewPanel] : nil;
}
static void type(NSString *letter) {
    [NSApp postEvent:key_event(NSEventTypeKeyDown, letter, 0u, 0u) atStart:NO];
}

int main(int argc, char **argv) {
    (void)argv;
    @autoreleasepool {
        if (argc > 1) return run_app();
        start();
        uint64_t pane = start_pane(1u, "app", 100);
        SAYS(pane, @"ready");
        CHECK(blood_mac_pane_focus(g_host, pane) == 1u);

        type(@"o");
        CHECK(until(^bool { return panel().visible && panel().currentPreviewItemIndex == 1; }));
        CHECK([panel().currentPreviewItem.previewItemURL.path isEqualToString:@"/usr/bin/false"]);
        // It grows out of the file, which is in the pane and not where the app says.
        NSRect from = [panel().delegate previewPanel:panel() sourceFrameOnScreenForPreviewItem:panel().currentPreviewItem];
        CHECK(from.size.width == 30 && from.origin.x == g_window.frame.origin.x + 110, "%s", NSStringFromRect(from).UTF8String);
        SAYS(pane, @"ready o");

        // The person turns a page, and that is news once.
        panel().currentPreviewItemIndex = 0;
        SAYS(pane, @"ready o 2:2,0");
        // The app does, which is none. With one file the arrows are the app's.
        type(@"t");
        CHECK(until(^bool { return [panel().dataSource numberOfPreviewItemsInPreviewPanel:panel()] == 1; }));
        NSEvent *down = key_event(NSEventTypeKeyDown, [NSString stringWithFormat:@"%C", (unichar)NSDownArrowFunctionKey], 125u, 0u);
        CHECK([panel().delegate previewPanel:panel() handleEvent:down]);
        SAYS(pane, @"ready o 2:2,0 t 2:3,3");
        type(@"c");
        SAYS(pane, @"ready o 2:2,0 t 2:3,3 c 2:0,0");
        CHECK(until(^bool { return !panel().visible; }));

        // Nobody has the keyboard here, so the share sheet ends at once.
        type(@"s");
        SAYS(pane, @"ready o 2:2,0 t 2:3,3 c 2:0,0 s 1:0,0");

        // A pane without the keyboard may not take it.
        uint64_t other = start_pane(2u, "app", 300);
        SAYS(other, @"ready");
        CHECK(blood_mac_pane_focus(g_host, other) == 1u);
        type(@"o");
        CHECK(until(^bool { return panel().visible; }));
        CHECK(blood_mac_pane_focus(g_host, pane) == 1u);
        // Another one ends the first, and the end of its app closes the panel.
        type(@"o");
        SAYS(other, @"ready o 2:0,0");
        SAYS(pane, @"ready o 2:2,0 t 2:3,3 c 2:0,0 s 1:0,0 o");
        CHECK(panel().visible);
        type(@"x");
        CHECK(until(^bool { return blood_mac_pane_over(pane) != 0u && !panel().visible; }));

        // And so does the pane when it goes out of sight.
        CHECK(blood_mac_pane_focus(g_host, other) == 1u);
        type(@"o");
        CHECK(until(^bool { return panel().visible; }));
        CHECK(blood_mac_pane_place(other, 300, 0, 200u, 300u, 0u) == 1u);
        CHECK(until(^bool { return !panel().visible; }));
        SAYS(other, @"ready o 2:0,0 o 2:0,0");
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}
