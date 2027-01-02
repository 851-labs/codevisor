// Compiled against the pinned SDK. The framework itself is loaded on the first page.
#import <AppKit/AppKit.h>
#include <dlfcn.h>
#ifndef WEB_ENGINE
// The compiler and headless tests need no Chromium SDK. The app bundles the adapter beside CEF.
static void *adapter;
// A scripted headless run has no Metal view to parent the page. Keep a private, unordered window
// for the child, and let the same snapshot that covers it during a drag supply the visible frame.
static NSMutableDictionary<NSNumber *, NSWindow *> *offscreen;
static int32_t holdWindow(uint32_t slot, uint64_t view) {
    if (!view) {
        offscreen[@(slot)].contentView = nil;
        [offscreen removeObjectForKey:@(slot)];
        return 0;
    }
    if (![NSProcessInfo.processInfo.arguments containsObject:@"--headless"]) return 0;
    if (!offscreen) offscreen = [NSMutableDictionary new];
    NSWindow *win = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 750, 768)
        styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:YES];
    win.contentView = (__bridge NSView *)(void *)(uintptr_t)view;
    offscreen[@(slot)] = win;
    return 1;
}
static NSMutableDictionary<NSNumber *, NSView *> *containers;
extern uint64_t blood_mac_surface_view(uint64_t host, uint64_t slot, uint64_t view);
int32_t web_attach(uint64_t host, uint32_t slot, uint64_t view) {
    @autoreleasepool {
        uint64_t attached = blood_mac_surface_view(host, slot, view);
        if (!view) {
            [containers removeObjectForKey:@(slot)];
            return holdWindow(slot, 0);
        }
        if (!attached) return holdWindow(slot, view);
        if (!containers) containers = [NSMutableDictionary new];
        containers[@(slot)] = (__bridge NSView *)(void *)(uintptr_t)view;
        return 1;
    }
}
int32_t web_transfer(uint32_t slot, uint64_t from, uint64_t to) {
    @autoreleasepool {
        NSView *view = containers[@(slot)];
        if (!view) return 0;
        if (!blood_mac_surface_view(to, slot, (uintptr_t)(__bridge void *)view)) return 0;
        blood_mac_surface_view(from, slot, 0);
        return 1;
    }
}
static void *entry(const char *name) { return adapter ? dlsym(adapter, name) : NULL; }
// The app says it before its first page brings the adapter.
static int32_t isDark;
void web_dark(int32_t is) {
    isDark = is;
    typeof(web_dark) *dress = entry("web_dark");
    @autoreleasepool { if (dress) dress(is); }
}
void web_prepare(void) {
    NSString *path = [NSBundle.mainBundle.privateFrameworksPath stringByAppendingPathComponent:@"WebPage.dylib"];
    if (!path) return;
    adapter = dlopen(path.fileSystemRepresentation, RTLD_LOCAL | RTLD_NOW);
    void (*prepare)(void) = entry("web_prepare");
    if (prepare) prepare();
    web_dark(isDark);
}
// usesSwiftProfiles() decides it.
void web_keep(const uint8_t *profile, size_t length, const uint8_t *cache, size_t size) {
    (void)profile; (void)length; (void)cache; (void)size;
}
int32_t web_start(void) {
    int32_t (*start)(void) = entry("web_start");
    @autoreleasepool { return start ? start() : 0; }
}
uint64_t web_open(uint32_t slot, const uint8_t *url, size_t length, const uint8_t *proxy, size_t size) {
    typeof(web_open) *openPage = entry("web_open");
    @autoreleasepool { return openPage(slot, url, length, proxy, size); }
}
void web_release(uint64_t view) {
    typeof(web_release) *release = entry("web_release");
    @autoreleasepool { release(view); }
}
void web_action(uint32_t slot, int32_t action, const uint8_t *url, size_t length) {
    typeof(web_action) *send = entry("web_action");
    @autoreleasepool { send(slot, action, url, length); }
}
uint64_t web_take(uint32_t slot, uint8_t *out, size_t capacity) {
    typeof(web_take) *take = entry("web_take");
    @autoreleasepool { return take(slot, out, capacity); }
}
uint64_t web_heard(uint32_t slot, uint8_t *out, size_t capacity) {
    typeof(web_heard) *hear = entry("web_heard");
    @autoreleasepool { return hear ? hear(slot, out, capacity) : 0; }
}
uint64_t web_pixels(uint32_t slot, uint8_t *out, size_t capacity, uint32_t *width, uint32_t *height, double *scale) {
    typeof(web_pixels) *pixels = entry("web_pixels");
    @autoreleasepool { return pixels(slot, out, capacity, width, height, scale); }
}
// The page is a view of its own, which the client can't draw.
uint32_t web_live(uint32_t slot, uint32_t *width, uint32_t *height, double *scale, uint32_t *background) {
    (void)slot; (void)width; (void)height; (void)scale; (void)background;
    return 0;
}
void web_stop(void) {
    void (*stop)(void) = entry("web_stop");
    @autoreleasepool { stop(); }
}
#else
#import <ImageIO/ImageIO.h>
#ifdef WEB_RELEASE_REQUIREMENT
#import <Security/Security.h>
#endif
#include <stdatomic.h>
#include "../heard.h"
#import <CommonCrypto/CommonDigest.h>
#include "include/capi/cef_devtools_message_observer_capi.h"
#include "include/capi/cef_app_capi.h"
#include "include/capi/cef_client_capi.h"
#include "include/capi/cef_parser_capi.h"
#include "include/capi/cef_permission_handler_capi.h"
#include "include/capi/cef_urlrequest_capi.h"
#include "include/capi/cef_request_context_handler_capi.h"
#include "include/cef_application_mac.h"
#include "include/cef_api_hash.h"

@interface WebContainer : NSView
@property(nonatomic) uint32_t slot;
@property(nonatomic) NSNumber *opener;
@property(nonatomic) int openerId;
@property(nonatomic) int popupId;
@property(nonatomic, copy) NSDictionary *link;
@property(nonatomic, copy) NSString *initial;
// What runs in the page and in its frames before anything of their own. Chromium only has it in time for the second page
// that it shows, so such a page begins empty, and `goesTo` is its own address until it gets there.
@property(nonatomic, copy) NSString *script;
@property(nonatomic, copy) NSString *goesTo;
@property(nonatomic) int install;
// Of an app: what is under the pointer can scroll up with 1, and down with 2.
@property(nonatomic) int scrolls;
@property(nonatomic, copy) NSDictionary *device;
// The client has a picture of this page with this device in a pane of this size.
@property(nonatomic) BOOL isPhotographed;
@property(nonatomic) NSTimeInterval nextRefresh;
@property(nonatomic) int reveal;
- (void)changed;
@end

@interface WebApplication : NSApplication <CefAppProtocol>
@property(nonatomic, getter=isHandlingSendEvent) BOOL handlingSendEvent;
@end
@implementation WebApplication
- (void)sendEvent:(NSEvent *)event {
    BOOL previous = self.handlingSendEvent;
    self.handlingSendEvent = YES;
    @try { [super sendEvent:event]; }
    @finally { self.handlingSendEvent = previous; }
    if (event.type == NSEventTypeScrollWheel || event.type == NSEventTypeLeftMouseUp
        || event.type == NSEventTypeKeyUp || event.type == NSEventTypeMagnify) {
        NSView *view = event.window.contentView;
        NSResponder *target = event.type == NSEventTypeKeyUp ? event.window.firstResponder :
            [view hitTest:[view.superview convertPoint:event.locationInWindow fromView:nil]];
        while ([target isKindOfClass:NSView.class] && ![target isKindOfClass:WebContainer.class])
            target = [(NSView *)target superview];
        if ([target isKindOfClass:WebContainer.class]) [(WebContainer *)target changed];
    }
}
@end

void web_prepare(void) { [WebApplication sharedApplication]; }

static typeof(cef_string_list_size) *listSize;
static typeof(cef_string_list_value) *listValue;
static typeof(cef_do_message_loop_work) *pump;
static typeof(cef_shutdown) *shutdownCEF;
static typeof(cef_browser_host_create_browser_sync) *create;
static NSTimer *nextPump;
static NSMutableDictionary<NSNumber *, NSValue *> *browsers;
// CEF may still be closing a page after AppKit drops its window. Keep its parent alive through on_before_close.
static NSMutableDictionary<NSNumber *, WebContainer *> *parents;
static NSMutableSet<NSNumber *> *discarding;
static NSMutableDictionary<NSNumber *, NSNumber *> *offers;
static NSString *temporaryRoot;
static NSString *profileRoot;

// Matches ChromiumBrowserConnection.makeView. A machine name never becomes a path component.
static NSString *profilePath(NSString *machine) {
    NSData *utf8 = [machine dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(utf8.bytes, (CC_LONG)utf8.length, digest);
    NSMutableString *profile = [NSMutableString stringWithCapacity:2 * sizeof digest];
    for (size_t i = 0; i < sizeof digest; ++i) [profile appendFormat:@"%02x", digest[i]];
    return [profileRoot stringByAppendingPathComponent:profile];
}
static BOOL needsPump(void);
static void schedule(cef_browser_process_handler_t *self, int64_t delay) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!pump) return;
        if (nextPump && nextPump.fireDate.timeIntervalSinceNow <= MAX(0, delay) / 1000.0) return;
        [nextPump invalidate];
        nextPump = [NSTimer timerWithTimeInterval:MAX(0, delay) / 1000.0 repeats:NO block:^(NSTimer *timer) {
            nextPump = nil;
            if (pump) { pump(); if (needsPump() && !nextPump) schedule(NULL, 33); }
        }];
        [NSRunLoop.mainRunLoop addTimer:nextPump forMode:NSRunLoopCommonModes];
    });
}

// All handlers are shared for the process lifetime. Browser callbacks identify their page by browser id.
static void add(cef_base_ref_counted_t *self) {}
static int drop(cef_base_ref_counted_t *self) { return 0; }
static int alive(cef_base_ref_counted_t *self) { return 1; }
#define BASE(T) {sizeof(T), add, drop, drop, alive}
#define RELEASE(x) ((x)->base.release(&(x)->base))
static cef_browser_process_handler_t process = {
    .base = BASE(cef_browser_process_handler_t), .on_schedule_message_pump_work = schedule
};
static cef_browser_process_handler_t *handler(cef_app_t *self) { return &process; }
static cef_app_t app = {.base = BASE(cef_app_t), .get_browser_process_handler = handler};

// The caller frees the UTF-16 buffer after the synchronous call.
static cef_string_t string(NSString *value) {
    char16_t *chars = calloc(value.length + 1, sizeof(char16_t));
    [value getCharacters:(unichar *)chars range:NSMakeRange(0, value.length)];
    return (cef_string_t){chars, value.length, NULL};
}
static NSString *text(const cef_string_t *s) {
    return s && s->length ? [NSString stringWithCharacters:(unichar *)s->str length:s->length] : @"";
}

static NSMutableDictionary<NSNumber *, NSNumber *> *slots;
static NSMutableDictionary<NSNumber *, NSMutableDictionary *> *updates;

// One request context per machine. Never navigate until both preferences succeed.
// The one for documents has no server, and remembers nothing.
@interface WebContext : NSObject
@property(nonatomic) cef_request_context_t *context;
@property(nonatomic, copy) NSString *server;
@property(nonatomic) NSMutableDictionary<NSNumber *, WebContainer *> *pending;
@end
@implementation WebContext
- (void)dealloc {
    if (_context) _context->base.base.release(&_context->base.base);
}
@end
static NSMutableDictionary<NSString *, WebContext *> *contexts;
static NSMutableDictionary<NSNumber *, NSDictionary *> *sessions;
// Profile startup can need more than one turn before CEF creates the first browser.
static BOOL needsPump(void) {
    if (browsers.count) return YES;
    for (WebContext *route in contexts.allValues) if (route.pending.count) return YES;
    return NO;
}
static typeof(cef_request_context_create_context) *makeContext;
static typeof(cef_request_create) *newRequest;
static typeof(cef_urlrequest_create) *sendRequest;
static typeof(cef_parse_json) *parseJSON;
static typeof(cef_string_userfree_utf16_free) *freeString;

