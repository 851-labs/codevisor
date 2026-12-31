#import "kit/voice_audio.m"
#include <assert.h>

void *blood_mac_nswindow(uint64_t host) {
    (void)host;
    return NULL;
}

@interface SilentLine : BloodVoice
@property(nonatomic) BOOL loaded;
@property(nonatomic) BOOL forwarded;
@end

@implementation SilentLine

- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation {
    [super webView:web didFinishNavigation:navigation];
    assert([self mute:YES]);
    assert(self.forwarded);
}

- (void)invoke:(NSString *)body arguments:(NSDictionary *)values {
    if (self.loaded) {
        if (self.phase == AudioStarting && [values[@"muted"] boolValue]) self.forwarded = YES;
        [super invoke:body arguments:values];
        return;
    }
    self.loaded = YES;
    NSString *setup =
        @"if (!window.isSecureContext || !navigator.mediaDevices || !window.RTCPeerConnection) throw Error('Voice unavailable');"
        @"window.silent = new AudioContext();"
        @"const stream = silent.createMediaStreamDestination().stream;"
        @"const stub = { value: async () => stream };"
        @"Object.defineProperty(navigator.mediaDevices,'getUserMedia',stub);"
        @"if (navigator.mediaDevices.getUserMedia !== stub.value) throw Error('Unstubbed');";
    [super invoke:[setup stringByAppendingString:body] arguments:values];
}

- (void)webView:(WKWebView *)web requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
        initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type
        decisionHandler:(void (^)(WKPermissionDecision))reply {
    reply(WKPermissionDecisionDeny);
    abort();
}

@end

static void PacketTests(NSWindow *window) {
    assert(!codevisor_call_start(0, 7, NULL, 0, NULL, 0));
    assert(!codevisor_call_start(8, 0, NULL, 0, NULL, 0));
    assert(!codevisor_call_start(8, 7, NULL, 0, NULL, 0));
    uint8_t bytes[512];
    BloodVoice *line = [BloodVoice new];
    activeVoice = line;
    line.phase = AudioStarting;
    line.host = 8;
    line.generation = 7;
    line.window = window;
    assert(!codevisor_call_start(8, 7, NULL, 0, NULL, 0));
    assert(!codevisor_call_poll(8, 9, bytes, sizeof bytes));
    assert(!codevisor_call_poll(9, 7, bytes, sizeof bytes));
    assert(codevisor_call_poll(8, 7, bytes, sizeof bytes) >> 32 == AudioStarting);
    codevisor_call_stop(9, 7);
    codevisor_call_stop(8, 8);
    assert(activeVoice == line);
    [line receive:@{@"type": @"live"}];
    assert(line.phase == AudioStarting);
    NSString *value = @"v=0\r\ns=synthetic\r\n";
    [line receive:@{@"type": @"offer", @"sdp": value}];
    [line receive:@{@"type": @"offer", @"sdp": @"v=0 duplicate"}];
    assert(!codevisor_call_answer(8, 7, bytes, 0));
    uint64_t result = codevisor_call_poll(8, 7, bytes, sizeof bytes);
    assert(result >> 32 == AudioOffered);
    assert((uint32_t)result == value.length);
    assert(memcmp(bytes, value.UTF8String, value.length) == 0);
    assert((uint32_t)codevisor_call_poll(8, 7, bytes, sizeof bytes) == 0);
    assert(codevisor_call_mute(8, 7, 1));
    assert(codevisor_call_mute(8, 7, 0));
    line.phase = AudioConnecting;
    [line receive:@{@"type": @"level", @"local": @1.0}];
    [line receive:@{@"type": @"live"}];
    assert(line.phase == AudioLive);
    assert((uint32_t)codevisor_call_poll(8, 7, bytes, sizeof bytes) == 0);
    [line receive:@{@"type": @"level", @"local": @0.75, @"remote": @0.125}];
    result = codevisor_call_poll(8, 7, bytes, sizeof bytes);
    assert((uint16_t)result == 750 && (uint16_t)(result >> 16) == 125);
    [line receive:@{@"type": @"level", @"local": @(NAN), @"remote": @1.5}];
    assert((uint32_t)codevisor_call_poll(8, 7, bytes, sizeof bytes) == 0);
    assert(!codevisor_call_mute(8, 7, 2));
    [line receive:@{@"type": @"ended", @"reason": @"timeout"}];
    assert(line.phase == AudioTimeout);
    [line receive:@{@"type": @"live"}];
    assert(line.phase == AudioTimeout);
    codevisor_call_stop(8, 7);
    assert(!activeVoice);
    line.phase = AudioStarting;
    [line receive:@{@"type": @"offer", @"sdp": value}];
    assert([line poll:bytes size:1] >> 32 == AudioConnection);
    line.phase = AudioStarting;
    [line receive:@{@"type": @"offer", @"sdp": @"invalid"}];
    assert(line.phase == AudioConnection);
}

static void LocalPeerTest(NSWindow *window) {
    SilentLine *line = [SilentLine new];
    line.host = 8;
    line.generation = 7;
    line.window = window;
    line.phase = AudioStarting;
    activeVoice = line;
    [line loadPeer];
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:15.0];
    while (line.phase == AudioStarting && deadline.timeIntervalSinceNow > 0) {
        @autoreleasepool {
            [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
        }
    }
    if (line.phase != AudioOffered) {
        fprintf(stderr, "Silent offer failed, loaded=%d phase=%d\n", line.loaded, line.phase);
        exit(1);
    }
    uint8_t offer[131072];
    uint32_t size = (uint32_t)codevisor_call_poll(8, 7, offer, sizeof offer);
    NSString *sdp = [[NSString alloc] initWithBytes:offer length:size encoding:NSUTF8StringEncoding];
    assert([sdp hasPrefix:@"v=0"] && [sdp containsString:@"m=audio "]);
    assert([sdp containsString:@"m=application "] && ![sdp containsString:@"m=video "]);
    line.phase = AudioLive;
    assert(codevisor_call_mute(8, 7, 1));
    [line receive:@{@"type": @"level", @"local": @1.0, @"remote": @0.2}];
    assert((uint32_t)codevisor_call_poll(8, 7, offer, sizeof offer) == (200u << 16));
    assert(codevisor_call_mute(8, 7, 0));
    codevisor_call_stop(8, 7);
    assert(!activeVoice && line.phase == AudioClosed);
    assert(window.contentView.subviews.count == 0);
    puts("Isolated WebKit peer produced a silent audio and data offer");
}

int main(int argc, char **argv) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 320, 260)
            styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        PacketTests(window);
        if (argc == 2 && strcmp(argv[1], "--peer") == 0) LocalPeerTest(window);
        puts("Voice state passed");
    }
    return 0;
}
