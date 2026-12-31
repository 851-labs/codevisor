#import "native_marks.h"
#include <stdint.h>

extern void *blood_mac_nswindow(uint64_t host);
extern void codevisor_clear_panel_help(uint64_t host);
extern uint64_t blood_ui_set_visible(uint64_t host, uint64_t visible);
extern uint64_t blood_ui_set_dock_icon_visible(uint64_t host, uint64_t visible);

enum {
    PermissionFullDiskAccess = 1,
    PermissionScreenRecording = 2,
    PermissionAccessibility = 3,
    PermissionNotifications = 4,
    PermissionLocalNetwork = 5
};

enum {
    SettingsIdle = 0,
    SettingsOpen = 1,
    SettingsBlocked = 2
};

@interface CodevisorMenuHost : NSObject
@property(nonatomic, readonly) uint64_t host;
@property(nonatomic, weak, readonly) NSWindow *window;
- (instancetype)initWithWindow:(NSWindow *)window host:(uint64_t)host;
- (void)configureMenuWithIcon:(NSImage *)icon;
- (BOOL)setMenuBarEnabled:(BOOL)enabled;
- (void)showWindow:(id)sender;
- (uint64_t)consumeSettingsIntent;
- (void)detach;
@end

static CodevisorMenuHost *menuOwner;
static CodevisorMenuHost *menuForHost(uint64_t host, BOOL create);
static NSWindow *menuWindow(uint64_t host);
static NSString *permissionPane(uint64_t which);
static void activateApplication(void);

static BOOL settingsBlocked(NSWindow *window) {
    NSWindow *key = NSApp.keyWindow;
    if (!window || NSApp.modalWindow || window.attachedSheet || key.isSheet || key.attachedSheet) return YES;
    id responder = (key ?: window).firstResponder;
    return [responder respondsToSelector:@selector(hasMarkedText)] && [responder hasMarkedText];
}

#ifndef CODEVISOR_INSTALLED
uint64_t codevisor_device_reset(uint64_t choice) {
    (void)choice;
    return 0;
}

uint64_t codevisor_login_item(uint64_t requested) {
    (void)requested;
    return 0;
}
#endif

uint64_t codevisor_menu_bar(uint64_t host, uint64_t enabled) {
    @autoreleasepool {
        if (enabled > 1 || !NSThread.isMainThread) return 0;
        if (!enabled && !menuOwner) return menuWindow(host) != nil;
        return [menuForHost(host, YES) setMenuBarEnabled:enabled != 0];
    }
}

uint64_t codevisor_settings_intent(uint64_t host) {
    @autoreleasepool {
        return [menuForHost(host, NO) consumeSettingsIntent];
    }
}

void codevisor_configure_menu(uint64_t host, const uint8_t *path, uint64_t length) {
    @autoreleasepool {
        CodevisorMenuHost *owner = menuForHost(host, YES);
        if (!owner) return;
        [owner configureMenuWithIcon:nativeMarkImage(path, length, 18)];
    }
}

void codevisor_release_menu(uint64_t host) {
    @autoreleasepool {
        codevisor_clear_panel_help(host);
        [menuForHost(host, NO) detach];
    }
}

void codevisor_reopen_main(uint64_t host) {
    @autoreleasepool {
        if (!NSThread.isMainThread || NSApp.modalWindow) return;
        [menuForHost(host, NO) showWindow:nil];
    }
}

void codevisor_focus_after_settings(uint64_t host, uint64_t panel) {
    @autoreleasepool {
        NSWindow *window = menuWindow(host);
        NSWindow *settings = menuWindow(panel);
        if (!settings || !window || settings == window) return;
        if (!NSApp.isActive || NSApp.isHidden || !window.isVisible || window.isMiniaturized) return;
        if (!settings.isKeyWindow || settingsBlocked(window)) return;
        [window makeKeyAndOrderFront:nil];
    }
}

uint64_t codevisor_open_permission(uint64_t which) {
    @autoreleasepool {
        if (!NSThread.isMainThread) return 0;
        NSString *pane = permissionPane(which);
        if (!pane) return 0;
        NSURL *url = [NSURL URLWithString:pane];
        if (!url) return 0;
        return [NSWorkspace.sharedWorkspace openURL:url];
    }
}