static int authenticate(cef_request_handler_t *self, cef_browser_t *b, const cef_string_t *origin,
                        int proxy, const cef_string_t *host, int port, const cef_string_t *realm,
                        const cef_string_t *scheme, cef_auth_callback_t *callback) {
    // This callback runs on the IO thread. Read the session only on the UI thread.
    NSNumber *key = @(b->get_identifier(b));
    RELEASE(b);
    if (!proxy) { RELEASE(callback); return 0; }
    NSString *name = text(host);
    dispatch_async(dispatch_get_main_queue(), ^{
        NSNumber *slot = slots[key];
        NSDictionary *session = slot ? sessions[slot] : nil;
        NSURL *url = session ? [NSURL URLWithString:session[@"endpoint"]] : nil;
        NSInteger expected = url.port ? url.port.integerValue : ([url.scheme isEqual:@"https"] ? 443 : 80);
        if (url.host && [url.host caseInsensitiveCompare:name] == NSOrderedSame && port == expected) {
            // Each browser session gets one answer. Do not loop on rejected credentials.
            [sessions removeObjectForKey:slot];
            cef_string_t user = string(session[@"username"]), password = string(session[@"password"]);
            callback->cont(callback, &user, &password);
            free(user.str);
            free(password.str);
        } else callback->cancel(callback);
        RELEASE(callback);
    });
    return 1;
}
static NSMutableDictionary *update(cef_browser_t *browser);
static void openLink(cef_browser_t *b, const cef_string_t *url, cef_window_open_disposition_t disposition) {
    NSMutableDictionary *change = update(b);
    if (!change[@"links"]) change[@"links"] = [NSMutableArray new];
    [change[@"links"] addObject:@{@"url":text(url), @"background":(disposition == CEF_WOD_NEW_BACKGROUND_TAB ? @YES : @NO)}];
}
static int openTab(cef_request_handler_t *self, cef_browser_t *b, cef_frame_t *frame, const cef_string_t *url,
                   cef_window_open_disposition_t disposition, int gesture) {
    int opens = disposition == CEF_WOD_NEW_FOREGROUND_TAB || disposition == CEF_WOD_NEW_BACKGROUND_TAB;
    if (opens && gesture) openLink(b, url, disposition);
    RELEASE(frame);
    RELEASE(b);
    return opens;
}
// Pages without an address bar. Nobody sees where they are, so they stay where they began, and the client opens what
// somebody clicks: a document stays at its address, apart from the places within it, and the page of a plugin at its
// origin. That one is as little trusted as any other on the web. Beside that it downloads nothing and asks the person
// nothing, because it looks like a part of the app. browser/homes.c has the same rules for Linux and Windows.
static NSMutableDictionary<NSNumber *, NSString *> *documents, *guests;
static NSString *documentOf(cef_browser_t *b) { return documents[slots[@(b->get_identifier(b))]]; }
static NSString *guestOrigin(cef_browser_t *b) { return guests[slots[@(b->get_identifier(b))]]; }
static NSString *originOf(NSString *address) {
    NSURL *url = [NSURL URLWithString:address];
    if (!url.host.length) return nil;
    NSNumber *port = url.port ?: ([url.scheme.lowercaseString isEqual:@"https"] ? @443 : @80);
    return [NSString stringWithFormat:@"%@://%@:%@", url.scheme.lowercaseString, url.host.lowercaseString, port];
}
static NSString *withoutPlace(NSString *address) { return [address componentsSeparatedByString:@"#"].firstObject; }
// A frame in the page of a plugin can show whatever the web has, and nothing of this computer.
static BOOL mayVisit(NSString *address, NSString *document, NSString *origin, BOOL whole) {
    if (document) return !whole || [withoutPlace(address) isEqual:withoutPlace(document)];
    NSString *scheme = [address componentsSeparatedByString:@":"].firstObject.lowercaseString;
    if (!whole) return [@[@"about", @"data", @"blob", @"http", @"https"] containsObject:scheme];
    return [scheme isEqual:@"about"] || [originOf(address) isEqual:origin];
}
static int beforeVisit(cef_request_handler_t *self, cef_browser_t *b, cef_frame_t *frame, cef_request_t *request,
                       int gesture, int redirect) {
    NSString *document = documentOf(b), *origin = guestOrigin(b);
    BOOL stops = NO;
    if (document || origin) {
        cef_string_userfree_t given = request->get_url(request);
        BOOL whole = frame->is_main(frame);
        stops = !mayVisit(text(given), document, origin, whole);
        if (stops && whole && gesture) openLink(b, given, CEF_WOD_CURRENT_TAB);
        if (given) freeString(given);
    }
    RELEASE(request);
    RELEASE(frame);
    RELEASE(b);
    return stops;
}
// The page is gone, but not its tab. Loading it again starts a new process for it.
static void renderEnded(cef_request_handler_t *self, cef_browser_t *b, cef_termination_status_t status, int code,
                        const cef_string_t *reason) {
    update(b)[@"error"] = @(-1000);
    RELEASE(b);
}
static cef_request_handler_t auth = {.base = BASE(cef_request_handler_t), .get_auth_credentials = authenticate,
    .on_open_urlfrom_tab = openTab, .on_before_browse = beforeVisit,
    .on_render_process_terminated = renderEnded};
static cef_request_handler_t *get_request(cef_client_t *self) { return &auth; }

static BOOL preference(cef_request_context_t *context, NSString *key, NSString *json) {
    cef_string_t name = string(key), data = string(json), error = {};
    cef_value_t *value = parseJSON(&data, JSON_PARSER_RFC);
    BOOL ok = value && context->base.set_preference(&context->base, &name, value, &error);
    if (error.dtor) error.dtor(error.str);
    free(data.str);
    free(name.str);
    return ok;
}
// Only the signed release shares Swift's browser data. The staging bundle has
// the same identifier before signing, and the development adapter has no requirement.
static BOOL usesSwiftProfiles(void) {
#ifdef WEB_RELEASE_REQUIREMENT
    NSArray *arguments = NSProcessInfo.processInfo.arguments;
    for (NSString *flag in @[@"--samples", @"--headless", @"--script", @"--shot", @"--pictures", @"--bench",
                              @"--use-mock-keychain"]) {
        if ([arguments containsObject:flag]) return NO;
    }
    SecRequirementRef requirement = NULL;
    if (SecRequirementCreateWithString(CFSTR(WEB_RELEASE_REQUIREMENT), kSecCSDefaultFlags, &requirement)) return NO;
    SecCodeRef code = NULL;
    BOOL matches = SecCodeCopySelf(kSecCSDefaultFlags, &code) == errSecSuccess &&
        SecCodeCheckValidity(code, kSecCSDefaultFlags, requirement) == errSecSuccess;
    if (code) CFRelease(code);
    CFRelease(requirement);
    return matches;
#else
    return NO;
#endif
}

int32_t web_start(void) {
    NSBundle *bundle = NSBundle.mainBundle;
    NSString *name = bundle.executablePath.lastPathComponent;
    if (![name hasPrefix:@"Codevisor"] || ![NSApp isKindOfClass:WebApplication.class]) return 0;
    NSString *helper = [name stringByReplacingCharactersInRange:NSMakeRange(0, 9) withString:@"Codevisor Browser Helper"];
    NSString *dir = bundle.privateFrameworksPath;
    NSString *path = [dir stringByAppendingPathComponent:[helper stringByAppendingString:@".app"]];
    NSString *exe = [NSBundle bundleWithPath:path].executablePath;
    if (!exe) return 0;
    BOOL keep = usesSwiftProfiles();
    if (keep) {
        // The release links this at launch. Loading it here would be too late to scope Keychain calls.
        NSString *storage = [dir stringByAppendingPathComponent:@"CodevisorBrowserStorage.dylib"];
        void *loaded = dlopen(storage.fileSystemRepresentation, RTLD_NOLOAD | RTLD_LAZY);
        if (!loaded) return 0;
        dlclose(loaded);
    }
    NSString *framework = @"Chromium Embedded Framework.framework/Chromium Embedded Framework";
    void *lib = dlopen([dir stringByAppendingPathComponent:framework].fileSystemRepresentation, RTLD_NOW | RTLD_LOCAL);
    if (!lib) return 0;
    typeof(cef_api_hash) *hash = dlsym(lib, "cef_api_hash");
    typeof(cef_initialize) *initialize = dlsym(lib, "cef_initialize");
    create = dlsym(lib, "cef_browser_host_create_browser_sync");
        shutdownCEF = dlsym(lib, "cef_shutdown");
    listSize = dlsym(lib, "cef_string_list_size");
    listValue = dlsym(lib, "cef_string_list_value");
    makeContext = dlsym(lib, "cef_request_context_create_context");
    newRequest = dlsym(lib, "cef_request_create");
    sendRequest = dlsym(lib, "cef_urlrequest_create");
    parseJSON = dlsym(lib, "cef_parse_json");
    freeString = dlsym(lib, "cef_string_userfree_utf16_free");
    if (!makeContext || !parseJSON || !freeString) return 0;
    if (!hash || !initialize || !create || !shutdownCEF || !listSize || !listValue) return 0;
    const char *version = hash(CEF_API_VERSION, 0);
    if (!version || strcmp(version, CEF_API_HASH_PLATFORM)) return 0;
    char *argv[] = {(char *)bundle.executablePath.fileSystemRepresentation, "--disable-background-networking",
                    "--disable-component-update", "--no-first-run", "--disable-auto-reload",
                    "--disable-chrome-login-prompt", "--disable-quic",
                    // At its start Chromium asks which notifications still show, and launches a helper for that. macOS
                    // then asks the person whether that helper may notify them. Pages can't send any here.
                    "--disable-features=NativeNotifications", NULL, NULL};
    int argc = sizeof(argv) / sizeof(*argv) - 2;
    if (keep) {
        NSString *support = NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject;
        if (!support.length || !bundle.bundleIdentifier.length) return 0;
        profileRoot = [[support stringByAppendingPathComponent:bundle.bundleIdentifier] stringByAppendingPathComponent:@"Chromium-v2"];
    } else {
        argv[argc++] = "--use-mock-keychain";
        temporaryRoot = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
        profileRoot = [temporaryRoot stringByAppendingPathComponent:@"Chromium-v2"];
    }
    cef_main_args_t args = {argc, argv};
#ifdef WEB_PROFILE_PROBE
    NSString *home = NSHomeDirectory();
    if (![home.stringByDeletingLastPathComponent.lastPathComponent hasPrefix:@"browser-fixture-"] ||
        ![home.lastPathComponent isEqual:@"client"] ||
        ![bundle.bundleIdentifier isEqual:@"org.codevisor.disposable.CEFProbe"]) return 0;
    profileRoot = [home stringByAppendingPathComponent:@"Client/Chromium-v2"];
#endif
    if (![NSFileManager.defaultManager createDirectoryAtPath:profileRoot withIntermediateDirectories:YES
                                                attributes:nil error:NULL]) return 0;
    profileRoot = profileRoot.stringByResolvingSymlinksInPath;
    cef_settings_t settings = {.size = sizeof(settings), .external_message_pump = 1,
        .root_cache_path = string(profileRoot), .browser_subprocess_path = string(exe), .log_severity = LOGSEVERITY_WARNING};
    int started = initialize(&args, &settings, &app, NULL);
    free(settings.browser_subprocess_path.str);
    free(settings.root_cache_path.str);
    if (!started) return 0;
    pump = dlsym(lib, "cef_do_message_loop_work");
    contexts = [NSMutableDictionary new];
    sessions = [NSMutableDictionary new];
    guests = [NSMutableDictionary new];
    documents = [NSMutableDictionary new];
    browsers = [NSMutableDictionary new];
    parents = [NSMutableDictionary new];
    discarding = [NSMutableSet new];
    offers = [NSMutableDictionary new];
    slots = [NSMutableDictionary new];
    updates = [NSMutableDictionary new];
    schedule(&process, 0);
    return 1;
}

