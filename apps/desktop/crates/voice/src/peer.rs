use crate::{
    Level,
    audio::{DeviceMonitor, Devices},
    session::{Event, LOST, Session},
    signaling::Line,
};
use anyhow::{Result, ensure};
use desktop_core::Client;
use libwebrtc::{
    audio_track::RtcAudioTrack,
    data_channel::{DataChannel, DataChannelState},
    media_stream_track::MediaStreamTrack,
    peer_connection::{IceGatheringState, OfferOptions, PeerConnection, PeerConnectionState},
    peer_connection_factory::{
        ContinualGatheringPolicy, PeerConnectionFactory, RtcConfiguration,
        native::PeerConnectionFactoryExt,
    },
    session_description::{SdpType, SessionDescription},
};
use std::time::{Duration, Instant};
use tokio::{
    sync::{mpsc, watch},
    time::{Interval, MissedTickBehavior, interval, timeout},
};

const SAMPLE_INTERVAL: Duration = Duration::from_millis(100);
const DEVICE_INTERVAL: Duration = Duration::from_secs(2);

pub(super) async fn run(
    client: Client,
    session: String,
    mut mute: watch::Receiver<bool>,
    audio: std::sync::Arc<tokio::sync::Mutex<()>>,
    updates: watch::Sender<Session>,
) -> Result<()> {
    let mut cancellation = mute.clone();
    tokio::select! {
        biased;
        _ = cancellation.wait_for(|_| false) => Ok(()),
        _ = updates.closed() => Ok(()),
        result = async {
            let _audio = audio.lock().await;
            connect(client, session, &mut mute, &updates).await
        } => result,
    }
}

async fn connect(
    client: Client,
    session: String,
    mute: &mut watch::Receiver<bool>,
    updates: &watch::Sender<Session>,
) -> Result<()> {
    let devices = Devices::open().await?;
    let microphone = devices.0.create_device_audio_track("microphone");
    let mut peer = Peer::new(&devices.0, microphone)?;
    let sdp = peer.offer().await?;
    let line = Line::dial(client, session, sdp, mute.clone()).await?;
    let answer = SessionDescription::parse(line.sdp(), SdpType::Answer)
        .map_err(|_| anyhow::anyhow!("The call couldn't start. Try again."))?;
    peer.connection.set_remote_description(answer).await?;
    peer.listen(&devices, mute, updates).await
}

async fn sample(clock: &mut Interval, connection: &PeerConnection, live: bool) -> Level {
    clock.tick().await;
    if !live {
        return Level::default();
    }
    match timeout(Duration::from_millis(500), connection.get_stats()).await {
        Ok(Ok(stats)) => Level::from_stats(stats),
        _ => Level::default(),
    }
}

fn closing(bytes: &[u8]) -> Option<Event> {
    let event: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    if event["type"] != "session.closed" {
        return None;
    }
    Some(Event::Closed(match event["reason"].as_str() {
        Some("expired") => Some("The call timed out."),
        Some("content") => Some("OpenAI ended the call."),
        Some("remote_hangup" | "connection_lost") => Some(LOST),
        _ => None,
    }))
}

struct Peer {
    connection: PeerConnection,
    channel: DataChannel,
    microphone: RtcAudioTrack,
    events: mpsc::UnboundedReceiver<Event>,
}

impl Peer {
    fn new(factory: &PeerConnectionFactory, microphone: RtcAudioTrack) -> Result<Self> {
        let mut config = RtcConfiguration::default();
        config.continual_gathering_policy = ContinualGatheringPolicy::GatherOnce;
        let connection = factory.create_peer_connection(config)?;
        let (tx, events) = mpsc::unbounded_channel();
        let state = tx.clone();
        connection.on_connection_state_change(Some(Box::new(move |s| {
            let event = match s {
                PeerConnectionState::Connected => Event::Connected,
                PeerConnectionState::Disconnected => Event::Disconnected,
                PeerConnectionState::Failed | PeerConnectionState::Closed => Event::Failed,
                _ => return,
            };
            let _ = state.send(event);
        })));
        connection.add_track(MediaStreamTrack::Audio(microphone.clone()), &["voice"])?;
        let channel = connection.create_data_channel("oai-events", Default::default())?;
        let channel_state = tx.clone();
        channel.on_state_change(Some(Box::new(move |state| {
            if state == DataChannelState::Closed {
                let _ = channel_state.send(Event::Failed);
            }
        })));
        channel.on_message(Some(Box::new(move |buffer| {
            if let Some(event) = closing(buffer.data) {
                let _ = tx.send(event);
            }
        })));
        Ok(Self {
            connection,
            channel,
            microphone,
            events,
        })
    }

