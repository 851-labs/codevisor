#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <WebKit/WebKit.h>
#import "voice_peer.h"
#import "voice_pill.h"
#include <math.h>

extern void *blood_mac_nswindow(uint64_t host);

static const NSUInteger sdpLimit = 128 * 1024;
static NSString *const voiceHost = @"voice.codevisor.invalid";

typedef NS_ENUM(uint32_t, AudioPhase) {
    AudioStarting = 1,
    AudioOffered,
    AudioConnecting,
    AudioLive,
    AudioClosed,
    AudioDenied,
    AudioMissing,
    AudioConnection,
    AudioTimeout,
    AudioExpired,
    AudioContent
};

static BOOL trustedOrigin(WKSecurityOrigin *origin) {
    return [origin.protocol isEqual:@"https"] && [origin.host isEqual:voiceHost] &&
        (origin.port == 0 || origin.port == 443);
}

static AudioPhase reasonCode(NSString *reason) {
    if ([reason isEqual:@"permission"]) return AudioDenied;
    if ([reason isEqual:@"microphone"]) return AudioMissing;
    if ([reason isEqual:@"expired"]) return AudioExpired;
    if ([reason isEqual:@"content"]) return AudioContent;
    if ([reason isEqual:@"closed"]) return AudioClosed;
    if ([reason isEqual:@"timeout"]) return AudioTimeout;
    return AudioConnection;
}

static uint32_t meterValue(id level) {
    if (![level isKindOfClass:NSNumber.class]) return 0;
    double value = [level doubleValue];
    return isfinite(value) && value > 0 && value <= 1 ? (uint32_t)round(value * 1000) : 0;
}

@interface BloodVoice : NSObject <WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler>
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic) uint64_t host;
@property(nonatomic) uint64_t generation;
@property(nonatomic) AudioPhase phase;
@property(nonatomic) BloodVoicePill *pill;
@property(nonatomic) NSTimeInterval started;
- (uint64_t)controls;
- (void)begin;
- (void)finish:(AudioPhase)phase;
- (uint64_t)poll:(uint8_t *)buffer size:(uint64_t)size;
- (BOOL)answer:(NSString *)description;
- (BOOL)mute:(BOOL)muted;
@end

static BloodVoice *activeVoice;

@implementation BloodVoice {
    WKWebView *_view;
    WKContentWorld *_world;
    NSData *_offer;
    uint32_t _levels;
    BOOL _loading;
    BOOL _capturing;
    BOOL _peerLoaded;
    BOOL _muted;
}

- (void)begin {
    _phase = AudioStarting;
    if (![AVCaptureDevice defaultDeviceWithMediaType:AVMediaTypeAudio]) {
        [self finish:AudioMissing];
        return;
    }
    __weak BloodVoice *weak = self;
    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
        dispatch_async(dispatch_get_main_queue(), ^{
            BloodVoice *line = weak;
            if (!line || activeVoice != line || line.phase != AudioStarting) return;
            if (!granted) [line finish:AudioDenied];
            else if (line.window.contentView) [line loadPeer];
            else [line finish:AudioClosed];
        });
    }];
}

- (void)loadPeer {
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    config.preferences.inactiveSchedulingPolicy = WKInactiveSchedulingPolicyNone;
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
    _world = [WKContentWorld worldWithName:@"Blood Voice"];
    WKUserContentController *content = config.userContentController;
    [content addScriptMessageHandler:self contentWorld:_world name:@"voice"];
    [content addUserScript:[[WKUserScript alloc] initWithSource:VoiceSource
        injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:YES inContentWorld:_world]];
    _view = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 1, 1) configuration:config];
    _view.UIDelegate = self;
    _view.navigationDelegate = self;
    _view.allowsLinkPreview = NO;
    [_view setAccessibilityElement:NO];
    [_window.contentView addSubview:_view positioned:NSWindowBelow relativeTo:nil];
    _loading = YES;
    NSString *page = @"<!doctype html><meta charset=utf-8><meta http-equiv=Content-Security-Policy "
        @"content=\"default-src 'none'; media-src blob:; base-uri 'none'; form-action 'none'\">";
    [_view loadHTMLString:page baseURL:[NSURL URLWithString:@"https://voice.codevisor.invalid/"]];
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))reply {
    NSURL *url = action.request.URL;
    BOOL initial = _loading && web == _view && action.targetFrame.mainFrame &&
        ([url.absoluteString isEqual:@"https://voice.codevisor.invalid/"] || [url.absoluteString isEqual:@"about:blank"]);
    _loading = NO;
    reply(initial ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
    if (!initial && _view == web) [self finish:AudioConnection];
}

- (void)invoke:(NSString *)body arguments:(NSDictionary *)values {
    __weak BloodVoice *weak = self;
    [_view callAsyncJavaScript:body arguments:values inFrame:nil inContentWorld:_world
        completionHandler:^(id value, NSError *error) {
            (void)value;
            if (error && weak.phase < AudioClosed) [weak finish:AudioConnection];
        }];
}

- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation {
    if (_phase != AudioStarting || web != _view) return;
    _peerLoaded = YES;
    [self invoke:@"window.bloodCall.mute(muted); window.bloodCall.start()" arguments:@{@"muted": @(_muted)}];
}

- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (web == _view) [self finish:AudioConnection];
}

- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (web == _view) [self finish:AudioConnection];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    if (web == _view) [self finish:AudioConnection];
}

- (void)webView:(WKWebView *)web requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
        initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type
        decisionHandler:(void (^)(WKPermissionDecision))reply {
    BOOL grant = activeVoice == self && web == _view && _phase == AudioStarting && !_capturing &&
        type == WKMediaCaptureTypeMicrophone && frame.mainFrame && frame.webView == web &&
        _window && web.window == _window && trustedOrigin(origin) && trustedOrigin(frame.securityOrigin) &&
        [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio] == AVAuthorizationStatusAuthorized;
    if (grant) _capturing = YES;
    reply(grant ? WKPermissionDecisionGrant : WKPermissionDecisionDeny);
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    if (activeVoice != self || !_view || message.webView != _view ||
        !message.frameInfo.mainFrame || message.frameInfo.webView != _view ||
        ![message.name isEqual:@"voice"] || message.world != _world ||
        ![message.body isKindOfClass:NSDictionary.class]) return;
    if (!trustedOrigin(message.frameInfo.securityOrigin)) {
        [self finish:AudioConnection];
        return;
    }
    [self receive:message.body];
}

- (void)receive:(NSDictionary *)event {
    NSString *kind = event[@"type"];
    if ([kind isEqual:@"ended"]) {
        [self finish:reasonCode(event[@"reason"])];
    } else if ([kind isEqual:@"offer"] && _phase == AudioStarting) {
        NSString *value = event[@"sdp"];
        if (![value isKindOfClass:NSString.class] || ![value hasPrefix:@"v=0"] || value.length > sdpLimit) {
            [self finish:AudioConnection];
            return;
        }
        NSData *bytes = [value dataUsingEncoding:NSUTF8StringEncoding];
        if (!bytes.length || bytes.length > sdpLimit || memchr(bytes.bytes, 0, bytes.length)) {
            [self finish:AudioConnection];
            return;
        }
        _offer = bytes;
        _phase = AudioOffered;
    } else if ([kind isEqual:@"live"] && _phase == AudioConnecting) {
        _phase = AudioLive;
        _started = NSProcessInfo.processInfo.systemUptime;
    } else if ([kind isEqual:@"level"] && _phase == AudioLive) {
        _levels = meterValue(event[@"remote"]) << 16;
        if (!_muted) _levels |= meterValue(event[@"local"]);
    }
}

- (uint64_t)poll:(uint8_t *)buffer size:(uint64_t)size {
    if (!_window && _phase < AudioClosed) [self finish:AudioClosed];
    uint64_t result = (uint64_t)_phase << 32;
    if (_phase == AudioOffered && _offer) {
        if (!buffer || _offer.length > size) {
            [self finish:AudioConnection];
            return (uint64_t)_phase << 32;
        }
        [_offer getBytes:buffer length:_offer.length];
        result |= _offer.length;
        _offer = nil;
    } else if (_phase == AudioLive) result |= _levels;
    return result;
}

- (BOOL)answer:(NSString *)description {
    if (!_view || _phase != AudioOffered || _offer || ![description hasPrefix:@"v=0"]) return NO;
    _phase = AudioConnecting;
    [self invoke:@"window.bloodCall.accept(answer)" arguments:@{@"answer": description}];
    return YES;
}

- (BOOL)mute:(BOOL)muted {
    if (_phase < AudioStarting || _phase >= AudioClosed) return NO;
    _muted = muted;
    if (muted) _levels &= 0xffff0000;
    if (_view && _peerLoaded)
        [self invoke:@"window.bloodCall.mute(muted)" arguments:@{@"muted": @(muted)}];
    return YES;
}

- (uint64_t)controls {
    if (_phase >= AudioClosed) return 0;
    NSTimeInterval live = _started > 0 ? MAX(0, NSProcessInfo.processInfo.systemUptime - _started) : 0;
    [_pill updateLive:_phase == AudioLive muted:_muted elapsed:(uint64_t)live local:_levels & 65535 remote:_levels >> 16];
    uint64_t action = [_pill takeAction];
    if (action == 1) [self mute:!_muted];
    if (action == 2) [self finish:AudioClosed];
    if (action == 3) {
        [NSApp activate];
        if (_window.miniaturized) [_window deminiaturize:nil];
        [_window makeKeyAndOrderFront:nil];
    }
    return action;
}

