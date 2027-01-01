// Run the C adapter without a screen. The fixture has no network dependencies.
#import <AppKit/AppKit.h>
#import <libproc.h>
#import <sys/resource.h>

extern void web_prepare(void);
extern int32_t web_start(void);
extern uint64_t web_open(uint32_t, const uint8_t *, size_t, const uint8_t *, size_t);
extern void web_action(uint32_t, int32_t, const uint8_t *, size_t);
extern uint64_t web_take(uint32_t, uint8_t *, size_t);
extern uint64_t web_pixels(uint32_t, uint8_t *, size_t, uint32_t *, uint32_t *, double *);
extern void web_stop(void);
#ifndef WEB_ENGINE
// With the packaged WebPage.dylib. The window here is a plain one, without a surface to attach a page to.
uint64_t blood_mac_surface_view(uint64_t host, uint64_t slot, uint64_t view) { return 0; }
#endif

static uint64_t footprint(pid_t pid) {
    struct rusage_info_v4 info = {};
    if (proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&info) != 0) return 0;
    pid_t children[128];
    int n = proc_listchildpids(pid, children, sizeof children);
    if (n >= 128) abort();
    uint64_t total = info.ri_phys_footprint;
    for (int i = 0; i < n; i++) total += footprint(children[i]);
    return total;
}

static void measure(int pages) {
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:2]];
    fprintf(stderr, "%d pages: %.1f MiB\n", pages, footprint(getpid()) / 1048576.0);
}

static BOOL save(uint32_t slot) {
    uint32_t w = 0, h = 0;
    double scale = 0;
    size_t n = web_pixels(slot, NULL, 0, &w, &h, &scale);
    if (!n) return NO;
    NSMutableData *data = [NSMutableData dataWithLength:n];
    if (web_pixels(slot, data.mutableBytes, n, &w, &h, &scale) != n || !w || !h) return NO;
    if (slot != 1) return YES;
    unsigned char *planes[] = {data.mutableBytes, NULL, NULL, NULL, NULL};
    NSBitmapImageRep *image = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:planes
        pixelsWide:w pixelsHigh:h bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
        colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:w*4 bitsPerPixel:32];
    NSData *png = [image representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    return [png writeToFile:@"build/cef/child.png" atomically:YES];
}

