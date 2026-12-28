use super::*;
use serde_json::json;

fn local_cache() -> Cache {
    Cache::new(Client::worktree(6701, 1, "test".into()).unwrap())
}

fn mascot(color: &str) -> Mascot {
    serde_json::from_value(json!({"color": color, "hat": "none", "eyewear": "none"})).unwrap()
}

fn loading() -> Entry {
    Entry::Loading {
        _request: Task::ready(()),
    }
}

fn still() -> Arc<RenderImage> {
    let pixel =
        b"GIF89a\x01\0\x01\0\x80\0\0\0\0\0\xff\xff\xff,\0\0\0\0\x01\0\x01\0\0\x02\x02D\x01\0;";
    desktop_ui::raster::raster(pixel).unwrap()
}

#[cfg(feature = "ui-frames")]
#[test]
fn frame_portraits_wait_for_the_right_image_and_stop_on_permanent_failure() {
    let mut cache = local_cache();
    let look = mascot("mint");
    let key = Picture::new(&look, Pose::Portrait);
    cache.images.put(
        Picture::new(&look, Pose::Figure),
        Entry::Ready(Asset::Still(still())),
    );
    cache.images.put(key.clone(), loading());
    assert!(!cache.frame_portrait_ready(&look).unwrap());
    cache.images.put(key.clone(), Entry::Unavailable);
    assert!(cache.frame_portrait_ready(&look).is_err());
    cache.images.put(key, Entry::Ready(Asset::Still(still())));
    assert!(cache.frame_portrait_ready(&look).unwrap());
}

#[test]
fn a_local_portrait_shares_an_in_flight_request_and_settles_after_failure() {
    let mut cache = local_cache();
    let look = mascot("mint");
    assert!(cache.cached_portrait(&look).is_none());
    assert!(cache.images.is_empty());
    let PortraitLoad::Start(key) = cache.local_portrait_load(&look) else {
        panic!("Missing local portrait should be requested");
    };
    cache.images.put(key.clone(), loading());
    assert!(matches!(
        cache.local_portrait_load(&look),
        PortraitLoad::Pending
    ));
    assert!(cache.cached_portrait(&look).is_none());

    cache.images.put(key, Entry::Unavailable);
    assert!(matches!(
        cache.local_portrait_load(&look),
        PortraitLoad::Settled
    ));
    assert!(cache.cached_portrait(&look).is_none());
}

#[test]
fn a_local_portrait_waits_for_a_download_slot_without_displacing_other_requests() {
    let mut cache = local_cache();
    let look = mascot("mint");
    for index in 0..DOWNLOAD_SLOTS {
        let other = mascot(&format!("other-{index}"));
        cache
            .images
            .put(Picture::new(&other, Pose::Figure), loading());
    }
    assert!(matches!(
        cache.local_portrait_load(&look),
        PortraitLoad::Pending
    ));
    assert_eq!(cache.images.len(), DOWNLOAD_SLOTS);

    let (finished, _) = cache.images.pop_lru().unwrap();
    cache.images.put(finished, Entry::Unavailable);
    assert!(matches!(
        cache.local_portrait_load(&look),
        PortraitLoad::Start(_)
    ));
}

#[test]
fn a_new_portrait_waits_if_it_would_evict_an_in_flight_figure() {
    let mut cache = local_cache();
    cache.images.resize(NonZeroUsize::new(1).unwrap());
    let look = mascot("mint");
    let figure = Picture::new(&look, Pose::Figure);
    cache.images.put(figure.clone(), loading());
    assert!(matches!(
        cache.local_portrait_load(&look),
        PortraitLoad::Pending
    ));

    cache
        .images
        .put(figure, Entry::Ready(Asset::Still(still())));
    assert!(cache.cached_portrait(&look).is_none());
    assert!(matches!(
        cache.local_portrait_load(&look),
        PortraitLoad::Start(_)
    ));
}

#[test]
fn only_a_matching_cached_portrait_is_drawn_and_reading_it_preserves_eviction_order() {
    let mut cache = local_cache();
    let look = mascot("sunny");
    let PortraitLoad::Start(key) = cache.local_portrait_load(&look) else {
        panic!("Expected a new portrait request");
    };
    let portrait = still();
    cache
        .images
        .put(key, Entry::Ready(Asset::Still(portrait.clone())));
    cache.images.put(
        Picture::new(&look, Pose::Figure),
        Entry::Ready(Asset::Still(still())),
    );
    assert!(cache.cached_portrait(&mascot("mint")).is_none());
    assert!(Arc::ptr_eq(
        &cache.cached_portrait(&look).unwrap(),
        &portrait
    ));
    assert_eq!(cache.images.peek_lru().unwrap().0.pose, Pose::Portrait);
    assert!(matches!(
        cache.local_portrait_load(&look),
        PortraitLoad::Settled
    ));
}

#[test]
fn remote_and_relayed_sources_only_reuse_existing_portraits() {
    let look = mascot("sunny");
    for client in [
        Client::new("https://peer.invalid", None).unwrap(),
        Client::remote("http://127.0.0.1:6701", "test".into()).unwrap(),
    ] {
        let mut cache = Cache::new(client);
        assert!(matches!(
            cache.local_portrait_load(&look),
            PortraitLoad::Settled
        ));
        assert!(cache.cached_portrait(&look).is_none());
        assert!(cache.images.is_empty());

        let key = Picture::new(&look, Pose::Portrait);
        cache.images.put(key.clone(), loading());
        assert!(matches!(
            cache.local_portrait_load(&look),
            PortraitLoad::Pending
        ));
        cache.images.put(key, Entry::Ready(Asset::Still(still())));
        assert!(matches!(
            cache.local_portrait_load(&look),
            PortraitLoad::Settled
        ));
        assert!(cache.cached_portrait(&look).is_some());
    }
}
