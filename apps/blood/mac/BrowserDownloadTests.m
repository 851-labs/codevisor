#import <AppKit/AppKit.h>
#import "../browser_download.h"
#include <assert.h>

static NSString *const Source = @"https://source.test/export";
static NSString *const Target = @"https://files.test/report?private";
static NSString *const Plain = @"http://files.test/report";

@interface DownloadWindow : NSObject
@property(nonatomic) BOOL isVisible;
@property(nonatomic) BOOL isMiniaturized;
@property(nonatomic, strong) NSWindow *attachedSheet;
@end
@implementation DownloadWindow
@end

@interface DownloadWeb : NSObject
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic) BOOL isHiddenOrHasHiddenAncestor;
@property(nonatomic) NSRect visibleRect;
@end
@implementation DownloadWeb
@end

@interface FakeDownload : NSObject
@property(nonatomic, weak) WKWebView *webView;
@property(nonatomic, weak) id<WKDownloadDelegate> delegate;
@property(nonatomic, copy) NSURLRequest *originalRequest;
@property(nonatomic, strong) NSProgress *progress;
@property(nonatomic) NSUInteger cancellations;
@end

@implementation FakeDownload
- (void)cancel:(void (^)(NSData *))completion {
    self.cancellations++;
    if (completion) completion(nil);
}
@end

@interface RecordingSavePanel : NSObject
@property(nonatomic, copy) NSString *title;
@property(nonatomic, copy) NSString *message;
@property(nonatomic, copy) NSString *nameFieldStringValue;
@property(nonatomic) BOOL canCreateDirectories;
@property(nonatomic) BOOL extensionHidden;
@property(nonatomic, weak) id<NSOpenSavePanelDelegate> delegate;
@property(nonatomic, weak) NSWindow *parent;
@property(nonatomic, copy) NSURL *URL;
@property(nonatomic, copy) void (^respond)(NSModalResponse);
@property(nonatomic) NSUInteger cancellations;
@end

@implementation RecordingSavePanel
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

@interface RecordingDownload : CodevisorBrowserDownload
@property(nonatomic, strong) RecordingSavePanel *recording;
@property(nonatomic) NSUInteger panels;
@end

@implementation RecordingDownload
- (NSSavePanel *)savePanel {
    self.panels++;
    self.recording = [RecordingSavePanel new];
    self.recording.extensionHidden = YES;
    return (NSSavePanel *)_recording;
}
@end

@interface DestinationReply : NSObject
@property(nonatomic) NSUInteger count;
@property(nonatomic, copy) NSURL *URL;
@end
@implementation DestinationReply
@end

static NSURLResponse *Response(NSString *address) {
    return [[NSURLResponse alloc] initWithURL:[NSURL URLWithString:address] MIMEType:@"text/plain"
        expectedContentLength:100 textEncodingName:nil];
}

@interface DownloadFixture : NSObject
@property(nonatomic, strong) DownloadWindow *window;
@property(nonatomic, strong) DownloadWeb *web;
@property(nonatomic, strong) RecordingDownload *view;
@property(nonatomic, strong) FakeDownload *task;
@end

@implementation DownloadFixture
- (instancetype)init {
    if (!(self = [super init])) return nil;
    _window = [DownloadWindow new];
    _window.isVisible = YES;
    _web = [DownloadWeb new];
    _web.window = (NSWindow *)_window;
    _web.visibleRect = NSMakeRect(0, 0, 600, 400);
    _view = [[RecordingDownload alloc] initWithWebView:(WKWebView *)_web];
    return self;
}

- (FakeDownload *)start:(NSString *)address web:(DownloadWeb *)web {
    FakeDownload *task = [FakeDownload new];
    task.originalRequest = [NSURLRequest requestWithURL:[NSURL URLWithString:address]];
    task.webView = (WKWebView *)web;
    task.progress = [NSProgress discreteProgressWithTotalUnitCount:100];
    [_view start:(WKDownload *)task];
    return task;
}