uint64_t codevisor_confirm_exit(uint64_t host, uint64_t reason) {
    @autoreleasepool {
        if (!NSThread.isMainThread || !NSApp || NSApp.modalWindow) return 0;
        NSAlert *alert = [[NSAlert alloc] init];
        alert.alertStyle = NSAlertStyleWarning;
        if (reason == 4) {
            alert.messageText = @"Close this window?";
            [alert addButtonWithTitle:@"Close"];
        } else if (reason == 3) {
            alert.messageText = @"Discard unsaved changes?";
            alert.informativeText = @"Quitting discards unsaved draft changes, quotes and unsaved file edits.";
            [alert addButtonWithTitle:@"Discard and Quit"].keyEquivalent = @"";
        } else if (reason == 2) {
            alert.messageText = @"Discard unsaved file changes?";
            alert.informativeText = @"Use Save a Copy in File Actions to keep your edits before quitting.";
            [alert addButtonWithTitle:@"Discard and Quit"].keyEquivalent = @"";
        } else {
            alert.messageText = reason == 1 ? @"Close this working chat?" : @"Quit Codevisor Blood?";
            if (reason == 1) alert.informativeText = @"The chat will keep running on the machine.";
            [alert addButtonWithTitle:reason == 1 ? @"Close Window" : @"Quit"];
        }
        NSButton *cancel = [alert addButtonWithTitle:@"Cancel"];
        cancel.keyEquivalent = @"\033";
        cancel.keyEquivalentModifierMask = 0;

        activateApplication();
        if ([alert runModal] == NSAlertFirstButtonReturn) return 1;
        NSWindow *window = menuWindow(host);
        if (NSApp.isActive && !NSApp.isHidden && window.isVisible && !window.isMiniaturized &&
            !window.attachedSheet && (!NSApp.keyWindow || NSApp.keyWindow == alert.window)) {
            [window makeKeyAndOrderFront:nil];
        }
        return 0;
    }
}

static NSString *permissionPane(uint64_t which) {
    switch (which) {
        case PermissionFullDiskAccess:
            return @"x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";
        case PermissionScreenRecording:
            return @"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
        case PermissionAccessibility:
            return @"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
        case PermissionLocalNetwork:
            return @"x-apple.systempreferences:com.apple.preference.security";
        case PermissionNotifications:
            if (@available(macOS 13.0, *)) {
                NSString *base = @"x-apple.systempreferences:com.apple.Notifications-Settings.extension";
                NSString *identifier = NSBundle.mainBundle.bundleIdentifier;
                if (!identifier.length) return base;
                NSString *encoded = [identifier stringByAddingPercentEncodingWithAllowedCharacters:NSCharacterSet.alphanumericCharacterSet];
                return [base stringByAppendingFormat:@"?id=%@", encoded];
            }
            return @"x-apple.systempreferences:com.apple.preference.notifications";
        default:
            return nil;
    }
}

static NSWindow *menuWindow(uint64_t host) {
    if (!host || !NSThread.isMainThread) return nil;
    NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
    if ([window isKindOfClass:NSPanel.class]) return nil;
    return window;
}

static CodevisorMenuHost *menuForHost(uint64_t host, BOOL create) {
    if (!host || !NSThread.isMainThread) return nil;
    if (menuOwner && menuOwner.host != host) return nil;
    if (!create) return menuOwner;

    NSWindow *window = menuWindow(host);
    if (!window) return nil;
    if (!menuOwner) return [[CodevisorMenuHost alloc] initWithWindow:window host:host];
    if (menuOwner.window != window) return nil;
    return menuOwner;
}

static void activateApplication(void) {
    if (NSApp.isHidden) [NSApp unhide:nil];
    if (NSApp.isActive) return;
    if (@available(macOS 14.0, *)) {
        [NSApp activate];
    } else {
        [NSApp activateIgnoringOtherApps:YES];
    }
}

static NSArray<NSWindow *> *windowsToKeepVisible(void) {
    NSMutableArray<NSWindow *> *windows = [NSMutableArray array];
    for (NSWindow *window in NSApp.orderedWindows) {
        if (!(window.styleMask & NSWindowStyleMaskTitled)) continue;
        if ([window isKindOfClass:NSPanel.class]) continue;
        if (!window.isVisible || window.isMiniaturized || !window.canHide) continue;
        [windows addObject:window];
    }
    return windows;
}

