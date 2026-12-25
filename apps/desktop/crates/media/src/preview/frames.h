typedef struct {
    CVInspectorTime duration;
    CVInspectorTime previous;
    CVInspectorTime next;
} CVInspectorTiming;

static CVInspectorTime positionOf(CMTime time) {
    if (!usableTime(time) || time.value < 0) return (CVInspectorTime){0};
    return (CVInspectorTime){time.value, time.timescale};
}

static CVInspectorTime adjacentFrame(AVAssetTrack *track, CMTimeMapping mapping, CMTime mediaTime, int64_t step) {
    AVSampleCursor *cursor = [track makeSampleCursorWithPresentationTimeStamp:mediaTime];
    if (!cursor || [cursor stepInPresentationOrderByCount:step] != step) return (CVInspectorTime){0};
    CMTime sample = cursor.presentationTimeStamp;
    if (!usableTime(sample) || !CMTimeRangeContainsTime(mapping.source, sample)) return (CVInspectorTime){0};
    return positionOf(CMTimeMapTimeFromRangeToRange(sample, mapping.source, mapping.target));
}

static void frameTiming(AVURLAsset *asset, AVAssetTrack *track, CMTime target, CVInspectorTiming *timing) {
    @try {
        if (timing->duration.scale <= 0 || timing->duration.value <= 0) {
            timing->duration = positionOf(asset.duration);
        }
        if (!track.canProvideSampleCursors) return;
        NSArray<AVAssetTrackSegment *> *segments = track.segments;
        if (segments.count > 10000) return;
        for (AVAssetTrackSegment *segment in segments) {
            if (segment.empty) continue;
            CMTimeMapping map = segment.timeMapping;
            if (!CMTimeRangeContainsTime(map.target, target) || !usableTime(map.source.duration) ||
                map.source.duration.value <= 0) continue;
            CMTime mediaTime = CMTimeMapTimeFromRangeToRange(target, map.target, map.source);
            if (!usableTime(mediaTime)) return;
            timing->previous = adjacentFrame(track, map, mediaTime, -1);
            timing->next = adjacentFrame(track, map, mediaTime, 1);
            return;
        }
    } @catch (NSException *exception) {
        timing->previous = timing->next = (CVInspectorTime){0};
    }
}

void cv_inspector_show_frame(void *handle, void *asset, CVInspectorTime position) {
    @try {
        if (position.scale <= 0 || position.value < 0 || !cv_inspector_video_ready(handle, asset)) return;
        AVPlayer *player = ((__bridge AVPlayerView *)handle).player;
        CMTime target = {position.value, position.scale, kCMTimeFlags_Valid, 0};
        [player pause];
        [player seekToTime:target toleranceBefore:zeroTime toleranceAfter:zeroTime];
    } @catch (NSException *exception) {
        return;
    }
}
