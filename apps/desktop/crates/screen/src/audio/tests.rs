use super::*;
use buffer::Buffer;
use output::Decoder;

const SILENCE: [u8; 19] = [
    1, 2, 0x01, 0x02, 0x03, 0x04, 0x80, 0, 0, 0, 0, 0, 0, 1, 0x03, 0xc0, 0xfc, 0xff, 0xfe,
];

#[test]
fn only_bounded_v1_packets_with_the_host_frame_count_reach_the_decoder() {
    let packet = Packet::parse(&SILENCE).unwrap();
    assert_eq!(packet.sequence, 0x01020304);
    assert_eq!(&*packet.payload, &[0xfc, 0xff, 0xfe]);
    for length in 0..=16 {
        assert!(Packet::parse(&SILENCE[..length]).is_none());
    }
    for (index, invalid) in [(0, 2), (1, 0), (1, 1), (1, 3), (14, 0), (15, 0)] {
        let mut bytes = SILENCE;
        bytes[index] = invalid;
        assert!(Packet::parse(&bytes).is_none());
    }
    let mut large = SILENCE.to_vec();
    large.resize(4096, 0);
    assert!(Packet::parse(&large).is_some());
    large.push(0);
    assert!(Packet::parse(&large).is_none());
}

#[test]
fn opus_sequence_wraps_and_invalid_or_late_packets_do_not_advance_it() {
    let mut decoder = Decoder::new().unwrap();
    let packet = |sequence| Packet {
        sequence,
        payload: SILENCE[16..].into(),
    };
    let (gap, samples) = decoder.decode(packet(u32::MAX)).unwrap();
    assert_eq!(gap, 0);
    assert!(samples.iter().all(|x| x.abs() < 0.001));
    assert!(decoder.decode(packet(u32::MAX)).is_none());
    assert!(
        decoder
            .decode(Packet {
                sequence: 1,
                payload: Box::new([0xff])
            })
            .is_none()
    );
    assert_eq!(decoder.decode(packet(0)).unwrap().0, 0);
    assert_eq!(decoder.decode(packet(3)).unwrap().0, 2);
    assert!(decoder.decode(packet(2)).is_none());
}

#[derive(Default)]
struct Wire(Mutex<Vec<bool>>);

impl Subscription for &Wire {
    async fn set_audio(&mut self, enabled: bool) -> Result<()> {
        self.0.lock().unwrap().push(enabled);
        Ok(())
    }
}

#[tokio::test]
async fn audio_requires_fresh_opt_in_and_local_readiness_then_stops_on_mute_or_failure() {
    for fail in [false, true] {
        let (control, mut settings) = Control::new();
        let mut start = Box::pin(enabled(&mut settings));
        assert!(futures::poll!(&mut start).is_pending());
        control.apply(control.settings(), true, 80);
        start.await.unwrap();

        let wire = Wire::default();
        let mut stream = &wire;
        let sink = Sink::default();
        let volume = Arc::new(AtomicU8::new(0));
        let listener = Listener {
            sink: &sink,
            volume: volume.clone(),
        };
        let (sender, mut packets) = mpsc::channel(1);
        let (events, mut status) = mpsc::channel(2);
        let mut play = Box::pin(listener.listen(&mut settings, sender, &mut status, &mut stream));
        assert!(futures::poll!(&mut play).is_pending());
        sink.receive(&SILENCE);
        assert!(packets.try_recv().is_err());
        assert!(wire.0.lock().unwrap().is_empty());

        events.try_send(Event::Ready).unwrap();
        assert!(futures::poll!(&mut play).is_pending());
        assert_eq!(*wire.0.lock().unwrap(), [true]);
        sink.receive(&SILENCE);
        sink.receive(&SILENCE);
        assert_eq!(packets.try_recv().unwrap().sequence, 0x01020304);
        assert!(packets.try_recv().is_err());
        control.apply(control.settings(), true, 55);
        assert!(futures::poll!(&mut play).is_pending());
        assert_eq!(volume.load(Ordering::Relaxed), 55);

        if fail {
            events.try_send(Event::Failed).unwrap();
        } else {
            control.apply(control.settings(), false, 55);
        }
        assert_eq!(play.await.unwrap(), fail);
        assert_eq!(*wire.0.lock().unwrap(), [true, false]);
        assert_eq!(volume.load(Ordering::Relaxed), 0);
        assert!(packets.is_closed());
    }
}

