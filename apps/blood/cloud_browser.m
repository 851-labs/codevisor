#import <AppKit/AppKit.h>
#import <AuthenticationServices/AuthenticationServices.h>

extern void *blood_mac_nswindow(uint64_t host);

static BOOL ValidHandoff(NSString *code) {
    if (![code isKindOfClass:NSString.class] || !code.length || code.length > 4096) return NO;
    for (NSUInteger i = 0; i < code.length; ++i) {
        unichar c = [code characterAtIndex:i];
        if (c < 33 || c > 126) return NO;
    }
    return YES;
}

static NSURL *ProviderURL(uint64_t provider, const uint8_t *link, uint64_t length) {
    NSString *name = provider == 1 ? @"github" : provider == 2 ? @"apple" : nil;
    if (!name || length > 4096 || (length && !link)) return nil;
    NSURLComponents *url = [NSURLComponents componentsWithString:@"https://cloud.codevisor.dev"];
    if (length) {
        NSString *code = [[NSString alloc] initWithBytes:link length:length encoding:NSUTF8StringEncoding];
        if (!ValidHandoff(code)) return nil;
        url.path = [@"/auth/connect/" stringByAppendingString:name];
        url.query = @"app=codevisor";
        NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:
            @"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~"];
        NSString *escaped = [code stringByAddingPercentEncodingWithAllowedCharacters:allowed];
        if (!escaped) return nil;
        url.percentEncodedFragment = [@"ott=" stringByAppendingString:escaped];
    } else {
        url.path = [@"/login/" stringByAppendingString:name];
        url.percentEncodedQuery = @"redirect=%2Fauth%2Fhandoff%3Fapp%3Dcodevisor";
    }
    return url.URL;
}

static NSString *CallbackCode(NSURL *url) {
    if (!url || url.absoluteString.length > 12500) return nil;
    NSURLComponents *parts = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
    if (![parts.scheme.lowercaseString isEqual:@"codevisor"] ||
        ![parts.percentEncodedHost.lowercaseString isEqual:@"cloud-auth"] ||
        parts.user || parts.password || parts.port || parts.fragment ||
        parts.path.length || parts.queryItems.count != 1) return nil;
    NSURLQueryItem *item = parts.queryItems.firstObject;
    if (![item.name isEqual:@"ott"] || !ValidHandoff(item.value)) return nil;
    return item.value;
}

@interface BloodBrowserContext : NSObject <ASWebAuthenticationPresentationContextProviding>
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) ASWebAuthenticationSession *session;
@property(nonatomic) uint64_t serial;
@property(nonatomic) BOOL finished;
@property(nonatomic, copy) NSData *result;
@end

@implementation BloodBrowserContext
- (ASPresentationAnchor)presentationAnchorForWebAuthenticationSession:(ASWebAuthenticationSession *)session {
    (void)session;
    return _window;
}
@end

typedef ASWebAuthenticationSession *(^BrowserStart)(NSURL *, ASWebAuthenticationSessionCompletionHandler);

static BloodBrowserContext *ActiveBrowser;

void codevisor_cloud_cancel(uint64_t serial) {
    if (![NSThread isMainThread]) return;
    BloodBrowserContext *pending = ActiveBrowser;
    if (!pending || (serial && serial != pending.serial)) return;
    ActiveBrowser = nil;
    pending.result = nil;
    if (!pending.finished) [pending.session cancel];
}

static BOOL PresentBrowser(NSWindow *window, uint64_t serial, NSURL *address, BrowserStart makeSession) {
    if (![NSThread isMainThread] || !serial || !address || !window || ActiveBrowser) return NO;
    BloodBrowserContext *request = [BloodBrowserContext new];
    request.serial = serial;
    request.window = window;
    __weak BloodBrowserContext *weakRequest = request;
    request.session = makeSession(address, ^(NSURL *url, NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            BloodBrowserContext *current = weakRequest;
            if (!current || current != ActiveBrowser || current.finished) return;
            current.finished = YES;
            current.result = error ? nil : [CallbackCode(url) dataUsingEncoding:NSUTF8StringEncoding];
            current.session = nil;
        });
    });
    request.session.presentationContextProvider = request;
    ActiveBrowser = request;
    if ([request.session start]) return YES;
    codevisor_cloud_cancel(serial);
    return NO;
}

uint64_t codevisor_cloud_begin(uint64_t host, uint64_t serial, uint64_t provider,
                              const uint8_t *link, uint64_t length) {
    if (![NSThread isMainThread] || !host || !serial || ActiveBrowser) return 0;
    @autoreleasepool {
        NSURL *address = ProviderURL(provider, link, length);
        if (!address) return 0;
        NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
        return PresentBrowser(window, serial, address, ^ASWebAuthenticationSession *(NSURL *url,
                                                ASWebAuthenticationSessionCompletionHandler complete) {
            ASWebAuthenticationSessionCallback *callback =
                [ASWebAuthenticationSessionCallback callbackWithCustomScheme:@"codevisor"];
            return [[ASWebAuthenticationSession alloc] initWithURL:url callback:callback completionHandler:complete];
        }) ? 1 : 0;
    }
}

uint64_t codevisor_cloud_poll(uint64_t serial, uint8_t *out, uint64_t capacity) {
    if (![NSThread isMainThread] || !serial || ActiveBrowser.serial != serial) return 1;
    if (!ActiveBrowser.finished) return 0;
    NSData *result = ActiveBrowser.result;
    codevisor_cloud_cancel(serial);
    if (!result.length || !out || result.length > capacity) return 1;
    [result getBytes:out length:result.length];
    return 2 + result.length;
}
