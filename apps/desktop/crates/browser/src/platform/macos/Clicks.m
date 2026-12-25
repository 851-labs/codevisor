#import "Browser.h"

static NSMapTable<WKWebView *, CVBWebView *> *views;
static id clicks;

void CVBTrackClicks(CVBWebView *owner) {
    if (!views) views = [NSMapTable weakToWeakObjectsMapTable];
    [views setObject:owner forKey:owner.web];
    if (clicks) return;
    clicks = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown
        handler:^NSEvent *(NSEvent *event) {
            NSView *content = event.window.contentView;
            NSPoint point = [content.superview convertPoint:event.locationInWindow fromView:nil];
            for (NSView *hit = [content hitTest:point]; hit; hit = hit.superview) {
                if (![hit isKindOfClass:WKWebView.class]) continue;
                CVBWebView *target = [views objectForKey:(WKWebView *)hit];
                if (target.context && !target.web.isHiddenOrHasHiddenAncestor) {
                    target.menuWindow = NO;
                    BOOL menu = event.type == NSEventTypeRightMouseDown || (event.modifierFlags & NSEventModifierFlagControl);
                    target.linkAnchor = menu
                        ? [NSValue valueWithPoint:[target.web convertPoint:event.locationInWindow fromView:nil]]
                        : nil;
                    cvb_page_pressed(target.context);
                }
                break;
            }
            return event;
        }];
}

void CVBStopTrackingClicks(CVBWebView *owner) {
    [NSNotificationCenter.defaultCenter removeObserver:owner name:NSMenuWillSendActionNotification object:nil];
    [views removeObjectForKey:owner.web];
    if (!views.count && clicks) {
        [NSEvent removeMonitor:clicks];
        clicks = nil;
        views = nil;
    }
}

CVBModifiers CVBPopupModifiers(CVBWebView *owner, WKNavigationAction *action) {
    BOOL fromMenu = owner.menuWindow;
    owner.menuWindow = NO;
    if (fromMenu && action.navigationType == WKNavigationTypeOther && [action.request.HTTPMethod isEqual:@"GET"])
        return (CVBModifiers){.shift = true};
    return CVBLinkModifiers(action);
}

@implementation CVBWebView (LinkMenu)

- (void)willRunLinkCommand:(NSNotification *)note {
    NSMenuItem *item = note.userInfo[@"MenuItem"];
    self.menuWindow = [item.identifier isEqualToString:@"WKMenuItemIdentifierOpenLinkInNewWindow"];
}

@end

@implementation CVBPageView

- (void)willOpenMenu:(NSMenu *)menu withEvent:(NSEvent *)event {
    [super willOpenMenu:menu withEvent:event];
    CVBWebView *owner = [views objectForKey:self];
    if (!owner.context || owner.plugin) return;
    owner.menuWindow = NO;
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center removeObserver:owner name:NSMenuWillSendActionNotification object:nil];
    [center addObserver:owner selector:@selector(willRunLinkCommand:) name:NSMenuWillSendActionNotification object:menu];
}

- (void)keyDown:(NSEvent *)event {
    [views objectForKey:self].menuWindow = NO;
    [super keyDown:event];
}

- (void)otherMouseDown:(NSEvent *)event {
    [views objectForKey:self].menuWindow = NO;
    [super otherMouseDown:event];
}

@end
