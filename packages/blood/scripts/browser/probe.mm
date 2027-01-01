#import "page.h"
#import <libproc.h>
#import <sys/resource.h>
#import <vector>

extern "C" void *seed_page(NSInteger port);

@interface UnorderedWindow : NSWindow
@end

@implementation UnorderedWindow
- (void)orderWindow:(NSWindowOrderingMode)mode relativeTo:(NSInteger)other {
    if (mode == NSWindowOut) [super orderWindow:mode relativeTo:other];
}
- (BOOL)canBecomeKeyWindow { return NO; }
@end

static BOOL until(BOOL (^done)(void), double seconds) {
    double deadline = NSProcessInfo.processInfo.systemUptime + seconds;
    while (!done() && NSProcessInfo.processInfo.systemUptime < deadline) {
        @autoreleasepool {
            [NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
            for (NSWindow *window in NSApp.windows) if (window.visible) abort();
        }
    }
    return done();
}

static uint64_t footprint(pid_t pid) {
    struct rusage_info_v4 info = {};
    if (proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&info) != 0) abort();
    return info.ri_phys_footprint;
}

static void measure(const char *stage) {
    until(^BOOL{ return NO; }, 2);
    std::vector<pid_t> processes = {getpid()};
    uint64_t total = 0;
    for (size_t i = 0; i < processes.size(); ++i) {
        pid_t children[128];
        int count = proc_listchildpids(processes[i], children, sizeof children);
        if (count < 0 || count >= 128) abort();
        processes.insert(processes.end(), children, children + count);
        total += footprint(processes[i]);
    }
    fprintf(stderr, "%s host=%llu tree=%llu processes=%zu\n", stage, footprint(getpid()), total, processes.size());
}

static BOOL checkPage(NSString *home, NSInteger port, BOOL seed) {
    UnorderedWindow *window = [[UnorderedWindow alloc] initWithContentRect:NSMakeRect(0, 0, 960, 600)
        styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:YES];
    CVChromiumView *page = seed ? (__bridge_transfer CVChromiumView *)seed_page(port)
        : BloodBrowserPage(@"demo-machine", @"http://fixture.test/check", @"127.0.0.1", port, NO, @"", @"");
    __block NSString *result = nil;
    page.stateChanged = ^(NSString *url, NSString *title, BOOL loading, BOOL back, BOOL forward) {
        if (!loading && ([title isEqual:@"Fixture ready"] || [title isEqual:@"Missing state"])) result = title;
    };
    page.loadFailed = ^(NSInteger code, NSString *why, NSString *url) { result = why; };
    window.contentView = page;
    until(^BOOL{ return result != nil; }, 30);
    BOOL valid = [result isEqual:@"Fixture ready"];
    if (valid && !seed) {
        measure("page");
        __block NSData *shot = nil;
        BloodPageSnapshot(page, ^(NSData *png) { shot = png ?: NSData.data; });
        until(^BOOL{ return shot != nil; }, 10);
        valid = shot.length && [shot writeToFile:[home stringByAppendingPathComponent:@"page.png"] atomically:YES];
        shot = nil;
        page.hidden = YES;
        measure("hidden");
    }
    [page closeBrowser];
    window.contentView = nil;
    return valid;
}

int main(void) {
    @autoreleasepool {
        CVRegisterChromiumMallocZone();
        CVPrepareChromiumApplication();
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        [NSApp finishLaunching];
        NSDictionary *env = NSProcessInfo.processInfo.environment;
        NSString *home = env[@"HOME"];
        NSInteger port = [env[@"FIXTURE_PORT"] integerValue];
        if (![home containsString:@"/browser-fixture-"] || port <= 0 || port > 65535 ||
            ![NSProcessInfo.processInfo.arguments containsObject:@"--use-mock-keychain"]) return 8;
        CVChromiumView.profilesRoot = [home stringByAppendingPathComponent:@"Client/Chromium-v2"];
        BOOL seed = [env[@"FIXTURE_ROUTE"] isEqual:@"seed"];
        if (!seed) measure("cold");
        BOOL valid;
        @autoreleasepool { valid = checkPage(home, port, seed); }
        __block BOOL closed = NO;
        CVShutdownChromium(^{ closed = YES; });
        if (!until(^BOOL{ return closed; }, 30)) _exit(3);
        return valid ? 0 : 2;
    }
}