- (void)start {
    self.task = [self start:Source web:_web];
    assert(_task.delegate == _view && !_task.cancellations);
}

- (DestinationReply *)request:(NSString *)address {
    DestinationReply *reply = [DestinationReply new];
    [_view download:(WKDownload *)_task decideDestinationUsingResponse:Response(address)
        suggestedFilename:@" folder/report.txt " completionHandler:^(NSURL *url) {
            reply.count++;
            reply.URL = url;
        }];
    return reply;
}

- (DestinationReply *)prompt:(NSURL *)file {
    [self start];
    DestinationReply *reply = [self request:Target];
    RecordingSavePanel *panel = _view.recording;
    assert(!reply.count && panel.respond && panel.delegate == _view && panel.parent == _web.window);
    panel.URL = file;
    return reply;
}

- (void)fail {
    NSError *error = [NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorNetworkConnectionLost userInfo:nil];
    [_view download:(WKDownload *)_task didFailWithError:error resumeData:nil];
}
@end

static NSHTTPURLResponse *HTTPResponse(NSString *address, NSInteger code, NSString *disposition) {
    NSDictionary *headers = disposition ? @{@"content-disposition": disposition} : @{};
    return [[NSHTTPURLResponse alloc] initWithURL:[NSURL URLWithString:address] statusCode:code
        HTTPVersion:@"HTTP/1.1" headerFields:headers];
}

static void CheckAttachments(void) {
    assert(CodevisorAttachment(HTTPResponse(Source, 200, @"attachment")));
    assert(CodevisorAttachment(HTTPResponse(Source, 200, @" AtTaChMeNt ; filename=report.txt")));
    assert(!CodevisorAttachment(HTTPResponse(Source, 200, @"inline; filename=attachment")));
    assert(!CodevisorAttachment(HTTPResponse(Source, 200, @"attachment-extra")));
    assert(!CodevisorAttachment(HTTPResponse(Source, 200, nil)));
    assert(!CodevisorAttachment(Response(Source)));
}

static void CheckFilenames(void) {
    assert([CodevisorSuggestedFilename(@"  résumé 🐾.txt ") isEqual:@"résumé 🐾.txt"]);
    assert([CodevisorSuggestedFilename(@"a/b:c\\d\ne\tf") isEqual:@"a-b-c-d-e-f"]);
    NSString *limit = [@"" stringByPaddingToLength:255 withString:@"a" startingAtIndex:0];
    NSString *wide = [@"" stringByPaddingToLength:128 withString:@"é" startingAtIndex:0];
    assert([CodevisorSuggestedFilename(limit) isEqual:limit]);
    NSString *longName = [limit stringByAppendingString:@"a"];
    for (NSString *name in @[@"", @"  ", @" .hidden", @"../secret", @"~user", longName, wide])
        assert([CodevisorSuggestedFilename(name) isEqual:@"Download"]);
}

static void CheckRejected(FakeDownload *task) {
    assert(task.cancellations == 1 && !task.delegate);
}

static void CheckDenied(DestinationReply *reply) {
    assert(reply.count == 1 && !reply.URL);
}

static void CheckAddresses(NSURL *file) {
    NSString *longURL = [Source stringByPaddingToLength:16385 withString:@"a" startingAtIndex:0];
    for (NSString *address in @[file.absoluteString, @"data:text/plain,hello", @"https:/missing-host",
            @"https://user@source.test/a", longURL]) {
        DownloadFixture *f = [DownloadFixture new];
        CheckRejected([f start:address web:f.web]);
        [f start];
        CheckDenied([f request:address]);
        assert(!f.view.panels && !f.task.delegate);
    }

    DownloadFixture *f = [DownloadFixture new];
    f.task = [f start:Plain web:f.web];
    assert(f.task.delegate == f.view && !f.task.cancellations);
    DestinationReply *reply = [f request:Plain];
    assert(!reply.count && f.view.recording.respond);
    f.view.recording.URL = file;
    f.view.recording.respond(NSModalResponseCancel);
    CheckDenied(reply);
    f.view.recording.respond(NSModalResponseOK);
    CheckDenied(reply);
    assert(!f.task.delegate && f.view.hidden);
}

