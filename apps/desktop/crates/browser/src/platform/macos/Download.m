#import "Browser.h"

extern void cvb_download(const void *context, void *transfer, const char *source, const char *name);
extern void cvb_download_failed(const void *context);

API_AVAILABLE(macos(11.3))
@interface CVBTransfer : NSObject <WKDownloadDelegate>
@property(nonatomic, strong) WKDownload *download;
@property(nonatomic, copy) void (^reply)(NSURL *);
@property(nonatomic) int state;
@end

@implementation CVBTransfer

- (void)downloadDidFinish:(WKDownload *)download {
    _state = 1;
}

- (void)download:(WKDownload *)download didFailWithError:(NSError *)error resumeData:(NSData *)data {
    _state = [error.domain isEqualToString:NSURLErrorDomain] && error.code == NSURLErrorCancelled ? 2 : 3;
}

- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response
        suggestedFilename:(NSString *)name completionHandler:(void (^)(NSURL *))reply {
    reply(nil);
}

@end

@implementation CVBWebView (Downloads)

- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response
        suggestedFilename:(NSString *)name completionHandler:(void (^)(NSURL *))reply API_AVAILABLE(macos(11.3)) {
    self.loading = NO;
    if (self.plugin || !self.context || !self.web.window) { reply(nil); return; }
    if ([response isKindOfClass:NSHTTPURLResponse.class] && ((NSHTTPURLResponse *)response).statusCode >= 400) {
        reply(nil);
        cvb_download_failed(self.context);
        return;
    }
    CVBTransfer *transfer = [CVBTransfer new];
    transfer.download = download;
    transfer.reply = reply;
    download.delegate = transfer;
    NSURL *url = response.URL ?: download.originalRequest.URL;
    cvb_download(self.context, (__bridge_retained void *)transfer, url.absoluteString.UTF8String, name.UTF8String);
}

- (void)download:(WKDownload *)download didFailWithError:(NSError *)error
        resumeData:(NSData *)data API_AVAILABLE(macos(11.3)) {
    self.loading = NO;
    if (self.context && !self.plugin) cvb_download_failed(self.context);
}

@end

bool cvb_download_start(void *handle, const char *path) API_AVAILABLE(macos(11.3)) {
    CVBTransfer *transfer = (__bridge CVBTransfer *)handle;
    if (transfer.state || !transfer.reply) return false;
    NSURL *destination = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
    if (!destination) return false;
    void (^reply)(NSURL *) = transfer.reply;
    transfer.reply = nil;
    reply(destination);
    return true;
}

int cvb_download_progress(void *handle, int64_t *received, int64_t *total) API_AVAILABLE(macos(11.3)) {
    CVBTransfer *transfer = (__bridge CVBTransfer *)handle;
    NSProgress *progress = transfer.download.progress;
    *received = progress.completedUnitCount;
    *total = progress.totalUnitCount;
    return transfer.state;
}

void cvb_download_release(void *handle) API_AVAILABLE(macos(11.3)) {
    CVBTransfer *transfer = (__bridge_transfer CVBTransfer *)handle;
    transfer.download.delegate = nil;
    if (transfer.reply) transfer.reply(nil);
    else if (!transfer.state) [transfer.download cancel:nil];
}

void cvb_download_finished(const char *path) {
    NSString *file = [NSFileManager.defaultManager stringWithFileSystemRepresentation:path length:strlen(path)];
    if (file) [NSDistributedNotificationCenter.defaultCenter postNotificationName:@"com.apple.DownloadFileFinished" object:file];
}