#[tokio::test]
async fn closing_or_muting_during_startup_never_subscribes() {
    for mute in [false, true] {
        let (control, mut settings) = Control::new();
        control.apply(control.settings(), true, 60);
        let sink = Sink::default();
        let wire = Wire::default();
        let mut stream = &wire;
        let listener = Listener {
            sink: &sink,
            volume: Arc::default(),
        };
        let (sender, packets) = mpsc::channel(1);
        let (events, mut status) = mpsc::channel(2);
        let mut play = Box::pin(listener.listen(&mut settings, sender, &mut status, &mut stream));
        assert!(futures::poll!(&mut play).is_pending());
        if mute {
            control.apply(control.settings(), false, 60);
            events.try_send(Event::Ready).unwrap();
        }
        drop(events);
        assert_eq!(play.await.unwrap(), !mute);
        assert!(wire.0.lock().unwrap().is_empty());
        assert!(packets.is_closed());
    }
}

#[tokio::test]
async fn cancelling_the_session_immediately_silences_output_and_closes_the_packet_queue() {
    let (control, mut settings) = Control::new();
    control.apply(control.settings(), true, 100);
    let sink = Sink::default();
    let wire = Wire::default();
    let mut stream = &wire;
    let volume = Arc::new(AtomicU8::new(0));
    let listener = Listener {
        sink: &sink,
        volume: volume.clone(),
    };
    let (sender, mut packets) = mpsc::channel(1);
    let (events, mut status) = mpsc::channel(2);
    events.try_send(Event::Ready).unwrap();
    let mut play = Box::pin(listener.listen(&mut settings, sender, &mut status, &mut stream));
    assert!(futures::poll!(&mut play).is_pending());
    assert_eq!(volume.load(Ordering::Relaxed), 100);
    assert_eq!(*wire.0.lock().unwrap(), [true]);
    drop(play);
    assert_eq!(volume.load(Ordering::Relaxed), 0);
    sink.receive(&SILENCE);
    assert!(packets.try_recv().is_err());
    assert!(packets.is_closed());
}

#[test]
fn stale_settings_cannot_retry_a_failed_device_and_closed_controls_ignore_edits() {
    let (control, settings) = Control::new();
    control.apply(control.settings(), true, 45);
    let original = control.settings();
    control.failed("Disconnected");
    control.apply(original, true, 35);
    assert!(!settings.borrow().enabled);
    assert_eq!(settings.borrow().error, Some("Disconnected"));
    control.apply(control.settings(), true, 105);
    assert_eq!(settings.borrow().volume, 100);
    assert!(settings.borrow().enabled);
    drop(settings);
    let closed = control.settings();
    control.apply(closed, false, 10);
    assert!(control.settings() == closed);
}

fn stereo(left: f32, right: f32) -> buffer::Samples {
    std::array::from_fn(|i| [left, right][i % 2])
}

#[test]
fn playback_primes_inserts_silence_for_loss_and_rebuffers_after_underrun() {
    let mut buffer = Buffer::new();
    let tone = stereo(0.5, -0.25);
    buffer.push(0, &tone);
    let mut scratch = [1.0_f32; 8];
    buffer.render(&mut scratch, 2, 48_000, 1.);
    assert_eq!(scratch, [0.; 8]);
    buffer.push(1, &tone);
    let mut audio = vec![1.0_f32; 3 * 1920 + 2];
    buffer.render(&mut audio, 2, 48_000, 0.5);
    assert_eq!(&audio[..1920], &stereo(0.25, -0.125));
    assert!(audio[1920..3840].iter().all(|&x| x == 0.));
    assert_eq!(&audio[3840..5760], &stereo(0.25, -0.125));
    assert_eq!(audio[5760..], [0., 0.]);

    buffer.push(0, &tone);
    buffer.push(0, &tone);
    buffer.render(&mut scratch, 2, 48_000, 1.);
    assert_eq!(scratch, [0.; 8]);
    buffer.push(0, &tone);
    buffer.render(&mut scratch, 2, 48_000, 1.);
    assert_eq!(&scratch[..2], &[0.5, -0.25]);
}