- (void)finish:(AudioPhase)phase {
    if (_phase >= AudioClosed) return;
    _phase = phase;
    [_pill close];
    _pill = nil;
    _levels = 0;
    _offer = nil;
    WKWebView *web = _view;
    _view = nil;
    if (!web) return;
    WKUserContentController *content = web.configuration.userContentController;
    [content removeScriptMessageHandlerForName:@"voice" contentWorld:_world];
    [content removeAllUserScripts];
    web.UIDelegate = nil;
    web.navigationDelegate = nil;
    [web setMicrophoneCaptureState:WKMediaCaptureStateNone completionHandler:nil];
    [web callAsyncJavaScript:@"window.bloodCall?.stop()" arguments:nil inFrame:nil inContentWorld:_world completionHandler:nil];
    [web stopLoading];
    [web removeFromSuperview];
}

@end

static BOOL ownsVoice(uint64_t host, uint64_t generation) {
    return NSThread.isMainThread && host && generation && activeVoice.host == host && activeVoice.generation == generation;
}

static NSImage *portrait(const uint8_t *data, uint64_t size) {
    if (!data || size != 88 * 88 * 4) return nil;
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:nil
        pixelsWide:88 pixelsHigh:88 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES
        isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bitmapFormat:NSBitmapFormatAlphaNonpremultiplied
        bytesPerRow:352 bitsPerPixel:32];
    if (!bitmap.bitmapData) return nil;
    memcpy(bitmap.bitmapData, data, size);
    NSImage *image = [[NSImage alloc] initWithSize:NSMakeSize(44, 44)];
    [image addRepresentation:bitmap];
    return image;
}

static BOOL confirmCall(NSString *name) {
    NSAlert *alert = [NSAlert new];
    alert.messageText = [NSString stringWithFormat:@"Call %@?", name];
    alert.informativeText = @"Your microphone audio and up to 12 recent messages from this voice thread "
        @"go to OpenAI using your saved API key. Usage charges may apply. The voice assistant can "
        @"send messages to the bot. Starting a call replaces any other call to this bot.";
    [alert addButtonWithTitle:@"Cancel"];
    [alert addButtonWithTitle:@"Start Call"];
    alert.buttons[0].keyEquivalent = @"\r";
    return alert.runModal == NSAlertSecondButtonReturn;
}

uint64_t codevisor_call_controls(uint64_t host, uint64_t generation) {
    return ownsVoice(host, generation) ? [activeVoice controls] : 0;
}

uint64_t codevisor_call_start(uint64_t host, uint64_t generation, const uint8_t *bytes, uint64_t length,
                              const uint8_t *avatar, uint64_t size) {
    if (!NSThread.isMainThread || !host || !generation || activeVoice) return 0;
    NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
    if (!window.contentView || !window.visible || window.miniaturized || window.attachedSheet) return 0;
    if (![NSBundle.mainBundle objectForInfoDictionaryKey:@"NSMicrophoneUsageDescription"]) return 0;
    if (!bytes || !length || length > 8192 || memchr(bytes, 0, length)) return 0;
    NSData *data = [NSData dataWithBytes:bytes length:length];
    NSDictionary *label = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![label isKindOfClass:NSDictionary.class]) return 0;
    NSString *name = label[@"name"];
    if (![name isKindOfClass:NSString.class] || !name.length || name.length > 1024) return 0;
    if (!confirmCall(name)) return 2;
    if (!window.visible || window.miniaturized || activeVoice) return 0;
    BloodVoice *voice = [BloodVoice new];
    voice.host = host;
    voice.generation = generation;
    voice.window = window;
    voice.pill = [[BloodVoicePill alloc] initWithWindow:window name:name avatar:portrait(avatar, size) marks:label[@"marks"]];
    if (!voice.pill) return 0;
    activeVoice = voice;
    [voice.pill show];
    [voice begin];
    return 1;
}

uint64_t codevisor_call_poll(uint64_t host, uint64_t generation, uint8_t *buffer, uint64_t size) {
    if (!ownsVoice(host, generation)) return 0;
    return [activeVoice poll:buffer size:size];
}

uint64_t codevisor_call_answer(uint64_t host, uint64_t generation, const uint8_t *bytes, uint64_t size) {
    if (!ownsVoice(host, generation) || !bytes || !size || size > sdpLimit || memchr(bytes, 0, size)) return 0;
    return [activeVoice answer:[[NSString alloc] initWithBytes:bytes length:size encoding:NSUTF8StringEncoding]];
}

uint64_t codevisor_call_mute(uint64_t host, uint64_t generation, uint64_t muted) {
    if (!ownsVoice(host, generation) || muted > 1) return 0;
    return [activeVoice mute:muted != 0];
}

void codevisor_call_stop(uint64_t host, uint64_t generation) {
    if (!ownsVoice(host, generation)) return;
    [activeVoice finish:AudioClosed];
    activeVoice = nil;
}
