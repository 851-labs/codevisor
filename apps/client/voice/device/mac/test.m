#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <CoreAudio/CoreAudio.h>

uint64_t cv_voice_open(uint64_t);
uint64_t cv_voice_status(uint64_t);
uint64_t cv_voice_cancels_echo(uint64_t);
uint64_t cv_voice_read(uint64_t, uint8_t *, uint64_t);
uint64_t cv_voice_write(uint64_t, const uint8_t *, uint64_t);
void cv_voice_close(uint64_t);

static const uint64_t READY = 1, CHANGED = 4;
static int failures;
static NSString *speech;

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
    return out >= 80 && (duplex ? in >= 80 && in <= 115 && (!hears || loudest > 500) : in == 0);
}

static NSString *nameOf(AudioDeviceID device) {
    AudioObjectPropertyAddress property = global(kAudioDevicePropertyDeviceUID);
    CFStringRef uid = NULL;
    UInt32 size = sizeof uid;
    AudioObjectGetPropertyData(device, &property, 0, NULL, &size, &uid);
    return (__bridge_transfer NSString *)uid;
}

static AVAudioPlayer *speaker;
static void talk(void) {
    [speaker stop];
    speaker = [[AVAudioPlayer alloc] initWithContentsOfURL:[NSURL fileURLWithPath:speech] error:nil];
    speaker.currentDevice = nameOf(chosen(kAudioHardwarePropertyDefaultInputDevice));
    speaker.numberOfLoops = -1;
    [speaker play];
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

static void use(AudioDeviceID microphone, AudioDeviceID speakers) {
    choose(kAudioHardwarePropertyDefaultOutputDevice, speakers);
    usleep(80000);
    choose(kAudioHardwarePropertyDefaultInputDevice, microphone);
}

static void follow(AudioDeviceID cable, AudioDeviceID headset) {
    use(cable, headset);
    usleep(500000);
    uint64_t call = cv_voice_open(1);
    bool isReady = until(call, READY, 60) >= 0;
    talk();
    expect(isReady && flows(call, true, true), @"a call opens microphone and speaker");
    expect(until(call, CHANGED, 2) < 0, @"its own echo canceller is no new device");

    use(headset, cable);
    hearOf(call, @"another speaker, and its microphone right after");
    call = reopen(call, true, @"on both");
    expect(until(call, CHANGED, 1) < 0, @"the two count as one change");

    use(headset, headset);
    hearOf(call, @"only another speaker");
    call = reopen(call, false, @"microphone and speaker of one device");
    use(cable, headset);
    hearOf(call, @"only another microphone");
    call = reopen(call, true, @"with another microphone");
    cv_voice_close(call);

    uint64_t preview = cv_voice_open(0);
    expect(until(preview, READY, 5) >= 0 && flows(preview, false, false), @"a preview opens the speaker alone");
    choose(kAudioHardwarePropertyDefaultOutputDevice, cable);
    expect(until(preview, CHANGED, 1) < 0 && flows(preview, false, false), @"a preview goes on with another speaker");
    cv_voice_close(preview);
}

static AudioDeviceID combine(AudioDeviceID part) {
    NSDictionary *plan = @{
        @kAudioAggregateDeviceNameKey: @"Codevisor Test", @kAudioAggregateDeviceUIDKey: @"dev.codevisor.VoiceDeviceTest.combined",
        @kAudioAggregateDeviceIsStackedKey: @1, @kAudioAggregateDeviceSubDeviceListKey: @[@{@kAudioSubDeviceUIDKey: nameOf(part)}]
    };
    AudioDeviceID device = kAudioObjectUnknown;
    AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)plan, &device);
    usleep(500000);
    return device;
}

static bool runsAt(AudioDeviceID device, Float64 rate) {
    AudioObjectPropertyAddress property = global(kAudioDevicePropertyNominalSampleRate);
    AudioObjectSetPropertyData(device, &property, 0, NULL, sizeof rate, &rate);
    usleep(500000);
    Float64 now = 0;
    UInt32 size = sizeof now;
    AudioObjectGetPropertyData(device, &property, 0, NULL, &size, &now);
    return now == rate;
}

static void overSeveral(AudioDeviceID cable, AudioDeviceID headset) {
    AudioDeviceID both = combine(headset);
    use(cable, headset);
    usleep(500000);
    uint64_t call = cv_voice_open(1);
    expect(until(call, READY, 5) >= 0 && cv_voice_cancels_echo(call) == 1, @"over one speaker the system cancels the echo");

    choose(kAudioHardwarePropertyDefaultOutputDevice, both);
    hearOf(call, @"a combined speaker");
    call = reopen(call, true, @"over a combined speaker");
    expect(cv_voice_cancels_echo(call) == 0, @"nobody cancels the echo there");
    expect(until(call, CHANGED, 1) < 0, @"the combined speaker stays");
    cv_voice_close(call);
    call = cv_voice_open(1);
    expect(runsAt(cable, 44100), @"the microphone runs at another rate");
    call = reopen(call, true, @"a microphone at 44.1 kHz");
    expect(runsAt(cable, 48000), @"and at its own again");

    choose(kAudioHardwarePropertyDefaultOutputDevice, headset);
    hearOf(call, @"one speaker again");
    call = reopen(call, true, @"over one speaker again");
    expect(cv_voice_cancels_echo(call) == 1, @"the system cancels the echo again");
    cv_voice_close(call);
    AudioHardwareDestroyAggregateDevice(both);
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
            overSeveral(input, headset);
            [speaker stop];
            choose(kAudioHardwarePropertyDefaultInputDevice, input);
            choose(kAudioHardwarePropertyDefaultOutputDevice, output);
            printf("%d failed\n", failures);
            exit(failures ? 1 : 0);
        });
        [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [NSApplication.sharedApplication run];
    }
}
