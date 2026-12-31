// Drags over the panes of a window, from one to the other and out of them. The board of the drag is one of the test,
// and nothing moves the person's pointer.
#include <signal.h>
#include "panes.h"

enum { OVER = UI_DROP_OVER, LEAVE = UI_DROP_LEAVE, LAND = UI_DROP_LAND, AWAIT = UI_DROP_AWAIT, ARRIVE = UI_DROP_ARRIVE };
enum { LENT = UI_DROP_LENT, OWN = UI_DROP_OWN, WITH_COPY = UI_DROP_COPY, PROMISED = UI_DROP_PROMISED };
enum { COPIES = UI_TAKES_COPY, MOVES = UI_TAKES_MOVE, PATHS = UI_TAKES_PATHS, LANDED = UI_PARCELS_LANDED, ARRIVED = UI_PARCELS_ARRIVED };
enum { GOT_DOWN = UI_INBOX_EV_DOWN };

uint64_t blood_ui_drag_private(uint64_t host, uint64_t phase, float x, float y);
uint64_t blood_ui_promise_private(const uint8_t *bytes, uint64_t len);

typedef struct Bytes { uint8_t at[65536]; uint64_t size; } Bytes;
static Bytes g_out, g_in;

static void put(const void *some, size_t size) { memcpy(g_out.at + g_out.size, some, size); g_out.size += size; }
static void number(uint32_t v) { put(&v, sizeof v); }
static void words(NSString *text) {
    NSData *d = [text dataUsingEncoding:NSUTF8StringEncoding];
    number((uint32_t)d.length);
    put(d.bytes, d.length);
}
static uint32_t read_number(uint64_t *at) { uint32_t v; memcpy(&v, g_in.at + *at, 4); *at += 4; return v; }
static NSString *read_words(uint64_t *at) {
    uint32_t n = read_number(at);
    NSString *text = [[NSString alloc] initWithBytes:g_in.at + *at length:n encoding:NSUTF8StringEncoding];
    *at += n;
    return text;
}

// The parcels of a drop: a file by its name, one that is held as such, and words as they are.
static NSString *parcels(uint64_t host, uint64_t from) {
    g_in.size = blood_ui_parcels(host, from, g_in.at, sizeof g_in.at);
    NSMutableString *all = [NSMutableString string];
    for (uint64_t at = 0; at < g_in.size;) {
        ParcelHead head;
        memcpy(&head, g_in.at + at, sizeof head);
        at += sizeof head;
        NSString *source = read_words(&at), *name = read_words(&at);
        bool file = [source hasPrefix:@"file:"], held = [source hasPrefix:@"held:"];
        if (file) CHECK([NSFileManager.defaultManager fileExistsAtPath:[source substringFromIndex:5]]);
        // Nobody else deletes what another program wrote for an app that wants paths.
        if (file && (from & 255u) == ARRIVED) [NSFileManager.defaultManager removeItemAtPath:[source substringFromIndex:5].stringByDeletingLastPathComponent error:NULL];
        [all appendFormat:@" %u%u%@", head.kind, head.state, file ? name : held ? [@"held " stringByAppendingString:name] : source];
    }
    return all;
}

