use super::*;

#[test]
fn the_initial_request_and_a_quiet_screen_need_only_rare_probes() {
    let start = Instant::now();
    let mut refresh = Refresh::new(start);
    for second in 1..=10 {
        let now = start + Duration::from_secs(second);
        assert_eq!(refresh.next(), now);
        assert!(!refresh.take(now - Duration::from_millis(1)));
        assert!(refresh.take(now));
        assert!(!refresh.take(now));
    }
}

#[test]
fn a_burst_of_rectangles_is_presented_together_without_losing_future_wakeups() {
    let start = Instant::now();
    let mut refresh = Refresh::new(start);
    for _ in 0..1000 {
        refresh.received(&VncEvent::RawImage(rect(), vec![]));
    }
    let first = refresh.next();
    assert_eq!(first, start + Duration::from_millis(33));
    assert!(!refresh.take(first - Duration::from_millis(1)));
    assert!(refresh.take(first));
    assert!(!refresh.take(first));
    refresh.received(&VncEvent::Copy(rect(), rect()));
    assert_eq!(refresh.next(), first + Duration::from_millis(33));
    let delayed = start + Duration::from_secs(3);
    assert!(refresh.take(delayed));
    assert!(!refresh.take(delayed));
    refresh.received(&VncEvent::JpegImage(rect(), vec![]));
    assert_eq!(refresh.next(), delayed + Duration::from_millis(33));
}

#[test]
fn cursor_and_size_only_updates_continue_the_stream_but_unrelated_messages_do_not() {
    let start = Instant::now();
    let mut refresh = Refresh::new(start);
    refresh.received(&VncEvent::Bell);
    refresh.received(&VncEvent::Text("text".into()));
    refresh.received(&VncEvent::SetPixelFormat(rfb::PixelFormat::bgra()));
    assert_eq!(refresh.next(), start + Duration::from_secs(1));
    refresh.received(&VncEvent::SetCursor(rect(), vec![]));
    let after_idle = start + Duration::from_millis(800);
    assert!(refresh.next() <= after_idle);
    assert!(refresh.take(after_idle));
    refresh.received(&VncEvent::SetResolution(rfb::Screen {
        width: 640,
        height: 480,
    }));
    assert_eq!(refresh.next(), after_idle + Duration::from_millis(33));
}

fn rect() -> rfb::Rect {
    rfb::Rect {
        x: 0,
        y: 0,
        width: 1,
        height: 1,
    }
}
