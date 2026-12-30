#import "../browser_prompts.h"
#include <assert.h>

typedef void (^SheetCompletion)(NSModalResponse response);

@interface PromptWindow : NSWindow
@property(nonatomic) BOOL showing;
@property(nonatomic, strong) NSWindow *recordedSheet;
@property(nonatomic, copy) SheetCompletion callback;
@property(nonatomic) NSUInteger ended;
@end

@implementation PromptWindow
- (BOOL)isVisible { return self.showing; }
- (NSWindow *)attachedSheet { return self.recordedSheet; }
- (NSArray<NSWindow *> *)sheets {
    if (!self.recordedSheet) return @[];
    return @[self.recordedSheet];
}
- (void)endSheet:(NSWindow *)sheet returnCode:(NSModalResponse)code {
    assert(sheet == self.recordedSheet && code == NSModalResponseCancel);
    self.ended++;
    self.recordedSheet = nil;
    self.callback(code);
}
@end

@interface RecordingPrompts : CodevisorBrowserPrompts
@property(nonatomic, strong) NSAlert *alert;
@property(nonatomic) NSUInteger presentations;
@end

@implementation RecordingPrompts
- (void)beginSheet:(NSAlert *)alert window:(NSWindow *)window completion:(SheetCompletion)completion {
    PromptWindow *host = (PromptWindow *)window;
    assert(!host.recordedSheet);
    self.presentations++;
    self.alert = alert;
    host.recordedSheet = alert.window;
    host.callback = completion;
}
@end

@interface PromptPage : NSView
@end

@implementation PromptPage
- (BOOL)acceptsFirstResponder { return YES; }
@end

@interface PromptOrigin : NSObject
@property(nonatomic, copy) NSString *protocol;
@property(nonatomic, copy) NSString *host;
@property(nonatomic) NSInteger port;
@end

@implementation PromptOrigin
@end

@interface PromptFrame : NSObject
@property(nonatomic, weak) WKWebView *webView;
@property(nonatomic, strong) PromptOrigin *securityOrigin;
@end

@implementation PromptFrame
@end

@interface Fixture : NSObject
@property(nonatomic, strong) PromptWindow *window;
@property(nonatomic, strong) WKWebView *web;
@property(nonatomic, strong) PromptFrame *frame;
@property(nonatomic, strong) RecordingPrompts *prompts;
@end

@implementation Fixture
- (instancetype)init {
    if (!(self = [super init])) return nil;
    NSRect bounds = NSMakeRect(0, 0, 640, 480);
    _window = [[PromptWindow alloc] initWithContentRect:bounds styleMask:NSWindowStyleMaskBorderless
        backing:NSBackingStoreBuffered defer:YES];
    NSView *pane = [[NSView alloc] initWithFrame:bounds];
    [_window.contentView addSubview:pane];
    _web = (id)[[PromptPage alloc] initWithFrame:bounds];
    [pane addSubview:_web];
    _window.showing = YES;

    _frame = [PromptFrame new];
    _frame.webView = _web;
    _frame.securityOrigin = [PromptOrigin new];
    _frame.securityOrigin.protocol = @"https";
    _frame.securityOrigin.host = @"frame.example.test";
    _frame.securityOrigin.port = 8443;
    _prompts = [[RecordingPrompts alloc] initWithWebView:_web];
    return self;
}

- (void)confirm:(void (^)(BOOL))reply {
    [self.prompts webView:self.web runJavaScriptConfirmPanelWithMessage:@"Continue?"
        initiatedByFrame:(id)self.frame completionHandler:reply];
}

- (void)prompt:(NSString *)initial reply:(void (^)(NSString *))reply {
    [self.prompts webView:self.web runJavaScriptTextInputPanelWithPrompt:@"Name"
        defaultText:initial initiatedByFrame:(id)self.frame completionHandler:reply];
}

- (void)respond:(NSModalResponse)response {
    assert(self.window.recordedSheet);
    self.window.recordedSheet = nil;
    self.window.callback(response);
}
@end

static void CheckButtons(NSAlert *alert, BOOL canCancel) {
    assert(alert.buttons.count == (canCancel ? 2u : 1u));
    assert([alert.buttons.firstObject.title isEqual:@"OK"]);
    assert([alert.buttons.firstObject.keyEquivalent isEqual:@"\r"]);
    assert(alert.buttons.firstObject.keyEquivalentModifierMask == 0);
    if (!canCancel) return;
    assert([alert.buttons.lastObject.title isEqual:@"Cancel"]);
    assert([alert.buttons.lastObject.keyEquivalent isEqual:@"\033"]);
    assert(alert.buttons.lastObject.keyEquivalentModifierMask == 0);
}