// Coalesce to the latest fields per page between turns of the window.
static NSMutableDictionary *updateSlot(NSNumber *slot) {
    if (!slot) return nil;
    if (!updates[slot]) {
        updates[slot] = [NSMutableDictionary new];
        [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint
             modifierFlags:0 timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:NO];
    }
    return updates[slot];
}
// Coalesce a burst of input into one notification after the compositor has settled.
static NSMutableDictionary *update(cef_browser_t *browser) {
    NSNumber *slot = slots[@(browser->get_identifier(browser))];
    // The client hears nothing of the empty page.
    return parents[slot].goesTo ? [NSMutableDictionary new] : updateSlot(slot);
}
static void leaveEmpty(cef_browser_t *b, NSString *now) {
    WebContainer *view = parents[slots[@(b->get_identifier(b))]];
    if (view.goesTo && now.length && ![now isEqual:@"about:blank"]) view.goesTo = nil;
}
static void resizePage(cef_browser_t *, NSNumber *, const uint8_t *, size_t);
static NSMutableDictionary<NSNumber *, NSNumber *> *requests;
static int sequence;
static BOOL sendMethod(cef_browser_host_t *, int, NSString *, NSDictionary *);
@implementation WebContainer
// An app in a chat is as tall as it needs, so up and down scrolls the chat around it. The window asks for this.
- (BOOL)leavesScrollingToWindow { return self.script != nil; }
- (BOOL)scrollsItselfDown:(BOOL)down { return (self.scrolls & (down ? 2 : 1)) != 0; }
- (void)revealFrame:(NSNumber *)ticket {
    if (self.reveal != ticket.intValue) return;
    self.reveal = 0;
    self.alphaValue = 1;
}
- (void)viewDidUnhide {
    [super viewDidUnhide];
    // Chromium drops its compositor surface while hidden. Keep the snapshot visible through presentation.
    cef_browser_t *b = browsers[@(self.slot)].pointerValue;
    if (!b || (!self.reveal && self.alphaValue == 0)) return;
    self.alphaValue = 0;
    self.reveal = ++sequence;
    cef_browser_host_t *host = b->get_host(b);
    NSString *frames = @"new Promise(done => requestAnimationFrame(() => requestAnimationFrame("
                        "() => requestAnimationFrame(() => done(true)))))";
    sendMethod(host, self.reveal, @"Runtime.evaluate", @{@"expression":frames, @"awaitPromise":@YES});
    RELEASE(host);
    // Frozen pages and paused debuggers may not produce animation frames.
    [self performSelector:@selector(revealFrame:) withObject:@(self.reveal) afterDelay:0.30];
}
- (NSView *)hitTest:(NSPoint)point {
    return self.alphaValue == 0 ? nil : [super hitTest:point];
}
- (void)setFrameSize:(NSSize)size {
    [super setFrameSize:size];
    if (!self.slot) return;
    self.isPhotographed = NO;
    // Let Chromium lay out the new viewport before asking it for a PNG. A capture on
    // the first tick of a split can leave the old full-width picture under the pane.
    schedule(NULL, 0);
    [self captureWhenSettled];
}
- (void)viewDidHide {
    [super viewDidHide];
    // Covering a view need not end a scroll or cause any further input.
    cef_browser_t *b = browsers[@(self.slot)].pointerValue;
    if (b) update(b)[@"changed"] = @YES;
}
- (void)changed {
    if (!self.slot) return;
    // Keep a recent frame under a moving page without queuing captures behind a slow one.
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    if (now >= self.nextRefresh && !requests[@(self.slot)]) {
        self.nextRefresh = now + 0.25;
        cef_browser_t *b = browsers[@(self.slot)].pointerValue;
        if (b) update(b)[@"changed"] = @YES;
    }
    [self captureWhenSettled];
}
- (void)captureWhenSettled {
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(settled) object:nil];
    [self performSelector:@selector(settled) withObject:nil afterDelay:0.09];
}
- (void)settled {
    cef_browser_t *b = browsers[@(self.slot)].pointerValue;
    if (b && self.device) {
        NSData *data = [NSJSONSerialization dataWithJSONObject:self.device options:0 error:NULL];
        resizePage(b, @(self.slot), data.bytes, data.length);
    }
    if (b) update(b)[@"changed"] = @YES;
}
@end
static NSMutableDictionary<NSNumber *, NSValue *> *registrations;
static NSMutableDictionary<NSNumber *, NSData *> *pictures;
static NSMutableDictionary<NSNumber *, NSArray *> *sizes;

// The observer also receives unrelated DevTools messages. Identify our own calls by id.
static NSMutableDictionary<NSNumber *, NSDictionary *> *activity;
static dispatch_source_t pressure;

static void watchPressure(void) {
    pressure = dispatch_source_create(DISPATCH_SOURCE_TYPE_MEMORYPRESSURE, 0,
        DISPATCH_MEMORYPRESSURE_WARN | DISPATCH_MEMORYPRESSURE_CRITICAL, dispatch_get_main_queue());
    if (!pressure) return;
    dispatch_source_set_event_handler(pressure, ^{
        for (NSNumber *key in browsers.allKeys) updateSlot(key)[@"pressure"] = @YES;
    });
    dispatch_resume(pressure);
}

// Without a value the page could not be asked.
static void activityResult(NSNumber *slot, id value) {
    NSDictionary *request = activity[slot];
    if (!request) return;
    updateSlot(slot)[@"activity"] = @{
        @"id":request[@"id"], @"safe":@([value isEqual:@YES]), @"known":@([value isKindOfClass:NSNumber.class])
    };
    [activity removeObjectForKey:slot];
}
// To a frame that runs in a program of its own, or to the page without one.
static BOOL sendTo(NSString *frame, cef_browser_host_t *host, int identifier, NSString *method, NSDictionary *params) {
    NSMutableDictionary *request = [@{@"id":@(identifier), @"method":method, @"params":params} mutableCopy];
    request[@"sessionId"] = frame;
    NSData *data = [NSJSONSerialization dataWithJSONObject:request options:0 error:NULL];
    return data && host->send_dev_tools_message(host, data.bytes, data.length);
}
static BOOL sendMethod(cef_browser_host_t *host, int identifier, NSString *method, NSDictionary *params) {
    return sendTo(nil, host, identifier, method, params);
}

static BOOL isDark;
static void dress(cef_browser_t *b) {
    cef_browser_host_t *host = b->get_host(b);
    NSDictionary *look = @{@"name":@"prefers-color-scheme", @"value":isDark ? @"dark" : @"light"};
    sendMethod(host, ++sequence, @"Emulation.setEmulatedMedia", @{@"features":@[look]});
    RELEASE(host);
}
static void observe(cef_browser_host_t *, NSNumber *);
// Chromium keeps both for every page that comes, and says so when `number` comes back. A frame is there already when we hear
// of it.
static void giveScript(NSString *frame, cef_browser_host_t *host, WebContainer *view, int number) {
    sendTo(frame, host, ++sequence, @"Page.enable", @{});
    sendTo(frame, host, number, @"Page.addScriptToEvaluateOnNewDocument", @{@"source":view.script, @"runImmediately":@(frame != nil)});
}
static void beginWithScript(cef_browser_t *b, WebContainer *view) {
    cef_browser_host_t *host = b->get_host(b);
    observe(host, @(view.slot));
    view.install = ++sequence;
    // A frame from elsewhere is a program of its own, and gets nothing that the page has.
    sendMethod(host, ++sequence, @"Target.setAutoAttach", @{@"autoAttach":@YES, @"waitForDebuggerOnStart":@NO, @"flatten":@YES});
    giveScript(nil, host, view, view.install);
    RELEASE(host);
}
static void happened(cef_dev_tools_message_observer_t *self, cef_browser_t *b, const cef_string_t *method, const void *params, size_t size) {
    NSNumber *slot = slots[@(b->get_identifier(b))];
    RELEASE(b);
    if (!parents[slot].script || ![text(method) isEqual:@"Target.attachedToTarget"]) return;
    NSDictionary *about = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:params length:size] options:0 error:NULL];
    NSString *frame = about[@"sessionId"];
    // Chromium takes no message while it tells of this one.
    dispatch_async(dispatch_get_main_queue(), ^{
        cef_browser_t *page = browsers[slot].pointerValue;
        if (!page || !frame.length) return;
        cef_browser_host_t *host = page->get_host(page);
        giveScript(frame, host, parents[slot], ++sequence);
        RELEASE(host);
    });
}
// One that can be light or dark is what the app is, also where the person chose something else than the Mac has.
void web_dark(int32_t is) {
    isDark = is != 0;
    for (NSNumber *slot in browsers) {
        dress(browsers[slot].pointerValue);
        updateSlot(slot)[@"changed"] = @YES;
    }
}

static void inspect(cef_browser_t *b, NSNumber *slot, int action, const uint8_t *bytes, size_t length) {
    cef_browser_host_t *host = b->get_host(b);
    if (action == 22) {
        cef_window_info_t info = {.size = sizeof(info), .runtime_style = CEF_RUNTIME_STYLE_ALLOY};
        cef_browser_settings_t settings = {.size = sizeof(settings)};
        static cef_client_t tools = {.base = BASE(cef_client_t)};
        host->show_dev_tools(host, &info, &tools, &settings, NULL);
    } else if (action == 23) {
        NSData *data = [NSData dataWithBytes:bytes length:length];
        NSDictionary *check = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
        int identifier = ++sequence;
        activity[slot] = @{@"id":check[@"id"], @"call":@(identifier)};
        NSDictionary *params = @{@"expression":check[@"expression"], @"returnByValue":@YES};
        BOOL inspected = host->has_dev_tools(host) && ![check[@"inspected"] boolValue];
        if (inspected || !registrations[slot] ||
            !sendMethod(host, identifier, @"Runtime.evaluate", params)) activityResult(slot, nil);
    } else {
        sendMethod(host, ++sequence, @"Page.setWebLifecycleState", @{@"state":action == 24 ? @"frozen" : @"active"});
    }
    RELEASE(host);
}

static NSMutableDictionary<NSNumber *, NSNumber *> *evaluations;
// Without a text there is none.
static void evaluated(NSNumber *slot, id value) {
    [evaluations removeObjectForKey:slot];
    updateSlot(slot)[@"evaluated"] = [value isKindOfClass:NSString.class] ? @{@"text":value} : @{};
}
static void evaluate(cef_browser_t *b, NSNumber *slot, NSString *script) {
    cef_browser_host_t *host = b->get_host(b);
    observe(host, slot);
    evaluations[slot] = @(++sequence);
    NSDictionary *params = @{@"expression":script, @"awaitPromise":@YES, @"returnByValue":@YES};
    if (!registrations[slot] || !sendMethod(host, sequence, @"Runtime.evaluate", params)) evaluated(slot, nil);
    RELEASE(host);
}

static NSMutableDictionary<NSNumber *, NSDictionary *> *resizes;
static void resizeResult(NSNumber *slot, BOOL ok) {
    updateSlot(slot)[@"resize"] = @{@"id":resizes[slot][@"id"], @"ok":@(ok)};
    [resizes removeObjectForKey:slot];
}

