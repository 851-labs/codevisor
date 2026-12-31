#pragma once
#import <Foundation/Foundation.h>

enum { StandinWorks = 1, StandinRefused = 2, StandinNotAsked = 3, StandinMissing = 4 };

static inline NSString *StandinText(const uint8_t *bytes, size_t length) {
    return [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
}

static inline int64_t StandinWait(void (^start)(void (^finish)(int64_t))) {
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block int64_t answer = StandinMissing;
    start(^(int64_t code) {
        answer = code;
        dispatch_semaphore_signal(done);
    });
    dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_SEC));
    return answer;
}