static BOOL applyDockPolicy(uint64_t host, BOOL visible) {
    NSApplicationActivationPolicy policy = visible
        ? NSApplicationActivationPolicyRegular : NSApplicationActivationPolicyAccessory;
    BOOL changed = blood_ui_set_dock_icon_visible(host, visible);
    if (changed && NSApp.activationPolicy == policy) return YES;

    if (!visible) blood_ui_set_dock_icon_visible(host, 1);
    if (NSApp.activationPolicy != NSApplicationActivationPolicyRegular) {
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    }
    return NSApp.activationPolicy == policy;
}

static BOOL setDockVisible(uint64_t host, BOOL visible) {
    NSArray<NSWindow *> *windows = windowsToKeepVisible();
    NSWindow *key = NSApp.keyWindow;
    BOOL keepKey = key && [windows containsObject:key] && NSApp.isActive;
    for (NSWindow *window in windows) window.canHide = NO;
    BOOL changed = applyDockPolicy(host, visible);

    for (NSWindow *window in windows.reverseObjectEnumerator) {
        window.canHide = YES;
        if (!window.isVisible) [window orderFront:nil];
    }
    BOOL lostFocus = !key.isKeyWindow || !NSApp.isActive || NSApp.isHidden;
    if (keepKey && lostFocus) {
        activateApplication();
        [key makeKeyAndOrderFront:nil];
    }
    return changed;
}

@implementation CodevisorMenuHost {
    NSMenuItem *_settingsItem;
    NSMenuItem *_showItem;
    NSMenuItem *_windowSeparator;
    NSMenuItem *_separator;
    NSStatusItem *_statusItem;
    NSImage *_statusIcon;
    BOOL _settingsRequested;
    BOOL _dockScheduled;
}

- (instancetype)initWithWindow:(NSWindow *)window host:(uint64_t)host {
    self = [super init];
    if (!self) return nil;
    _window = window;
    _host = host;
    return self;
}

- (void)attach {
    if (menuOwner == self) return;
    menuOwner = self;
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserver:self selector:@selector(windowWillClose:)
        name:NSWindowWillCloseNotification object:nil];
    for (NSNotificationName name in @[NSWindowDidChangeOcclusionStateNotification,
                                      NSWindowDidBecomeKeyNotification,
                                      NSWindowDidMiniaturizeNotification,
                                      NSWindowDidDeminiaturizeNotification,
                                      NSApplicationDidBecomeActiveNotification]) {
        [center addObserver:self selector:@selector(scheduleDockUpdate:) name:name object:nil];
    }
}

- (BOOL)updateDock {
    BOOL visible = NO;
    for (NSWindow *window in NSApp.windows) {
        if (!(window.styleMask & NSWindowStyleMaskTitled) || [window isKindOfClass:NSPanel.class]) continue;
        if (window.isVisible || window.isMiniaturized) {
            visible = YES;
            break;
        }
    }
    NSApplicationActivationPolicy wanted = visible
        ? NSApplicationActivationPolicyRegular : NSApplicationActivationPolicyAccessory;
    return NSApp.activationPolicy == wanted || setDockVisible(_host, visible);
}

- (void)scheduleDockUpdate:(NSNotification *)notification {
    if (!_statusItem || _dockScheduled) return;
    _dockScheduled = YES;
    dispatch_async(dispatch_get_main_queue(), ^{
        self->_dockScheduled = NO;
        if (menuOwner == self && self->_statusItem) [self updateDock];
    });
}

- (void)configureMenuWithIcon:(NSImage *)icon {
    [self attach];
    NSMenu *windows = NSApp.windowsMenu;
    if (windows && _showItem.menu != windows) {
        [self removeWindowItem];
        _showItem = [[NSMenuItem alloc] initWithTitle:@"Show Codevisor Blood" action:@selector(showWindow:) keyEquivalent:@""];
        _showItem.target = self;
        _windowSeparator = NSMenuItem.separatorItem;
        [windows insertItem:_showItem atIndex:0];
        [windows insertItem:_windowSeparator atIndex:1];
    }
    if (icon) {
        icon.accessibilityDescription = @"Codevisor Blood";
        _statusIcon = icon;
        _statusItem.button.image = icon;
    }

    NSMenuItem *application = NSApp.mainMenu.itemArray.firstObject;
    NSMenu *menu = application.submenu;
    if (!menu || _settingsItem.menu == menu) return;
    [self removeSettingsItem];

    _settingsItem = [[NSMenuItem alloc] initWithTitle:@"Settings…" action:@selector(requestSettings:)
                                        keyEquivalent:@","];
    _settingsItem.keyEquivalentModifierMask = NSEventModifierFlagCommand;
    _settingsItem.target = self;
    _separator = NSMenuItem.separatorItem;
    [menu insertItem:_settingsItem atIndex:0];
    [menu insertItem:_separator atIndex:1];
}

