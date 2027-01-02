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

static bool isCable(AudioDeviceID device) {
    AudioObjectPropertyAddress property = global(kAudioDevicePropertyTransportType);
    UInt32 transport = 0, size = sizeof transport, input = 0, output = 0;
    AudioObjectGetPropertyData(device, &property, 0, NULL, &size, &transport);
    property = (AudioObjectPropertyAddress){kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput, 0};
    AudioObjectGetPropertyDataSize(device, &property, 0, NULL, &input);
    property.mScope = kAudioObjectPropertyScopeOutput;
    AudioObjectGetPropertyDataSize(device, &property, 0, NULL, &output);
    return transport == kAudioDeviceTransportTypeVirtual && input && output;
}

static AudioDeviceID cableBeside(AudioDeviceID other) {
    AudioObjectPropertyAddress property = global(kAudioHardwarePropertyDevices);
    AudioDeviceID devices[64];
    UInt32 size = sizeof devices;
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &property, 0, NULL, &size, devices)) return kAudioObjectUnknown;
    for (UInt32 i = 0; i < size / sizeof devices[0]; i++)
        if (devices[i] != other && isCable(devices[i])) return devices[i];
    return kAudioObjectUnknown;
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

/// Whether frames of 20 ms come in and go out. What another program says is in those that come in, if one cable is both the
/// speaker and the microphone.
static bool flows(uint64_t handle, bool duplex, bool hears) {
    uint8_t frame[1920] = {0};
    const uint8_t quiet[1920] = {0};
    int in = 0, out = 0, loudest = 0;
    for (double start = now(); now() < start + 2; usleep(2000)) {
        if (cv_voice_read(handle, frame, sizeof frame)) {
            in++;
            for (int i = 0; i < 960; i++) loudest = MAX(loudest, abs(((int16_t *)frame)[i]));
        }
        if (cv_voice_write(handle, quiet, sizeof quiet)) out++;
    }
    printf("     %d frames in, %d out, loudest %d\n", in, out, loudest);
    return out >= 80 && (duplex ? in >= 80 && (!hears || loudest > 500) : in == 0);
}

static NSTask *speaker;
static NSString *speech;
/// Talks into the cable from another program, whose sound the echo canceller doesn't take away.
static void talk(void) {
    [speaker terminate];
    speaker = [NSTask new];
    speaker.executableURL = [NSURL fileURLWithPath:@"/usr/bin/afplay"];
    speaker.arguments = @[ speech ];
    [speaker launchAndReturnError:nil];
    usleep(300000);
}

static uint64_t reopen(uint64_t handle, bool hears, NSString *what) {
    cv_voice_close(handle);
    usleep(250000);
    handle = cv_voice_open(1);
    double took = until(handle, READY, 5);
    talk();
    expect(took >= 0 && flows(handle, true, hears), [NSString stringWithFormat:@"%@: sound again after %.2f s", what, took]);
    return handle;
}

static void hearOf(uint64_t handle, NSString *what) {
    double took = until(handle, CHANGED, 3);
    expect(took >= 0, [NSString stringWithFormat:@"%@: heard of after %.2f s", what, took]);
}

static void follow(AudioDeviceID cable, AudioDeviceID headset) {
    uint64_t call = cv_voice_open(1);
    bool isReady = until(call, READY, 60) >= 0;
    talk();
    expect(isReady && flows(call, true, true), @"a call opens microphone and speaker");
    expect(until(call, CHANGED, 2) < 0, @"its own echo canceller is no new device");

    choose(kAudioHardwarePropertyDefaultOutputDevice, headset);
    usleep(80000);
    choose(kAudioHardwarePropertyDefaultInputDevice, headset);
    hearOf(call, @"a headset comes, its microphone after its speaker");
    call = reopen(call, true, @"on the headset");
    expect(until(call, CHANGED, 1) < 0, @"its microphone and speaker count as one change");

    choose(kAudioHardwarePropertyDefaultInputDevice, cable);
    hearOf(call, @"only another microphone");
    call = reopen(call, false, @"with the microphone of another device");
    choose(kAudioHardwarePropertyDefaultOutputDevice, cable);
    hearOf(call, @"only another speaker");
    call = reopen(call, true, @"on the first device again");
    cv_voice_close(call);

    uint64_t preview = cv_voice_open(0);
    expect(until(preview, READY, 5) >= 0 && flows(preview, false, false), @"a preview opens the speaker alone");
    choose(kAudioHardwarePropertyDefaultOutputDevice, headset);
    expect(until(preview, CHANGED, 1) < 0 && flows(preview, false, false), @"a preview goes on with another speaker");
    cv_voice_close(preview);
}

int main(void) {
    @autoreleasepool {
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            AudioDeviceID input = chosen(kAudioHardwarePropertyDefaultInputDevice);
            AudioDeviceID output = chosen(kAudioHardwarePropertyDefaultOutputDevice);
            AudioDeviceID headset = cableBeside(input);
            if (input != output || !isCable(input) || headset == kAudioObjectUnknown) {
                puts("Needs two virtual cables, one of them as the microphone and the speaker");
                exit(2);
            }
            speech = NSBundle.mainBundle.infoDictionary[@"Speech"];
            follow(input, headset);
            [speaker terminate];
            choose(kAudioHardwarePropertyDefaultInputDevice, input);
            choose(kAudioHardwarePropertyDefaultOutputDevice, output);
            printf("%d failed\n", failures);
            exit(failures ? 1 : 0);
        });
        [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [NSApplication.sharedApplication run];
    }
}
