#import "browser_download.h"
#import "browser_address.h"
#include <sys/stat.h>
#include <errno.h>
#include <unistd.h>

BOOL CodevisorAttachment(NSURLResponse *response) {
    if (![response isKindOfClass:NSHTTPURLResponse.class]) return NO;
    NSString *header = [(NSHTTPURLResponse *)response valueForHTTPHeaderField:@"Content-Disposition"];
    NSString *kind = [header componentsSeparatedByString:@";"].firstObject;
    kind = [kind stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    return [kind.lowercaseString isEqual:@"attachment"];
}

NSString *CodevisorSuggestedFilename(NSString *name) {
    if (!name.length || name.length > 255) return @"Download";
    NSMutableCharacterSet *bad = [NSCharacterSet.controlCharacterSet mutableCopy];
    [bad formUnionWithCharacterSet:NSCharacterSet.illegalCharacterSet];
    [bad formUnionWithCharacterSet:NSCharacterSet.newlineCharacterSet];
    [bad addCharactersInString:@"/:\\"];
    NSString *title = [[name componentsSeparatedByCharactersInSet:bad] componentsJoinedByString:@"-"];
    title = [title stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
    if (!title.length || [title hasPrefix:@"."] || [title hasPrefix:@"~"] ||
        [title lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 255) return @"Download";
    return title;
}

static BOOL available(NSURL *file) {
    if (!file.isFileURL || file.baseURL || file.host.length || file.user || file.password || file.port ||
        file.query || file.fragment || !file.lastPathComponent.length || !file.fileSystemRepresentation) return NO;
    struct stat st;
    if (lstat(file.fileSystemRepresentation, &st) == 0 || errno != ENOENT) return NO;
    const char *folder = file.URLByDeletingLastPathComponent.fileSystemRepresentation;
    return folder && !stat(folder, &st) && S_ISDIR(st.st_mode) && access(folder, W_OK | X_OK) == 0;
}

@implementation CodevisorBrowserDownload {
    __weak WKWebView *_web;
    WKDownload *_current;
    NSSavePanel *_sheet;
    void (^_choice)(NSURL *);
    NSURL *_destination;
    NSTimer *_timer;
    NSTextField *_title;
    NSButton *_control, *_clear;
}

- (instancetype)initWithWebView:(WKWebView *)web {
    if (!(self = [super initWithFrame:NSZeroRect])) return nil;
    _web = web;
    self.hidden = YES;
    _title = [NSTextField labelWithString:@""];
    _title.font = [NSFont systemFontOfSize:12];
    _title.lineBreakMode = NSLineBreakByTruncatingMiddle;
    _control = [NSButton buttonWithTitle:@"Cancel" target:self action:@selector(choose:)];
    _clear = [NSButton buttonWithTitle:@"Clear" target:self action:@selector(clear:)];
    for (NSButton *button in @[_control, _clear]) {
        button.controlSize = NSControlSizeSmall;
        [self addSubview:button];
    }
    [self addSubview:_title];
    return self;
}

- (void)layout {
    [super layout];
    CGFloat right = NSWidth(self.bounds);
    for (NSButton *button in @[_clear, _control]) {
        if (button.hidden) continue;
        [button sizeToFit];
        CGFloat width = NSWidth(button.frame);
        right -= width;
        button.frame = NSMakeRect(right, 3, width, 22);
        right -= 4;
    }
    _title.frame = NSMakeRect(0, 6, MAX(right, 1), 17);
}

- (void)display:(NSString *)text {
    _title.stringValue = text;
    _control.hidden = !_current && !_destination;
    _control.title = _current ? @"Cancel" : @"Show in Finder";
    _clear.hidden = _current != nil;
    self.hidden = NO;
    self.needsLayout = YES;
    self.superview.superview.needsLayout = YES;
}

- (void)choose:(id)sender {
    if (_current) [self cancel];
    else if (_destination) [NSWorkspace.sharedWorkspace activateFileViewerSelectingURLs:@[_destination]];
}

- (void)clear:(id)sender {
    if (_current) return;
    _destination = nil;
    self.hidden = YES;
    self.superview.superview.needsLayout = YES;
}

- (BOOL)active {
    return _web && _web.window.isVisible && !_web.window.isMiniaturized &&
        !_web.hiddenOrHasHiddenAncestor && !NSIsEmptyRect(_web.visibleRect);
}

- (void)start:(WKDownload *)download {
    if (!download || _current || download.webView != _web || ![self active] ||
        _web.window.attachedSheet || !CodevisorWebAddress(download.originalRequest.URL)) {
        if (download != _current) [download cancel:nil];
        return;
    }
    [self clear:nil];
    _current = download;
    download.delegate = self;
}

- (void)detach {
    [_timer invalidate];
    _timer = nil;
    _current.delegate = nil;
    _current = nil;
}

- (void)cancelSheet {
    if (_sheet) [self cancel];
}

- (void)cancelPending {
    if (_current && !_destination) [self cancel];
}

- (void)cancel {
    WKDownload *download = _current;
    NSSavePanel *panel = _sheet;
    void (^choice)(NSURL *) = _choice;
    _choice = nil;
    _sheet = nil;
    panel.delegate = nil;
    [self detach];
    [self clear:nil];
    if (panel) [panel cancel:nil];
    if (choice) choice(nil);
    else [download cancel:nil];
}

- (void)dealloc {
    [self cancel];
}

- (NSSavePanel *)savePanel {
    return NSSavePanel.savePanel;
}

- (BOOL)panel:(id)sender validateURL:(NSURL *)url error:(NSError **)error {
    if (sender == _sheet && available(url)) return YES;
    if (error) *error = [NSError errorWithDomain:NSCocoaErrorDomain code:NSFileWriteFileExistsError
        userInfo:@{NSLocalizedDescriptionKey: @"Choose an unused name in a writable folder."}];
    return NO;
}

- (void)updateProgress {
    NSProgress *progress = _current.progress;
    if (!_current || !_destination) return;
    NSString *text = progress.totalUnitCount > 0
        ? [NSString stringWithFormat:@"%.0f%%", progress.fractionCompleted * 100]
        : [NSByteCountFormatter stringFromByteCount:MAX(0, progress.completedUnitCount) countStyle:NSByteCountFormatterCountStyleFile];
    [self display:[NSString stringWithFormat:@"Downloading %@ · %@", _destination.lastPathComponent, text]];
}

- (void)answer:(NSSavePanel *)panel window:(NSWindow *)window code:(NSModalResponse)code {
    if (panel != _sheet || !_choice) return;
    NSURL *file = panel.URL;
    if (code != NSModalResponseOK || ![self active] || window != _web.window || !available(file)) {
        [self cancel];
        if (code == NSModalResponseOK && [self active]) [self display:@"Couldn’t save the file. Choose a different location."];
        return;
    }
    void (^choice)(NSURL *) = _choice;
    _choice = nil;
    _sheet = nil;
    panel.delegate = nil;
    _destination = file;
    [self updateProgress];
    __weak CodevisorBrowserDownload *weak = self;
    _timer = [NSTimer scheduledTimerWithTimeInterval:0.25 repeats:YES block:^(NSTimer *timer) {
        CodevisorBrowserDownload *bar = weak;
        if (bar) [bar updateProgress];
        else [timer invalidate];
    }];
    choice(file);
}

- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response
        suggestedFilename:(NSString *)name completionHandler:(void (^)(NSURL *))reply {
    if (download != _current || !download || _choice || _destination) {
        reply(nil);
        return;
    }
    NSWindow *window = _web.window;
    if (![self active] || window.attachedSheet || !CodevisorWebAddress(response.URL) || download.webView != _web) {
        [self detach];
        reply(nil);
        return;
    }
    NSSavePanel *panel = [self savePanel];
    if (!panel) {
        [self detach];
        reply(nil);
        return;
    }
    panel.title = @"Save Download";
    panel.message = [NSString stringWithFormat:@"Download a file from %@?", response.URL.host];
    panel.canCreateDirectories = YES;
    panel.nameFieldStringValue = CodevisorSuggestedFilename(name);
    panel.extensionHidden = NO;
    panel.delegate = self;
    _sheet = panel;
    _choice = [reply copy];
    __weak CodevisorBrowserDownload *weak = self;
    __weak NSWindow *origin = window;
    __weak NSSavePanel *prompt = panel;
    [panel beginSheetModalForWindow:window completionHandler:^(NSModalResponse code) {
        [weak answer:prompt window:origin code:code];
    }];
}

- (void)download:(WKDownload *)download willPerformHTTPRedirection:(NSHTTPURLResponse *)response
        newRequest:(NSURLRequest *)request decisionHandler:(void (^)(WKDownloadRedirectPolicy))reply {
    BOOL downgrade = [response.URL.scheme.lowercaseString isEqual:@"https"] && ![request.URL.scheme.lowercaseString isEqual:@"https"];
    BOOL allow = download == _current && download && CodevisorWebAddress(request.URL) && !downgrade;
    reply(allow ? WKDownloadRedirectPolicyAllow : WKDownloadRedirectPolicyCancel);
}

- (void)download:(WKDownload *)download didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)challenge
        completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))reply {
    BOOL trust = download == _current && [challenge.protectionSpace.authenticationMethod isEqual:NSURLAuthenticationMethodServerTrust];
    reply(trust ? NSURLSessionAuthChallengePerformDefaultHandling : NSURLSessionAuthChallengeCancelAuthenticationChallenge, nil);
}

- (void)downloadDidFinish:(WKDownload *)download {
    if (download != _current || !download || !_destination) return;
    [self detach];
    [self display:[NSString stringWithFormat:@"Saved %@", _destination.lastPathComponent]];
}

- (void)download:(WKDownload *)download didFailWithError:(NSError *)error resumeData:(NSData *)data {
    if (download != _current || !download) return;
    if (_sheet) [self cancelSheet];
    else [self detach];
    _destination = nil;
    [self display:@"Download failed. Try again."];
}

@end