- (void)removeWindowItem {
    [_showItem.menu removeItem:_showItem];
    [_windowSeparator.menu removeItem:_windowSeparator];
    _showItem = nil;
    _windowSeparator = nil;
}

- (void)removeSettingsItem {
    [_settingsItem.menu removeItem:_settingsItem];
    [_separator.menu removeItem:_separator];
    _settingsItem = nil;
    _separator = nil;
}

- (NSMenu *)statusMenu {
    NSMenu *menu = [[NSMenu alloc] initWithTitle:@"Codevisor Blood"];
    [menu addItemWithTitle:@"Show Codevisor Blood" action:@selector(showWindow:) keyEquivalent:@""].target = self;
    [menu addItemWithTitle:@"Settings…" action:@selector(requestSettings:) keyEquivalent:@""].target = self;
    [menu addItem:NSMenuItem.separatorItem];
    [menu addItemWithTitle:@"Quit Codevisor Blood" action:@selector(terminate:) keyEquivalent:@"q"].target = NSApp;
    return menu;
}

- (BOOL)installStatusItem {
    if (!_statusIcon) return NO;
    NSStatusItem *item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
    if (!item) return NO;
    item.button.image = _statusIcon;
    item.button.accessibilityLabel = @"Codevisor Blood";
    item.button.toolTip = @"Codevisor Blood";
    item.menu = [self statusMenu];
    if (!item.button || !item.isVisible) {
        [NSStatusBar.systemStatusBar removeStatusItem:item];
        return NO;
    }
    _statusItem = item;
    return YES;
}

- (void)removeStatusItem {
    if (!_statusItem) return;
    _statusItem.menu = nil;
    [NSStatusBar.systemStatusBar removeStatusItem:_statusItem];
    _statusItem = nil;
}

- (BOOL)setMenuBarEnabled:(BOOL)enabled {
    if (enabled == (_statusItem != nil)) return YES;
    if (!enabled) return [self disableMenuBar];

    if (NSApp.activationPolicy != NSApplicationActivationPolicyRegular) return NO;
    if (![self installStatusItem]) return NO;
    if (![self updateDock]) {
        [self removeStatusItem];
        return NO;
    }
    [self attach];
    return YES;
}

- (BOOL)disableMenuBar {
    if (!setDockVisible(_host, YES)) return NO;
    if (![self restoreHiddenWindow]) {
        [self updateDock];
        return NO;
    }
    [self removeStatusItem];
    return YES;
}

- (BOOL)restoreHiddenWindow {
    NSWindow *window = _window;
    if (!window) return NO;
    if (window.isVisible || window.isMiniaturized || NSApp.isHidden) return YES;

    NSWindow *key = NSApp.keyWindow;
    if (!blood_ui_set_visible(_host, 1)) return NO;
    if (key != window && key.isVisible) [key makeKeyAndOrderFront:nil];
    return window.isVisible;
}

- (void)showWindow:(id)sender {
    NSWindow *window = _window;
    if (!window || window != menuWindow(_host)) return;
    activateApplication();
    if (window.isMiniaturized) [window deminiaturize:sender];
    if (!blood_ui_set_visible(_host, 1)) return;
    if (!window.isKeyWindow) [window makeKeyAndOrderFront:sender];
}

- (void)requestSettings:(id)sender {
    _settingsRequested = !settingsBlocked(_window);
}

- (uint64_t)consumeSettingsIntent {
    BOOL requested = _settingsRequested;
    _settingsRequested = NO;
    if (settingsBlocked(_window)) return SettingsBlocked;
    return requested ? SettingsOpen : SettingsIdle;
}

- (void)windowWillClose:(NSNotification *)notification {
    if (notification.object == _window) [self detach];
    else [self scheduleDockUpdate:notification];
}

- (void)detach {
    [NSNotificationCenter.defaultCenter removeObserver:self];
    [self removeWindowItem];
    [self removeSettingsItem];
    if (_statusItem) {
        applyDockPolicy(_host, YES);
        [self removeStatusItem];
    }
    _statusIcon = nil;
    _settingsRequested = NO;
    if (menuOwner == self) menuOwner = nil;
}

@end
