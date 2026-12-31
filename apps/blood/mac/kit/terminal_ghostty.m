#define BLOOD_TERMINAL_INTERNAL
#import "terminal_surface.h"
#include <string.h>
#include <strings.h>

static const NSUInteger inputLimit = 256 * 1024 + 12;
static const NSUInteger outputLimit = 8 * 1024 * 1024;
static const NSUInteger frameLimit = 8192;
static const NSUInteger chunkSize = 64 * 1024;
static const NSUInteger linkLimit = 8192;

static ghostty_app_t terminalApp;
static ghostty_config_t darkConfig;
static ghostty_config_t lightConfig;
static dispatch_source_t wakeups;

enum { Refresh = 1, Draw = 2, CursorChanged = 4 };
enum { BackgroundArgument = 1, ForegroundArgument = 2, PaletteArgument = 3 };

@interface BloodGhostty ()
- (void)request:(unsigned long)events;
- (void)changeCursor:(ghostty_action_mouse_shape_e)shape;
- (void)endLinkHover;
- (void)confirmLink:(ghostty_action_open_url_s)link;
- (void)appendInput:(const uint8_t *)bytes length:(size_t)length;
@end

static void wakeTerminal(void *context) {
    (void)context;
    dispatch_source_merge_data(wakeups, 1);
}

static BOOL webLink(const char *url, size_t length) {
    if (!url || !length || length > linkLimit) return NO;
    if (length > 7 && strncasecmp(url, "http://", 7) == 0) return YES;
    return length > 8 && strncasecmp(url, "https://", 8) == 0;
}

static bool handleAction(ghostty_app_t app, ghostty_target_s target, ghostty_action_s action) {
    if (action.tag == GHOSTTY_ACTION_OPEN_CONFIG) return true;
    if (action.tag == GHOSTTY_ACTION_OPEN_URL) {
        if (!NSThread.isMainThread || app != terminalApp || target.tag != GHOSTTY_TARGET_SURFACE) return true;
        ghostty_surface_t surface = target.target.surface;
        if (!surface) return true;
        BloodGhostty *terminal = (__bridge BloodGhostty *)ghostty_surface_userdata(surface);
        if (terminal.surface == surface) [terminal confirmLink:action.action.open_url];
        return true;
    }
    if (target.tag != GHOSTTY_TARGET_SURFACE || !target.target.surface) return false;
    if (action.tag != GHOSTTY_ACTION_RENDER && action.tag != GHOSTTY_ACTION_MOUSE_SHAPE &&
        action.tag != GHOSTTY_ACTION_MOUSE_OVER_LINK) return false;

    BloodGhostty *terminal = (__bridge BloodGhostty *)ghostty_surface_userdata(target.target.surface);
    if (action.tag == GHOSTTY_ACTION_RENDER) [terminal request:Draw];
    else if (action.tag == GHOSTTY_ACTION_MOUSE_SHAPE) [terminal changeCursor:action.action.mouse_shape];
    else {
        ghostty_action_mouse_over_link_s hover = action.action.mouse_over_link;
        if (!webLink(hover.url, hover.len)) [terminal endLinkHover];
    }
    return true;
}

static ghostty_clipboard_read_result_e refuseRead(void *context, ghostty_clipboard_e clipboard,
        void *state, const char *const *types, size_t count, bool list) {
    (void)context;
    (void)clipboard;
    (void)state;
    (void)types;
    (void)count;
    (void)list;
    return GHOSTTY_CLIPBOARD_READ_UNSUPPORTED;
}

static void denyRequest(void *context, const ghostty_clipboard_confirm_s *contents,
        void *state, ghostty_clipboard_request_e request) {
    (void)contents;
    (void)request;
    BloodGhostty *terminal = (__bridge BloodGhostty *)context;
    if (!terminal || !state) return;
    dispatch_block_t deny = ^{
        ghostty_surface_t surface = terminal.surface;
        if (surface) ghostty_surface_deny_clipboard_request(surface, state);
    };
    if (NSThread.isMainThread) deny();
    else dispatch_async(dispatch_get_main_queue(), deny);
}

static void ignoreWrite(void *context, ghostty_clipboard_e clipboard,
        const ghostty_clipboard_content_s *contents, size_t count, bool confirm) {
    (void)context;
    (void)clipboard;
    (void)contents;
    (void)count;
    (void)confirm;
}

