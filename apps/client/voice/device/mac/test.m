#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <CoreAudio/CoreAudio.h>

uint64_t cv_voice_open(uint64_t);
uint64_t cv_voice_status(uint64_t);
uint64_t cv_voice_read(uint64_t, uint8_t *, uint64_t);
uint64_t cv_voice_write(uint64_t, const uint8_t *, uint64_t);
void cv_voice_close(uint64_t);

static const uint64_t READY = 1, CHANGED = 4;
static int failures;

static void expect(bool holds, NSString *what) {
    printf("%s %s\n", holds ? "ok  " : "FAIL", what.UTF8String);
    fflush(stdout);
    if (!holds) failures++;
}

static double now(void) { return NSProcessInfo.processInfo.systemUptime; }

static AudioObjectPropertyAddress global(AudioObjectPropertySelector selector) {
    return (AudioObjectPropertyAddress){selector, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
}

static AudioDeviceID chosen(AudioObjectPropertySelector selector) {
    AudioObjectPropertyAddress property = global(selector);
    AudioDeviceID device = kAudioObjectUnknown;
    UInt32 size = sizeof device;
    AudioObjectGetPropertyData(kAudioObjectSystemObject, &property, 0, NULL, &size, &device);
    return device;
}

static void choose(AudioObjectPropertySelector selector, AudioDeviceID device) {
    AudioObjectPropertyAddress property = global(selector);
    AudioObjectSetPropertyData(kAudioObjectSystemObject, &property, 0, NULL, sizeof device, &device);
}

/// A headset that is the cable under another name, and can go away.
static AudioDeviceID plugIn(AudioDeviceID cable, NSString *name) {
    AudioObjectPropertyAddress property = global(kAudioDevicePropertyDeviceUID);
    CFStringRef uid = NULL;
    UInt32 size = sizeof uid;
    AudioObjectGetPropertyData(cable, &property, 0, NULL, &size, &uid);
    NSDictionary *about = @{
        @kAudioAggregateDeviceNameKey : name,
        @kAudioAggregateDeviceUIDKey : [@"dev.codevisor.test." stringByAppendingString:name],
        @kAudioAggregateDeviceMainSubDeviceKey : (__bridge NSString *)uid,
        @kAudioAggregateDeviceSubDeviceListKey : @[ @{@kAudioSubDeviceUIDKey : (__bridge NSString *)uid} ],
    };
    AudioDeviceID headset = kAudioObjectUnknown;
    AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)about, &headset);
    return headset;
}

/// Seconds until the device says `status`, or -1 after `limit`. Moves sound meanwhile, as a call does.
static double until(uint64_t handle, uint64_t status, double limit) {
    uint8_t frame[1920] = {0};
    double start = now();
    while (now() < start + limit) {
        if (cv_voice_status(handle) == status) return now() - start;
        cv_voice_read(handle, frame, sizeof frame);
        cv_voice_write(handle, frame, sizeof frame);
        usleep(5000);
    }
    return -1;
}

/// How many frames of 20 ms come in and go out in a second.
static bool flows(uint64_t handle, bool duplex) {
    uint8_t frame[1920] = {0};
    int in = 0, out = 0;
    for (double start = now(); now() < start + 1; usleep(2000)) {
        if (cv_voice_read(handle, frame, sizeof frame)) in++;
        if (cv_voice_write(handle, frame, sizeof frame)) out++;
    }
    return out >= 40 && (duplex ? in >= 40 : in == 0);
}

static uint64_t reopen(uint64_t handle, NSString *what) {
    cv_voice_close(handle);
    handle = cv_voice_open(1);
    double took = until(handle, READY, 5);
    expect(took >= 0 && flows(handle, true), [NSString stringWithFormat:@"%@: sound again after %.2f s", what, took]);
    return handle;
}

static void follow(AudioDeviceID cable) {
    uint64_t call = cv_voice_open(1);
    expect(until(call, READY, 60) >= 0 && flows(call, true), @"a call opens microphone and speaker");
    expect(until(call, CHANGED, 2) < 0, @"its own echo canceller is no new device");

    AudioDeviceID headset = plugIn(cable, @"Headset");
    choose(kAudioHardwarePropertyDefaultOutputDevice, headset);
    usleep(80000);
    choose(kAudioHardwarePropertyDefaultInputDevice, headset);
    double took = until(call, CHANGED, 3);
    expect(took >= 0, [NSString stringWithFormat:@"a headset is plugged in: heard of after %.2f s", took]);
    call = reopen(call, @"on the headset");
    expect(until(call, CHANGED, 1) < 0, @"its microphone and speaker count as one change");

    AudioHardwareDestroyAggregateDevice(headset);
    double start = now();
    while (cv_voice_status(call) == READY && now() < start + 3) usleep(5000);
    expect(cv_voice_status(call) != READY, [NSString stringWithFormat:@"it is pulled out: heard of after %.2f s", now() - start]);
    expect(chosen(kAudioHardwarePropertyDefaultInputDevice) == cable, @"the system goes back to the first device");
    call = reopen(call, @"without the headset");

    AudioDeviceID microphone = plugIn(cable, @"Microphone");
    choose(kAudioHardwarePropertyDefaultInputDevice, microphone);
    took = until(call, CHANGED, 3);
    expect(took >= 0, [NSString stringWithFormat:@"only another microphone: heard of after %.2f s", took]);
    call = reopen(call, @"with another microphone");
    cv_voice_close(call);

    uint64_t preview = cv_voice_open(0);
    expect(until(preview, READY, 5) >= 0 && flows(preview, false), @"a preview opens the speaker alone");
    choose(kAudioHardwarePropertyDefaultOutputDevice, microphone);
    expect(until(preview, CHANGED, 1) < 0 && flows(preview, false), @"a preview goes on with another speaker");
    AudioHardwareDestroyAggregateDevice(microphone);
    cv_voice_close(preview);
}

int main(void) {
    @autoreleasepool {
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            AudioDeviceID input = chosen(kAudioHardwarePropertyDefaultInputDevice);
            AudioDeviceID output = chosen(kAudioHardwarePropertyDefaultOutputDevice);
            if (input == kAudioObjectUnknown || input != output) {
                puts("Needs a virtual cable as the only microphone and speaker");
                exit(2);
            }
            follow(input);
            choose(kAudioHardwarePropertyDefaultInputDevice, input);
            choose(kAudioHardwarePropertyDefaultOutputDevice, output);
            printf("%d failed\n", failures);
            exit(failures ? 1 : 0);
        });
        [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [NSApplication.sharedApplication run];
    }
}