// How much smaller a made-up device shows, so that all of it has room.
static CGFloat shownScale(WebContainer *container, NSDictionary *device) {
    CGFloat w = [device[@"width"] doubleValue], h = [device[@"height"] doubleValue];
    return w > 0 && h > 0 ? MIN(1, MIN(NSWidth(container.bounds) / w, NSHeight(container.bounds) / h)) : 1;
}
static BOOL sendDevice(cef_browser_host_t *host, int number, WebContainer *container, NSDictionary *device) {
    return sendMethod(host, number, @"Emulation.setDeviceMetricsOverride", @{
        @"width":device[@"width"], @"height":device[@"height"], @"scale":@(shownScale(container, device)),
        @"dontSetVisibleSize":@YES, @"deviceScaleFactor":device[@"ratio"], @"mobile":device[@"mobile"]});
}
static void resizePage(cef_browser_t *browser, NSNumber *slot, const uint8_t *bytes, size_t length) {
    NSData *data = [NSData dataWithBytes:bytes length:length];
    NSDictionary *size = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if (!size) return;
    cef_browser_host_t *host = browser->get_host(browser);
    NSView *child = (__bridge NSView *)host->get_window_handle(host);
    WebContainer *container = (WebContainer *)child.superview;
    CGFloat w = [size[@"width"] doubleValue], h = [size[@"height"] doubleValue];
    NSRect bounds = container.bounds;
    BOOL reset = w == 0 && h == 0;
    CGFloat scale = shownScale(container, size);
    int first = ++sequence, second = ++sequence;
    resizes[slot] = @{@"id":size[@"id"], @"first":@(first), @"second":@(second)};
    if (!registrations[slot] || !(scale > 0) ||
        !(reset ? sendMethod(host, first, @"Emulation.clearDeviceMetricsOverride", @{})
                : sendDevice(host, first, container, size)) ||
        !sendMethod(host, second, @"Emulation.setTouchEmulationEnabled", @{@"enabled":size[@"touch"]})) {
        resizeResult(slot, NO);
    } else {
        container.device = reset ? nil : size;
        child.autoresizingMask = reset ? NSViewWidthSizable | NSViewHeightSizable : NSViewNotSizable;
        child.frame = reset ? bounds : NSMakeRect((NSWidth(bounds) - w*scale)/2, (NSHeight(bounds) - h*scale)/2,
                                                   w*scale, h*scale);
    }
    RELEASE(host);
}

// The picture of a made-up device as its pane shows it: smaller, in the middle, and the color of its corner around it.
static NSMutableData *inPane(NSData *rgba, size_t w, size_t h, CGSize pane, CGRect place) {
    size_t wide = (size_t)pane.width, high = (size_t)pane.height;
    NSMutableData *out = [NSMutableData dataWithLength:wide * high * 4];
    CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
    CGBitmapInfo info = (CGBitmapInfo)kCGImageAlphaPremultipliedLast;
    CGDataProviderRef bytes = CGDataProviderCreateWithCFData((__bridge CFDataRef)rgba);
    CGImageRef image = CGImageCreate(w, h, 8, 32, w * 4, rgb, info, bytes, NULL, true, kCGRenderingIntentDefault);
    CGContextRef ctx = CGBitmapContextCreate(out.mutableBytes, wide, high, 8, wide * 4, rgb, info);
    if (image && ctx) {
        const uint8_t *corner = rgba.bytes;
        CGContextSetRGBFillColor(ctx, corner[0] / 255.0, corner[1] / 255.0, corner[2] / 255.0, 1);
        CGContextFillRect(ctx, CGRectMake(0, 0, wide, high));
        CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
        CGContextDrawImage(ctx, place, image);
    } else out = nil;
    if (ctx) CGContextRelease(ctx);
    if (image) CGImageRelease(image);
    CGDataProviderRelease(bytes);
    CGColorSpaceRelease(rgb);
    return out;
}

static void result(cef_dev_tools_message_observer_t *self, cef_browser_t *b, int identifier, int success,
                   const void *bytes, size_t size) {
    NSNumber *slot = slots[@(b->get_identifier(b))];
    RELEASE(b);
    if (!slot) return;
    WebContainer *view = parents[slot];
    if (identifier && view.reveal == identifier) {
        if (success) [view performSelector:@selector(revealFrame:) withObject:@(identifier) afterDelay:0.017];
        return;
    }
    if (identifier && view.install == identifier) {
        view.install = 0;
        // Chromium allows no other page while it tells of this one.
        dispatch_async(dispatch_get_main_queue(), ^{
            cef_browser_t *page = browsers[slot].pointerValue;
            cef_frame_t *frame = page && parents[slot].goesTo ? page->get_main_frame(page) : NULL;
            if (!frame) return;
            cef_string_t url = string(parents[slot].goesTo);
            frame->load_url(frame, &url);
            free(url.str);
            RELEASE(frame);
        });
        return;
    }
    if ([resizes[slot][@"first"] isEqual:@(identifier)] || [resizes[slot][@"second"] isEqual:@(identifier)]) {
        if (!success || [resizes[slot][@"second"] isEqual:@(identifier)]) resizeResult(slot, success);
        return;
    }
    if ([evaluations[slot] isEqual:@(identifier)]) {
        NSData *data = [NSData dataWithBytes:bytes length:size];
        NSDictionary *json = success ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
        evaluated(slot, json[@"result"][@"value"]);
        return;
    }
    if ([activity[slot][@"call"] isEqual:@(identifier)]) {
        NSData *data = [NSData dataWithBytes:bytes length:size];
        NSDictionary *json = success ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
        activityResult(slot, json[@"result"][@"value"]);
        return;
    }
    if (![requests[slot] isEqual:@(identifier)]) return;
    // Chromium shows a page in full size while it takes a picture of it, and sometimes leaves it so.
    CGSize pane = CGSizeZero;
    CGRect place = CGRectZero;
    cef_browser_t *photographed = view.device ? browsers[slot].pointerValue : NULL;
    if (photographed) {
        cef_browser_host_t *host = photographed->get_host(photographed);
        sendDevice(host, ++sequence, view, view.device);
        NSView *child = (__bridge NSView *)host->get_window_handle(host);
        CGFloat dots = view.window.backingScaleFactor ?: 1;
        pane = CGSizeMake(NSWidth(view.bounds) * dots, NSHeight(view.bounds) * dots);
        place = CGRectMake(NSMinX(child.frame) * dots, NSMinY(child.frame) * dots,
                           NSWidth(child.frame) * dots, NSHeight(child.frame) * dots);
        RELEASE(host);
        view.isPhotographed = success;
    }
    NSData *reply = [NSData dataWithBytes:bytes length:size];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        NSDictionary *json = success ? [NSJSONSerialization JSONObjectWithData:reply options:0 error:NULL] : nil;
        NSString *data = json[@"data"];
        NSData *png = data.length ? [[NSData alloc] initWithBase64EncodedString:data options:0] : nil;
        CGImageSourceRef source = png ? CGImageSourceCreateWithData((__bridge CFDataRef)png, NULL) : NULL;
        CGImageRef image = source ? CGImageSourceCreateImageAtIndex(source, 0, NULL) : NULL;
        if (source) CFRelease(source);
        size_t w = image ? CGImageGetWidth(image) : 0, h = image ? CGImageGetHeight(image) : 0;
        NSMutableData *rgba = nil;
        if (w && h && w <= 8192 && h <= 8192 && w * h <= 16777216) {
            rgba = [NSMutableData dataWithLength:w * h * 4];
            CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
            CGContextRef ctx = CGBitmapContextCreate(rgba.mutableBytes, w, h, 8, w * 4, rgb,
                                                      (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
            CGColorSpaceRelease(rgb);
            if (ctx) {
                CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), image);
                CGContextRelease(ctx);
            } else rgba = nil;
        }
        if (image) CGImageRelease(image);
        if (rgba && pane.width >= 1 && pane.height >= 1) {
            rgba = inPane(rgba, w, h, pane, place);
            w = (size_t)pane.width;
            h = (size_t)pane.height;
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            if (![requests[slot] isEqual:@(identifier)]) return;
            [requests removeObjectForKey:slot];
            cef_browser_t *browser = browsers[slot].pointerValue;
            if (!browser) return;
            if (rgba) {
                pictures[slot] = rgba;
                sizes[slot] = @[@(w), @(h)];
            }
            update(browser)[@"picture"] = rgba ? @YES : @NO;
        });
    });
}
// ---- Whoever drives a page over Chromium's protocol for developers, as ../browser/page.c says it

// What those pages said that native.blood hasn't read yet.
static NSMutableDictionary<NSNumber *, NSMutableArray<NSData *> *> *heard;
static void sayToDriver(NSNumber *slot, NSData *message) {
    if (!message || !heard[slot]) return;
    [heard[slot] addObject:message];
    updateSlot(slot);
}
static void sayEvent(NSNumber *slot, NSString *method, NSDictionary *params) {
    sayToDriver(slot, [NSJSONSerialization dataWithJSONObject:@{@"method":method, @"params":params} options:0 error:NULL]);
}
// It comes before the one above, which hears only what nobody takes here.
static int spoke(cef_dev_tools_message_observer_t *self, cef_browser_t *b, const void *message, size_t size) {
    NSNumber *slot = slots[@(b->get_identifier(b))];
    RELEASE(b);
    if (!slot || !heard[slot] || !is_for_driver(message, size)) return 0;
    sayToDriver(slot, [NSData dataWithBytes:message length:size]);
    return 1;
}
static cef_dev_tools_message_observer_t observer = {
    .base = BASE(cef_dev_tools_message_observer_t), .on_dev_tools_message = spoke, .on_dev_tools_method_result = result,
    .on_dev_tools_event = happened
};
static void observe(cef_browser_host_t *host, NSNumber *slot) {
    if (registrations[slot]) return;
    cef_registration_t *registration = host->add_dev_tools_message_observer(host, &observer);
    if (registration) registrations[slot] = [NSValue valueWithPointer:registration];
}
static NSMutableDictionary *shrunk(NSDictionary *place, CGFloat by) {
    NSMutableDictionary *at = [place mutableCopy];
    for (NSString *name in @[@"x", @"y"]) if (at[name]) at[name] = @([at[name] doubleValue] * by);
    return at;
}
// A made-up device shows smaller, and with `isPoint` the message names a place in it.
static void speak(cef_browser_t *b, NSNumber *slot, const uint8_t *bytes, size_t length, BOOL isPoint) {
    if (!heard) heard = [NSMutableDictionary new];
    if (!heard[slot]) heard[slot] = [NSMutableArray new];
    cef_browser_host_t *host = b->get_host(b);
    observe(host, slot);
    NSData *message = [NSData dataWithBytes:bytes length:length];
    WebContainer *container = (WebContainer *)((__bridge NSView *)host->get_window_handle(host)).superview;
    CGFloat scale = shownScale(container, container.device);
    NSMutableDictionary *json = isPoint && scale > 0 && scale < 0.9999
        ? [NSJSONSerialization JSONObjectWithData:message options:NSJSONReadingMutableContainers error:NULL] : nil;
    if (json[@"params"]) {
        NSMutableDictionary *params = shrunk(json[@"params"], scale);
        NSMutableArray *points = [NSMutableArray new];
        for (NSDictionary *point in params[@"touchPoints"]) [points addObject:shrunk(point, scale)];
        if (params[@"touchPoints"]) params[@"touchPoints"] = points;
        json[@"params"] = params;
        message = [NSJSONSerialization dataWithJSONObject:json options:0 error:NULL];
    }
    host->send_dev_tools_message(host, message.bytes, message.length);
    RELEASE(host);
}
uint64_t web_heard(uint32_t slot, uint8_t *out, size_t capacity) {
    NSMutableArray<NSData *> *all = heard[@(slot)];
    NSData *message = all.firstObject;
    if (!message) return 0;
    if (message.length <= capacity) {
        memcpy(out, message.bytes, message.length);
        [all removeObjectAtIndex:0];
    }
    return message.length;
}
static void capture(cef_browser_t *b, NSNumber *slot) {
    WebContainer *container = parents[slot];
    // Each picture shows a smaller page in full size for a moment. In sight it isn't needed: a new one is taken as soon as
    // something hides the page, and until then the one before stays.
    if (container.isPhotographed && container.device && shownScale(container, container.device) < 0.9999
        && !container.isHiddenOrHasHiddenAncestor) {
        update(b)[@"picture"] = @NO;
        return;
    }
    cef_browser_host_t *host = b->get_host(b);
    observe(host, slot);
    requests[slot] = @(++sequence);
    NSString *message = [NSString stringWithFormat:
        @"{\"id\":%d,\"method\":\"Page.captureScreenshot\",\"params\":{\"format\":\"png\",\"optimizeForSpeed\":true}}", sequence];
    if (!registrations[slot] || !host->send_dev_tools_message(host, message.UTF8String, message.length)) {
        [requests removeObjectForKey:slot];
        update(b)[@"picture"] = @NO;
    }
    RELEASE(host);
}
uint64_t web_pixels(uint32_t slot, uint8_t *out, size_t capacity, uint32_t *width, uint32_t *height, double *scale) {
    NSData *rgba = pictures[@(slot)];
    if (!rgba) return 0;
    if (capacity >= rgba.length) {
        *width = [sizes[@(slot)][0] unsignedIntValue];
        *height = [sizes[@(slot)][1] unsignedIntValue];
        cef_browser_t *b = browsers[@(slot)].pointerValue;
        cef_browser_host_t *host = b->get_host(b);
        NSView *child = (__bridge NSView *)host->get_window_handle(host);
        *scale = child.window.backingScaleFactor ?: 1;
        RELEASE(host);
        memcpy(out, rgba.bytes, rgba.length);
        [pictures removeObjectForKey:@(slot)];
    }
    return rgba.length;
}