static void CheckUnavailable(void) {
    DownloadFixture *f = [DownloadFixture new];
    CheckRejected([f start:Source web:[DownloadWeb new]]);
    f.window.isVisible = NO;
    CheckRejected([f start:Source web:f.web]);
    f.window.isVisible = YES;
    f.window.isMiniaturized = YES;
    CheckRejected([f start:Source web:f.web]);
    f.window.isMiniaturized = NO;
    f.web.isHiddenOrHasHiddenAncestor = YES;
    CheckRejected([f start:Source web:f.web]);
    f.web.isHiddenOrHasHiddenAncestor = NO;
    f.window.attachedSheet = (NSWindow *)[DownloadWindow new];
    CheckRejected([f start:Source web:f.web]);
    f.window.attachedSheet = nil;

    [f start];
    f.web.visibleRect = NSZeroRect;
    CheckDenied([f request:Target]);
    assert(!f.view.panels && !f.task.delegate);

    f.web.visibleRect = NSMakeRect(0, 0, 600, 400);
    [f start];
    f.window.attachedSheet = (NSWindow *)[DownloadWindow new];
    CheckDenied([f request:Target]);
    assert(!f.view.panels && !f.task.delegate);
}

static void CheckRedirect(DownloadFixture *f, NSString *from, NSString *to, WKDownloadRedirectPolicy expected) {
    __block NSUInteger replies = 0;
    NSURLRequest *request = [NSURLRequest requestWithURL:[NSURL URLWithString:to]];
    [f.view download:(WKDownload *)f.task willPerformHTTPRedirection:HTTPResponse(from, 302, nil)
        newRequest:request decisionHandler:^(WKDownloadRedirectPolicy policy) {
            replies++;
            assert(policy == expected);
        }];
    assert(replies == 1);
}

static void CheckRedirects(NSURL *file) {
    DownloadFixture *f = [DownloadFixture new];
    [f start];
    CheckRedirect(f, Source, Target, WKDownloadRedirectPolicyAllow);
    CheckRedirect(f, Source, Plain, WKDownloadRedirectPolicyCancel);
    CheckRedirect(f, Source, @"https://user@files.test/report", WKDownloadRedirectPolicyCancel);
    [f.view cancel];
    CheckRejected(f.task);
    CheckRedirect(f, Source, Target, WKDownloadRedirectPolicyCancel);
    CheckDenied([f request:Target]);
    assert(!f.view.panels);

    f.task = [f start:Plain web:f.web];
    CheckRedirect(f, Plain, Target, WKDownloadRedirectPolicyAllow);
    CheckRedirect(f, Plain, file.absoluteString, WKDownloadRedirectPolicyCancel);
    [f.view cancel];
}

static void CheckStatus(RecordingDownload *view, NSString *text, NSArray<NSString *> *actions) {
    assert(!view.hidden);
    NSMutableSet *buttons = [NSMutableSet set];
    NSString *label = nil;
    for (NSView *child in view.subviews) {
        if (child.hidden) continue;
        if ([child isKindOfClass:NSTextField.class]) label = ((NSTextField *)child).stringValue;
        if ([child isKindOfClass:NSButton.class]) [buttons addObject:((NSButton *)child).title];
    }
    assert([label isEqual:text]);
    assert([buttons isEqualToSet:[NSSet setWithArray:actions]]);
}

