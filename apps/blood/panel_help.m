#import <AppKit/AppKit.h>
#import <objc/runtime.h>

extern void *blood_mac_nswindow(uint64_t host);

@interface CodevisorPanelHint : NSObject <NSViewToolTipOwner>
@property(nonatomic) NSToolTipTag tag;
@property(nonatomic) NSRect bounds;
@property(nonatomic, copy) NSString *label;
@end

@implementation CodevisorPanelHint
- (NSString *)view:(NSView *)view stringForToolTip:(NSToolTipTag)tag
             point:(NSPoint)point userData:(void *)data {
    return tag == self.tag ? self.label : @"";
}
@end

static char slots[4];

static NSView *panelRoot(uint64_t host) {
    if (!host || !NSThread.isMainThread) return nil;
    NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
    return window.contentView;
}

static void updateHint(NSView *view, uint64_t slot, NSRect bounds, NSString *label) {
    if (!view || slot >= sizeof slots) return;
    void *key = &slots[slot];
    CodevisorPanelHint *existing = objc_getAssociatedObject(view, key);
    if (existing) {
        if (NSEqualRects(existing.bounds, bounds) && [existing.label isEqualToString:label]) return;
        [view removeToolTip:existing.tag];
        objc_setAssociatedObject(view, key, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    if (!label.length || NSIsEmptyRect(bounds)) return;
    CodevisorPanelHint *owner = [CodevisorPanelHint new];
    owner.label = label;
    owner.bounds = bounds;
    owner.tag = [view addToolTipRect:bounds owner:owner userData:NULL];
    objc_setAssociatedObject(view, key, owner, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

void codevisor_panel_help(uint64_t host, uint64_t slot, const float *area, uint64_t count,
                          const uint8_t *data, uint64_t length) {
    @autoreleasepool {
        NSView *view = panelRoot(host);
        if (!view || slot >= sizeof slots) return;
        NSString *label = nil;
        NSRect bounds = NSZeroRect;
        if (area && count == 4 && data && length > 0 && length <= 128
            && isfinite(area[0]) && isfinite(area[1]) && isfinite(area[2]) && isfinite(area[3])
            && area[2] > 0 && area[3] > 0) {
            label = [[NSString alloc] initWithBytes:data length:length encoding:NSUTF8StringEncoding];
            CGFloat y = view.isFlipped ? NSMinY(view.bounds) + area[1]
                                       : NSMaxY(view.bounds) - area[1] - area[3];
            NSRect rect = NSMakeRect(NSMinX(view.bounds) + area[0], y, area[2], area[3]);
            bounds = NSIntersectionRect(view.bounds, rect);
        }
        updateHint(view, slot, bounds, label);
    }
}

void codevisor_clear_panel_help(uint64_t host) {
    @autoreleasepool {
        NSView *view = panelRoot(host);
        for (uint64_t slot = 0; slot < sizeof slots; ++slot) updateHint(view, slot, NSZeroRect, nil);
    }
}
