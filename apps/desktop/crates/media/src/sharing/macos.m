#import <AppKit/AppKit.h>
#include <stdbool.h>

typedef void (*CVReleaseSharedFile)(void *);

@interface CVFileShare : NSObject <NSSharingServicePickerDelegate, NSSharingServiceDelegate>
@property(nonatomic) void *context;
@property(nonatomic) CVReleaseSharedFile releaseFile;
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic, strong) NSSharingServicePicker *picker;
@property(nonatomic, strong) NSSharingService *service;
- (void)finish;
- (void)dismiss;
- (BOOL)present:(NSView *)view file:(NSURL *)file;
@end

static NSMutableSet<CVFileShare *> *activeShares;

@implementation CVFileShare

- (void)finish {
    if (!_context) return;
    void *context = _context;
    _context = NULL;
    [NSNotificationCenter.defaultCenter removeObserver:self];
    _picker.delegate = nil;
    if (_service.delegate == self) _service.delegate = nil;
    _releaseFile(context);
    [activeShares removeObject:self];
}

- (void)dismiss {
    __attribute__((objc_precise_lifetime)) CVFileShare *owner = self;
    if (@available(macOS 13.0, *)) {
        if (!owner.service) [owner.picker close];
    }
    [owner finish];
}

- (void)closingWindow:(NSNotification *)note {
    if (!_service) [self dismiss];
}

- (BOOL)present:(NSView *)view file:(NSURL *)file {
    NSWindow *window = view.window;
    if (!window.isVisible || window.isMiniaturized || !file.isFileURL) return NO;
    if (!activeShares) activeShares = [NSMutableSet new];
    for (CVFileShare *other in activeShares.allObjects) {
        if (other.window == window && !other.service) [other dismiss];
    }
    self.window = window;
    self.picker = [[NSSharingServicePicker alloc] initWithItems:@[file]];
    if (!self.picker) return NO;
    self.picker.delegate = self;
    [activeShares addObject:self];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(closingWindow:)
        name:NSWindowWillCloseNotification object:window];
    NSPoint origin = [view convertPoint:window.mouseLocationOutsideOfEventStream fromView:nil];
    if (!NSPointInRect(origin, view.bounds)) {
        origin = NSMakePoint(NSMidX(view.bounds), NSMidY(view.bounds));
    }
    [self.picker showRelativeToRect:NSMakeRect(origin.x, origin.y, 1, 1) ofView:view preferredEdge:NSMaxYEdge];
    return YES;
}

- (id<NSSharingServiceDelegate>)sharingServicePicker:(NSSharingServicePicker *)picker
                           delegateForSharingService:(NSSharingService *)service {
    return self;
}

- (void)sharingServicePicker:(NSSharingServicePicker *)picker
     didChooseSharingService:(NSSharingService *)service {
    if (!service) {
        [self finish];
        return;
    }
    self.service = service;
}

- (void)sharingService:(NSSharingService *)service didShareItems:(NSArray *)items {
    [self finish];
}

- (void)sharingService:(NSSharingService *)service didFailToShareItems:(NSArray *)items error:(NSError *)error {
    [self finish];
}

@end

bool cv_share_file(void *nativeView, const char *path, void *context, CVReleaseSharedFile release) {
    CVFileShare *share = [CVFileShare new];
    share.context = context;
    share.releaseFile = release;
    @try {
        NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
        if (![share present:(__bridge NSView *)nativeView file:url]) {
            [share finish];
            return false;
        }
        return true;
    } @catch (NSException *exception) {
        [share finish];
        return false;
    }
}

void cv_finish_sharing(void) {
    for (CVFileShare *share in activeShares.allObjects) [share dismiss];
}