// The app "files" takes paths and moves them, and lends two files where it is pressed. The app "reader" reads what it
// gets, and lends words. Neither takes anything in its left quarter.
static int run_app(bool files, NSString *folder) {
    uint64_t host = open_window();
    NSMutableString *told = [NSMutableString stringWithString:@"ready"];
    say(host, told);
    for (;;) {
        @autoreleasepool {
            HostEvent some[64];
            uint64_t n = blood_ui_poll(host, 1000u, some, 64u);
            for (uint64_t i = 0u; i < n; i++) {
                HostEvent e = some[i];
                if (e.kind == GOT_QUIT) { blood_ui_close(host); return 0; }
                if (e.kind == GOT_DOWN && files) {
                    g_out.size = 0u;
                    number(2u);
                    for (NSString *name in @[ @"one.txt", @"two.txt" ]) {
                        NSData *path = [[folder stringByAppendingPathComponent:name] dataUsingEncoding:NSUTF8StringEncoding];
                        LentFile file = { .x = 20.0f, .y = 20.0f, .w = 20.0f, .h = 20.0f, .path_bytes = (uint32_t)path.length };
                        put(&file, sizeof file);
                        put(path.bytes, path.length);
                    }
                    CHECK(blood_ui_lend_files(host, 1u, g_out.at, g_out.size) != 0u);
                    [told appendString:@" lent"];
                } else if (e.kind == GOT_DOWN) {
                    g_out.size = 0u;
                    put(&(CarriedHead){ .kind = UI_PARCEL_WORDS }, sizeof(CarriedHead));
                    words(@"some words"); words(@"");
                    number(1u);
                    put(&(DraggedLine){ .x = 10.0f, .y = 10.0f, .w = 10.0f, .h = 10.0f }, sizeof(DraggedLine));
                    CHECK(blood_ui_send_parcel(host, 0.0f, 0.0f, 100.0f, 100.0f, 0.0f, g_out.at, g_out.size) == 1u);
                    [told appendString:@" lent"];
                }
                if (e.kind == GOT_KEY) kill(getpid(), SIGKILL);
                if (e.kind != UI_EV_DROP) continue;
                switch (e.mods & 7u) {
                    case OVER:
                        CHECK(blood_ui_answer_drop(host, e.a < 50 * 16 ? 0u : files ? MOVES | PATHS : COPIES) == 1u);
                        [told appendFormat:@" over %d,%d%s%s", e.a / 16, e.b / 16, (e.mods & OWN) ? " own" : "", (e.mods & PROMISED) ? " promised" : ""];
                        break;
                    case LEAVE: [told appendString:@" left"]; break;
                    case LAND: [told appendFormat:@" land%@", parcels(host, LANDED)]; break;
                    case AWAIT: [told appendString:@" await"]; break;
                    case ARRIVE: [told appendFormat:@" arrive%@", parcels(host, ARRIVED | (uint64_t)e.a << 8)]; break;
                    default: break;
                }
            }
            for (uint64_t end; (end = blood_ui_lent(host)) != 0u;) [told appendFormat:@" end %llu", end & 255u];
            say(host, told);
        }
    }
}

static bool takes(uint64_t phase, float x, float y, uint64_t how) {
    return until(^bool { return blood_ui_drag_private(g_host, OVER | phase, x, y) == how; });
}

static void press_at(double x, double y) {
    NSEvent *e = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:NSMakePoint(x, 300.0 - y) modifierFlags:0
                                   timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:g_window.windowNumber context:nil eventNumber:1 clickCount:1 pressure:1.0f];
    [NSApp postEvent:e atStart:NO];
}

static bool told_drop(uint32_t phase) {
    for (uint64_t i = 0u; i < g_told_n; i++) if (g_told[i].kind == UI_EV_DROP && (g_told[i].mods & 7u) == phase) return true;
    return false;
}

static void restart(uint64_t pane[2], NSString *folder) {
    static const char *names[] = { "files", "reader" };
    for (int i = 0; i < 2; i++) {
        if (pane[i]) (void)blood_mac_pane_drop(pane[i]);
        char args[1024];
        int n = snprintf(args, sizeof args, "%s%c%s", names[i], 0, folder.UTF8String);
        pane[i] = blood_mac_pane_start(g_host, (uint64_t)i + 1u, 200u, 300u, (const uint8_t *)program(), strlen(program()), (const uint8_t *)args, (uint64_t)n + 1u);
        // Below the second one is a strip that the window has for itself.
        CHECK(blood_mac_pane_place(pane[i], i * 200, 0, 200u, i ? 250u : 300u, 1u) == 1u);
    }
    SAYS(pane[0], @"ready");
    SAYS(pane[1], @"ready");
    g_told_n = 0u;
}

