use super::{Arc, Client, Info, Machine, Picture, Snapshot, Source};
use crate::session::Phase;
use serde_json::json;

const DISPLAY: &str = "00000000-0000-4000-8000-000000000001";

fn remote() -> Client {
    Client::new("https://remote.invalid", None).unwrap()
}

fn desktop(
    client: &Client,
    platform: &str,
    provider: &'static str,
    display: &str,
) -> (Machine, Snapshot) {
    let info = json!({
        "id": "server",
        "machineId": "instance",
        "kind": "local",
        "platform": platform,
        "version": "1",
        "name": "Remote",
        "features": ["screen-sharing-v1"]
    });
    let machine = serde_json::from_value(info.clone()).unwrap();
    let info: Info = serde_json::from_value(info).unwrap();
    let snapshot = Snapshot {
        desktop: Source::from_info(client, &info).map(Arc::new),
        phase: Phase::Live,
        provider,
        picture: Some(Arc::new(Picture::single(image::RgbaImage::new(3, 2)))),
        ..Default::default()
    };
    (machine, showing(snapshot, display))
}

fn showing(mut snapshot: Snapshot, display: &str) -> Snapshot {
    snapshot.selected = Some(display.into());
    snapshot.displays = vec![
        serde_json::from_value(json!({
            "id": display, "name": "Screen", "width": 3, "height": 2,
        }))
        .unwrap(),
    ]
    .into();
    snapshot
}

fn picture<'a>(
    client: &Client,
    machine: &Machine,
    snapshot: &'a Snapshot,
) -> Option<&'a Arc<Picture>> {
    Source::for_machine(client, machine)?.picture(snapshot)
}

#[test]
fn only_the_same_connection_server_instance_and_platform_can_reuse_a_live_picture() {
    let client = remote();
    let (machine, view) = desktop(&client, "linux", "VNC", "vnc:screen");
    let frame = picture(&client.clone(), &machine, &view).unwrap();
    assert!(Arc::ptr_eq(frame, view.picture.as_ref().unwrap()));
    assert!(picture(&remote(), &machine, &view).is_none());

    let mut other = machine.clone();
    other.id = "another-server".into();
    assert!(picture(&client, &other, &view).is_none());
    other = machine.clone();
    other.machine_id = Some("replacement".into());
    assert!(picture(&client, &other, &view).is_none());
    other = machine.clone();
    other.platform = "win32".into();
    assert!(picture(&client, &other, &view).is_none());
    other = machine;
    other.features = vec!["computer-use-stream-v1".into()];
    assert!(picture(&client, &other, &view).is_none());
}

#[test]
fn local_or_unidentified_desktops_and_setup_alone_cannot_publish_pictures() {
    let local = Client::new("http://[::1]", None).unwrap();
    let (machine, view) = desktop(&local, "linux", "VNC", "vnc:desktop");
    assert!(picture(&local, &machine, &view).is_none());

    let client = remote();
    let (machine, mut view) = desktop(&client, "linux", "VNC", "vnc:desktop");
    assert!(picture(&client, &machine, &view).is_some());
    let mut info: Info = serde_json::from_value(json!({
        "id": "server", "machineId": "instance", "name": "Remote", "kind": "local", "platform": "linux"
    })).unwrap();
    view.desktop = Source::from_info(&client, &info).map(Arc::new);
    assert!(picture(&client, &machine, &view).is_none());

    info.features = machine.features.clone();
    info.machine_id = None;
    assert!(Source::from_info(&client, &info).is_none());
    info.machine_id = Some(" ".into());
    assert!(Source::from_info(&client, &info).is_none());
    info.machine_id = machine.machine_id;
    info.id = None;
    assert!(Source::from_info(&client, &info).is_none());
}

#[test]
fn only_offered_desktop_displays_can_supply_frames() {
    for (platform, provider, display) in [
        ("darwin", "v2", DISPLAY),
        ("win32", "VNC", "vnc:screen"),
        ("linux", "VNC", "vnc:desktop"),
    ] {
        let client = remote();
        let (machine, mut view) = desktop(&client, platform, provider, display);
        let source = Source::for_machine(&client, &machine).unwrap();
        assert!(source.picture(&view).is_some());
        for prefix in ["simulator", "computer-use"] {
            let other = showing(view.clone(), &format!("{prefix}:{DISPLAY}"));
            assert!(source.picture(&other).is_none());
        }
        view.displays = Default::default();
        assert!(source.picture(&view).is_none());
    }
}

#[test]
fn a_retained_picture_is_masked_during_host_notices_switches_and_reconnects() {
    let client = remote();
    let (machine, mut view) = desktop(&client, "linux", "VNC", "vnc:desktop");
    let source = Source::for_machine(&client, &machine).unwrap();
    view.notice = Some("Sharing paused".into());
    assert!(source.picture(&view).is_none());
    view.notice = None;
    assert!(source.picture(&view).is_some());
    view.switch_to("vnc:screen".into());
    assert!(source.picture(&view).is_none());
    view = showing(view, "vnc:screen");
    view.settle_on_first_picture();
    assert!(source.picture(&view).is_some());
    view.phase = Phase::Reconnecting;
    assert!(source.picture(&view).is_none());
    view.phase = Phase::Live;
    view.picture = None;
    assert!(source.picture(&view).is_none());
}
