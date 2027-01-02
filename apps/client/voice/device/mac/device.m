#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CoreAudio/CoreAudio.h>
#include <stdatomic.h>

typedef struct {
    _Atomic uint32_t head, tail;
    uint8_t bytes[16384];
} Ring;

static size_t transfer(Ring *r, void *buffer, size_t n, bool write, bool whole) {
    uint32_t head = atomic_load(&r->head), tail = atomic_load(&r->tail);
    size_t room = write ? sizeof r->bytes - (head - tail) : head - tail;
    if (n > room && whole) return 0;
    n = MIN(n, room);
    size_t i = (write ? head : tail) % sizeof r->bytes;
    size_t first = MIN(n, sizeof r->bytes - i);
    uint8_t *data = buffer;
    if (write) {
        memcpy(r->bytes + i, data, first);
        memcpy(r->bytes, data + first, n - first);
        atomic_store(&r->head, head + (uint32_t)n);
    } else {
        memcpy(data, r->bytes + i, first);
        memcpy(data + first, r->bytes, n - first);
        atomic_store(&r->tail, tail + (uint32_t)n);
    }
    return n;
}

typedef struct {
    AudioUnit unit;
    AudioDeviceID inputDevice, outputDevice;
    uint32_t seenChanges;
    /// How often the system asked for sound or brought some, and when that was last seen to go on.
    _Atomic uint32_t turns;
    uint32_t seenTurns;
    NSTimeInterval turnedAt;
    enum { PREVIEW, PERMISSION, STARTING, RUNNING, CHANGED, FAILED } phase;
    bool duplex;
    Ring mic, speaker;
    int16_t input[4096];
    _Atomic int error;
} Device;

static OSStatus play(void *ptr, AudioUnitRenderActionFlags *flags, const AudioTimeStamp *time,
                     UInt32 bus, UInt32 frames, AudioBufferList *out) {
    Device *d = ptr;
    if (!d->duplex) atomic_fetch_add(&d->turns, 1);
    AudioBuffer *b = &out->mBuffers[0];
    size_t n = transfer(&d->speaker, b->mData, b->mDataByteSize, false, false);
    memset((char *)b->mData + n, 0, b->mDataByteSize - n);
    return noErr;
}

static OSStatus capture(void *ptr, AudioUnitRenderActionFlags *flags, const AudioTimeStamp *time,
                        UInt32 bus, UInt32 frames, AudioBufferList *unused) {
    Device *d = ptr;
    atomic_fetch_add(&d->turns, 1);
    if (frames > 4096) { atomic_store(&d->error, 1); return noErr; }
    AudioBufferList list = {1, {{1, frames * 2, d->input}}};
    OSStatus result = AudioUnitRender(d->unit, flags, time, bus, frames, &list);
    if (result == noErr) transfer(&d->mic, d->input, frames * 2, true, false);
    else atomic_store(&d->error, 1);
    return noErr;
}

static AudioDeviceID defaultDevice(AudioObjectPropertySelector selector) {
    AudioObjectPropertyAddress property = {selector, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
    AudioDeviceID device = kAudioObjectUnknown;
    UInt32 size = sizeof device;
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &property, 0, NULL, &size, &device) != noErr)
        return kAudioObjectUnknown;
    return device;
}

/// How often the system chose another microphone or speaker since the app began. Counted once for every handle.
static _Atomic uint32_t routeChanges;
/// A device can go without an error, and then nothing comes any more. A wireless one takes a second to begin.
static const NSTimeInterval SILENT = 2;

static void watchRoutes(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        dispatch_queue_t queue = dispatch_queue_create("dev.codevisor.voice.routes", DISPATCH_QUEUE_SERIAL);
        AudioObjectPropertySelector selectors[] = {
            kAudioHardwarePropertyDefaultInputDevice, kAudioHardwarePropertyDefaultOutputDevice
        };
        for (int i = 0; i < 2; i++) {
            AudioObjectPropertyAddress property = {
                selectors[i], kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain
            };
            AudioObjectAddPropertyListenerBlock(kAudioObjectSystemObject, &property, queue,
                ^(UInt32 count, const AudioObjectPropertyAddress *changed) { atomic_fetch_add(&routeChanges, 1); });
        }
    });
}

/// 1 while the devices are the ones it began with, 4 when the system has others now and 3 when one is missing.
static uint64_t route(Device *d) {
    uint32_t changes = atomic_load(&routeChanges), turns = atomic_load(&d->turns);
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    if (turns != d->seenTurns || d->turnedAt == 0) {
        d->seenTurns = turns;
        d->turnedAt = now;
    }
    bool failed = atomic_load(&d->error) || now > d->turnedAt + SILENT;
    if (!failed && changes == d->seenChanges) return 1;
    d->seenChanges = changes;
    AudioDeviceID output = defaultDevice(kAudioHardwarePropertyDefaultOutputDevice);
    AudioDeviceID input = d->duplex ? defaultDevice(kAudioHardwarePropertyDefaultInputDevice) : d->inputDevice;
    if (output == kAudioObjectUnknown || (d->duplex && input == kAudioObjectUnknown)) d->phase = FAILED;
    // The output of a preview follows the system by itself.
    else if (d->duplex && (input != d->inputDevice || output != d->outputDevice)) d->phase = CHANGED;
    else if (failed) d->phase = FAILED;
    return d->phase == RUNNING ? 1 : d->phase == CHANGED ? 4 : 3;
}