static void ignoreClose(void *context, bool alive) {
    (void)context;
    (void)alive;
}

static void receiveInput(void *context, const uint8_t *bytes, size_t length) {
    @autoreleasepool {
        [(__bridge BloodGhostty *)context appendInput:bytes length:length];
    }
}

static void receiveResize(void *context, uint16_t columns, uint16_t rows, uint32_t width, uint32_t height) {
    (void)width;
    (void)height;
    if (columns && rows) [(__bridge BloodGhostty *)context request:Refresh];
}

static BOOL denied(ghostty_config_t config, const char *key) {
    const char *value = NULL;
    return ghostty_config_get(config, &value, key, strlen(key)) && value && strcmp(value, "deny") == 0;
}

static BOOL matchesFlag(ghostty_config_t config, const char *key, bool expected) {
    bool enabled = !expected;
    return ghostty_config_get(config, &enabled, key, strlen(key)) && enabled == expected;
}

static BOOL validConfig(ghostty_config_t config) {
    if (ghostty_config_diagnostics_count(config)) return NO;
    if (!matchesFlag(config, "config-default-files", false)) return NO;
    if (!matchesFlag(config, "desktop-notifications", false)) return NO;
    if (!denied(config, "clipboard-read") || !denied(config, "clipboard-write")) return NO;
    if (!matchesFlag(config, "link-url", true) || !matchesFlag(config, "link-osc8", false)) return NO;
    uint32_t images = UINT32_MAX;
    const char *key = "image-storage-limit";
    return ghostty_config_get(config, &images, key, strlen(key)) && images == 0;
}

static ghostty_config_t terminalConfig(void) {
    ghostty_config_t config = ghostty_config_new();
    if (!config) return NULL;
    ghostty_config_load_cli_args(config);
    ghostty_config_finalize(config);

    if (validConfig(config)) return config;
    ghostty_config_free(config);
    return NULL;
}

static BOOL prepareConfigs(void) {
    static char *arguments[] = {
        "blood",
        [BackgroundArgument] = "--background=1E1E1E",
        [ForegroundArgument] = "--foreground=FFFFFF",
        [PaletteArgument] = "--palette=0=#1E1E1E",
        "--palette=1=#ff7b72", "--palette=2=#7ee787", "--palette=3=#e3b341",
        "--palette=4=#79c0ff", "--palette=5=#d2a8ff", "--palette=6=#56d4dd", "--palette=7=#c9d1d9",
        "--palette=8=#8b949e", "--palette=9=#ffa198", "--palette=10=#aff5b4", "--palette=11=#f2cc60",
        "--palette=12=#a5d6ff", "--palette=13=#e2c5ff", "--palette=14=#b3f0ff", "--palette=15=#ffffff",
        "--config-default-files=false", "--font-size=11.7",
        "--minimum-contrast=4.5", "--window-padding-x=10", "--window-padding-y=8",
        "--cursor-color=cell-foreground", "--cursor-text=cell-background",
        "--clipboard-read=deny", "--clipboard-write=deny", "--copy-on-select=none",
        "--middle-click-action=ignore", "--right-click-action=ignore",
        "--image-storage-limit=0", "--link-url=true", "--link-osc8=false", "--link-previews=true",
        "--shell-integration=none", "--window-inherit-working-directory=false",
        "--desktop-notifications=false", "--title-report=false",
        "--keybind=clear", "--keybind=alt+left=esc:b", "--keybind=alt+right=esc:f", NULL
    };
    const size_t count = sizeof(arguments) / sizeof(arguments[0]) - 1;
    if (ghostty_init(count, arguments) != GHOSTTY_SUCCESS) return NO;
    darkConfig = terminalConfig();
    arguments[BackgroundArgument] = "--background=FFFFFF";
    arguments[ForegroundArgument] = "--foreground=000000";
    static char *light[] = {
        "--palette=0=#1f2328", "--palette=1=#b42332", "--palette=2=#176939", "--palette=3=#825300",
        "--palette=4=#0550ae", "--palette=5=#7832ac", "--palette=6=#046571", "--palette=7=#5c626c",
        "--palette=8=#626973", "--palette=9=#c51c30", "--palette=10=#087838", "--palette=11=#925f00",
        "--palette=12=#1060bb", "--palette=13=#8c3bb1", "--palette=14=#007481", "--palette=15=#ffffff"
    };
    memcpy(&arguments[PaletteArgument], light, sizeof(light));
    lightConfig = terminalConfig();
    return darkConfig && lightConfig;
}

