#import <AppKit/AppKit.h>
#include <dlfcn.h>

static int disk_status(void) {
    typedef int32_t (*Preflight)(CFStringRef, CFDictionaryRef);
    static Preflight query;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        void *tcc = dlopen("/System/Library/PrivateFrameworks/TCC.framework/TCC", RTLD_LAZY);
        if (tcc) query = (Preflight)dlsym(tcc, "TCCAccessPreflight");
    });
    if (!query) return -1;
    return query(CFSTR("kTCCServiceSystemPolicyAllFiles"), NULL);
}

@interface CVAppDrag : NSImageView <NSDraggingSource>
@property(nonatomic, strong) NSURL *file;
@end
@implementation CVAppDrag
- (void)mouseDragged:(NSEvent *)event {
    NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:self.file];
    [item setDraggingFrame:self.bounds contents:self.image];
    [self beginDraggingSessionWithItems:@[item] event:event source:self];
}
- (void)mouseDown:(NSEvent *)event { (void)event; }
- (NSDragOperation)draggingSession:(NSDraggingSession *)session sourceOperationMaskForDraggingContext:(NSDraggingContext)c {
    return NSDragOperationCopy;
}
@end

static NSPanel *guide;
static void hide_guide(void) {
    [guide orderOut:nil];
    guide = nil;
}

static void show_guide(NSURL *url) {
    hide_guide();
    NSPanel *panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0, 0, 232, 116)
                                              styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                        NSWindowStyleMaskNonactivatingPanel
                                                backing:NSBackingStoreBuffered defer:NO];
    panel.title = @"Full Disk Access";
    panel.releasedWhenClosed = NO;
    panel.hidesOnDeactivate = NO;
    panel.level = NSFloatingWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    CVAppDrag *item = [[CVAppDrag alloc] initWithFrame:NSMakeRect(92, 60, 48, 48)];
    item.file = url;
    item.image = NSApp.applicationIconImage;
    item.imageScaling = NSImageScaleProportionallyUpOrDown;
    [item setAccessibilityLabel:@"Codevisor application"];
    [panel.contentView addSubview:item];
    NSTextField *hint = [NSTextField wrappingLabelWithString:@"Drag Codevisor into the list, or use + and select the app."];
    hint.alignment = NSTextAlignmentCenter;
    hint.frame = NSMakeRect(12, 8, 208, 48);
    [panel.contentView addSubview:hint];
    NSRect visible = NSScreen.mainScreen.visibleFrame;
    [panel setFrameTopLeftPoint:NSMakePoint(NSMinX(visible) + 12, NSMidY(visible) + 70)];
    [panel orderFrontRegardless];
    guide = panel;
}

uint64_t cv_disk_access(uint64_t action) {
    @autoreleasepool {
        if (action == 2) {
            dispatch_async(dispatch_get_main_queue(), ^{ hide_guide(); });
            return 1;
        }
        NSURL *app = NSBundle.mainBundle.bundleURL;
        if (![app.pathExtension.lowercaseString isEqualToString:@"app"]) return 4;
        if (action == 1) {
            NSURL *url = [NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"];
            if (![NSWorkspace.sharedWorkspace openURL:url]) return 0;
            dispatch_async(dispatch_get_main_queue(), ^{ show_guide(app); });
            return 1;
        }
        static int initial = -1;
        int now = disk_status();
        if (initial < 0 && now >= 0) initial = now;
        if (now == 0) {
            dispatch_async(dispatch_get_main_queue(), ^{ hide_guide(); });
            return initial == 0 ? 2 : 5;
        }
        return now == 1 ? 3 : 1;
    }
}
