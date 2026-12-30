#import "../cloud_browser.m"
#import <assert.h>

void *blood_mac_nswindow(uint64_t host) {
    (void)host;
    return NULL;
}

@interface FakeWebSignIn : NSObject
@property(nonatomic, weak) id<ASWebAuthenticationPresentationContextProviding> presentationContextProvider;
@property(nonatomic, copy) ASWebAuthenticationSessionCompletionHandler finish;
@property(nonatomic) BOOL started;
@property(nonatomic) BOOL cancelled;
@property(nonatomic) BOOL available;
@end

@implementation FakeWebSignIn
- (BOOL)start {
    assert(_presentationContextProvider);
    self.started = YES;
    return _available;
}
- (void)cancel {
    self.cancelled = YES;
}
@end

static NSURL *Callback(NSString *query) {
    return [NSURL URLWithString:[@"codevisor://cloud-auth?" stringByAppendingString:query]];
}

static void CheckLinks(void) {
    assert(!ProviderURL(0, NULL, 0));
    assert(!ProviderURL(3, NULL, 0));
    assert(!ProviderURL(1, NULL, 1));
    assert(!ProviderURL(2, (const uint8_t *)"a", 4097));
    assert(!ProviderURL(1, (const uint8_t *)"a\0b", 3));
    uint8_t bad[] = {0xff};
    assert(!ProviderURL(1, bad, 1));
    assert([ProviderURL(1, NULL, 0).absoluteString isEqual:
        @"https://cloud.codevisor.dev/login/github?redirect=%2Fauth%2Fhandoff%3Fapp%3Dcodevisor"]);
    const char *link = "a+&b=#/c?";
    assert([ProviderURL(2, (const uint8_t *)link, strlen(link)).absoluteString isEqual:
        @"https://cloud.codevisor.dev/auth/connect/apple?app=codevisor#ott=a%2B%26b%3D%23%2Fc%3F"]);
    assert([CallbackCode(Callback(@"ott=a%2Bb%3D")) isEqual:@"a+b="]);
    for (NSString *key in @[@"", @"ott", @"ott=", @"ott=one&ott=two", @"ott=abc&x=extra", @"err=x",
        @"ott=x#more", @"x=abc", @"ott=%0A", @"ott=%00", @"ott=%20", @"ott=a&error=denied"]) {
        assert(!CallbackCode(Callback(key)));
    }
    for (NSString *base in @[@"other://cloud-auth", @"codevisor://elsewhere", @"codevisor://cloud-auth:8",
        @"codevisor://user@cloud-auth", @"codevisor://cloud-auth/path", @"https://cloud-auth"]) {
        assert(!CallbackCode([NSURL URLWithString:[base stringByAppendingString:@"?ott=sample"]]));
    }
}

static BOOL Show(FakeWebSignIn *session, uint64_t serial) {
    return PresentBrowser((id)[NSObject new], serial, ProviderURL(1, NULL, 0),
        ^ASWebAuthenticationSession *(NSURL *url, ASWebAuthenticationSessionCompletionHandler finish) {
            assert([url.host isEqual:@"cloud.codevisor.dev"]);
            session.finish = finish;
            return (id)session;
        });
}

static void CheckResponse(void) {
    assert(NSThread.isMainThread);
    assert(!codevisor_cloud_begin(0, 2, 1, NULL, 0));
    FakeWebSignIn *first = [FakeWebSignIn new];
    assert(!Show(first, 10));
    assert(first.started && first.cancelled && !ActiveBrowser);
    FakeWebSignIn *cancelled = [FakeWebSignIn new];
    cancelled.available = YES;
    assert(!Show(cancelled, 0));
    assert(Show(cancelled, 11));
    assert(!Show(first, 12));
    codevisor_cloud_cancel(12);
    assert(!cancelled.cancelled);
    codevisor_cloud_cancel(11);
    assert(cancelled.cancelled && !ActiveBrowser);

    FakeWebSignIn *next = [FakeWebSignIn new];
    next.available = YES;
    assert(Show(next, 11));
    uint8_t memory[32] = {0};
    assert(codevisor_cloud_poll(11, memory, sizeof(memory)) == 0);
    assert(codevisor_cloud_poll(12, memory, sizeof(memory)) == 1);
    assert(memory[0] == 0);
    cancelled.finish(Callback(@"ott=late"), nil);
    next.finish(Callback(@"ott=accepted"), nil);
    next.finish(Callback(@"ott=duplicate"), nil);
    dispatch_async(dispatch_get_main_queue(), ^{
        uint8_t out[32] = {0};
        assert(codevisor_cloud_poll(11, out, sizeof(out)) == 10);
        assert(memcmp(out, "accepted", 8) == 0 && out[8] == 0);
        assert(codevisor_cloud_poll(11, out, sizeof(out)) == 1);
        assert(!ActiveBrowser);
        assert(Show(next, 12));
        next.finish(Callback(@"ott=sample"), [NSError errorWithDomain:@"cancel" code:1 userInfo:nil]);
        dispatch_async(dispatch_get_main_queue(), ^{
            assert(codevisor_cloud_poll(12, NULL, 0) == 1);
            assert(Show(next, 13));
            next.finish(Callback(@"ott=sample"), nil);
            dispatch_async(dispatch_get_main_queue(), ^{
                uint8_t small[2] = {0};
                assert(codevisor_cloud_poll(13, small, sizeof(small)) == 1 && !small[0]);
                assert(!ActiveBrowser);
                assert(Show(next, 14));
                codevisor_cloud_cancel(0);
                assert(!ActiveBrowser && next.cancelled);
                CFRunLoopStop(CFRunLoopGetMain());
            });
        });
    });
    CFRunLoopRunInMode(kCFRunLoopDefaultMode, 5, false);
    assert(!ActiveBrowser && next.cancelled);
}

int main(void) {
    @autoreleasepool {
        CheckLinks();
        CheckResponse();
    }
    return 0;
}