static void observeApplication(void) {
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    NSOperationQueue *main = NSOperationQueue.mainQueue;
    NSArray *focusEvents = @[NSApplicationDidBecomeActiveNotification, NSApplicationDidResignActiveNotification];
    for (NSNotificationName name in focusEvents) {
        [center addObserverForName:name object:NSApp queue:main usingBlock:^(NSNotification *note) {
            ghostty_app_set_focus(terminalApp, [note.name isEqual:NSApplicationDidBecomeActiveNotification]);
        }];
    }
    [center addObserverForName:NSTextInputContextKeyboardSelectionDidChangeNotification
        object:nil queue:main usingBlock:^(NSNotification *note) {
            (void)note;
            ghostty_app_keyboard_changed(terminalApp);
        }];
    ghostty_app_set_focus(terminalApp, NSApp.isActive);
    ghostty_app_keyboard_changed(terminalApp);
}

static ghostty_app_t createApp(void) {
    wakeups = dispatch_source_create(DISPATCH_SOURCE_TYPE_DATA_OR, 0, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(wakeups, ^{
        if (terminalApp) ghostty_app_tick(terminalApp);
    });
    dispatch_activate(wakeups);
    const ghostty_runtime_config_s runtime = {
        .supports_selection_clipboard = false,
        .wakeup_cb = wakeTerminal,
        .action_cb = handleAction,
        .read_clipboard_cb = refuseRead,
        .confirm_read_clipboard_cb = denyRequest,
        .write_clipboard_cb = ignoreWrite,
        .close_surface_cb = ignoreClose
    };
    return ghostty_app_new(&runtime, darkConfig);
}

static void prepareApp(void) {
    if (prepareConfigs()) terminalApp = createApp();
    if (terminalApp) {
        observeApplication();
        return;
    }
    if (wakeups) dispatch_source_cancel(wakeups);
    if (darkConfig) ghostty_config_free(darkConfig);
    if (lightConfig) ghostty_config_free(lightConfig);
    darkConfig = lightConfig = NULL;
}

static NSUInteger completePrefix(const uint8_t *bytes, NSUInteger count) {
    if (!count) return 0;
    NSUInteger start = count - 1;
    while (start && (bytes[start] & 0xC0) == 0x80 && count - start < 4) start--;
    uint8_t lead = bytes[start];
    if (lead < 0xC2 || lead > 0xF4) return count;
    NSUInteger width = 2 + (lead >= 0xE0) + (lead >= 0xF0);
    return count - start < width ? start : count;
}

@implementation BloodGhostty {
    dispatch_queue_t _writer;
    dispatch_source_t _events;
    ghostty_action_mouse_shape_e _shape;
    BOOL _acceptingLink;
    NSData *_pendingLink;
    NSMutableData *_input;
    NSUInteger _clearAfter;
    NSUInteger _queuedBytes;
    NSUInteger _queuedFrames;
    BOOL _overflow;
    ghostty_config_t _config;
}

+ (BOOL)prepare {
    if (!NSThread.isMainThread) return NO;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ prepareApp(); });
    return terminalApp != NULL;
}

