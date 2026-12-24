use super::*;
use crate::{BUNDLE, FLAG};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, ffi::OsString, future::ready};
use tempfile::TempDir;
use tokio::{io::duplex, sync::mpsc};

fn address(dir: &TempDir, target: &Callbacks) -> String {
    let channel = target.channel();
    if cfg!(target_os = "macos") {
        let name = hex::encode(&Sha256::digest(channel)[..8]);
        return dir.path().join(name).to_str().unwrap().to_owned();
    }
    channel
}

fn launch(target: &Callbacks, url: &str) -> Launch {
    Launch::parse([FLAG, target.scheme(), &target.profile, url].map(OsString::from))
        .unwrap()
        .unwrap()
}

fn registered() -> impl Future<Output = io::Result<Registration>> {
    ready(Ok(Registration::Registered))
}

#[tokio::test]
async fn concurrent_launches_reach_one_listener_while_a_partial_frame_is_pending() {
    let dir = tempfile::tempdir().unwrap();
    let target = Callbacks::packaged(dir.path(), false).unwrap();
    let address = address(&dir, &target);
    let listener = target.bind_at(&address).unwrap();
    assert!(target.bind_at(&address).is_err());
    let (sender, mut receiver) = mpsc::channel(8);

    let clients = async move {
        let mut stalled = target.connect(&address).await.unwrap();
        let last = format!("{BUNDLE}://signed-in");
        stalled.write_u16(last.len() as u16).await.unwrap();

        let mut pending = JoinSet::new();
        let mut expected = BTreeSet::new();
        for i in 0..8 {
            let url = format!("{BUNDLE}://cloud-auth?ott=fixture%2B{i}");
            let launch = launch(&target, &url);
            expected.insert(url);
            let channel = address.clone();
            pending.spawn(async move { launch.forward_to(&channel, registered()).await });
        }
        while let Some(result) = pending.join_next().await {
            result.unwrap().unwrap();
        }
        while let Ok(url) = receiver.try_recv() {
            assert!(expected.remove(&url));
        }
        assert!(expected.is_empty());

        stalled.write_all(last.as_bytes()).await.unwrap();
        assert_eq!(stalled.read_u8().await.unwrap(), ACCEPTED);
        assert!(receiver.try_recv().is_ok_and(|url| url == last));
        drop(receiver);
    };
    let (result, ()) = tokio::join!(listener.run(sender), clients);
    result.unwrap();
}

#[tokio::test]
async fn receiver_rejects_malformed_foreign_truncated_and_oversized_frames() {
    let target = crate::tests::bundled();
    let (sender, mut receiver) = mpsc::channel(1);
    let (activate, mut activations) = mpsc::channel(1);
    for (size, data) in [
        (0, &b""[..]),
        (1, &[0xff][..]),
        (5, &b"cut"[..]),
        (link::MAX_URL + 1, &b""[..]),
        (0, &b"codevisor-dev-d45f39c0ae://activate"[..]),
        (0, &b"codevisor-dev-aaaaaaaaaa://cloud-auth?ott=fixture"[..]),
        (0, &b"codevisor-dev-d45f39c0ae://cloud-auth?ott=x&ott=y"[..]),
    ] {
        let (mut writer, stream) = duplex(256);
        writer.write_u16(size.max(data.len()) as u16).await.unwrap();
        writer.write_all(data).await.unwrap();
        writer.shutdown().await.unwrap();
        let error = receive(stream, &target, &sender, Some(&activate))
            .await
            .unwrap_err();
        if size > link::MAX_URL {
            assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
        }
        assert!(writer.read_u8().await.is_err());
        assert!(receiver.try_recv().is_err());
        assert!(activations.try_recv().is_err());
    }
}

#[tokio::test]
async fn forwarding_needs_an_acknowledgement_from_an_open_shell() {
    let target = crate::tests::bundled();
    let (sender, receiver) = mpsc::channel(1);
    drop(receiver);
    let (writer, stream) = duplex(256);
    let (sent, accepted) = tokio::join!(
        send(writer, "codevisor-dev-d45f39c0ae://signed-in"),
        receive(stream, &target, &sender, None),
    );
    assert!(sent.is_err());
    assert_eq!(accepted.unwrap_err().kind(), io::ErrorKind::BrokenPipe);
}