static void CheckAlert(void) {
    Fixture *f = [Fixture new];
    __block NSUInteger replies = 0;
    [f.prompts webView:f.web runJavaScriptAlertPanelWithMessage:@"Another site says"
        initiatedByFrame:(id)f.frame completionHandler:^{ replies++; }];
    assert(!replies && f.prompts.presentations == 1);
    NSAlert *alert = f.prompts.alert;
    assert([alert.messageText isEqual:@"https://frame.example.test:8443 says"]);
    assert([alert.informativeText isEqual:@"Another site says"]);
    assert(!alert.accessoryView && !alert.window.restorable);
    CheckButtons(alert, NO);
    [f respond:NSAlertFirstButtonReturn];
    f.window.callback(NSModalResponseCancel);
    [f.prompts cancel];
    assert(replies == 1);
}

static void CheckConfirm(void) {
    Fixture *f = [Fixture new];
    __block NSUInteger replies = 0;
    __block BOOL approved = NO;
    void (^reply)(BOOL) = ^(BOOL result) {
        replies++;
        approved = result;
    };

    [f confirm:reply];
    CheckButtons(f.prompts.alert, YES);
    assert(!replies);
    [f respond:NSAlertFirstButtonReturn];
    assert(replies == 1 && approved);
    [f confirm:reply];
    [f respond:NSAlertSecondButtonReturn];
    assert(replies == 2 && !approved);
    [f confirm:reply];
    [f respond:NSModalResponseAbort];
    assert(replies == 3 && !approved);
}

static void CheckText(void) {
    Fixture *f = [Fixture new];
    __block NSString *answer;
    __block NSUInteger replies = 0;
    void (^reply)(NSString *) = ^(NSString *result) {
        replies++;
        answer = result;
    };

    [f prompt:@"Initial" reply:reply];
    NSAlert *alert = f.prompts.alert;
    CheckButtons(alert, YES);
    NSTextField *field = (NSTextField *)alert.accessoryView;
    assert(field.editable && [field.stringValue isEqual:@"Initial"]);
    assert(alert.window.initialFirstResponder == field);
    assert(field.target == alert.buttons.firstObject && field.action == @selector(performClick:));
    assert(!field.cell.sendsActionOnEndEditing);
    field.stringValue = @" Edited 🐾 ";
    [f respond:NSAlertFirstButtonReturn];
    assert(replies == 1 && [answer isEqual:@" Edited 🐾 "]);

    [f prompt:nil reply:reply];
    [f respond:NSAlertFirstButtonReturn];
    assert(replies == 2 && [answer isEqual:@""]);
    [f prompt:@"Secret" reply:reply];
    [f respond:NSAlertSecondButtonReturn];
    assert(replies == 3 && !answer);
}

static void CheckCancellation(void) {
    Fixture *f = [Fixture new];
    __block NSUInteger cancelled = 0;
    [f prompt:@"Discard" reply:^(NSString *result) {
        assert(!result);
        cancelled++;
    }];
    SheetCompletion stale = f.window.callback;
    [f.prompts cancel];
    [f.prompts cancel];
    assert(cancelled == 1 && f.window.ended == 1);

    __block NSUInteger accepted = 0;
    [f confirm:^(BOOL result) {
        assert(result);
        accepted++;
    }];
    stale(NSAlertFirstButtonReturn);
    assert(!accepted && cancelled == 1);
    [f respond:NSAlertFirstButtonReturn];
    assert(accepted == 1);
}

static void CheckReplacement(void) {
    Fixture *f = [Fixture new];
    __block NSUInteger replies = 0;
    [f confirm:^(BOOL result) {
        assert(!result);
        replies++;
    }];
    SheetCompletion first = f.window.callback;
    [f prompt:@"Next" reply:^(NSString *result) {
        assert([result isEqual:@"Next"]);
        replies++;
    }];
    first(NSAlertFirstButtonReturn);
    assert(replies == 1 && f.window.ended == 1);
    [f respond:NSAlertFirstButtonReturn];
    assert(replies == 2);
}

static void CheckReentrantCancel(void) {
    Fixture *f = [Fixture new];
    __weak RecordingPrompts *prompts = f.prompts;
    __block NSUInteger replies = 0;
    [f confirm:^(BOOL result) {
        assert(!result);
        replies++;
        [prompts cancel];
    }];
    [f prompt:@"Discard" reply:^(NSString *answer) {
        assert(!answer);
        replies++;
    }];
    assert(replies == 2 && f.prompts.presentations == 1);
    assert(f.window.ended == 1 && !f.window.recordedSheet);
}

static void CheckTeardown(void) {
    Fixture *f = [Fixture new];
    __block NSUInteger replies = 0;
    @autoreleasepool {
        [f.prompts webView:f.web runJavaScriptAlertPanelWithMessage:@"Closing"
            initiatedByFrame:(id)f.frame completionHandler:^{ replies++; }];
        f.prompts = nil;
    }
    assert(replies == 1 && f.window.ended == 1);
    f.window.callback(NSAlertFirstButtonReturn);
    assert(replies == 1);
}