// Read a small response through this page's proxy without cookies, cache or redirects.
typedef struct {
    cef_urlrequest_client_t client;
    atomic_int refs;
    uint32_t slot;
    uint64_t id;
    size_t length;
    char data[4096];
} PageFetch;

static void fetchAdd(cef_base_ref_counted_t *p) { atomic_fetch_add(&((PageFetch *)p)->refs, 1); }
static int fetchDrop(cef_base_ref_counted_t *p) {
    if (atomic_fetch_sub(&((PageFetch *)p)->refs, 1) != 1) return 0;
    free(p);
    return 1;
}
static int fetchOne(cef_base_ref_counted_t *p) { return atomic_load(&((PageFetch *)p)->refs) == 1; }
static void chunk(cef_urlrequest_client_t *self, cef_urlrequest_t *request, const void *data, size_t n) {
    PageFetch *f = (PageFetch *)self;
    if (n > sizeof f->data - f->length) {
        request->cancel(request);
    } else {
        memcpy(f->data + f->length, data, n);
        f->length += n;
    }
    RELEASE(request);
}
static void fetched(cef_urlrequest_client_t *self, cef_urlrequest_t *request) {
    PageFetch *f = (PageFetch *)self;
    NSNumber *slot = @(f->slot);
    cef_response_t *response = request->get_response(request);
    if (browsers[slot] && response && request->get_request_status(request) == UR_SUCCESS &&
        response->get_status(response) == 200) {
        NSString *body = [[NSString alloc] initWithBytes:f->data length:f->length encoding:NSUTF8StringEncoding];
        NSMutableDictionary *update = updateSlot(slot);
        if (body && [update[@"response"][@"id"] unsignedLongLongValue] < f->id)
            update[@"response"] = @{@"id":@(f->id), @"body":body};
    }
    if (response) RELEASE(response);
    RELEASE(request);
}
static void fetchPage(cef_browser_t *b, uint32_t slot, const uint8_t *bytes, size_t length) {
    NSData *data = [NSData dataWithBytes:bytes length:length];
    NSDictionary *info = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if (!info || !newRequest || !sendRequest) return;
    cef_browser_host_t *host = b->get_host(b);
    cef_request_context_t *context = host->get_request_context(host);
    RELEASE(host);
    if (!context) return;
    if (context->is_global(context)) {
        context->base.base.release(&context->base.base);
        return;
    }
    cef_request_t *request = newRequest();
    cef_string_t url = string(info[@"url"]);
    request->set_url(request, &url);
    free(url.str);
    request->set_flags(request, UR_FLAG_DISABLE_CACHE | UR_FLAG_STOP_ON_REDIRECT);
    PageFetch *f = calloc(1, sizeof *f);
    f->client = (cef_urlrequest_client_t){
        .base = {sizeof(f->client), fetchAdd, fetchDrop, fetchOne, alive},
        .on_request_complete = fetched, .on_download_data = chunk};
    atomic_init(&f->refs, 1);
    f->slot = slot;
    f->id = [info[@"id"] unsignedLongLongValue];
    cef_urlrequest_t *task = sendRequest(request, &f->client, context);
    if (task) RELEASE(task);
}

// CEF may keep the callback after its tab goes away. Hold only the slot and request number.
typedef struct {
    cef_download_image_callback_t callback;
    atomic_int refs;
    uint32_t slot;
    int request;
} IconRequest;
static NSMutableDictionary<NSNumber *, NSNumber *> *icons;
// The slots of the pages in which somebody looks for something.
static NSMutableSet<NSNumber *> *searched;
static void iconAdd(cef_base_ref_counted_t *p) { atomic_fetch_add(&((IconRequest *)p)->refs, 1); }
static int iconDrop(cef_base_ref_counted_t *p) {
    if (atomic_fetch_sub(&((IconRequest *)p)->refs, 1) != 1) return 0;
    free(p);
    return 1;
}
static int iconOne(cef_base_ref_counted_t *p) { return atomic_load(&((IconRequest *)p)->refs) == 1; }
static void downloaded(cef_download_image_callback_t *self, const cef_string_t *url, int status, cef_image_t *image) {
    IconRequest *r = (IconRequest *)self;
    if (!image) return;
    NSNumber *slot = @(r->slot);
    cef_browser_t *b = browsers[slot].pointerValue;
    if (b && [icons[slot] intValue] == r->request) {
        int w = 0, h = 0;
        cef_binary_value_t *bitmap = image->get_as_bitmap(image, 2, CEF_COLOR_TYPE_RGBA_8888,
                                                          CEF_ALPHA_TYPE_PREMULTIPLIED, &w, &h);
        if (bitmap && w > 0 && w <= 32 && h > 0 && h <= 32) {
            NSMutableData *data = [NSMutableData dataWithLength:w*h*4];
            if (bitmap->get_data(bitmap, data.mutableBytes, data.length, 0) == data.length)
                update(b)[@"icon"] = @{@"w":@(w), @"h":@(h), @"rgba":[data base64EncodedStringWithOptions:0]};
        }
        if (bitmap) RELEASE(bitmap);
    }
    RELEASE(image);
}
// Another page shows from now on, and not every one has an icon. Chromium says nothing of a new start when somebody left
// a page that was still loading, so the client would keep the icon of that one.
static void committed(cef_load_handler_t *self, cef_browser_t *b, cef_frame_t *frame, cef_transition_type_t how) {
    NSNumber *slot = slots[@(b->get_identifier(b))];
    if (slot && frame->is_main(frame)) {
        cef_string_userfree_t now = frame->get_url(frame);
        leaveEmpty(b, text(now));
        if (now) freeString(now);
        parents[slot].isPhotographed = NO;
        [icons removeObjectForKey:slot];
        update(b)[@"icon"] = @{@"w":@0, @"h":@0, @"rgba":@""};
    }
    // Chromium would go on searching in every page that comes after the one somebody searched. Once such a page is loaded,
    // that takes the keyboard from the field that somebody already writes in.
    if (slot && frame->is_main(frame) && [searched containsObject:slot]) {
        cef_browser_host_t *host = b->get_host(b);
        [searched removeObject:slot];
        [update(b) removeObjectsForKeys:@[@"matches", @"matchIndex"]];
        host->stop_finding(host, 0);
        RELEASE(host);
    }
    RELEASE(frame);
    RELEASE(b);
}
// Nobody sees the address of a plugin's page, so what the server says instead of it must not look like one.
static void loadEnded(cef_load_handler_t *self, cef_browser_t *b, cef_frame_t *frame, int status) {
    if (status >= 400 && frame->is_main(frame) && guestOrigin(b)) update(b)[@"error"] = @(status);
    RELEASE(frame);
    RELEASE(b);
}
static void favicon(cef_display_handler_t *self, cef_browser_t *b, cef_string_list_t urls) {
    NSNumber *slot = slots[@(b->get_identifier(b))];
    cef_string_t url = {};
    if (slot && listSize(urls) && listValue(urls, 0, &url)) {
        IconRequest *r = calloc(1, sizeof(*r));
        r->callback = (cef_download_image_callback_t){
            .base = {sizeof(r->callback), iconAdd, iconDrop, iconOne, alive}, .on_download_image_finished = downloaded};
        r->refs = 1;
        r->slot = slot.unsignedIntValue;
        r->request = ++sequence;
        icons[slot] = @(r->request);
        cef_browser_host_t *host = b->get_host(b);
        host->download_image(host, &url, 1, 32, 0, &r->callback);
        RELEASE(host);
        if (url.dtor) url.dtor(url.str);
    }
    RELEASE(b);
}

static void title(cef_display_handler_t *self, cef_browser_t *b, const cef_string_t *value) {
    update(b)[@"title"] = text(value);
    RELEASE(b);
}
static void address(cef_display_handler_t *self, cef_browser_t *b, cef_frame_t *f, const cef_string_t *value) {
    if (f->is_main(f)) update(b)[@"address"] = text(value);
    RELEASE(f);
    RELEASE(b);
}
static void matches(cef_find_handler_t *self, cef_browser_t *b, int id, int count,
                    const cef_rect_t *rect, int active, int final) {
    NSNumber *slot = slots[@(b->get_identifier(b))];
    const BOOL counts = slot && [searched containsObject:slot];
    if (counts && count >= 0) update(b)[@"matches"] = @(count);
    if (counts && active >= 0) update(b)[@"matchIndex"] = @(active);
    RELEASE(b);
}
static cef_find_handler_t findHandler = {.base = BASE(cef_find_handler_t), .on_find_result = matches};
static cef_find_handler_t *get_find(cef_client_t *self) { return &findHandler; }
static void publishZoom(cef_browser_t *b) {
    cef_browser_host_t *host = b->get_host(b);
    update(b)[@"zoom"] = @(lround(100 * pow(1.2, host->get_zoom_level(host))));
    RELEASE(host);
}
static void pageCommand(cef_browser_t *b, int action, const uint8_t *bytes, size_t length) {
    cef_browser_host_t *host = b->get_host(b);
    NSNumber *slot = slots[@(b->get_identifier(b))];
    if (slot && action == 10) [searched removeObject:slot];
    else if (slot && action <= 13) [searched addObject:slot];
    if (action == 10) host->stop_finding(host, 1);
    else if (action <= 13) {
        NSString *query = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
        cef_string_t value = string(query);
        host->find(host, &value, action != 13, 0, action != 11);
        free(value.str);
    } else {
        cef_zoom_command_t command = action == 14 ? CEF_ZOOM_COMMAND_IN :
            action == 15 ? CEF_ZOOM_COMMAND_OUT : CEF_ZOOM_COMMAND_RESET;
        host->zoom(host, command);
        for (NSValue *browser in browsers.allValues) publishZoom(browser.pointerValue);
    }
    RELEASE(host);
}
static void loading(cef_load_handler_t *self, cef_browser_t *b, int busy, int back, int forward) {
    NSMutableDictionary *change = update(b);
    if (busy) {
        NSNumber *slot = slots[@(b->get_identifier(b))];
        if (slot) { [requests removeObjectForKey:slot]; [icons removeObjectForKey:slot]; }
        NSArray *links = change[@"links"], *files = change[@"downloads"];
        [change removeAllObjects];
        if (links) change[@"links"] = links;
        if (files) change[@"downloads"] = files;
        change[@"started"] = @YES;
    } else { change[@"finished"] = @YES; publishZoom(b); }
    change[@"back"] = @(back);
    change[@"forward"] = @(forward);
    RELEASE(b);
}
static void failed(cef_load_handler_t *self, cef_browser_t *b, cef_frame_t *f, cef_errorcode_t code,
                   const cef_string_t *reason, const cef_string_t *url) {
    if (f->is_main(f) && code != ERR_ABORTED) {
        leaveEmpty(b, text(url));
        update(b)[@"error"] = @(code);
        update(b)[@"address"] = text(url);
    }
    RELEASE(f);
    RELEASE(b);
}
// A child closes by removing its view. CEF's default would close the workspace window.
static int detach(cef_life_span_handler_t *self, cef_browser_t *b) {
    cef_browser_host_t *host = b->get_host(b);
    NSView *child = (__bridge NSView *)host->get_window_handle(host);
    dispatch_async(dispatch_get_main_queue(), ^{ [child removeFromSuperview]; });
    RELEASE(host);
    RELEASE(b);
    return 1;
}
// CEF owns the page. Retain the callback only while Blood presents its question.
static NSMutableDictionary<NSNumber *, NSValue *> *dialogs;
static NSMutableDictionary<NSNumber *, NSNumber *> *tokens;
static void clearDialog(NSNumber *slot) {
    if (!slot) return;
    cef_jsdialog_callback_t *callback = dialogs[slot].pointerValue;
    [dialogs removeObjectForKey:slot];
    [tokens removeObjectForKey:slot];
    if (callback) RELEASE(callback);
}
static int ask(cef_browser_t *b, int kind, NSString *origin, NSString *message, NSString *answer,
               cef_jsdialog_callback_t *callback) {
    NSNumber *slot = slots[@(b->get_identifier(b))];
    if (!slot) {
        cef_string_t empty = {};
        callback->cont(callback, 0, &empty);
        RELEASE(callback);
    } else {
        clearDialog(slot);
        dialogs[slot] = [NSValue valueWithPointer:callback];
        tokens[slot] = @(++sequence);
        update(b)[@"dialog"] = @{@"id":tokens[slot], @"kind":@(kind), @"origin":origin,
            @"message":message, @"answer":answer};
    }
    RELEASE(b);
    return 1;
}
static int askJS(cef_jsdialog_handler_t *self, cef_browser_t *b, const cef_string_t *origin,
                 cef_jsdialog_type_t type, const cef_string_t *message, const cef_string_t *answer,
                 cef_jsdialog_callback_t *callback, int *suppress) {
    if (guestOrigin(b)) {
        *suppress = 1;
        RELEASE(callback);
        RELEASE(b);
        return 0;
    }
    return ask(b, type, text(origin), text(message), text(answer), callback);
}
static int askLeave(cef_jsdialog_handler_t *self, cef_browser_t *b, const cef_string_t *message,
                    int reload, cef_jsdialog_callback_t *callback) {
    NSNumber *slot = slots[@(b->get_identifier(b))];
    if (slot && ([discarding containsObject:slot] || guests[slot])) {
        cef_string_t empty = {};
        callback->cont(callback, 1, &empty);
        RELEASE(callback);
        RELEASE(b);
        return 1;
    }
    return ask(b, reload ? 4 : 3, @"", text(message), @"", callback);
}
static void resetDialog(cef_jsdialog_handler_t *self, cef_browser_t *b) {
    NSNumber *slot = slots[@(b->get_identifier(b))];
    if (slot && dialogs[slot]) {
        update(b)[@"dismissed"] = tokens[slot];
        clearDialog(slot);
    }
    RELEASE(b);
}
static void answerDialog(NSNumber *slot, const uint8_t *bytes, size_t size) {
    NSData *data = [NSData dataWithBytes:bytes length:size];
    NSDictionary *reply = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if (![tokens[slot] isEqual:reply[@"id"]]) return;
    cef_jsdialog_callback_t *callback = dialogs[slot].pointerValue;
    [dialogs removeObjectForKey:slot];
    [tokens removeObjectForKey:slot];
    cef_string_t answer = string(reply[@"text"]);
    callback->cont(callback, [reply[@"accept"] boolValue], &answer);
    free(answer.str);
    RELEASE(callback);
}
static cef_jsdialog_handler_t dialogHandler = {.base = BASE(cef_jsdialog_handler_t), .on_jsdialog = askJS,
    .on_before_unload_dialog = askLeave, .on_reset_dialog_state = resetDialog};
