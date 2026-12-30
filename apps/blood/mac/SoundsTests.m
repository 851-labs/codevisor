#import "../notification_sounds.h"
#import <AVFoundation/AVFoundation.h>
#include <assert.h>
#include <unistd.h>

static void writeSample(NSURL *url, unsigned frames) {
    AVAudioFormat *format = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:8000 channels:1];
    AVAudioFile *file = [[AVAudioFile alloc] initForWriting:url settings:format.settings error:NULL];
    AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:frames];
    assert(file && buffer);
    buffer.frameLength = frames;
    memset(buffer.floatChannelData[0], 0, frames * sizeof(float));
    buffer.floatChannelData[0][frames - 1] = 0.0625f;
    assert([file writeFromBuffer:buffer error:NULL]);
    [file close];
}

static void testFiles(NSURL *root) {
    NSURL *source = [root URLByAppendingPathComponent:@"Soft tap.wav"];
    NSURL *library = [root URLByAppendingPathComponent:@"Sounds" isDirectory:YES];
    BloodSoundLibrary *store = [[BloodSoundLibrary alloc] initWithFolder:library identifier:@"tests.first"];
    BloodSoundLibrary *other = [[BloodSoundLibrary alloc] initWithFolder:library identifier:@"tests.second"];
    writeSample(source, 40000);
    NSData *original = [NSData dataWithContentsOfURL:source];
    uint64_t first = [store add:source];
    NSURL *sound = [store file:first];
    assert(first >= 100000000000000ULL && first <= 999999999999999ULL && sound);
    assert([sound.pathExtension isEqualToString:@"caf"]);
    AVAudioFile *clip = [[AVAudioFile alloc] initForReading:sound error:NULL];
    assert(clip.length == 40000 && clip.fileFormat.sampleRate == 8000);
    assert(clip.fileFormat.commonFormat == AVAudioPCMFormatInt16);
    AVAudioPCMBuffer *audio = [[AVAudioPCMBuffer alloc] initWithPCMFormat:clip.processingFormat frameCapacity:40000];
    assert([clip readIntoBuffer:audio error:NULL] && audio.frameLength == 40000);
    assert(fabs(audio.floatChannelData[0][39999] - 0.0625f) < 0.001);
    assert(!other.sounds.count && ![other file:first] && ![other remove:first]);
    uint64_t second = [store add:source];
    NSArray *items = store.sounds;
    assert(first != second && items.count == 2);
    assert([items[0][@"name"] isEqualToString:@"Soft tap"]);
    assert([items[1][@"name"] isEqualToString:@"Soft tap 2"]);
    assert([items[1][@"index"] unsignedLongLongValue] == second);
    assert([store remove:second] && ![store remove:second] && store.sounds.count == 1);
    assert(![store file:1] && ![store remove:1]);
    NSURL *alias = [root URLByAppendingPathComponent:@"alias.caf"];
    assert(link(sound.fileSystemRepresentation, alias.fileSystemRepresentation) == 0);
    assert(![store remove:first] && !store.sounds.count);
    assert(unlink(alias.fileSystemRepresentation) == 0);
    assert([store remove:first] && !store.sounds.count);
    assert(symlink(source.fileSystemRepresentation, sound.fileSystemRepresentation) == 0);
    assert(![store file:first] && ![store remove:first] && !store.sounds.count);
    assert([original isEqualToData:[NSData dataWithContentsOfURL:source]]);
}

static void testRejected(NSURL *root) {
    NSURL *source = [root URLByAppendingPathComponent:@"Long.wav"];
    NSURL *folder = [root URLByAppendingPathComponent:@"Unused" isDirectory:YES];
    BloodSoundLibrary *store = [[BloodSoundLibrary alloc] initWithFolder:folder identifier:@"tests.third"];
    writeSample(source, 40001);
    assert([store add:source] == 1);
    assert([@"bad" writeToURL:source atomically:YES encoding:NSUTF8StringEncoding error:NULL]);
    assert([store add:source] == 2);
    assert(![NSFileManager.defaultManager contentsOfDirectoryAtPath:folder.path error:NULL].count);
    NSURL *alias = [root URLByAppendingPathComponent:@"alias"];
    assert(symlink(folder.fileSystemRepresentation, alias.fileSystemRepresentation) == 0);
    BloodSoundLibrary *linked = [[BloodSoundLibrary alloc] initWithFolder:alias identifier:@"tests.third"];
    writeSample(source, 4);
    assert([linked add:source] == 2);
    assert(![NSFileManager.defaultManager contentsOfDirectoryAtPath:folder.path error:NULL].count);
}

int main(void) {
    @autoreleasepool {
        NSURL *base = NSFileManager.defaultManager.temporaryDirectory.URLByResolvingSymlinksInPath;
        NSURL *root = [base URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
        assert([NSFileManager.defaultManager createDirectoryAtURL:root withIntermediateDirectories:NO attributes:nil error:NULL]);
        @try {
            testFiles(root);
            testRejected(root);
        } @finally {
            [NSFileManager.defaultManager removeItemAtURL:root error:NULL];
        }
    }
}