    async fn listen(
        &mut self,
        devices: &Devices,
        mute: &mut watch::Receiver<bool>,
        updates: &watch::Sender<Session>,
    ) -> Result<()> {
        let started = Instant::now();
        let mut monitor = DeviceMonitor::default();
        let mut next_check = started + DEVICE_INTERVAL;
        let mut session = Session::Connecting;
        let mut clock = interval(SAMPLE_INTERVAL);
        clock.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            let live = matches!(session, Session::Live(_));
            tokio::select! {
                biased;
                changed = mute.changed() => {
                    if changed.is_err() {
                        return Ok(());
                    }
                    let enabled = !*mute.borrow_and_update();
                    ensure!(self.microphone.set_enabled(enabled), "Couldn't switch the microphone.");
                    continue;
                }
                event = self.events.recv() => {
                    let now = Instant::now();
                    session.check_timeout(started, now)?;
                    if !session.handle(event.unwrap_or(Event::Failed), now)? {
                        return Ok(());
                    }
                }
                level = sample(&mut clock, &self.connection, live) => {
                    let now = Instant::now();
                    session.check_timeout(started, now)?;
                    if live && now >= next_check {
                        let muted = *mute.borrow();
                        monitor.check(devices, muted)?;
                        next_check = now + DEVICE_INTERVAL;
                    }
                    session.take(level);
                }
            }
            if session.since().is_some() {
                updates.send_replace(session.clone());
            }
        }
    }

    async fn description(&self) -> Result<SessionDescription> {
        Ok(self
            .connection
            .create_offer(OfferOptions {
                offer_to_receive_audio: Some(true),
                ..Default::default()
            })
            .await?)
    }

    async fn offer(&self) -> Result<String> {
        let (tx, mut ice) = mpsc::unbounded_channel();
        let candidates = tx.clone();
        self.connection.on_ice_candidate(Some(Box::new(move |c| {
            let _ = candidates.send(Some((c.sdp_mline_index(), c.candidate())));
        })));
        self.connection
            .on_ice_gathering_state_change(Some(Box::new(move |s| {
                if s == IceGatheringState::Complete {
                    let _ = tx.send(None);
                }
            })));
        let offer = self.description().await?;
        let sdp = offer.to_string();
        self.connection.set_local_description(offer).await?;
        let mut gathered = Vec::new();
        let _ = timeout(Duration::from_secs(1), async {
            while let Some(Some(candidate)) = ice.recv().await {
                gathered.push(candidate);
            }
        })
        .await;
        Ok(with_candidates(&sdp, &gathered))
    }
}

fn with_candidates(sdp: &str, gathered: &[(i32, String)]) -> String {
    let mut index = -1;
    let mut result = String::new();
    for line in sdp.lines() {
        result.push_str(line);
        result.push_str("\r\n");
        if line.starts_with("m=") {
            index += 1;
        }
        if line.starts_with("a=mid:") {
            for (_, candidate) in gathered.iter().filter(|(i, _)| *i == index) {
                result.push_str("a=");
                result.push_str(candidate.trim());
                result.push_str("\r\n");
            }
        }
    }
    result
}

impl Drop for Peer {
    fn drop(&mut self) {
        self.microphone.set_enabled(false);
        self.channel.close();
        self.connection.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use libwebrtc::audio_source::native::NativeAudioSource;

    #[tokio::test]
    async fn device_free_offer_negotiates_duplex_audio_and_events() {
        let factory = PeerConnectionFactory::default();
        let source = NativeAudioSource::new(Default::default(), 48000, 1, 100);
        let track = factory.create_audio_track("microphone", source);
        let peer = Peer::new(&factory, track).unwrap();
        let offer = peer.description().await.unwrap().to_string();
        assert_eq!(
            peer.connection.ice_gathering_state(),
            IceGatheringState::New
        );
        assert!(!factory.is_platform_adm_active());
        SessionDescription::parse(&offer, SdpType::Offer).unwrap();
        let audio = offer
            .split("m=audio ")
            .nth(1)
            .unwrap()
            .split("m=application")
            .next()
            .unwrap();
        assert!(audio.contains("a=sendrecv"));
        assert!(audio.contains("opus/48000"));
        assert!(audio.contains("voice microphone"));
        assert!(offer.contains("m=application"));
        assert_eq!(peer.channel.label(), "oai-events");
        assert!(peer.microphone.set_enabled(false));
        assert!(!peer.microphone.enabled());
    }

    #[test]
    fn candidates_belong_to_their_own_media_section() {
        let sdp = "v=0\r\nm=audio 9\r\na=mid:0\r\nm=application 9\r\na=mid:1\r\n";
        assert_eq!(
            with_candidates(sdp, &[(1, "candidate:B".into()), (0, "candidate:A".into())]),
            "v=0\r\nm=audio 9\r\na=mid:0\r\na=candidate:A\r\nm=application 9\r\na=mid:1\r\na=candidate:B\r\n"
        );
    }

    #[test]
    fn ignores_unrelated_events_and_distinguishes_normal_close_from_failure() {
        for data in ["bad", r#"{"type":"response.done"}"#] {
            assert!(closing(data.as_bytes()).is_none());
        }
        for (reason, expected) in [
            ("expired", Some("The call timed out.")),
            ("content", Some("OpenAI ended the call.")),
            ("remote_hangup", Some(LOST)),
            ("connection_lost", Some(LOST)),
            ("normal", None),
        ] {
            let data = serde_json::json!({"type":"session.closed","reason":reason});
            let Some(Event::Closed(message)) = closing(data.to_string().as_bytes()) else {
                panic!("missed session.closed")
            };
            assert_eq!(message, expected);
        }
    }
}