static cef_jsdialog_handler_t *get_dialog(cef_client_t *self) { return &dialogHandler; }

// CEF supplies the suggested leaf name. Reserve it across simultaneous transfers until completion.
@interface WebTransfer : NSObject
@property(nonatomic, copy) NSString *path;
@property(nonatomic) cef_download_item_callback_t *callback;
@property(nonatomic, copy) NSString *guid; // For whoever drives the page, once it has heard of it.
@end
@implementation WebTransfer
- (void)dealloc { if (_callback) RELEASE(_callback); }
@end
static NSMutableDictionary<NSNumber *, NSMutableDictionary<NSNumber *, WebTransfer *> *> *transfers;
static NSMutableSet<NSString *> *reserved;

static NSString *destination(NSString *suggestion) {
    NSString *name = [suggestion.lastPathComponent stringByReplacingOccurrencesOfString:@":" withString:@"-"];
    if (!name.length || [name hasPrefix:@"."]) name = [@"download" stringByAppendingString:name];
    NSFileManager *files = NSFileManager.defaultManager;
    NSString *folder = [files URLsForDirectory:NSDownloadsDirectory inDomains:NSUserDomainMask].firstObject.path;
    if ([NSProcessInfo.processInfo.arguments containsObject:@"--headless"]) folder = temporaryRoot;
    if (!folder) return nil;
    for (int n = 0; n < 10000; ++n) {
        NSString *leaf = name;
        if (n) {
            leaf = [NSString stringWithFormat:@"%@ (%d)", name.stringByDeletingPathExtension, n];
            if (name.pathExtension.length) leaf = [leaf stringByAppendingPathExtension:name.pathExtension];
        }
        NSString *path = [folder stringByAppendingPathComponent:leaf];
        if (![reserved containsObject:path] && ![files fileExistsAtPath:path]) return path;
    }
    return nil;
}
static int canDownload(cef_download_handler_t *self, cef_browser_t *b, const cef_string_t *url,
                       const cef_string_t *method) {
    BOOL live = slots[@(b->get_identifier(b))] != nil && !guestOrigin(b);
    RELEASE(b);
    return live;
}
static int startDownload(cef_download_handler_t *self, cef_browser_t *b, cef_download_item_t *item,
                         const cef_string_t *name, cef_before_download_callback_t *callback) {
    NSNumber *slot = slots[@(b->get_identifier(b))];
    NSString *path = slot ? destination(text(name)) : nil;
    if (path) {
        if (!transfers[slot]) transfers[slot] = [NSMutableDictionary new];
        WebTransfer *transfer = [WebTransfer new];
        transfer.path = path;
        transfers[slot][@(item->get_id(item))] = transfer;
        [reserved addObject:path];
        cef_string_t file = string(path);
        callback->cont(callback, &file, 0);
        free(file.str);
    }
    RELEASE(callback);
    RELEASE(item);
    RELEASE(b);
    return 1;
}
static void sayProgress(NSNumber *slot, NSString *guid, long long received, long long total, NSString *state) {
    sayEvent(slot, @"Browser.downloadProgress", @{@"guid":guid, @"receivedBytes":@(received), @"totalBytes":@(total), @"state":state});
}
// One piece at a time, so that the pages go on meanwhile.
static void handOn(NSNumber *slot, NSString *guid, NSFileHandle *file, long long size) {
    if (!heard[slot]) return;
    NSError *error = nil;
    NSData *piece = [file readDataUpToLength:512 * 1024 error:&error];
    if (!piece.length) { sayProgress(slot, guid, size, size, error ? @"canceled" : @"completed"); return; }
    sayEvent(slot, @"Codevisor.downloadData", @{@"guid":guid, @"data":[piece base64EncodedStringWithOptions:0]});
    dispatch_async(dispatch_get_main_queue(), ^{ handOn(slot, guid, file, size); });
}
// The machine of the chat may be another one, so it gets the file itself.
static void tellOfFile(NSNumber *slot, WebTransfer *transfer, cef_download_item_t *item, int state) {
    long long received = MAX(0, item->get_received_bytes(item)), total = MAX(0, item->get_total_bytes(item));
    if (!transfer.guid) {
        cef_string_userfree_t url = item->get_url(item);
        transfer.guid = NSUUID.UUID.UUIDString.lowercaseString;
        sayEvent(slot, @"Browser.downloadWillBegin", @{@"frameId":@"", @"guid":transfer.guid, @"url":text(url) ?: @"",
            @"suggestedFilename":transfer.path.lastPathComponent});
        if (url) freeString(url);
    }
    NSFileHandle *file = state == 1 ? [NSFileHandle fileHandleForReadingAtPath:transfer.path] : nil;
    if (file) handOn(slot, transfer.guid, file, received);
    else sayProgress(slot, transfer.guid, received, total, state ? @"canceled" : @"inProgress");
}
static void progress(cef_download_handler_t *self, cef_browser_t *b, cef_download_item_t *item,
                     cef_download_item_callback_t *callback) {
    NSNumber *slot = slots[@(b->get_identifier(b))];
    NSNumber *key = @(item->get_id(item));
    WebTransfer *transfer = slot ? transfers[slot][key] : nil;
    if (transfer) {
        int state = item->is_complete(item) ? 1 : item->is_canceled(item) ? 2 : item->is_interrupted(item) ? 3 : 0;
        cef_download_item_callback_t *previous = transfer.callback;
        transfer.callback = state ? NULL : callback;
        if (previous) RELEASE(previous);
        if (state) [reserved removeObject:transfer.path];
        else callback = NULL;
        NSMutableDictionary *change = update(b);
        if (!change[@"downloads"]) change[@"downloads"] = [NSMutableArray new];
        NSMutableArray *rows = change[@"downloads"];
        NSDictionary *row = @{@"id":key, @"name":transfer.path.lastPathComponent, @"state":@(state),
            @"received":@(MAX(0, item->get_received_bytes(item))), @"total":@(MAX(0, item->get_total_bytes(item)))};
        for (NSInteger i = rows.count - 1; i >= 0; --i) {
            if ([rows[i][@"id"] isEqual:key]) { [rows removeObjectAtIndex:i]; break; }
        }
        [rows addObject:row];
        if (heard[slot]) tellOfFile(slot, transfer, item, state);
    }
    if (callback) RELEASE(callback);
    RELEASE(item);
    RELEASE(b);
}
static void downloadAction(NSNumber *slot, int action, const uint8_t *bytes, size_t length) {
    NSString *value = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
    NSNumber *key = @(value.longLongValue);
    WebTransfer *transfer = transfers[slot][key];
    if (!transfer) return;
    if (transfer.callback) {
        if (action == 18) transfer.callback->cancel(transfer.callback);
        return;
    }
    NSURL *file = [NSURL fileURLWithPath:transfer.path];
    if (action == 19) [NSWorkspace.sharedWorkspace openURL:file];
    if (action == 20) [NSWorkspace.sharedWorkspace activateFileViewerSelectingURLs:@[file]];
    if (action == 21) [transfers[slot] removeObjectForKey:key];
}
static cef_download_handler_t downloads = {.base = BASE(cef_download_handler_t),
    .can_download = canDownload, .on_before_download = startDownload, .on_download_updated = progress};
static cef_download_handler_t *get_download(cef_client_t *self) { return &downloads; }

// What a page that nobody can leave has no use for: another page, its source, and paper.
static void trimMenu(cef_context_menu_handler_t *self, cef_browser_t *b, cef_frame_t *frame,
                     cef_context_menu_params_t *about, cef_menu_model_t *model) {
    if (guestOrigin(b)) {
        static const int useless[] = {MENU_ID_BACK, MENU_ID_FORWARD, MENU_ID_RELOAD, MENU_ID_RELOAD_NOCACHE,
                                      MENU_ID_STOPLOAD, MENU_ID_PRINT, MENU_ID_VIEW_SOURCE};
        for (size_t i = 0; i < sizeof useless / sizeof *useless; ++i) model->remove(model, useless[i]);
        while (model->get_count(model) && model->get_type_at(model, 0) == MENUITEMTYPE_SEPARATOR) model->remove_at(model, 0);
        for (size_t last; (last = model->get_count(model)) && model->get_type_at(model, last - 1) == MENUITEMTYPE_SEPARATOR;)
            model->remove_at(model, last - 1);
    }
    RELEASE(model);
    RELEASE(about);
    RELEASE(frame);
    RELEASE(b);
}
static cef_context_menu_handler_t menuHandler = {.base = BASE(cef_context_menu_handler_t), .on_before_context_menu = trimMenu};
static cef_context_menu_handler_t *get_menu(cef_client_t *self) { return &menuHandler; }
static int chooseFile(cef_dialog_handler_t *self, cef_browser_t *b, cef_file_dialog_mode_t mode, const cef_string_t *title,
                      const cef_string_t *path, cef_string_list_t filters, cef_string_list_t extensions,
                      cef_string_list_t descriptions, cef_file_dialog_callback_t *callback) {
    BOOL guest = guestOrigin(b) != nil;
    if (guest) callback->cancel(callback);
    RELEASE(callback);
    RELEASE(b);
    return guest;
}
static cef_dialog_handler_t fileHandler = {.base = BASE(cef_dialog_handler_t), .on_file_dialog = chooseFile};
static cef_dialog_handler_t *get_files(cef_client_t *self) { return &fileHandler; }

