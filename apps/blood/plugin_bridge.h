#pragma once

#include <stdint.h>

uint64_t codevisor_plugin_place(uint64_t host, uint64_t visit, const uint8_t *raw, uint64_t length,
    const float *geometry, uint64_t count, uint64_t dark);
void codevisor_plugin_park(uint64_t host, uint64_t visit);
void codevisor_plugin_drop(uint64_t host, uint64_t visit);
void codevisor_plugin_stop(uint64_t host);
uint64_t codevisor_plugin_event(uint64_t host, uint64_t visit, uint8_t *bytes, uint64_t capacity);

#ifdef __OBJC__
#import <Foundation/Foundation.h>

typedef NS_ENUM(NSUInteger, CodevisorPluginAction) {
    PluginIgnore, PluginLayout, PluginDisplay, PluginClose, PluginFailure
};

@interface CodevisorPluginBridge : NSObject
@property(nonatomic, readonly) NSDictionary *launch;
@property(nonatomic, readonly) BOOL app;
@property(nonatomic, readonly) NSUUID *storeID;
@property(nonatomic, readonly) NSURL *url;
@property(nonatomic, readonly) NSURL *frameURL;
@property(nonatomic, readonly) NSString *mode;
@property(nonatomic, readonly) CGFloat height;
@property(nonatomic, readonly) BOOL border;
@property(nonatomic, readonly) NSString *theme;
@property(nonatomic, readonly) NSString *startScript;
@property(nonatomic, readonly) NSDictionary *themeArguments;
- (instancetype)initWithBytes:(const uint8_t *)raw length:(uint64_t)length;
- (void)prepare:(BOOL)dark;
- (void)updateTheme:(BOOL)dark;
- (BOOL)isShell:(NSURL *)url;
- (BOOL)isFrameCandidate:(NSURL *)url;
- (BOOL)bindFrame:(NSURL *)url declared:(NSString *)source;
- (BOOL)replacesFrame:(NSURL *)current withURL:(NSURL *)next;
- (BOOL)allows:(NSURL *)url main:(BOOL)main;
- (BOOL)accepts:(NSString *)handler from:(NSURL *)url main:(BOOL)main;
- (void)link:(NSString *)text;
- (CodevisorPluginAction)receive:(NSDictionary *)body handler:(NSString *)handler activated:(BOOL)activated;
- (uint64_t)read:(uint8_t *)bytes capacity:(uint64_t)capacity;
@end
#endif