- (instancetype)initWithCanvas:(NSView *)canvas dark:(BOOL)dark {
    if (!(self = [super init])) return nil;
    if (!terminalApp || !canvas.window) return nil;
    _canvas = canvas;
    _shape = GHOSTTY_MOUSE_SHAPE_TEXT;
    _input = [NSMutableData data];
    dispatch_queue_attr_t priority = dispatch_queue_attr_make_with_qos_class(
        DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0);
    _writer = dispatch_queue_create("dev.codevisor.blood.terminal.output", priority);
    _events = dispatch_source_create(DISPATCH_SOURCE_TYPE_DATA_OR, 0, 0, dispatch_get_main_queue());
    __weak BloodGhostty *weak = self;
    dispatch_source_set_event_handler(_events, ^{ [weak render]; });
    dispatch_activate(_events);

    ghostty_surface_config_s config = ghostty_surface_config_new();
    config.platform_tag = GHOSTTY_PLATFORM_MACOS;
    config.platform.macos.nsview = (__bridge void *)canvas;
    config.userdata = (__bridge void *)self;
    config.backend = GHOSTTY_SURFACE_IO_BACKEND_HOST_MANAGED;
    config.receive_userdata = config.userdata;
    config.receive_buffer = receiveInput;
    config.receive_resize = receiveResize;
    config.scale_factor = canvas.window.backingScaleFactor;
    config.wait_after_command = true;
    _surface = ghostty_surface_new(terminalApp, &config);
    if (!_surface) {
        dispatch_source_cancel(_events);
        return nil;
    }
    [self setDark:dark];
    return self;
}

- (void)setDark:(BOOL)dark {
    ghostty_config_t config = dark ? darkConfig : lightConfig;
    if (!_surface || _config == config) return;
    if (_config || config != darkConfig) ghostty_surface_update_config(_surface, config);
    _config = config;
    ghostty_surface_set_color_scheme(_surface, dark ? GHOSTTY_COLOR_SCHEME_DARK : GHOSTTY_COLOR_SCHEME_LIGHT);
    [self request:Refresh];
}

- (void)request:(unsigned long)events {
    dispatch_source_merge_data(_events, events);
}

- (void)changeCursor:(ghostty_action_mouse_shape_e)shape {
    @synchronized (self) {
        _shape = shape;
    }
    [self request:CursorChanged];
}

- (void)endLinkHover {
    @synchronized (self) {
        if (_shape != GHOSTTY_MOUSE_SHAPE_POINTER) return;
        _shape = GHOSTTY_MOUSE_SHAPE_TEXT;
    }
    [self request:CursorChanged];
}

- (void)releaseCommandClick:(ghostty_input_mods_e)mods {
    _acceptingLink = YES;
    ghostty_surface_mouse_button(_surface, GHOSTTY_MOUSE_RELEASE, GHOSTTY_MOUSE_LEFT, mods);
    _acceptingLink = NO;
}

- (void)confirmLink:(ghostty_action_open_url_s)link {
    if (!_acceptingLink || _pendingLink) return;
    if (link.kind != GHOSTTY_ACTION_OPEN_URL_KIND_TEXT && link.kind != GHOSTTY_ACTION_OPEN_URL_KIND_UNKNOWN) return;
    if (!webLink(link.url, link.len) || memchr(link.url, 0, link.len)) return;
    if (![[NSString alloc] initWithBytes:link.url length:link.len encoding:NSUTF8StringEncoding]) return;
    _pendingLink = [NSData dataWithBytes:link.url length:link.len];
}

- (NSData *)takeLink {
    NSData *link = _pendingLink;
    _pendingLink = nil;
    return link;
}

- (NSCursor *)cursor {
    ghostty_action_mouse_shape_e shape;
    @synchronized (self) {
        shape = _shape;
    }
    switch (shape) {
        case GHOSTTY_MOUSE_SHAPE_POINTER: return NSCursor.pointingHandCursor;
        case GHOSTTY_MOUSE_SHAPE_GRAB: return NSCursor.openHandCursor;
        case GHOSTTY_MOUSE_SHAPE_GRABBING: return NSCursor.closedHandCursor;
        case GHOSTTY_MOUSE_SHAPE_CROSSHAIR: return NSCursor.crosshairCursor;
        case GHOSTTY_MOUSE_SHAPE_NOT_ALLOWED: return NSCursor.operationNotAllowedCursor;
        case GHOSTTY_MOUSE_SHAPE_COL_RESIZE: return NSCursor.columnResizeCursor;
        case GHOSTTY_MOUSE_SHAPE_ROW_RESIZE: return NSCursor.rowResizeCursor;
        case GHOSTTY_MOUSE_SHAPE_DEFAULT: return NSCursor.arrowCursor;
        default: return NSCursor.IBeamCursor;
    }
}