// ---- The keyboard, as browser/handlers.c has it for Linux and Windows

// What the window draws itself lies beside the page, under it.
static NSView *windowsOwn(NSWindow *window) {
    for (NSView *view in window.contentView.subviews) if ([view isKindOfClass:NSClassFromString(@"UiMetalView")]) return view;
    return nil;
}
static BOOL hasKeyboard(NSView *page) {
    NSResponder *now = page.window.firstResponder;
    return [now isKindOfClass:NSView.class] && [(NSView *)now isDescendantOf:page];
}
// Something of the app has the keyboard now, which draws that itself. macOS still gives the keys to the page.
static void leave(NSView *page) {
    if (page.window && hasKeyboard(page)) [page.window makeFirstResponder:windowsOwn(page.window)];
}
// The window gets the key as if the page had never been there.
static void handOver(cef_browser_t *b, NSEvent *key) {
    WebContainer *page = parents[slots[@(b->get_identifier(b))]];
    if (!page.window || !key) return;
    leave(page);
    [NSApp postEvent:key atStart:YES];
}
// A page would otherwise take the keyboard as soon as it is loaded, also from somebody who writes.
static int wantsFocus(cef_focus_handler_t *self, cef_browser_t *b, cef_focus_source_t source) {
    RELEASE(b);
    return source == FOCUS_SOURCE_NAVIGATION;
}
// Tab went past the last thing in the page, or before the first. It goes on in the app.
static void keyboardLeft(cef_focus_handler_t *self, cef_browser_t *b, int next) {
    enum { TAB = 48 };
    NSString *typed = next ? @"\t" : @"\x19";
    NSWindow *window = parents[slots[@(b->get_identifier(b))]].window;
    handOver(b, [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:next ? 0 : NSEventModifierFlagShift
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber context:nil characters:typed
        charactersIgnoringModifiers:typed isARepeat:NO keyCode:TAB]);
    RELEASE(b);
}
// An app is a part of a chat, and Escape leads back to it if the app has no use for it. A page in a tab keeps it.
static int keyAfterPage(cef_keyboard_handler_t *self, cef_browser_t *b, const cef_key_event_t *key, cef_event_handle_t event) {
    enum { ESCAPE = 53 };
    BOOL leaves = (key->type == KEYEVENT_RAWKEYDOWN || key->type == KEYEVENT_KEYDOWN) && key->native_key_code == ESCAPE &&
        parents[slots[@(b->get_identifier(b))]].script;
    if (leaves) handOver(b, (__bridge NSEvent *)event);
    RELEASE(b);
    return leaves;
}
// Chromium goes on from nowhere to the first thing in a page, or to the last. So this presses Tab for it.
static void walk(cef_browser_t *b, BOOL backward) {
    cef_browser_host_t *host = b->get_host(b);
    for (NSString *type in @[@"rawKeyDown", @"keyUp"])
        sendMethod(host, ++sequence, @"Input.dispatchKeyEvent", @{@"type":type, @"key":@"Tab", @"code":@"Tab",
            @"windowsVirtualKeyCode":@9, @"nativeVirtualKeyCode":@48, @"modifiers":backward ? @8 : @0});
    RELEASE(host);
}
static cef_focus_handler_t focus = {.base = BASE(cef_focus_handler_t), .on_set_focus = wantsFocus, .on_take_focus = keyboardLeft};
static cef_keyboard_handler_t keyboard = {.base = BASE(cef_keyboard_handler_t), .on_key_event = keyAfterPage};
static cef_focus_handler_t *get_focus(cef_client_t *self) { return &focus; }
static cef_keyboard_handler_t *get_keyboard(cef_client_t *self) { return &keyboard; }

static void closed(cef_life_span_handler_t *self, cef_browser_t *b) {
    NSNumber *key = @(b->get_identifier(b));
    NSNumber *slot = slots[key];
    if (slot) {
        NSNumber *offered = offers[slot];
        [offers removeObjectForKey:slot];
        if (offered && [parents[offered].opener isEqual:slot]) {
            cef_browser_t *orphan = browsers[offered].pointerValue;
            if (orphan) {
                cef_browser_host_t *host = orphan->get_host(orphan);
                [discarding addObject:offered];
                host->close_browser(host, 1);
                RELEASE(host);
            }
            // An in-flight creation still borrows its parent until created or aborted.
        }
        clearDialog(slot);
        [activity removeObjectForKey:slot];
        [evaluations removeObjectForKey:slot];
        [resizes removeObjectForKey:slot];
        for (WebTransfer *transfer in transfers[slot].allValues) {
            if (transfer.callback) [reserved removeObject:transfer.path];
        }
        [transfers removeObjectForKey:slot];
        updateSlot(slot)[@"closed"] = @YES;
        cef_registration_t *r = registrations[slot].pointerValue;
        if (r) RELEASE(r);
        [registrations removeObjectForKey:slot];
        [heard removeObjectForKey:slot];
        [requests removeObjectForKey:slot];
        [pictures removeObjectForKey:slot];
        [icons removeObjectForKey:slot];
        [sizes removeObjectForKey:slot];
        [sessions removeObjectForKey:slot];
        [documents removeObjectForKey:slot];
        [guests removeObjectForKey:slot];
        [searched removeObject:slot];
        [slots removeObjectForKey:key];
        cef_browser_t *owned = browsers[slot].pointerValue;
        [browsers removeObjectForKey:slot];
        [parents removeObjectForKey:slot];
        [discarding removeObject:slot];
        RELEASE(owned);
    }
    RELEASE(b);
}
// Blood reserves the next child slot. Chromium must create the popup itself to retain its opener and POST body.
static int popup(cef_life_span_handler_t *self, cef_browser_t *b, cef_frame_t *frame, int popupId,
                 const cef_string_t *url, const cef_string_t *name, cef_window_open_disposition_t disposition,
                 int gesture, const cef_popup_features_t *features, cef_window_info_t *info, cef_client_t **client,
                 cef_browser_settings_t *settings, cef_dictionary_value_t **extra, int *noScript) {
    NSNumber *source = slots[@(b->get_identifier(b))];
    NSNumber *slot = source ? offers[source] : nil;
    int cancel = 1;
    if (documentOf(b) || guestOrigin(b)) {
        if (gesture) openLink(b, url, disposition);
    } else if (gesture && slot && !parents[slot] && ![discarding containsObject:source]) {
        WebContainer *view = [[WebContainer alloc] initWithFrame:NSMakeRect(0, 0, 960, 600)];
        view.slot = slot.unsignedIntValue;
        view.alphaValue = 0;
        view.opener = source;
        view.openerId = b->get_identifier(b);
        view.popupId = popupId;
        view.link = @{@"url":text(url), @"background":(disposition == CEF_WOD_NEW_BACKGROUND_TAB ? @YES : @NO), @"popup":slot};
        parents[slot] = view;
        info->parent_view = (__bridge void *)view;
        info->runtime_style = CEF_RUNTIME_STYLE_ALLOY;
        info->bounds = (cef_rect_t){0, 0, 960, 600};
        cancel = 0;
    }
    RELEASE(frame);
    RELEASE(b);
    return cancel;
}
static void aborted(cef_life_span_handler_t *self, cef_browser_t *b, int popupId) {
    int openerId = b->get_identifier(b);
    for (NSNumber *slot in parents.allKeys) {
        WebContainer *view = parents[slot];
        if (view.opener && view.openerId == openerId && view.popupId == popupId && !browsers[slot])
            [parents removeObjectForKey:slot];
    }
    RELEASE(b);
}
static void created(cef_life_span_handler_t *self, cef_browser_t *b) {
    if (!b->is_popup(b)) { RELEASE(b); return; }
    cef_browser_host_t *host = b->get_host(b);
    NSView *child = (__bridge NSView *)host->get_window_handle(host);
    WebContainer *view = (WebContainer *)child.superview;
    if ([view isKindOfClass:WebContainer.class] && view.opener && browsers[view.opener] &&
        [offers[view.opener] isEqual:@(view.slot)] && ![discarding containsObject:view.opener]) {
        NSNumber *slot = @(view.slot);
        browsers[slot] = [NSValue valueWithPointer:b];
        slots[@(b->get_identifier(b))] = slot;
        dress(b);
        child.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        updateSlot(slot)[@"started"] = @YES;
        NSMutableDictionary *change = updateSlot(view.opener);
        if (!change[@"links"]) change[@"links"] = [NSMutableArray new];
        [change[@"links"] addObject:view.link];
    } else {
        if ([view isKindOfClass:WebContainer.class]) [parents removeObjectForKey:@(view.slot)];
        host->close_browser(host, 1);
        RELEASE(b);
    }
    RELEASE(host);
}
static cef_display_handler_t display = {
    .base = BASE(cef_display_handler_t), .on_title_change = title, .on_address_change = address,
    .on_favicon_urlchange = favicon
};
static cef_load_handler_t load = {
    .base = BASE(cef_load_handler_t), .on_loading_state_change = loading, .on_load_start = committed, .on_load_end = loadEnded,
    .on_load_error = failed
};
static cef_life_span_handler_t life = {.base = BASE(cef_life_span_handler_t), .on_before_popup = popup,
    .on_before_popup_aborted = aborted, .on_after_created = created,
    .do_close = detach, .on_before_close = closed};
static cef_display_handler_t *get_display(cef_client_t *self) { return &display; }
static cef_load_handler_t *get_load(cef_client_t *self) { return &load; }
static cef_life_span_handler_t *get_life(cef_client_t *self) { return &life; }
// As ../browser/handlers.c: nobody is asked what a site may do, and whoever drives the page hears of it.
static int wantsPermission(cef_permission_handler_t *self, cef_browser_t *b, uint64_t number, const cef_string_t *origin,
                           uint32_t wanted, cef_permission_prompt_callback_t *callback) {
    callback->cont(callback, CEF_PERMISSION_RESULT_DISMISS);
    RELEASE(callback);
    NSNumber *slot = slots[@(b->get_identifier(b))];
    RELEASE(b);
    if (!slot || !heard[slot]) return 1;
    NSArray *known = @[@[@(CEF_PERMISSION_TYPE_GEOLOCATION), @"location"], @[@(CEF_PERMISSION_TYPE_NOTIFICATIONS), @"notifications"],
        @[@(CEF_PERMISSION_TYPE_CAMERA_STREAM), @"camera"], @[@(CEF_PERMISSION_TYPE_MIC_STREAM), @"microphone"],
        @[@(CEF_PERMISSION_TYPE_CLIPBOARD), @"clipboard"], @[@(CEF_PERMISSION_TYPE_MIDI_SYSEX), @"MIDI devices"]];
    NSMutableArray *names = [NSMutableArray new];
    for (NSArray *one in known) {
        uint32_t kind = [one[0] unsignedIntValue];
        if (wanted & kind) [names addObject:one[1]];
        wanted &= ~kind;
    }
    if (wanted || !names.count) [names addObject:@"another permission"];
    sayEvent(slot, @"Codevisor.permissionRequested", @{@"origin":text(origin) ?: @"", @"permissions":names});
    return 1;
}
static cef_permission_handler_t permissions = {
    .base = BASE(cef_permission_handler_t), .on_show_permission_prompt = wantsPermission
};
static cef_permission_handler_t *get_permissions(cef_client_t *self) { return &permissions; }
static cef_client_t client = {.base = BASE(cef_client_t), .get_display_handler = get_display, .get_permission_handler = get_permissions,
    .get_focus_handler = get_focus, .get_keyboard_handler = get_keyboard,
    .get_download_handler = get_download, .get_context_menu_handler = get_menu, .get_dialog_handler = get_files,
    .get_jsdialog_handler = get_dialog, .get_find_handler = get_find, .get_request_handler = get_request, .get_load_handler = get_load, .get_life_span_handler = get_life};