static BOOL load(NSView *container, uint32_t slot, double start) {
    NSString *html = @"<title>Emoji picker</title><main style='font:20px system-ui;max-width:540px;margin:15% auto'>"
                     @"<h1>Emoji picker</h1><p>Find a symbol by name.</p><p>👋 🖐 ✋ 👍 👏</p></main>";
    NSString *encoded = [[html dataUsingEncoding:NSUTF8StringEncoding] base64EncodedStringWithOptions:0];
    NSString *url = [@"data:text/html;charset=utf-8;base64," stringByAppendingString:encoded];
    NSData *route = nil;
    NSString *expected = @"Emoji picker";
    NSString *port = nil;
#ifdef WEB_PROFILE_PROBE
    port = NSProcessInfo.processInfo.environment[@"FIXTURE_PORT"];
    if (!port.length) return NO;
#endif
    if (port) {
        BOOL other = slot % 2 == 0;
        if (other) port = NSProcessInfo.processInfo.environment[@"SECOND_PORT"];
        url = other ? @"http://fixture.test/other" : @"http://fixture.test/check";
        expected = @"Fixture ready";
        NSDictionary *config = @{@"machine":other ? @"different" : @"demo-machine",
            @"endpoint":[@"http://127.0.0.1:" stringByAppendingString:port],
            @"username":other ? @"second" : @"", @"password":other ? @"fixture" : @""};
        route = [NSJSONSerialization dataWithJSONObject:config options:0 error:NULL];
    }
    uint64_t handle = web_open(slot, (const uint8_t *)url.UTF8String, url.length, route.bytes, route.length);
    if (!handle) return NO;
    NSView *view = (__bridge_transfer NSView *)(void *)(uintptr_t)handle;
    for (NSView *old in container.subviews) old.hidden = YES;
    [container addSubview:view];
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:20];
    BOOL title = NO;
    while (deadline.timeIntervalSinceNow > 0) @autoreleasepool {
        [NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
        uint8_t bytes[8192];
        size_t n = web_take(slot, bytes, sizeof bytes);
        if (!n) continue;
        if (n > sizeof bytes) return NO;
        NSDictionary *event = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:bytes length:n]
                                                               options:0 error:NULL];
        if (event[@"error"] || event[@"closed"]) return NO;
        if ([event[@"title"] isEqual:expected]) title = YES;
        if (event[@"finished"]) web_action(slot, 8, NULL, 0);
        if (event[@"picture"]) {
            if (!title || !save(slot)) return NO;
            if (slot == 1) fprintf(stderr, "Cold to first saved PNG: %.1f ms\n",
                                   (NSProcessInfo.processInfo.systemUptime - start) * 1000);
            if (port) {
                if (slot > 2) return YES;
                NSDictionary *query = @{@"id":@42, @"url":@"http://fixture.test/words"};
                NSData *fetch = [NSJSONSerialization dataWithJSONObject:query options:0 error:NULL];
                web_action(slot, 27, fetch.bytes, fetch.length);
                continue;
            }
            NSDictionary *device = @{@"id":@1, @"width":@390, @"height":@844, @"ratio":@2,
                                     @"touch":@YES, @"mobile":@YES};
            NSData *params = [NSJSONSerialization dataWithJSONObject:device options:0 error:NULL];
            web_action(slot, 26, params.bytes, params.length);
        }
        if (event[@"response"]) {
            return [event[@"response"][@"id"] isEqual:@42] && [event[@"response"][@"body"] isEqual:@"words"];
        }
        if (event[@"resize"]) {
            if (![event[@"resize"][@"ok"] boolValue]) return NO;
            NSString *query = @"screen.width===390 && screen.height===844 && devicePixelRatio===2"
                               " && navigator.maxTouchPoints>0";
            NSDictionary *test = @{@"id":@1, @"expression":query};
            NSData *check = [NSJSONSerialization dataWithJSONObject:test options:0 error:NULL];
            web_action(slot, 23, check.bytes, check.length);
        }
        if (event[@"activity"]) {
            if (![event[@"activity"][@"safe"] boolValue]) return NO;
            web_action(slot, 24, NULL, 0);
            web_action(slot, 25, NULL, 0);
            return YES;
        }
    }
    return NO;
}

static BOOL releaseHidden(void) {
    @autoreleasepool {
        for (int i = 2; i <= 5; ++i) web_action(i, 28, NULL, 0);
        // The workspace keeps all children attached until Chromium accepts the close.
    }
    NSMutableIndexSet *waiting = [NSMutableIndexSet indexSetWithIndexesInRange:NSMakeRange(2, 4)];
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:10];
    while (waiting.count && deadline.timeIntervalSinceNow > 0) @autoreleasepool {
        [NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
        for (int i = 2; i <= 5; ++i) {
            uint8_t bytes[8192];
            size_t n = web_take(i, bytes, sizeof bytes);
            if (!n || n > sizeof bytes) continue;
            NSData *data = [NSData dataWithBytes:bytes length:n];
            NSDictionary *event = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
            if (event[@"closed"]) [waiting removeIndex:i];
        }
    }
    if (waiting.count) return NO;
    measure(1);
    return YES;
}

int main(void) {
    @autoreleasepool {
        if (![NSHomeDirectory() containsString:@"/browser-fixture-"]) return 8;
        web_prepare();
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        [NSApp finishLaunching];
        measure(0);
        double start = NSProcessInfo.processInfo.systemUptime;
        if (!web_start()) return 1;
        BOOL valid = YES;
        @autoreleasepool {
            NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 960, 600)
                styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:YES];
            for (int i = 1; i <= 5; i++) @autoreleasepool {
                if (!load(window.contentView, i, start)) { valid = NO; break; }
                if (i == 1 || i == 5) measure(i);
            }
            if (valid) valid = releaseHidden();
            window.contentView = nil;
        }
        web_stop();
        return valid ? 0 : 2;
    }
}
