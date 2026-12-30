#import <Foundation/Foundation.h>
#include <assert.h>

NSURL *CodevisorBrowserURL(NSString *address, BOOL home);
NSURL *CodevisorBrowserLink(NSString *origin, NSString *link);
uint64_t codevisor_browser_place(uint64_t host, uint64_t visit, const uint8_t *raw, uint64_t length,
    const float *geometry, uint64_t count, uint64_t mode);
void codevisor_browser_stop(uint64_t host);

void *blood_mac_nswindow(uint64_t host) {
    assert(host == 6);
    return NULL;
}

uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b) {
    (void)host;
    (void)kind;
    (void)mods;
    (void)a;
    (void)b;
    abort();
}

static void CheckRoot(void) {
    for (NSString *origin in @[@"https://example.test", @"http://127.0.0.1:8888", @"https://[::1]:8080/"])
        assert([CodevisorBrowserURL(origin, YES).absoluteString isEqual:origin]);
    for (NSString *address in @[@"example.test", @"//example.test", @"https://example.test/path",
        @"https://example.test?query", @"http://example.test#fragment"])
        assert(!CodevisorBrowserURL(address, YES));
}

static void CheckLink(void) {
    NSString *origin = @"https://example.test";
    NSString *path = @"https://example.test/maps/a%20b?zone=3#ridge";
    assert([CodevisorBrowserLink(origin, path).absoluteString isEqual:path]);
    assert(!CodevisorBrowserURL(path, YES));
    assert(!CodevisorBrowserLink(path, [path stringByAppendingString:@"/x"]));
    assert(!CodevisorBrowserLink(@"file://example.test", @"file://example.test/doc"));
    assert(!CodevisorBrowserLink(@"http://user@example.test", @"http://user@example.test/x"));
    for (NSString *link in @[@"https://example.test.evil/path", @"https://example.test:9/path",
            @"https://example.test@elsewhere.test/", @"https://example.test/a\nb", @"https://example.test/path ",
            @"https://example.test/a\\b", @"http://example.test/x", @"example.test/x", @"/x"])
        assert(!CodevisorBrowserLink(origin, link));
}

static void CheckInput(void) {
    assert([CodevisorBrowserURL(@" example.test ", NO).absoluteString isEqual:@"https://example.test"]);
    assert([CodevisorBrowserURL(@"http://localhost:9100/doc?p=1#links", NO).fragment isEqual:@"links"]);
    for (NSString *address in @[@"", @" ", @"file:///tmp/sample", @"mailto:user@example.test",
        @"javascript:alert(1)", @"data:text/html,example", @"https://example.test\nother.test",
        @"custom://example.test", @"http://", @"http://name@example.test", @"https://name:pw@example.test",
        @"https://example.test\\another.test", [@"https://example.test/" stringByPaddingToLength:17000 withString:@"a" startingAtIndex:0]]) {
        assert(!CodevisorBrowserURL(address, YES));
        assert(!CodevisorBrowserURL(address, NO));
    }
}

int main(void) {
    @autoreleasepool {
        CheckRoot();
        CheckLink();
        CheckInput();
        float rect[8] = {0, 0, 600, 480, 0, 0, 600, 480};
        assert(!codevisor_browser_place(0, 1, NULL, 0, rect, 8, 1));
        assert(!codevisor_browser_place(6, 1, NULL, 0, rect, 8, 1));
        assert(!codevisor_browser_place(6, 1, NULL, 0, NULL, 8, 1));
        assert(!codevisor_browser_place(6, 1, NULL, 0, rect, 4, 1));
        codevisor_browser_stop(0);
        codevisor_browser_stop(6);
    }
    return 0;
}