- (void)render {
    if (!_surface) return;
    unsigned long events = dispatch_source_get_data(_events);
    if (events & CursorChanged) [_canvas.window invalidateCursorRectsForView:_canvas.superview];
    if (events & Refresh) ghostty_surface_refresh(_surface);
    if (events & Draw) ghostty_surface_draw(_surface);
}

- (BOOL)overflow {
    @synchronized (self) {
        return _overflow;
    }
}

- (void)receiveBytes:(NSData *)data replay:(BOOL)replay {
    if (!data.length) return;
    @synchronized (self) {
        if (!_surface || _overflow) return;
        if (data.length > outputLimit - _queuedBytes || _queuedFrames >= frameLimit) {
            _overflow = YES;
            return;
        }
        NSData *frame = [[NSData alloc] initWithBytes:data.bytes length:data.length];
        _queuedBytes += frame.length;
        _queuedFrames++;
        dispatch_async(_writer, ^{ [self writeFrame:frame replay:replay]; });
    }
}

- (void)writeFrame:(NSData *)frame replay:(BOOL)replay {
    const uint8_t *bytes = frame.bytes;
    for (NSUInteger offset = 0; offset < frame.length; offset += chunkSize) {
        ghostty_surface_t surface;
        @synchronized (self) {
            if (!_surface || _overflow) break;
            surface = _surface;
        }
        NSUInteger count = MIN(chunkSize, frame.length - offset);
        if (replay) ghostty_surface_write_buffer_replay(surface, bytes + offset, count);
        else ghostty_surface_write_buffer(surface, bytes + offset, count);
    }
    @synchronized (self) {
        _queuedBytes -= frame.length;
        _queuedFrames--;
    }
    [self request:Refresh];
}

- (void)appendInput:(const uint8_t *)bytes length:(size_t)length {
    if (!bytes || !length) return;
    @synchronized (self) {
        if (!_input || _overflow) return;
        if (length > inputLimit - _input.length) {
            _overflow = YES;
            return;
        }
        [_input appendBytes:bytes length:length];
    }
}

- (BOOL)clearShortcut:(NSEvent *)event {
    if (event.type != NSEventTypeKeyDown ||
        (event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask) != NSEventModifierFlagCommand ||
        ![event.charactersIgnoringModifiers isEqual:@"k"]) return NO;
    @synchronized (self) {
        if (_input && !_overflow && !event.isARepeat && !_clearAfter) _clearAfter = 1 + _input.length;
    }
    return YES;
}

- (void)cancelClear {
    @synchronized (self) { _clearAfter = 0; }
}

- (BOOL)takeClear {
    @synchronized (self) {
        if (_clearAfter != 1 || !_input || _overflow) return NO;
        _clearAfter = 0;
        return YES;
    }
}

- (void)finishInput {
    @synchronized (self) { _input = nil; _clearAfter = 0; }
}

- (NSData *)takeInput:(NSUInteger)limit {
    @synchronized (self) {
        if (_overflow || !_input.length || !limit) return [NSData data];
        if (_clearAfter) limit = MIN(limit, _clearAfter - 1);
        if (!limit) return [NSData data];
        NSUInteger count = completePrefix(_input.bytes, MIN(limit, _input.length));
        if (_clearAfter) _clearAfter -= count;
        NSRange range = NSMakeRange(0, count);
        NSData *data = [_input subdataWithRange:range];
        [_input replaceBytesInRange:range withBytes:NULL length:0];
        return data;
    }
}

- (void)pasteText:(NSString *)text {
    NSUInteger length = [text lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
    if (!_surface || !length) return;
    const NSUInteger framing = sizeof("\033[200~\033[201~") - 1;
    @synchronized (self) {
        if (!_input || _overflow) return;
        if (length > inputLimit - framing || length + framing > inputLimit - _input.length) {
            NSBeep();
            return;
        }
    }
    ghostty_surface_text(_surface, text.UTF8String, length);
}

- (void)close {
    ghostty_surface_t surface;
    @synchronized (self) {
        if (!_surface) return;
        surface = _surface;
        _surface = NULL;
        _pendingLink = nil;
        _input = nil;
    }
    dispatch_source_cancel(_events);
    dispatch_async(_writer, ^{
        dispatch_async(dispatch_get_main_queue(), ^{
            ghostty_surface_free(surface);
            self->_canvas = nil;
        });
    });
}
@end
