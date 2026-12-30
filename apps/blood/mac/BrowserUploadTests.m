#import <AppKit/AppKit.h>
#import "../browser_upload.h"
#include <assert.h>

@interface UploadWindow : NSObject
@property(nonatomic) BOOL isVisible;
@property(nonatomic) BOOL isMiniaturized;
@property(nonatomic) BOOL isOnActiveSpace;
@property(nonatomic) NSWindowOcclusionState occlusionState;
@property(nonatomic, strong) NSWindow *attachedSheet;
@end
@implementation UploadWindow
@end

@interface UploadApplication : NSObject
@property(nonatomic) BOOL isActive;
@property(nonatomic, weak) NSWindow *keyWindow;
@property(nonatomic, weak) NSWindow *mainWindow;
@end
@implementation UploadApplication
@end

@interface UploadWeb : NSObject
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic) BOOL isHiddenOrHasHiddenAncestor;
@property(nonatomic) NSRect visibleRect;
@property(nonatomic, copy) NSURL *URL;
@end
@implementation UploadWeb
@end

@interface UploadOrigin : NSObject
@property(nonatomic, copy) NSString *protocol;
@property(nonatomic, copy) NSString *host;
@property(nonatomic) NSInteger port;
@end
@implementation UploadOrigin
@end

@interface UploadFrame : NSObject
@property(nonatomic, weak) WKWebView *webView;
@property(nonatomic, strong) UploadOrigin *securityOrigin;
@end
@implementation UploadFrame
@end

@interface UploadParameters : NSObject
@property(nonatomic) BOOL allowsMultipleSelection;
@property(nonatomic) BOOL allowsDirectories;
@end
@implementation UploadParameters
@end

@interface RecordingUploadPanel : NSObject
@property(nonatomic) BOOL canChooseFiles;
@property(nonatomic) BOOL canChooseDirectories;
@property(nonatomic) BOOL allowsMultipleSelection;
@property(nonatomic) BOOL resolvesAliases;
@property(nonatomic, copy) NSString *prompt;
@property(nonatomic, copy) NSString *message;
@property(nonatomic, weak) NSWindow *parent;
@property(nonatomic, copy) void (^respond)(NSModalResponse);
@property(nonatomic, copy) NSArray<NSURL *> *URLs;
@property(nonatomic) NSUInteger cancellations;
@end

@implementation RecordingUploadPanel
- (void)beginSheetModalForWindow:(NSWindow *)window completionHandler:(void (^)(NSModalResponse))handler {
    assert(window && !_respond);
    self.parent = window;
    self.respond = handler;
}

- (void)cancel:(id)sender {
    (void)sender;
    self.cancellations++;
    self.respond(NSModalResponseCancel);
}
@end

@interface RecordingUpload : CodevisorBrowserUpload
@property(nonatomic, strong) UploadApplication *app;
@property(nonatomic, strong) RecordingUploadPanel *recording;
@property(nonatomic) NSUInteger panels;
@property(nonatomic) BOOL deferCheck;
@property(nonatomic, copy) void (^resume)(void);
@end

@implementation RecordingUpload
- (NSApplication *)application { return (NSApplication *)_app; }

- (NSOpenPanel *)openPanel {
    self.panels++;
    self.recording = [RecordingUploadPanel new];
    self.recording.resolvesAliases = YES;
    return (NSOpenPanel *)_recording;
}

- (void)performFileCheck:(BOOL (^)(void))check completion:(void (^)(BOOL))completion {
    if (!_deferCheck) {
        completion(check());
        return;
    }
    self.resume = ^{ completion(check()); };
}
@end

@interface UploadReply : NSObject
@property(nonatomic) NSUInteger count;
@property(nonatomic, copy) NSArray<NSURL *> *URLs;
@end
@implementation UploadReply
@end

@interface UploadFixture : NSObject
@property(nonatomic, strong) UploadWindow *window;
@property(nonatomic, strong) UploadWeb *web;
@property(nonatomic, strong) UploadFrame *frame;
@property(nonatomic, strong) UploadParameters *parameters;
@property(nonatomic, strong) RecordingUpload *upload;
@end