#[tokio::test]
async fn activation_cannot_arrive_via_a_url_or_be_acknowledged_without_a_receiver() {
    let target = crate::tests::bundled();
    let frame = target.activation_frame();
    for value in [frame.as_str(), "codevisor-dev-d45f39c0ae://activate"] {
        let args = [FLAG, BUNDLE, &target.profile, value].map(OsString::from);
        assert!(Launch::parse(args).is_err());
    }
    let (sender, mut urls) = mpsc::channel(1);
    let (activate, activations) = mpsc::channel(1);
    drop(activations);
    for receiver in [None, Some(&activate)] {
        let (writer, stream) = duplex(256);
        let (sent, accepted) = tokio::join!(
            send(writer, &frame),
            receive(stream, &target, &sender, receiver),
        );
        assert!(sent.is_err());
        assert!(accepted.is_err());
        assert!(urls.try_recv().is_err());
    }
}

#[tokio::test]
async fn a_relaunch_before_the_owner_binds_delivers_one_activation() {
    let dir = tempfile::tempdir().unwrap();
    let target = Callbacks::worktree(dir.path(), &dir.path().join("profile")).unwrap();
    let endpoint = address(&dir, &target);
    let (sender, mut urls) = mpsc::channel(1);
    let (activate, mut activations) = mpsc::channel(1);

    let relaunch = async {
        let result = target.activate_at(&endpoint).await;
        urls.close();
        result
    };
    let owner = async {
        let listener = target.bind_at(&endpoint).unwrap();
        listener.run_with_activation(sender, activate).await
    };
    let (sent, served) = tokio::join!(biased; relaunch, owner);
    sent.unwrap();
    served.unwrap();
    activations.try_recv().unwrap();
    assert!(activations.try_recv().is_err());
    assert!(urls.try_recv().is_err());
}

#[tokio::test]
#[cfg(all(debug_assertions, any(target_os = "linux", windows)))]
async fn stale_alpha_registration_cannot_redirect_through_a_debug_binary() {
    let dir = tempfile::tempdir().unwrap();
    let target = Callbacks::packaged(dir.path(), false).unwrap();
    let request = launch(&target, &format!("{BUNDLE}://signed-in"));
    let error = request.forward().await.unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
}

#[tokio::test]
async fn a_redirect_before_bind_survives_a_stale_connection_and_arrives_once() {
    let dir = tempfile::tempdir().unwrap();
    let target = Callbacks::packaged(dir.path(), true).unwrap();
    let endpoint = address(&dir, &target);
    let url = format!("{}://cloud-auth?ott=fixture%2Breturn", target.scheme());
    let request = launch(&target, &url);
    let (sender, mut urls) = mpsc::channel(2);
    let (activate, mut activations) = mpsc::channel(1);
    let redirect = async {
        let result = request.forward_to(&endpoint, registered()).await;
        urls.close();
        result
    };
    let owner = async {
        let mut listener = target.bind_at(&endpoint).unwrap();
        drop(listener.incoming.accept().await.unwrap());
        listener.run_with_activation(sender, activate).await
    };
    tokio::try_join!(biased; redirect, owner).unwrap();
    assert!(urls.try_recv().is_ok_and(|value| value == url));
    assert!(urls.try_recv().is_err());
    assert!(activations.try_recv().is_err());
}

#[tokio::test]
async fn losing_the_ack_after_delivery_does_not_replay_the_callback() {
    let dir = tempfile::tempdir().unwrap();
    let target = Callbacks::worktree(dir.path(), &dir.path().join("profile")).unwrap();
    let endpoint = address(&dir, &target);
    let mut listener = target.bind_at(&endpoint).unwrap();
    let url = format!("{}://cloud-auth?ott=private-fixture", target.scheme());
    let request = launch(&target, &url);
    let (sender, mut urls) = mpsc::channel(1);

    let owner = async {
        let mut stream = listener.incoming.accept().await?;
        target.identify(&mut stream, Role::Owner).await?;
        let size = stream.read_u16().await?;
        let mut bytes = vec![0; usize::from(size)];
        stream.read_exact(&mut bytes).await?;
        assert!(bytes == url.as_bytes());
        drop(stream);
        listener.run(sender).await
    };
    let redirect = async {
        let error = request
            .forward_to(&endpoint, registered())
            .await
            .unwrap_err();
        assert!(disconnected(&error));
        assert!(!format!("{error:?}").contains("private-fixture"));
        urls.close();
        Ok(())
    };
    tokio::try_join!(owner, redirect).unwrap();
    assert!(urls.try_recv().is_err());
}