/// Several devices that the system plays as one. While one of them is the default, the echo canceller takes none, not even
/// the real device inside.
static bool isCombined(AudioObjectPropertySelector selector) {
    AudioObjectPropertyAddress property = {
        kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain
    };
    UInt32 transport = 0, size = sizeof transport;
    AudioObjectGetPropertyData(defaultDevice(selector), &property, 0, NULL, &size, &transport);
    return transport == kAudioDeviceTransportTypeAggregate || transport == kAudioDeviceTransportTypeAutoAggregate;
}

static int start(Device *d, bool duplex) {
    watchRoutes();
    d->seenChanges = atomic_load(&routeChanges);
    d->outputDevice = defaultDevice(kAudioHardwarePropertyDefaultOutputDevice);
    if (d->outputDevice == kAudioObjectUnknown) return 3;
    if (duplex) {
        d->inputDevice = defaultDevice(kAudioHardwarePropertyDefaultInputDevice);
        if (d->inputDevice == kAudioObjectUnknown) return 3;
    }
    AudioComponentDescription desc = {
        kAudioUnitType_Output,
        duplex ? kAudioUnitSubType_VoiceProcessingIO : kAudioUnitSubType_DefaultOutput,
        kAudioUnitManufacturer_Apple, 0, 0
    };
    AudioComponent component = AudioComponentFindNext(NULL, &desc);
    if (!component || AudioComponentInstanceNew(component, &d->unit)) return 3;
    AudioStreamBasicDescription pcm = {48000, kAudioFormatLinearPCM,
        kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked, 2, 1, 2, 1, 16, 0};
    AURenderCallbackStruct output = {play, d}, input = {capture, d};
    UInt32 on = 1;
    if (duplex && (
        AudioUnitSetProperty(d->unit, kAudioOutputUnitProperty_EnableIO, kAudioUnitScope_Input, 1, &on, sizeof on) ||
        AudioUnitSetProperty(d->unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Output, 1, &pcm, sizeof pcm) ||
        AudioUnitSetProperty(d->unit, kAudioOutputUnitProperty_SetInputCallback, kAudioUnitScope_Global, 1, &input, sizeof input)
    )) return 3;
    if (AudioUnitSetProperty(d->unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input, 0, &pcm, sizeof pcm) ||
        AudioUnitSetProperty(d->unit, kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input, 0, &output, sizeof output) ||
        AudioUnitInitialize(d->unit) || AudioOutputUnitStart(d->unit)) return 3;
    d->phase = RUNNING;
    return 1;
}

static void openSettings(NSString *page) {
    dispatch_async(dispatch_get_main_queue(), ^{
        [NSWorkspace.sharedWorkspace
            openURL:[NSURL URLWithString:[@"x-apple.systempreferences:" stringByAppendingString:page]]];
    });
}
void cv_voice_permissions(void) { openSettings(@"com.apple.preference.security?Privacy_Microphone"); }
void cv_voice_sound_settings(void) { openSettings(@"com.apple.Sound-Settings.extension"); }

uint64_t cv_voice_open(uint64_t duplex) {
    Device *d = calloc(1, sizeof *d);
    if (d) {
        d->phase = duplex ? PERMISSION : PREVIEW;
        d->duplex = duplex;
    }
    return (uint64_t)d;
}

uint64_t cv_voice_status(uint64_t handle) {
    @autoreleasepool {
        Device *d = (Device *)handle;
        if (!d || d->phase == FAILED) return 3;
        if (d->phase == CHANGED) return 4;
        if (d->phase == RUNNING) return route(d);
        if (d->duplex) {
            if (isCombined(kAudioHardwarePropertyDefaultOutputDevice) ||
                isCombined(kAudioHardwarePropertyDefaultInputDevice)) return 5;
            if (![AVCaptureDevice defaultDeviceWithMediaType:AVMediaTypeAudio]) return 3;
            AVAuthorizationStatus status = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
            if (status == AVAuthorizationStatusNotDetermined) {
                if (d->phase == PERMISSION) {
                    if (![NSBundle.mainBundle objectForInfoDictionaryKey:@"NSMicrophoneUsageDescription"]) return 2;
                    d->phase = STARTING;
                    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL allowed) {}];
                }
                return 0;
            }
            if (status != AVAuthorizationStatusAuthorized) return 2;
        }
        d->phase = FAILED;
        return start(d, d->duplex);
    }
}

uint64_t cv_voice_read(uint64_t h, uint8_t *pcm, uint64_t n) {
    return h && n == 1920 ? transfer(&((Device *)h)->mic, pcm, n, false, true) : 0;
}
uint64_t cv_voice_write(uint64_t h, const uint8_t *pcm, uint64_t n) {
    return h && n <= 1920 ? transfer(&((Device *)h)->speaker, (void *)pcm, n, true, true) : 0;
}
void cv_voice_close(uint64_t h) {
    Device *d = (Device *)h;
    if (!d) return;
    if (d->unit) {
        AudioOutputUnitStop(d->unit);
        AudioUnitUninitialize(d->unit);
        AudioComponentInstanceDispose(d->unit);
    }
    free(d);
}