@implementation UploadFixture
- (instancetype)init {
    if (!(self = [super init])) return nil;
    _window = [UploadWindow new];
    _window.isVisible = YES;
    _window.isOnActiveSpace = YES;
    _window.occlusionState = NSWindowOcclusionStateVisible;
    _web = [UploadWeb new];
    _web.window = (NSWindow *)_window;
    _web.visibleRect = NSMakeRect(0, 0, 600, 400);
    _web.URL = [NSURL URLWithString:@"https://parent.test/path?private"];
    _frame = [UploadFrame new];
    _frame.webView = (WKWebView *)_web;
    _frame.securityOrigin = [UploadOrigin new];
    _frame.securityOrigin.protocol = @"https";
    _frame.securityOrigin.host = @"child.test";
    _frame.securityOrigin.port = 8443;
    _parameters = [UploadParameters new];
    _upload = [[RecordingUpload alloc] initWithWebView:(WKWebView *)_web];
    _upload.app = [UploadApplication new];
    _upload.app.keyWindow = _web.window;
    _upload.app.isActive = YES;
    return self;
}

- (UploadReply *)requestFrom:(UploadWeb *)web {
    UploadReply *reply = [UploadReply new];
    [_upload webView:(WKWebView *)web runOpenPanelWithParameters:(WKOpenPanelParameters *)_parameters
        initiatedByFrame:(WKFrameInfo *)_frame completionHandler:^(NSArray<NSURL *> *urls) {
            reply.count++;
            reply.URLs = urls;
        }];
    return reply;
}

- (UploadReply *)request { return [self requestFrom:_web]; }
@end

static void CheckDenied(UploadReply *reply) {
    assert(reply.count == 1 && !reply.URLs);
}

static void CheckUnavailable(void) {
    UploadFixture *f = [UploadFixture new];
    UploadWeb *other = [UploadWeb new];
    other.window = f.web.window;
    other.URL = f.web.URL;
    other.visibleRect = f.web.visibleRect;
    f.frame.webView = (WKWebView *)other;
    CheckDenied([f requestFrom:other]);
    CheckDenied([f request]);
    f.frame.webView = (WKWebView *)f.web;

    f.upload.app.isActive = NO;
    CheckDenied([f request]);
    f.upload.app.isActive = YES;
    f.upload.app.keyWindow = nil;
    CheckDenied([f request]);
    f.upload.app.keyWindow = f.web.window;
    f.window.isVisible = NO;
    CheckDenied([f request]);
    f.window.isVisible = YES;
    f.window.isMiniaturized = YES;
    CheckDenied([f request]);
    f.window.isMiniaturized = NO;
    f.window.isOnActiveSpace = NO;
    CheckDenied([f request]);
    f.window.isOnActiveSpace = YES;
    f.window.occlusionState = 0;
    CheckDenied([f request]);
    f.window.occlusionState = NSWindowOcclusionStateVisible;
    f.window.attachedSheet = (NSWindow *)[UploadWindow new];
    CheckDenied([f request]);
    f.window.attachedSheet = nil;
    f.web.isHiddenOrHasHiddenAncestor = YES;
    CheckDenied([f request]);
    f.web.isHiddenOrHasHiddenAncestor = NO;
    f.web.visibleRect = NSZeroRect;
    CheckDenied([f request]);
    f.web.visibleRect = NSMakeRect(0, 0, 50, 50);
    f.web.window = nil;
    CheckDenied([f request]);
    assert(!f.upload.panels);
}

static void CheckAttribution(void) {
    UploadFixture *f = [UploadFixture new];
    UploadOrigin *origin = f.frame.securityOrigin;
    for (NSString *host in @[@"", @"host/path", @"user@host", @"host\nother", @"a?b", @"a#b"]) {
        origin.host = host;
        CheckDenied([f request]);
    }
    origin.host = @"localhost";
    origin.protocol = @"file";
    CheckDenied([f request]);
    origin.protocol = @"http";
    origin.port = 65536;
    CheckDenied([f request]);
    origin.port = 0;
    assert(!f.upload.panels);
    UploadReply *reply = [f request];
    assert([f.upload.recording.message containsString:@"http://localhost"]);
    assert(![f.upload.recording.message containsString:@":0"]);
    [f.upload cancel];
    CheckDenied(reply);
}