#[tokio::test]
async fn cancellation_while_the_inbox_is_full_cannot_enqueue_a_late_callback() {
    let target = crate::tests::bundled();
    let (sender, mut urls) = mpsc::channel(1);
    sender.try_send(String::new()).unwrap();
    let (mut client, server) = duplex(256);
    let url = format!("{BUNDLE}://cloud-auth?ott=fixture");
    client.write_u16(url.len() as u16).await.unwrap();
    client.write_all(url.as_bytes()).await.unwrap();
    let cancel = async {
        drop(client);
        urls.try_recv().unwrap();
    };
    let (received, ()) = tokio::join!(biased; receive(server, &target, &sender, None), cancel);
    assert_eq!(received.unwrap_err().kind(), io::ErrorKind::BrokenPipe);
    assert!(urls.try_recv().is_err());
}

#[tokio::test]
async fn another_owner_on_the_same_scheme_never_receives_callback_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let intended = Callbacks::packaged(dir.path(), false).unwrap();
    let other = Callbacks::packaged(&dir.path().join("other"), false).unwrap();
    let endpoint = address(&dir, &other);
    let mut listener = other.bind_at(&endpoint).unwrap();
    let request = launch(
        &intended,
        &format!("{BUNDLE}://cloud-auth?ott=private-fixture"),
    );
    let owner = async {
        let mut stream = listener.incoming.accept().await.unwrap();
        let error = other.identify(&mut stream, Role::Owner).await.unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert!(stream.read_u8().await.is_err());
    };
    let (sent, ()) = tokio::join!(request.forward_to(&endpoint, registered()), owner);
    assert_eq!(sent.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
}

#[tokio::test]
async fn launches_never_fall_back_to_another_open_profile_or_scheme() {
    let dir = tempfile::tempdir().unwrap();
    let bundle = Callbacks::packaged(dir.path(), false).unwrap();
    let profile = dir.path().join("other");
    let other = Callbacks::packaged(&profile, false).unwrap();
    let worktree = Callbacks::worktree(dir.path(), &profile).unwrap();
    let first = bundle.bind_at(&address(&dir, &bundle)).unwrap();
    let second = other.bind_at(&address(&dir, &other)).unwrap();
    let (tx1, mut inbox1) = mpsc::channel(1);
    let (tx2, mut inbox2) = mpsc::channel(1);
    let (activate, mut activations) = mpsc::channel(1);

    let route = async move {
        let missing = launch(&worktree, &format!("{}://signed-in", worktree.scheme()));
        let absent = address(&dir, &missing.target);
        tokio::select! {
            biased;
            _ = missing.forward_to(&absent, registered()) => panic!("missing owner must wait"),
            _ = ready(()) => {}
        }
        let endpoint = address(&dir, &other);
        assert!(bundle.activate_at(&endpoint).await.is_err());
        assert!(worktree.activate_at(&endpoint).await.is_err());
        assert!(activations.try_recv().is_err());
        #[cfg(target_os = "macos")]
        other.activate_at(&endpoint).await.unwrap();
        #[cfg(not(target_os = "macos"))]
        other.activate().await.unwrap();
        activations.try_recv().unwrap();
        assert!(inbox2.try_recv().is_err());

        let url = format!("{BUNDLE}://cloud-auth?ott=fixture");
        let request = launch(&other, &url);
        for state in [Registration::Available, Registration::Conflict] {
            let error = request
                .forward_to(&endpoint, ready(Ok(state)))
                .await
                .unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        }
        assert!(inbox2.try_recv().is_err());
        request.forward_to(&endpoint, registered()).await.unwrap();
        assert!(inbox2.try_recv().is_ok_and(|received| received == url));
        assert!(activations.try_recv().is_err());
        assert!(inbox1.try_recv().is_err());
        drop((inbox1, inbox2));
    };
    let (a, b, ()) = tokio::join!(
        first.run(tx1),
        second.run_with_activation(tx2, activate),
        route
    );
    a.unwrap();
    b.unwrap();
}
