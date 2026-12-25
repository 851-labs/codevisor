use super::*;
use crate::{
    input::{Input, Pointer},
    vnc::quality::Level,
};
use futures::StreamExt;
use rfb::PixelFormat;
use tokio::io::{DuplexStream, duplex};
use tokio_tungstenite::tungstenite::Message;

async fn fixture(mode: Mode) -> (DuplexStream, VncClient) {
    let (stream, mut data) = duplex(4096);
    let mut transcript = b"RFB 003.008\n\x01\x01\0\0\0\0\0\x04\0\x03".to_vec();
    transcript.extend(Vec::<u8>::from(PixelFormat::bgra()));
    transcript.extend(b"\0\0\0\x04Test");
    data.write_all(&transcript).await.unwrap();
    let vnc = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        crate::vnc::negotiate(stream, mode),
    )
    .await
    .unwrap()
    .unwrap();
    (data, vnc)
}

#[tokio::test]
async fn the_handshake_and_every_quality_update_use_the_same_cursor_capability() {
    use tokio::io::AsyncReadExt;
    for mode in [Mode::Direct, Mode::Negotiated, Mode::Preview] {
        let (mut stream, _vnc) = fixture(mode).await;
        let expected = Level::Lossless.encodings(mode != Mode::Preview);
        let prefix = b"RFB 003.008\n\x01\x01".len() + 20;
        let mut packet = vec![0; prefix + expected.len()];
        tokio::time::timeout(
            std::time::Duration::from_secs(2),
            stream.read_exact(&mut packet),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(&packet[prefix..], &expected);
        for level in [Level::Jpeg4, Level::Jpeg8] {
            let update = level.encodings(mode.local_pointer());
            assert_eq!(&update[4..expected.len()], &expected[4..]);
        }
    }
}

#[tokio::test]
async fn preview_requests_pixels_but_never_negotiates_control_or_shares_clipboard() {
    use futures::FutureExt;
    let (_data, vnc) = fixture(Mode::Preview).await;
    let target = Target::ComputerUse(uuid::Uuid::from_u128(2));
    let display = target.display_id().unwrap();
    for lease in [false, true] {
        let (updates, state) = watch::channel(Default::default());
        let (wire, mut output) = Output::channel();
        let (changes, requested) = watch::channel(Requested::default());
        let mode = Mode::for_target(&target, lease);
        let mut viewer = Viewer::new(&vnc, &updates, wire, mode, &display, changes);
        viewer.start().await.unwrap();
        assert!(output.next().now_or_never().is_none());
        let rect = rfb::Rect {
            x: 0,
            y: 0,
            width: 4,
            height: 3,
        };
        viewer
            .frame(VncEvent::SetResolution(rfb::Screen {
                width: 4,
                height: 3,
            }))
            .unwrap();
        viewer.frame(VncEvent::RawImage(rect, vec![7; 48])).unwrap();
        let (pictures, frames) = watch::channel(None);
        let due = viewer.next_tick();
        viewer
            .tick(&Mutex::default(), &pictures, due)
            .await
            .unwrap();
        assert!(viewer.next_tick() >= due + std::time::Duration::from_secs(1));
        let picture = frames.borrow().clone().unwrap();
        assert_eq!(
            picture.stripes[0].as_bytes(0).unwrap(),
            [7, 7, 7, 255].repeat(12)
        );

        viewer.command(Command::Control(Some(1))).await.unwrap();
        viewer.message(json!({"type":"granted"})).await.unwrap();
        let pointer = Pointer { x: 0.25, y: 0.5 };
        viewer
            .command(Command::Input(Input::Button(pointer, 0, true, 1, 0)))
            .await
            .unwrap();
        viewer
            .message(json!({"type":"clipboard-host","richContent":true}))
            .await
            .unwrap();
        viewer
            .command(Command::ShareClipboard(Some(
                crate::clipboard::Mode::Receive(1),
            )))
            .await
            .unwrap();
        viewer.frame(VncEvent::Text("ignored".into())).unwrap();
        viewer
            .command(Command::Clipboard(ClipboardAction::Get))
            .await
            .unwrap();
        viewer
            .command(Command::Resize(Some((800, 600)), None))
            .await
            .unwrap();
        assert_eq!(state.borrow().access, Access::Viewing);
        assert!(state.borrow().clipboard.is_none());
        assert!(!state.borrow().sharing.available());
        assert!(!requested.has_changed().unwrap());
        assert!(output.next().now_or_never().is_none());
    }
}

#[tokio::test]
async fn input_and_opted_in_clipboard_sharing_track_the_current_vnc_grant() {
    use futures::FutureExt;
    let (_data, vnc) = fixture(Mode::Negotiated).await;
    let (updates, state) = watch::channel(Default::default());
    let (wire, mut output) = Output::channel();
    let (changes, _) = watch::channel(Requested::default());
    let mut viewer = Viewer::new(&vnc, &updates, wire, Mode::Negotiated, "vnc:2", changes);
    viewer.start().await.unwrap();
    let release = Message::text(json!({"type":"release"}).to_string());
    assert_eq!(output.next().now_or_never().flatten(), Some(release));
    assert!(
        output.next().now_or_never().is_none(),
        "the viewer must not withdraw local cursor support during startup"
    );
    viewer
        .frame(VncEvent::SetResolution(rfb::Screen {
            width: 4,
            height: 3,
        }))
        .unwrap();
    let click = || Command::Input(Input::Button(Pointer { x: 1., y: 0. }, 0, true, 1, 0));
    viewer.command(Command::Control(Some(3))).await.unwrap();
    assert_eq!(state.borrow().access, Access::Requesting);
    assert!(matches!(
        output.next().now_or_never().flatten(),
        Some(Message::Text(_))
    ));
    viewer.command(click()).await.unwrap();
    assert!(output.next().now_or_never().is_none());
    viewer.message(json!({"type":"granted"})).await.unwrap();
    assert_eq!(state.borrow().access, Access::Granted);
    assert!(output.next().now_or_never().is_none());
    viewer.command(click()).await.unwrap();
    assert_eq!(
        output.next().now_or_never().flatten(),
        Some(Message::binary(vec![5, 1, 0, 3, 0, 0]))
    );
    updates.send_modify(|view| view.phase = crate::session::Phase::Live);
    viewer
        .command(Command::ShareClipboard(Some(
            crate::clipboard::Mode::Receive(3),
        )))
        .await
        .unwrap();
    assert!(output.next().now_or_never().is_none());
    viewer
        .message(json!({"type":"clipboard-host","richContent":true}))
        .await
        .unwrap();
    let sharing = |on| Message::text(json!({"type":"clipboard-viewer","sharing":on}).to_string());
    assert_eq!(output.next().now_or_never().flatten(), Some(sharing(false)));
    assert!(!state.borrow().sharing.active());
    viewer
        .command(Command::ShareClipboard(Some(
            crate::clipboard::Mode::Receive(3),
        )))
        .await
        .unwrap();
    assert_eq!(output.next().now_or_never().flatten(), Some(sharing(true)));
    assert!(state.borrow().sharing.active());
    viewer
        .message(json!({"type":"revoked","by":"Viewer"}))
        .await
        .unwrap();
    assert_eq!(output.next().now_or_never().flatten(), Some(sharing(false)));
    assert!(!state.borrow().sharing.active());
    assert!(output.next().now_or_never().is_none());
    assert_eq!(viewer.buttons, 0);
    assert!(matches!(state.borrow().access, Access::Denied(_)));
    viewer
        .command(Command::ShareClipboard(Some(
            crate::clipboard::Mode::Receive(3),
        )))
        .await
        .unwrap();
    viewer
        .command(Command::Input(Input::Text("Hello".into())))
        .await
        .unwrap();
    assert!(output.next().now_or_never().is_none());
}

#[tokio::test]
async fn control_and_clipboard_deadlines_fire_independently_of_idle_refreshes() {
    use std::time::Duration;

    let (_stream, client) = fixture(Mode::Negotiated).await;
    let (updates, state) = watch::channel(Default::default());
    let (wire, mut output) = Output::channel();
    let (changes, _) = watch::channel(Requested::default());
    let (pictures, _) = watch::channel(None);
    let traffic = Mutex::default();
    let mut viewer = Viewer::new(&client, &updates, wire, Mode::Negotiated, "vnc:1", changes);
    let start = Instant::now();
    assert_eq!(
        viewer.control.set(true, true, start),
        Some(Access::Requesting)
    );
    let lease = start + Duration::from_secs(3);
    viewer.refresh = Refresh::new(lease - Duration::from_millis(50));
    let next_probe = viewer.refresh.next();
    assert_eq!(viewer.next_tick(), lease);
    viewer.tick(&traffic, &pictures, lease).await.unwrap();
    assert!(matches!(state.borrow().access, Access::Denied(_)));
    assert_eq!(
        output.try_recv().unwrap(),
        Message::text(json!({"type":"release"}).to_string())
    );
    assert_eq!(viewer.next_tick(), next_probe);

    let (transfer, read) = Transfer::begin(ClipboardAction::Get);
    let deadline = transfer.deadline();
    let id = &read["read"]["id"];
    viewer.transfer = Some(transfer);
    updates.send_modify(|s| s.clipboard_busy = true);
    viewer.refresh = Refresh::new(deadline - Duration::from_millis(5));
    let next_probe = viewer.refresh.next();
    assert_eq!(viewer.next_tick(), deadline);
    viewer.tick(&traffic, &pictures, deadline).await.unwrap();
    assert!(!state.borrow().clipboard_busy);
    assert_eq!(
        output.try_recv().unwrap(),
        Message::text(clipboard_frame(json!({"cancel":{"id":id}})).to_string())
    );
    assert_eq!(viewer.next_tick(), next_probe);
}

#[tokio::test]
async fn preview_ignores_host_pointer_shapes_and_a_hidden_shape_retires_only_its_image() {
    let (_stream, client) = fixture(Mode::Negotiated).await;
    let rect = rfb::Rect {
        x: 1,
        y: 1,
        width: 4,
        height: 3,
    };
    for mode in [Mode::Preview, Mode::Negotiated, Mode::Direct] {
        let (updates, state) = watch::channel(Default::default());
        let (wire, _) = Output::channel();
        let (changes, _) = watch::channel(Requested::default());
        let mut viewer = Viewer::new(&client, &updates, wire, mode, "vnc:1", changes);
        viewer
            .frame(VncEvent::SetCursor(rect, vec![255; 48]))
            .unwrap();
        let current = state.borrow().cursor.clone();
        assert_eq!(current.has_shape(), mode != Mode::Preview);
        assert!(current.replaced(&current).is_none());
        viewer.frame(VncEvent::SetCursor(rect, vec![])).unwrap();
        let hidden = state.borrow().cursor.clone();
        assert!(!hidden.has_shape());
        assert_eq!(current.replaced(&hidden).is_some(), mode != Mode::Preview);
        assert!(state.borrow().picture.is_none());
    }
}