static void CheckFiles(NSURL *first, NSURL *second) {
    UploadFixture *f = [UploadFixture new];
    f.parameters.allowsMultipleSelection = YES;
    UploadReply *reply = [f request];
    RecordingUploadPanel *panel = f.upload.recording;
    assert(panel.parent == f.web.window && !reply.count);
    assert(panel.canChooseFiles && !panel.canChooseDirectories && panel.allowsMultipleSelection);
    assert(!panel.resolvesAliases && [panel.prompt isEqual:@"Upload"]);
    assert([panel.message containsString:@"https://child.test:8443"]);
    assert(![panel.message containsString:@"parent.test"]);
    assert(![panel.message containsString:@"private"]);
    CheckDenied([f request]);
    assert(f.upload.panels == 1 && !panel.cancellations);
    f.window.attachedSheet = (NSWindow *)panel;
    f.upload.app.keyWindow = (NSWindow *)panel;
    f.parameters.allowsMultipleSelection = NO;
    f.parameters.allowsDirectories = YES;
    panel.URLs = @[second, first];
    panel.respond(NSModalResponseOK);
    assert(reply.count == 1 && [reply.URLs isEqual:panel.URLs]);
    panel.respond(NSModalResponseCancel);
    [f.upload cancel];
    assert(reply.count == 1 && !panel.cancellations);
}

static void RejectSelection(UploadFixture *f, NSArray<NSURL *> *urls) {
    UploadReply *reply = [f request];
    RecordingUploadPanel *panel = f.upload.recording;
    assert(!reply.count && panel.respond);
    panel.URLs = urls;
    panel.respond(NSModalResponseOK);
    CheckDenied(reply);
}

static void CheckSelections(NSURL *folder, NSURL *first, NSURL *second, NSURL *link) {
    UploadFixture *f = [UploadFixture new];
    RejectSelection(f, @[]);
    RejectSelection(f, @[folder]);
    RejectSelection(f, @[first, second]);
    RejectSelection(f, @[link]);
    RejectSelection(f, @[[NSURL URLWithString:@"https://example.test/file"]]);
    RejectSelection(f, @[[NSURL URLWithString:@"file://remote.test/file"]]);
    RejectSelection(f, @[[folder URLByAppendingPathComponent:@"missing" isDirectory:NO]]);
    f.parameters.allowsMultipleSelection = YES;
    RejectSelection(f, @[first, folder]);
    RejectSelection(f, @[link, second]);

    f.parameters.allowsDirectories = YES;
    f.parameters.allowsMultipleSelection = NO;
    RejectSelection(f, @[first]);
    UploadReply *reply = [f request];
    RecordingUploadPanel *panel = f.upload.recording;
    assert(!panel.canChooseFiles && panel.canChooseDirectories && !panel.allowsMultipleSelection);
    assert([panel.message containsString:@"contents"]);
    panel.URLs = @[folder];
    panel.respond(NSModalResponseOK);
    assert(reply.count == 1 && [reply.URLs isEqual:@[folder]]);
}

static void CheckCancellation(NSURL *file) {
    UploadFixture *f = [UploadFixture new];
    UploadReply *reply = [f request];
    f.upload.recording.URLs = @[file];
    f.upload.recording.respond(NSModalResponseCancel);
    CheckDenied(reply);

    UploadReply *old = [f request];
    RecordingUploadPanel *panel = f.upload.recording;
    panel.URLs = @[file];
    [f.upload cancel];
    [f.upload cancel];
    assert(panel.cancellations == 1);
    CheckDenied(old);
    UploadReply *next = [f request];
    panel.respond(NSModalResponseOK);
    CheckDenied(old);
    assert(!next.count);
    f.upload.recording.URLs = @[file];
    f.upload.recording.respond(NSModalResponseOK);
    assert(next.count == 1 && [next.URLs isEqual:@[file]]);

    UploadReply *last;
    RecordingUploadPanel *abandoned;
    @autoreleasepool {
        UploadFixture *closing = [UploadFixture new];
        last = [closing request];
        abandoned = closing.upload.recording;
        closing.upload = nil;
    }
    assert(abandoned.cancellations == 1);
    abandoned.respond(NSModalResponseOK);
    CheckDenied(last);
}