#[test]
fn a_burst_keeps_only_recent_audio_and_a_large_gap_discards_stale_frames() {
    let mut buffer = Buffer::new();
    for _ in 0..40 {
        buffer.push(0, &stereo(0.25, 0.25));
    }
    buffer.push(0, &stereo(0.5, 0.5));
    let mut mono = vec![1.0_f32; 48_000];
    buffer.render(&mut mono, 1, 48_000, 1.);
    assert_eq!(mono.iter().filter(|&&x| x != 0.).count(), 9120);
    assert!(mono[8160..9120].iter().all(|&x| x == 0.5));

    buffer.push(0, &stereo(-0.25, -0.25));
    buffer.push(usize::MAX, &stereo(0.25, 0.25));
    buffer.push(0, &stereo(0.25, 0.25));
    buffer.push(0, &stereo(0.25, 0.25));
    buffer.render(&mut mono, 1, 48_000, 1.);
    assert_eq!(mono[0], 0.25);
    assert_eq!(mono[2880], 0.);
}

#[test]
fn output_adapts_to_mono_integer_and_multichannel_devices_across_callbacks() {
    let mut buffer = Buffer::new();
    buffer.push(0, &stereo(0.75, 0.25));
    buffer.push(0, &stereo(-0.75, -0.25));
    let mut first = [0i16; 301];
    buffer.render(&mut first, 1, 44_100, 0.5);
    assert_eq!(first, [8192; 301]);
    let mut rest = [0i16; 582];
    buffer.render(&mut rest, 1, 44_100, 0.5);
    assert_eq!(rest[580..], [8192, -8192]);

    let mut surround = [1.0_f32; 6];
    buffer.render(&mut surround, 6, 44_100, 1.);
    assert_eq!(surround, [-0.75, -0.25, 0., 0., 0., 0.]);
    let mut muted = [0u16; 2];
    buffer.render(&mut muted, 2, 44_100, 0.);
    assert_eq!(muted, [32768; 2]);
}

#[test]
fn encoded_vnc_audio_is_discarded_unless_a_playback_slot_is_open() {
    use base64::{Engine, engine::general_purpose::STANDARD};

    let sink = Sink::default();
    let valid = STANDARD.encode(SILENCE);
    sink.receive_encoded(&valid);
    let (sender, mut packets) = mpsc::channel(1);
    *sink.0.lock().unwrap() = Some(sender);
    assert!(packets.try_recv().is_err());
    for invalid in [
        "",
        "subscribe",
        "unsubscribe",
        "!bad!",
        &valid[..valid.len() - 1],
    ] {
        sink.receive_encoded(invalid);
    }
    for index in [0, 1, 14, 15] {
        let mut bad = SILENCE;
        bad[index] = 0;
        sink.receive_encoded(&STANDARD.encode(bad));
    }
    let mut large = SILENCE.to_vec();
    for length in [4097, 4098, 4099, 65536] {
        large.resize(length, 0);
        sink.receive_encoded(&STANDARD.encode(&large));
    }
    assert!(packets.try_recv().is_err());
    sink.receive_encoded(&valid);
    large.resize(4096, 0);
    sink.receive_encoded(&STANDARD.encode(&large));
    let packet = packets.try_recv().unwrap();
    assert_eq!(packet.sequence, 0x01020304);
    assert_eq!(&*packet.payload, &[0xfc, 0xff, 0xfe]);
    assert!(packets.try_recv().is_err());
    let mut decoder = Decoder::new().unwrap();
    let (gap, samples) = decoder.decode(packet).unwrap();
    assert_eq!(gap, 0);
    assert!(samples.iter().all(|sample| sample.abs() < 0.001));
    sink.receive_encoded(&STANDARD.encode(&large));
    assert_eq!(packets.try_recv().unwrap().payload.len(), 4096 - 16);
    let guard = sink.0.lock().unwrap();
    sink.receive_encoded(&valid);
    assert!(packets.try_recv().is_err());
    drop(guard);
}