static void CheckVisibility(void) {
    Fixture *f = [Fixture new];
    __block NSUInteger declined = 0;
    void (^reply)(BOOL) = ^(BOOL result) {
        assert(!result);
        declined++;
    };
    f.window.showing = NO;
    [f confirm:reply];
    f.window.showing = YES;
    f.web.superview.hidden = YES;
    [f confirm:reply];
    f.web.superview.hidden = NO;
    f.web.hidden = YES;
    [f prompt:@"hidden" reply:^(NSString *result) {
        assert(!result);
        declined++;
    }];
    f.web.hidden = NO;
    Fixture *other = [Fixture new];
    [f.prompts webView:other.web runJavaScriptConfirmPanelWithMessage:@"Wrong view"
        initiatedByFrame:(id)other.frame completionHandler:reply];
    f.frame.webView = other.web;
    [f confirm:reply];
    f.frame.webView = f.web;
    [f.web removeFromSuperview];
    [f.prompts webView:f.web runJavaScriptAlertPanelWithMessage:@"Detached"
        initiatedByFrame:(id)f.frame completionHandler:^{ declined++; }];
    assert(declined == 6 && !f.prompts.presentations);
}

static void CheckBusyWindow(void) {
    Fixture *f = [Fixture new];
    NSAlert *other = [NSAlert new];
    f.window.recordedSheet = other.window;
    __block NSUInteger replies = 0;
    [f confirm:^(BOOL result) {
        assert(!result);
        replies++;
    }];
    assert(replies == 1 && !f.prompts.presentations);
    assert(!f.window.ended && f.window.recordedSheet == other.window);
    f.window.recordedSheet = nil;
}

static void CheckFocus(void) {
    Fixture *f = [Fixture new];
    __block NSUInteger replies = 0;
    assert([f.window makeFirstResponder:f.web]);
    [f confirm:^(BOOL result) {
        assert(result);
        replies++;
    }];
    [f.window makeFirstResponder:nil];
    [f respond:NSAlertFirstButtonReturn];
    assert(replies == 1 && f.window.firstResponder == f.web);

    [f confirm:^(BOOL result) {
        assert(!result);
        replies++;
    }];
    [f.window makeFirstResponder:nil];
    f.web.hidden = YES;
    [f respond:NSAlertFirstButtonReturn];
    assert(replies == 2 && f.window.firstResponder != f.web);
}

static void CheckLongMessage(void) {
    Fixture *f = [Fixture new];
    NSString *message = [@"" stringByPaddingToLength:20000 withString:@"🐾" startingAtIndex:0];
    __block NSUInteger replies = 0;
    [f.prompts webView:f.web runJavaScriptTextInputPanelWithPrompt:message defaultText:@"Keep"
        initiatedByFrame:(id)f.frame completionHandler:^(NSString *result) {
            assert([result isEqual:@"Keep"]);
            replies++;
        }];
    NSView *content = f.prompts.alert.accessoryView;
    NSScrollView *scroll = (NSScrollView *)content.subviews.firstObject;
    assert([scroll isKindOfClass:NSScrollView.class]);
    NSTextView *text = scroll.documentView;
    assert(!text.editable && text.string.length <= 16384);
    assert([text.string hasSuffix:@"…"] && [text.string canBeConvertedToEncoding:NSUTF8StringEncoding]);
    [f respond:NSAlertFirstButtonReturn];
    assert(replies == 1);
}

static void CheckOrigins(void) {
    Fixture *f = [Fixture new];
    PromptOrigin *origin = f.frame.securityOrigin;
    origin.host = @"::1";
    origin.protocol = @"http";
    origin.port = 9090;
    [f confirm:^(BOOL result) { assert(!result); }];
    assert([f.prompts.alert.messageText isEqual:@"http://[::1]:9090 says"]);
    [f.prompts cancel];

    NSString *longHost = [@"" stringByPaddingToLength:1000 withString:@"a" startingAtIndex:0];
    for (NSString *host in @[@"", @"page.test\nOther", @"user@host", @"host/path", @"safe\u202etest", longHost]) {
        origin.host = host;
        [f confirm:^(BOOL result) { assert(!result); }];
        assert([f.prompts.alert.messageText isEqual:@"This page says"]);
        [f.prompts cancel];
    }
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        CheckAlert();
        CheckConfirm();
        CheckText();
        CheckCancellation();
        CheckReplacement();
        CheckReentrantCancel();
        CheckTeardown();
        CheckVisibility();
        CheckBusyWindow();
        CheckFocus();
        CheckLongMessage();
        CheckOrigins();
    }
    return 0;
}