static BOOL createPage(WebContainer *view, NSString *value, cef_request_context_t *context) {
    uint32_t slot = view.slot;
    cef_window_info_t info = {.size = sizeof(info), .parent_view = (__bridge void *)view,
        .bounds = {0, 0, (int)view.bounds.size.width, (int)view.bounds.size.height}, .runtime_style = CEF_RUNTIME_STYLE_ALLOY};
    cef_browser_settings_t settings = {.size = sizeof(settings)};
    cef_string_t target = string(view.script ? @"about:blank" : value);
    if (context) context->base.base.add_ref(&context->base.base);
    cef_browser_t *b = create(&info, &client, &target, &settings, NULL, context);
    free(target.str);
    if (!b) return 0;
    parents[@(slot)] = view;
    browsers[@(slot)] = [NSValue valueWithPointer:b];
    slots[@(b->get_identifier(b))] = @(slot);
    dress(b);
    schedule(&process, 0);
    update(b)[@"started"] = @YES;
    if (view.script) {
        view.goesTo = value;
        beginWithScript(b, view);
    }
    for (NSView *child in view.subviews) child.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    return YES;
}

static BOOL setProxy(cef_request_context_t *context, NSString *server) {
    NSDictionary *proxy = @{@"mode":@"fixed_servers", @"server":server, @"bypass_list":@"<-loopback>"};
    NSData *data = [NSJSONSerialization dataWithJSONObject:proxy options:0 error:NULL];
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    return preference(context, @"proxy", json) &&
        preference(context, @"webrtc.ip_handling_policy", @"\"disable_non_proxied_udp\"");
}
static void initialized(cef_request_context_handler_t *self, cef_request_context_t *context) {
    // The callback can precede the return of create_context.
    dispatch_async(dispatch_get_main_queue(), ^{
        for (NSString *machine in contexts.allKeys) {
            WebContext *route = contexts[machine];
            context->base.base.add_ref(&context->base.base);
            if (!route.context->is_same(route.context, context)) continue;
            BOOL ok = !route.server || setProxy(context, route.server);
            if (!ok) [contexts removeObjectForKey:machine];
            for (NSNumber *slot in route.pending) {
                WebContainer *view = route.pending[slot];
                if (!ok || !createPage(view, view.initial, context)) {
                    updateSlot(slot)[@"error"] = @(-111);
                    [sessions removeObjectForKey:slot];
                }
                view.initial = nil;
            }
            route.pending = nil;
            break;
        }
        context->base.base.release(&context->base.base);
    });
}
static cef_request_context_handler_t contextHandler = {
    .base = BASE(cef_request_context_handler_t), .on_request_context_initialized = initialized
};

// What pages of this name keep has a folder of its own, and those without a name keep nothing. Without a server they go
// straight to where the client found them, as those of a plugin and documents.
static WebContext *openContext(NSString *name, NSString *server) {
    WebContext *route = [WebContext new];
    route.server = server;
    route.pending = [NSMutableDictionary new];
    cef_request_context_settings_t settings = {.size = sizeof(settings)};
    settings.persist_session_cookies = server != nil;
    NSString *path = name.length ? profilePath(name) : @"";
    if (path.length && ![NSFileManager.defaultManager createDirectoryAtPath:path withIntermediateDirectories:YES
                                                                 attributes:nil error:NULL]) return nil;
    settings.cache_path = string(path);
    route.context = makeContext(&settings, &contextHandler);
    free(settings.cache_path.str);
    if (!route.context) return nil;
    contexts[name] = route;
    return route;
}
static BOOL startIn(WebContext *route, WebContainer *view, NSString *value) {
    if (!route.pending) return createPage(view, value, route.context);
    view.initial = value;
    route.pending[@(view.slot)] = view;
    schedule(&process, 0);
    return YES;
}
static BOOL startPage(WebContainer *view, NSString *value, const uint8_t *bytes, size_t size) {
    if (!size) return createPage(view, value, NULL);
    NSData *data = [NSData dataWithBytes:bytes length:size];
    NSDictionary *session = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    NSNumber *slot = @(view.slot);
    NSString *guest = session[@"guest"];
    BOOL document = [session[@"document"] boolValue], app = [session[@"app"] boolValue];
    if (document || app || guest.length) {
        if (app) view.script = session[@"script"];
        NSString *name = document || app ? @"" : guest, *home = document ? value : originOf(value);
        WebContext *store = contexts[name] ?: openContext(name, nil);
        if (!store || !home) return NO;
        NSMutableDictionary *homes = document ? documents : guests;
        homes[slot] = home;
        if (startIn(store, view, value)) return YES;
        [homes removeObjectForKey:slot];
        return NO;
    }
    NSString *machine = session[@"machine"];
    NSURL *url = [NSURL URLWithString:session[@"endpoint"]];
    if (!machine.length || !url.host.length || !([url.scheme isEqual:@"http"] || [url.scheme isEqual:@"https"])) return NO;
    NSURLComponents *parts = [NSURLComponents new];
    parts.scheme = url.scheme;
    parts.host = url.host;
    parts.port = url.port ?: ([url.scheme isEqual:@"https"] ? @443 : @80);
    WebContext *route = contexts[machine];
    if (![route.server isEqual:parts.string]) {
        if (!parts.string || route.pending.count) return NO;
        route = openContext(machine, parts.string);
        if (!route) return NO;
    }
    sessions[slot] = session;
    if (startIn(route, view, value)) return YES;
    [sessions removeObjectForKey:slot];
    return NO;
}

uint64_t web_open(uint32_t slot, const uint8_t *url, size_t length, const uint8_t *home, size_t size) {
    if (!length) {
        WebContainer *view = parents[@(slot)];
        if (!view.opener || !browsers[@(slot)]) return 0;
        [offers removeObjectForKey:view.opener];
        view.opener = nil;
        view.link = nil;
        return (uintptr_t)(__bridge_retained void *)view;
    }
    if (!registrations) {
        activity = [NSMutableDictionary new];
        evaluations = [NSMutableDictionary new];
        resizes = [NSMutableDictionary new];
        watchPressure();
        transfers = [NSMutableDictionary new];
        reserved = [NSMutableSet new];
        dialogs = [NSMutableDictionary new];
        tokens = [NSMutableDictionary new];
        icons = [NSMutableDictionary new];
        searched = [NSMutableSet new];
        registrations = [NSMutableDictionary new];
        pictures = [NSMutableDictionary new];
        sizes = [NSMutableDictionary new];
        requests = [NSMutableDictionary new];
    }
    NSString *value = [[NSString alloc] initWithBytes:url length:length encoding:NSUTF8StringEncoding];
    WebContainer *view = [[WebContainer alloc] initWithFrame:NSMakeRect(0, 0, 960, 600)];
    view.slot = slot;
    // Lay the page out at its real size but keep the initial white frame out of sight.
    view.alphaValue = 0;
    if (!startPage(view, value, home, size)) return 0;
    return (uintptr_t)(__bridge_retained void *)view;
}
void web_release(uint64_t view) { CFBridgingRelease((void *)(uintptr_t)view); }

void web_action(uint32_t slot, int32_t action, const uint8_t *url, size_t length) {
    cef_browser_t *b = browsers[@(slot)].pointerValue;
    if (action == 29) {
        NSString *child = [[NSString alloc] initWithBytes:url length:length encoding:NSUTF8StringEncoding];
        offers[@(slot)] = @(child.longLongValue);
        return;
    }
    if (!b && action == 7) {
        [offers removeObjectForKey:@(slot)];
        for (WebContext *route in contexts.allValues) [route.pending removeObjectForKey:@(slot)];
        [sessions removeObjectForKey:@(slot)];
        [documents removeObjectForKey:@(slot)];
        [guests removeObjectForKey:@(slot)];
        [updates removeObjectForKey:@(slot)];
    }
    if (!b) return;
    if (action == 30 || action == 31) { speak(b, @(slot), url, length, action == 31); return; }
    if (action == 35) { leave(parents[@(slot)]); return; }
    if (action == 38) { parents[@(slot)].scrolls = length ? url[0] - '0' : 0; return; }
    if (action == 39) { walk(b, length && url[0] == '1'); return; }
    if (action == 37) {
        evaluate(b, @(slot), [[NSString alloc] initWithBytes:url length:length encoding:NSUTF8StringEncoding]);
        return;
    }
    if (action == 36) {
        cef_frame_t *frame = b->get_main_frame(b);
        if (!frame) return;
        cef_string_t script = string([[NSString alloc] initWithBytes:url length:length encoding:NSUTF8StringEncoding]), none = {};
        frame->execute_java_script(frame, &script, &none, 0);
        free(script.str);
        RELEASE(frame);
        return;
    }
    if (action == 27) { fetchPage(b, slot, url, length); return; }
    if (action == 26) {
        parents[@(slot)].isPhotographed = NO;
        resizePage(b, @(slot), url, length);
        return;
    }
    if (action >= 22 && action <= 25) { inspect(b, @(slot), action, url, length); return; }
    if (action >= 18 && action <= 21) { downloadAction(@(slot), action, url, length); return; }
    if (action == 17) { answerDialog(@(slot), url, length); return; }
    if (action >= 10 && action <= 16) { pageCommand(b, action, url, length); return; }
    switch (action) {
        case 0: {
            cef_frame_t *frame = b->get_main_frame(b);
            if (!frame) return;
            cef_string_t target = string([[NSString alloc] initWithBytes:url length:length encoding:NSUTF8StringEncoding]);
            frame->load_url(frame, &target);
            free(target.str);
            RELEASE(frame);
            break;
        }
        case 1: b->go_back(b); break;
        case 2: b->go_forward(b); break;
        case 3: b->reload(b); break;
        case 4: b->reload_ignore_cache(b); break;
        case 5: b->stop_load(b); break;
        case 8: capture(b, @(slot)); break;
        case 6: case 7: case 9: case 28: {
            cef_browser_host_t *host = b->get_host(b);
            if (action == 7) [discarding addObject:@(slot)];
            if (action == 6) host->set_focus(host, 1);
            else if (action == 7 || action == 28) host->close_browser(host, action == 7);
            else {
                NSView *child = (__bridge NSView *)host->get_window_handle(host);
                child.superview.alphaValue = 1;
            }
            RELEASE(host);
            break;
        }
    }
}

uint64_t web_take(uint32_t slot, uint8_t *out, size_t capacity) {
    NSDictionary *change = updates[@(slot)];
    if (!change) return 0;
    NSData *json = [NSJSONSerialization dataWithJSONObject:change options:0 error:NULL];
    if (json.length > capacity && change[@"response"]) {
        // A large optional response must never turn a successful navigation into a failure.
        [updates[@(slot)] removeObjectForKey:@"response"];
        json = [NSJSONSerialization dataWithJSONObject:change options:0 error:NULL];
    }
    if (json.length > capacity) {
        [updates removeObjectForKey:@(slot)];
        return json.length;
    }
    memcpy(out, json.bytes, json.length);
    [updates removeObjectForKey:@(slot)];
    return json.length;
}
void web_stop(void) {
    if (pressure) { dispatch_source_cancel(pressure); pressure = nil; }
    @autoreleasepool {
        for (NSNumber *slot in browsers.allKeys) {
            cef_browser_t *b = browsers[slot].pointerValue;
            cef_browser_host_t *host = b->get_host(b);
            [discarding addObject:slot];
            host->close_browser(host, 1);
            RELEASE(host);
        }
    }
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:10];
    while (browsers.count && deadline.timeIntervalSinceNow > 0) @autoreleasepool {
        pump();
        [NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    }
    [nextPump invalidate];
    pump = NULL;
    if (browsers.count) { NSLog(@"Chromium did not close all pages at quit"); return; }
    [contexts removeAllObjects];
    shutdownCEF();
    if (temporaryRoot) [NSFileManager.defaultManager removeItemAtPath:temporaryRoot error:NULL];
}
#endif