static void CheckDestinations(NSURL *folder) {
    NSFileManager *manager = NSFileManager.defaultManager;
    NSURL *file = [folder URLByAppendingPathComponent:@"race.txt" isDirectory:NO];
    NSURL *taken = [folder URLByAppendingPathComponent:@"taken" isDirectory:NO];
    NSURL *link = [folder URLByAppendingPathComponent:@"link" isDirectory:NO];
    NSURL *missing = [folder URLByAppendingPathComponent:@"missing/child" isDirectory:NO];
    NSURL *child = [taken URLByAppendingPathComponent:@"child" isDirectory:NO];
    NSData *contents = [@"keep" dataUsingEncoding:NSUTF8StringEncoding];
    assert([contents writeToURL:taken options:NSDataWritingWithoutOverwriting error:NULL]);
    assert([manager createSymbolicLinkAtURL:link withDestinationURL:file error:NULL]);

    DownloadFixture *f = [DownloadFixture new];
    DestinationReply *reply = [f prompt:file];
    RecordingSavePanel *panel = f.view.recording;
    NSURLComponents *parts = [NSURLComponents componentsWithURL:file resolvingAgainstBaseURL:YES];
    parts.host = @"remote.invalid";
    NSURL *foreign = parts.URL;
    parts.host = @"";
    parts.query = @"name=no";
    for (NSURL *url in @[folder, taken, link, missing, child, foreign, parts.URL, [NSURL URLWithString:Target]]) {
        NSError *error = nil;
        assert(![panel.delegate panel:panel validateURL:url error:&error]);
        assert([error.domain isEqual:NSCocoaErrorDomain] && error.code == NSFileWriteFileExistsError);
    }
    assert(![panel.delegate panel:[RecordingSavePanel new] validateURL:file error:NULL]);
    assert([panel.delegate panel:panel validateURL:file error:NULL]);
    assert(!reply.count);
    assert([contents writeToURL:file options:NSDataWritingWithoutOverwriting error:NULL]);
    panel.respond(NSModalResponseOK);
    panel.respond(NSModalResponseOK);
    CheckDenied(reply);
    assert(!panel.delegate && !f.task.delegate);
    assert([[NSData dataWithContentsOfURL:file] isEqual:contents]);
    CheckStatus(f.view, @"Couldn’t save the file. Choose a different location.", @[@"Clear"]);
}

static void CheckPending(void) {
    DownloadFixture *f = [DownloadFixture new];
    FakeDownload *task = [f start:Source web:f.web];
    [f.view cancelSheet];
    assert(task.delegate == f.view && !task.cancellations);
    [f.view cancelPending];
    [f.view cancelPending];
    CheckRejected(task);
    assert(!f.view.panels && f.view.hidden);
}

static void CheckCancellation(NSURL *file) {
    DownloadFixture *f = [DownloadFixture new];
    DestinationReply *first = [f prompt:file];
    RecordingSavePanel *old = f.view.recording;
    [f.view start:(WKDownload *)f.task];
    CheckRejected([f start:Source web:f.web]);
    CheckDenied([f request:Target]);
    assert(f.view.panels == 1 && !first.count && !f.task.cancellations);
    [f.view cancelSheet];
    [f.view cancelSheet];
    CheckDenied(first);
    assert(old.cancellations == 1 && !old.delegate && !f.task.delegate && !f.task.cancellations);

    FakeDownload *previous = f.task;
    DestinationReply *next = [f prompt:file];
    old.respond(NSModalResponseOK);
    CheckDenied(first);
    assert(!next.count && f.task.delegate == f.view);
    f.view.recording.respond(NSModalResponseOK);
    [f.view downloadDidFinish:(WKDownload *)previous];
    [f.view cancelSheet];
    [f.view cancelPending];
    assert(f.task.delegate == f.view && !f.task.cancellations);
    [f.view cancel];
    [f.view cancel];
    f.view.recording.respond(NSModalResponseOK);
    CheckRejected(f.task);
    assert(next.count == 1 && [next.URL isEqual:file] && f.view.hidden);
}

static void CheckStale(NSURL *file) {
    DownloadFixture *f = [DownloadFixture new];
    DestinationReply *reply = [f prompt:file];
    f.web.isHiddenOrHasHiddenAncestor = YES;
    f.view.recording.respond(NSModalResponseOK);
    CheckDenied(reply);
    assert(f.view.hidden && !f.task.delegate);

    f.web.isHiddenOrHasHiddenAncestor = NO;
    reply = [f prompt:file];
    DownloadWindow *other = [DownloadWindow new];
    other.isVisible = YES;
    f.web.window = (NSWindow *)other;
    f.view.recording.respond(NSModalResponseOK);
    CheckDenied(reply);
    assert(!f.task.delegate);
}

