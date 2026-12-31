// What the shell does with bytes that lie about their length, with too little room for an answer, with an app that
// never writes the files it promised, and with places on displays that are gone. It opens no window.
#define ARRIVAL_SECONDS 1
// Clang asks this only of files that others include.
#pragma clang diagnostic ignored "-Wnullability-completeness"
#include "shell_mac.m"
#include "harness.h"

// An app that promised a file. It writes a part of it `parts` times, 0.4 s apart, and answers then, or never.
@interface Promise : NSFilePromiseReceiver
@property int parts;
@property bool answers;
@end
@implementation Promise
- (NSArray<NSString *> *)fileNames { return @[ @"film.mov" ]; }
- (void)receivePromisedFilesAtDestination:(NSURL *)folder options:(NSDictionary *)options operationQueue:(NSOperationQueue *)queue
                                   reader:(void (^)(NSURL *, NSError *))reader {
    (void)options;
    NSURL *file = [folder URLByAppendingPathComponent:@"film.mov"];
    int parts = self.parts;
    bool answers = self.answers;
    [queue addOperationWithBlock:^{
        NSMutableData *all = [NSMutableData data];
        for (int i = 0; i < parts; i++) {
            [all appendBytes:"part" length:4u];
            [all writeToURL:file atomically:NO];
            usleep(400000);
        }
        if (answers) reader(file, nil);
    }];
}
@end

// Asks for one, waits for its end, and returns how long that took.
static double arrival_of(int parts, bool answers, uint32_t *number) {
    Promise *promise = [Promise new];
    promise.parts = parts;
    promise.answers = answers;
    NSDate *began = [NSDate date];
    CHECK(await_files(0u, @[ promise ]));
    *number = g_arrival_last;
    while (files_to_come() && began.timeIntervalSinceNow > -30.0) {
        [NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    }
    CHECK(!files_to_come());
    return -began.timeIntervalSinceNow;
}

static void check_arrivals(void) {
    uint32_t number = 0u;
    // Nothing came: the drop ends, with no file and without its folder.
    double took = arrival_of(0, false, &number);
    UiArrival *arrival = g_arrivals[@(number)];
    CHECK(took >= 0.9 && arrived_parcels(number).length == 0u, "%f", took);
    CHECK(![NSFileManager.defaultManager fileExistsAtPath:arrival.folder.path]);
    // One that takes longer than the limit but goes on is waited for.
    took = arrival_of(6, true, &number);
    arrival = g_arrivals[@(number)];
    CHECK(took >= 2.3 && arrival.parcels.count == 1u, "%f", took);
    NSURL *file = [arrival.folder URLByAppendingPathComponent:@"film.mov"];
    CHECK([NSData dataWithContentsOfURL:file].length == 24u);
    [NSFileManager.defaultManager removeItemAtURL:arrival.folder error:NULL];
}

static void check_parcels(void) {
    uint64_t host = blood_ui_open(100u, 100u, (const uint8_t *)"Test", 4u, 0u);
    CHECK(host != 0u);
    uint8_t out[16];
    memset(out, 0xEE, sizeof out);
    // What arrived is still there for whoever had too little room.
    UiArrival *arrival = [UiArrival new];
    arrival.over = true;
    arrival.parcels = [NSMutableArray arrayWithObject:[NSData dataWithBytes:"12345678" length:8u]];
    if (!g_arrivals) g_arrivals = [NSMutableDictionary dictionary];
    g_arrivals[@77u] = arrival;
    uint64_t from = 77u << 8 | UI_PARCELS_ARRIVED;
    CHECK(blood_ui_parcels(host, from, NULL, 0u) == 8u && blood_ui_parcels(host, from, out, 7u) == 8u);
    for (size_t i = 0u; i < sizeof out; i++) CHECK(out[i] == 0xEE, "%zu", i);
    CHECK(blood_ui_parcels(host, from, out, 8u) == 8u && memcmp(out, "12345678", 8u) == 0 && out[8] == 0xEE);
    CHECK(blood_ui_parcels(host, from, out, 8u) == 0u);
    blood_ui_close(host);
}

static void check_wire(void) {
    static const uint8_t bytes[] = { 5u, 0u, 0u, 0u, 'a', 'b', 'c', 'd', 'e', 9u, 0u, 0u, 0u, 'f' };
    Wire wire = { .at = bytes, .end = bytes + sizeof bytes };
    CHECK([wire_text(&wire, 4u) isEqual:@"abcde"] && !wire.bad);
    // It says nine letters, and there is one.
    CHECK(wire_text(&wire, 4u).length == 0u && wire.bad);
    // Nothing after that counts.
    CHECK(wire_number(&wire, 1u) == 0u && wire.bad);
    Wire shorter = { .at = bytes, .end = bytes + 3 };
    CHECK(wire_number(&shorter, 4u) == 0u && shorter.bad);
}

static void check_places(void) {
    NSRect main = NSMakeRect(0, 50, 1000, 700), left = NSMakeRect(-800, 0, 800, 600);
    NSRect both[] = { main, left };
    struct { NSRect saved; const NSRect *visible; size_t count; NSRect wanted; } rows[] = {
        // Where it was, on either display, also partly outside.
        { NSMakeRect(100, 100, 400, 300), both, 2u, NSMakeRect(100, 100, 400, 300) },
        { NSMakeRect(-700, 100, 400, 300), both, 2u, NSMakeRect(-700, 100, 400, 300) },
        { NSMakeRect(900, 100, 400, 300), both, 2u, NSMakeRect(900, 100, 400, 300) },
        // Its display is gone: the middle of the main one.
        { NSMakeRect(-700, 100, 400, 300), both, 1u, NSMakeRect(300, 250, 400, 300) },
        // Its title bar is above every display, so nobody could take it.
        { NSMakeRect(100, 700, 400, 300), both, 1u, NSMakeRect(300, 250, 400, 300) },
        // Larger than the display there is now. Its top edge stays.
        { NSMakeRect(0, -250, 2000, 1000), both, 1u, NSMakeRect(0, 50, 1000, 700) },
        { NSMakeRect(1, 2, 3, 4), both, 0u, NSMakeRect(1, 2, 3, 4) },
    };
    for (size_t i = 0u; i < sizeof rows / sizeof *rows; i++) {
        NSRect got = place_on_displays(rows[i].saved, rows[i].visible, rows[i].count);
        CHECK(NSEqualRects(got, rows[i].wanted), "row %zu is %s", i, NSStringFromRect(got).UTF8String);
    }
}

int main(void) {
    @autoreleasepool {
        setenv("MISO_BACKGROUND", "1", 1);
        check_wire();
        check_places();
        check_parcels();
        check_arrivals();
        puts("ok");
    }
    return 0;
}
