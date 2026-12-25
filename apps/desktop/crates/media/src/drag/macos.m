#import <AppKit/AppKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <stdbool.h>
#include <stdio.h>

typedef bool (*CVWriteWorkspaceItem)(const void *, const char *);
typedef void (*CVReleaseWorkspaceItem)(void *);

@interface CVWorkspacePromise : NSObject <NSFilePromiseProviderDelegate, NSDraggingSource>
@property(nonatomic, copy) NSString *name;
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic) void *context;
@property(nonatomic) CVWriteWorkspaceItem writeItem;
@property(nonatomic) CVReleaseWorkspaceItem releaseItem;
- (NSFilePromiseProvider *)providerForDirectory:(BOOL)directory;
@end

@implementation CVWorkspacePromise
- (NSFilePromiseProvider *)providerForDirectory:(BOOL)directory {
    UTType *type = directory ? UTTypeFolder : UTTypeData;
    if (!directory && self.name.pathExtension.length) {
        UTType *specific = [UTType typeWithFilenameExtension:self.name.pathExtension];
        if ([specific conformsToType:UTTypeData]) type = specific;
    }
    NSFilePromiseProvider *provider = [[NSFilePromiseProvider alloc] initWithFileType:type.identifier
                                                                              delegate:self];
    provider.userInfo = self;
    return provider;
}

- (void)dealloc {
    if (_context) _releaseItem(_context);
}

- (NSString *)filePromiseProvider:(NSFilePromiseProvider *)provider
                 fileNameForType:(NSString *)type {
    return self.name;
}

- (NSOperationQueue *)operationQueueForFilePromiseProvider:(NSFilePromiseProvider *)provider {
    static NSOperationQueue *queue;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        queue = [NSOperationQueue new];
        queue.name = @"Codevisor.WorkspaceFileExport";
        queue.maxConcurrentOperationCount = 1;
        queue.qualityOfService = NSQualityOfServiceUserInitiated;
    });
    return queue;
}

- (void)filePromiseProvider:(NSFilePromiseProvider *)provider
          writePromiseToURL:(NSURL *)url
          completionHandler:(void (^)(NSError *))completion {
    __attribute__((objc_precise_lifetime)) CVWorkspacePromise *owner = self;
    BOOL ready = !NSThread.isMainThread && url.isFileURL &&
        owner.writeItem(owner.context, url.fileSystemRepresentation);
    NSError *error = ready ? nil : [NSError errorWithDomain:NSCocoaErrorDomain
                                                      code:NSFileWriteUnknownError
                                                  userInfo:@{NSLocalizedDescriptionKey:
                                                      @"Couldn’t copy the workspace item. Check the connection and drop it in an empty location."}];
    completion(error);
}

- (NSDragOperation)draggingSession:(NSDraggingSession *)session
    sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
    return context == NSDraggingContextOutsideApplication ? NSDragOperationCopy : NSDragOperationNone;
}

- (void)draggingSession:(NSDraggingSession *)session endedAtPoint:(NSPoint)point operation:(NSDragOperation)operation {
    id<NSDraggingSource> source = (id)self.window;
    if ([source respondsToSelector:_cmd]) {
        [source draggingSession:session endedAtPoint:point operation:operation];
    }
}
@end

bool cv_workspace_publish(const char *source, const char *destination) {
    return renamex_np(source, destination, RENAME_EXCL) == 0;
}

static bool offerCopy(NSView *view, CVWorkspacePromise *source, const char *name, bool directory) {
    @try {
        NSEvent *event = NSApp.currentEvent;
        if (!view.window || event.window != view.window || event.type != NSEventTypeLeftMouseDragged) return false;

        source.window = view.window;
        source.name = [NSString stringWithUTF8String:name];
        NSFilePromiseProvider *provider = [source providerForDirectory:directory];
        NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:provider];
        NSPoint point = [view convertPoint:event.locationInWindow fromView:nil];
        UTType *type = [UTType typeWithIdentifier:provider.fileType] ?: UTTypeData;
        NSImage *icon = [NSWorkspace.sharedWorkspace iconForContentType:type];
        [item setDraggingFrame:NSMakeRect(point.x - 16, point.y - 16, 32, 32) contents:icon];
        NSDraggingSession *session = [view beginDraggingSessionWithItems:@[item] event:event source:source];
        return session != nil;
    } @catch (NSException *exception) {
        return false;
    }
}

bool cv_workspace_drag(void *nativeView, const char *name, bool directory, void *context,
                       CVWriteWorkspaceItem writeItem, CVReleaseWorkspaceItem releaseItem) {
    CVWorkspacePromise *source = [CVWorkspacePromise new];
    source.releaseItem = releaseItem;
    source.writeItem = writeItem;
    source.context = context;
    return offerCopy((__bridge NSView *)nativeView, source, name, directory);
}