static void CheckTeardown(NSURL *file) {
    DestinationReply *reply;
    RecordingSavePanel *panel;
    @autoreleasepool {
        DownloadFixture *f = [DownloadFixture new];
        reply = [f prompt:file];
        panel = f.view.recording;
        f.view = nil;
    }
    assert(panel.cancellations == 1 && !panel.delegate);
    CheckDenied(reply);
    panel.respond(NSModalResponseOK);
    CheckDenied(reply);
}

static void CheckSave(NSURL *file) {
    DownloadFixture *f = [DownloadFixture new];
    DestinationReply *reply = [f prompt:file];
    RecordingSavePanel *panel = f.view.recording;
    assert([panel.title isEqual:@"Save Download"] && panel.canCreateDirectories && !panel.extensionHidden);
    assert([panel.message isEqual:@"Download a file from files.test?"]);
    assert([panel.nameFieldStringValue isEqual:@"folder-report.txt"]);
    f.task.progress.completedUnitCount = 37;
    panel.respond(NSModalResponseOK);
    panel.respond(NSModalResponseCancel);
    assert(reply.count == 1 && [reply.URL isEqual:file] && !panel.delegate);
    CheckStatus(f.view, @"Downloading chosen.txt · 37%", @[@"Cancel"]);
    CheckDenied([f request:Target]);
    [f.view downloadDidFinish:(WKDownload *)f.task];
    [f fail];
    assert(!f.task.delegate && !f.task.cancellations && reply.count == 1);
    CheckStatus(f.view, @"Saved chosen.txt", @[@"Show in Finder", @"Clear"]);
}

static void CheckFailure(NSURL *file) {
    DownloadFixture *f = [DownloadFixture new];
    DestinationReply *pending = [f prompt:file];
    [f fail];
    CheckDenied(pending);
    f.view.recording.respond(NSModalResponseOK);
    CheckDenied(pending);
    assert(!f.task.delegate && f.view.recording.cancellations == 1);
    CheckStatus(f.view, @"Download failed. Try again.", @[@"Clear"]);

    DestinationReply *reply = [f prompt:file];
    assert(f.view.hidden);
    f.task.progress = [NSProgress discreteProgressWithTotalUnitCount:-1];
    f.task.progress.completedUnitCount = 4096;
    f.view.recording.respond(NSModalResponseOK);
    NSString *bytes = [NSByteCountFormatter stringFromByteCount:4096 countStyle:NSByteCountFormatterCountStyleFile];
    CheckStatus(f.view, [@"Downloading chosen.txt · " stringByAppendingString:bytes], @[@"Cancel"]);
    [f fail];
    [f.view downloadDidFinish:(WKDownload *)f.task];
    assert(reply.count == 1 && [reply.URL isEqual:file] && !f.task.delegate);
    CheckStatus(f.view, @"Download failed. Try again.", @[@"Clear"]);
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        CheckAttachments();
        CheckFilenames();
        CheckUnavailable();
        NSFileManager *manager = NSFileManager.defaultManager;
        NSURL *folder = [manager.temporaryDirectory URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
        NSURL *file = [folder URLByAppendingPathComponent:@"chosen.txt" isDirectory:NO];
        assert([manager createDirectoryAtURL:folder withIntermediateDirectories:NO attributes:nil error:NULL]);
        @try {
            CheckAddresses(file);
            CheckRedirects(file);
            CheckPending();
            CheckCancellation(file);
            CheckStale(file);
            CheckTeardown(file);
            CheckSave(file);
            CheckFailure(file);
            CheckDestinations(folder);
        } @finally {
            assert([manager removeItemAtURL:folder error:NULL]);
        }
    }
    return 0;
}