static void CheckStale(NSURL *file) {
    UploadFixture *f = [UploadFixture new];
    UploadReply *reply = [f request];
    f.upload.recording.URLs = @[file];
    f.web.isHiddenOrHasHiddenAncestor = YES;
    f.upload.recording.respond(NSModalResponseOK);
    CheckDenied(reply);

    f.web.isHiddenOrHasHiddenAncestor = NO;
    reply = [f request];
    f.upload.recording.URLs = @[file];
    f.frame.securityOrigin.host = @"changed.test";
    f.upload.recording.respond(NSModalResponseOK);
    CheckDenied(reply);

    reply = [f request];
    f.upload.recording.URLs = @[file];
    UploadWindow *other = [UploadWindow new];
    other.isVisible = YES;
    other.isOnActiveSpace = YES;
    other.occlusionState = NSWindowOcclusionStateVisible;
    f.web.window = (NSWindow *)other;
    f.upload.app.keyWindow = f.web.window;
    f.upload.recording.respond(NSModalResponseOK);
    CheckDenied(reply);
}

static void CheckSheetTransition(NSURL *file) {
    UploadFixture *f = [UploadFixture new];
    f.upload.app.mainWindow = f.web.window;
    f.upload.app.keyWindow = nil;
    CheckDenied([f request]);
    f.upload.deferCheck = YES;
    for (int i = 0; i < 4; i++) {
        f.upload.app.keyWindow = f.web.window;
        f.upload.app.mainWindow = f.web.window;
        UploadReply *reply = [f request];
        RecordingUploadPanel *panel = f.upload.recording;
        f.upload.app.keyWindow = (NSWindow *)panel;
        panel.URLs = @[file];
        panel.respond(NSModalResponseOK);
        assert(!reply.count);
        f.upload.app.keyWindow = nil;
        UploadWindow *other = [UploadWindow new];
        if (i == 1) f.upload.app.mainWindow = (NSWindow *)other;
        if (i == 2) f.upload.app.keyWindow = (NSWindow *)other;
        if (i == 3) f.upload.app.mainWindow = nil;
        f.upload.resume();
        if (i == 0) assert(reply.count == 1 && [reply.URLs isEqual:@[file]]);
        else CheckDenied(reply);
    }
}

static void CheckPendingValidation(NSURL *file) {
    UploadFixture *f = [UploadFixture new];
    f.upload.deferCheck = YES;
    UploadReply *reply = [f request];
    f.upload.recording.URLs = @[file];
    f.upload.recording.respond(NSModalResponseOK);
    assert(!reply.count && f.upload.resume);
    f.web.URL = [NSURL URLWithString:@"https://other.test/"];
    f.upload.resume();
    CheckDenied(reply);

    reply = [f request];
    f.upload.recording.URLs = @[file];
    f.upload.recording.respond(NSModalResponseOK);
    f.upload.recording.respond(NSModalResponseCancel);
    assert(!reply.count);
    f.upload.app.isActive = NO;
    f.upload.resume();
    CheckDenied(reply);
    f.upload.app.isActive = YES;

    UploadReply *old = [f request];
    f.upload.recording.URLs = @[file];
    f.upload.recording.respond(NSModalResponseOK);
    [f.upload cancel];
    CheckDenied(old);
    UploadReply *next = [f request];
    f.upload.resume();
    CheckDenied(old);
    assert(!next.count);
    [f.upload cancel];
    CheckDenied(next);
}

int main(void) {
    @autoreleasepool {
        CheckUnavailable();
        CheckAttribution();
        NSFileManager *manager = NSFileManager.defaultManager;
        NSURL *folder = [manager.temporaryDirectory URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
        NSURL *first = [folder URLByAppendingPathComponent:@"one.txt" isDirectory:NO];
        NSURL *second = [folder URLByAppendingPathComponent:@"two.txt" isDirectory:NO];
        NSURL *link = [folder URLByAppendingPathComponent:@"link" isDirectory:NO];
        assert([manager createDirectoryAtURL:folder withIntermediateDirectories:NO attributes:nil error:NULL]);
        assert([[NSData data] writeToURL:first atomically:NO]);
        assert([[NSData data] writeToURL:second atomically:NO]);
        assert([manager createSymbolicLinkAtURL:link withDestinationURL:first error:NULL]);
        CheckFiles(first, second);
        CheckSelections(folder, first, second, link);
        CheckCancellation(first);
        CheckStale(first);
        CheckSheetTransition(first);
        CheckPendingValidation(first);
        assert([manager removeItemAtURL:folder error:NULL]);
    }
    return 0;
}
