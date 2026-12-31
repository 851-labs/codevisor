#pragma once
#import <AppKit/AppKit.h>
#include <stdint.h>

NS_ASSUME_NONNULL_BEGIN

@interface BloodVoicePill : NSObject
- (instancetype)initWithWindow:(NSWindow *)window name:(NSString *)name avatar:(nullable NSImage *)avatar marks:(NSArray *)marks;
- (void)show;
- (void)updateLive:(BOOL)live muted:(BOOL)muted elapsed:(uint64_t)seconds local:(uint32_t)local remote:(uint32_t)remote;
- (uint64_t)takeAction;
- (void)close;
@end

NS_ASSUME_NONNULL_END