static void end_app(uint64_t pane) {
    CHECK(blood_mac_pane_focus(g_host, pane) == 1u);
    press(@"\r", kVK_Return, 0u);
    CHECK(until(^bool { return blood_mac_pane_over(pane) == 2u; }));
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc > 2) return run_app(strcmp(argv[1], "files") == 0, @(argv[2]));
        NSString *folder = [NSTemporaryDirectory() stringByAppendingPathComponent:[@"pane-drops-" stringByAppendingString:NSUUID.UUID.UUIDString]];
        CHECK([NSFileManager.defaultManager createDirectoryAtPath:folder withIntermediateDirectories:YES attributes:nil error:NULL]);
        for (NSString *name in @[ @"one.txt", @"two.txt" ]) CHECK([@"text" writeToFile:[folder stringByAppendingPathComponent:name] atomically:YES encoding:NSUTF8StringEncoding error:NULL]);
        start_with_board();
        static uint64_t pane[2];

        // A file of another program goes over the window's own strip, one pane and the other, and lands there.
        restart(pane, folder);
        NSData *address = [[NSURL fileURLWithPath:[folder stringByAppendingPathComponent:@"one.txt"]].absoluteString dataUsingEncoding:NSUTF8StringEncoding];
        CHECK(blood_ui_private_board((const uint8_t *)"public.file-url", 15u, address.bytes, address.length, 0u) == 1u);
        CHECK(blood_ui_drag_private(g_host, OVER, 300.0f, 280.0f) == 0u);
        CHECK(until(^bool { return told_drop(OVER); }));
        CHECK(takes(0u, 300.0f, 100.0f, COPIES));
        CHECK(until(^bool { return told_drop(LEAVE); }), "the window's app kept the drag");
        // No pane takes it here, and nothing may land.
        CHECK(takes(0u, 210.0f, 100.0f, 0u));
        SAYS(pane[1], @"ready over 100,100 over 10,100");
        CHECK(blood_ui_drag_private(g_host, LAND, 210.0f, 100.0f) == 0u);
        SAYS(pane[1], @"ready over 100,100 over 10,100 left");
        CHECK(takes(0u, 150.0f, 40.0f, MOVES));
        CHECK(blood_ui_drag_private(g_host, LAND, 150.0f, 40.0f) == 1u);
        SAYS(pane[0], @"ready over 150,40 land 11one.txt");
        CHECK(takes(0u, 300.0f, 100.0f, COPIES));
        CHECK(blood_ui_drag_private(g_host, LAND, 300.0f, 100.0f) == 1u);
        SAYS(pane[1], @"ready over 100,100 over 10,100 left over 100,100 land 11one.txt");

        // Whoever only lets files be copied has none moved.
        CHECK(blood_ui_drag_private(g_host, OVER | WITH_COPY, 150.0f, 40.0f) == 0u);
        SAYS(pane[0], @"ready over 150,40 land 11one.txt over 150,40");
        CHECK(blood_ui_drag_private(g_host, LAND | WITH_COPY, 150.0f, 40.0f) == 0u);

        // Files from one pane, within it, to the other, and to nobody.
        restart(pane, folder);
        press_at(100.0, 20.0);
        SAYS(pane[0], @"ready lent");
        CHECK(takes(OWN, 150.0f, 60.0f, MOVES));
        CHECK(blood_ui_drag_private(g_host, LAND | OWN, 150.0f, 60.0f) == 1u);
        SAYS(pane[0], @"ready lent over 150,60 own land 11one.txt 11two.txt end 2");
        press_at(100.0, 20.0);
        SAYS(pane[0], @"ready lent over 150,60 own land 11one.txt 11two.txt end 2 lent");
        CHECK(takes(OWN, 300.0f, 100.0f, COPIES));
        CHECK(blood_ui_drag_private(g_host, LAND | OWN, 300.0f, 100.0f) == 1u);
        SAYS(pane[1], @"ready over 100,100 land 11one.txt 11two.txt");
        SAYS(pane[0], @"ready lent over 150,60 own land 11one.txt 11two.txt end 2 lent end 1");
        press_at(100.0, 20.0);
        SAYS(pane[0], @"ready lent over 150,60 own land 11one.txt 11two.txt end 2 lent end 1 lent");
        CHECK(blood_ui_drag_private(g_host, LEAVE | OWN, 0.0f, 0.0f) == 0u);
        SAYS(pane[0], @"ready lent over 150,60 own land 11one.txt 11two.txt end 2 lent end 1 lent end 0");

        // Words out of a pane, into the window's own part.
        press_at(300.0, 20.0);
        SAYS(pane[1], @"ready over 100,100 land 11one.txt 11two.txt lent");
        g_told_n = 0u;
        CHECK(blood_ui_drag_private(g_host, OVER | OWN, 300.0f, 280.0f) == 0u);
        CHECK(until(^bool { return told_drop(OVER); }));
        CHECK(blood_ui_answer_drop(g_host, COPIES) == 1u);
        CHECK(blood_ui_drag_private(g_host, LAND | OWN, 300.0f, 280.0f) == 1u);
        CHECK([parcels(g_host, LANDED) isEqualToString:@" 41some words"], "%s", parcels(g_host, LANDED).UTF8String);

        // A picture that its program has yet to write: a path for one app, and its content for the other.
        restart(pane, folder);
        NSBitmapImageRep *drawn = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:4 pixelsHigh:4 bitsPerSample:8 samplesPerPixel:4
            hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:16 bitsPerPixel:32];
        NSString *png = [folder stringByAppendingPathComponent:@"drawn.png"];
        CHECK([[drawn representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:png atomically:YES]);
        for (int i = 0; i < 2; i++) {
            g_out.size = 0u;
            // One this large has no pixels on the board, only the promise of a file.
            put(&(CarriedHead){ .kind = UI_PARCEL_IMAGE, .width = 5000u, .height = 5000u }, sizeof(CarriedHead));
            words([@"file:" stringByAppendingString:png]); words(@"Drawn");
            CHECK(blood_ui_promise_private(g_out.at, g_out.size) == 1u);
            float x = i ? 300.0f : 150.0f;
            CHECK(takes(0u, x, 40.0f, i ? COPIES : MOVES));
            CHECK(blood_ui_drag_private(g_host, LAND, x, 40.0f) == 1u);
        }
        SAYS(pane[0], @"ready over 150,40 promised await arrive 01Drawn.png");
        SAYS(pane[1], @"ready over 100,40 promised await arrive 01held Drawn.png");

        // An app that crashes under a drag takes nothing, and what it lent lands without it.
        restart(pane, folder);
        CHECK(blood_ui_private_board((const uint8_t *)"public.file-url", 15u, address.bytes, address.length, 0u) == 1u);
        CHECK(takes(0u, 150.0f, 60.0f, MOVES));
        end_app(pane[0]);
        CHECK(blood_ui_drag_private(g_host, OVER, 150.0f, 60.0f) == 0u);
        CHECK(blood_ui_drag_private(g_host, OVER, 160.0f, 60.0f) == 0u);
        CHECK(blood_ui_drag_private(g_host, LAND, 160.0f, 60.0f) == 0u);
        CHECK(takes(0u, 300.0f, 100.0f, COPIES));
        (void)blood_ui_drag_private(g_host, LEAVE, 0.0f, 0.0f);
        restart(pane, folder);
        press_at(100.0, 20.0);
        SAYS(pane[0], @"ready lent");
        end_app(pane[0]);
        CHECK(takes(OWN, 300.0f, 100.0f, COPIES));
        CHECK(blood_ui_drag_private(g_host, LAND | OWN, 300.0f, 100.0f) == 1u);
        SAYS(pane[1], @"ready over 100,100 land 11one.txt 11two.txt");

        (void)blood_mac_pane_drop(pane[0]);
        (void)blood_mac_pane_drop(pane[1]);
        [NSFileManager.defaultManager removeItemAtPath:folder error:NULL];
        end_with_board();
    }
    return 0;
}
