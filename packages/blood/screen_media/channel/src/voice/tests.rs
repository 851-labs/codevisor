use super::*;
use std::net::Ipv4Addr;
use std::sync::Arc;
use str0m::change::SdpOffer;

fn frame(i: usize) -> [i16; FRAME] {
    std::array::from_fn(|j| (((j + i * FRAME) as f32 * 0.0576).sin() * 9000.) as i16)
}

fn tick(t: Instant, ms: usize) -> Instant {
    t + Duration::from_millis(ms as u64)
}

#[test]
fn bidirectional_audio_with_the_server_sdp_contract() -> Result<()> {
    let start = Instant::now();
    let ip = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let mut a = Peer::offer(ip, start)?;
    let sdp = String::from_utf8(a.call(101, &[])?)?;
    assert!(sdp.contains("m=audio") && sdp.contains("m=application"));
    assert!(!sdp.contains("m=video"));
    let (mut rtc, socket) = endpoint(ip, start)?;
    let answer = rtc
        .sdp_api()
        .accept_offer(SdpOffer::from_sdp_string(&sdp)?)?;
    let mut b = Peer::new(rtc, socket, a.mid, Link::Connecting(tick(start, 10000)))?;
    a.accept(&answer.to_sdp_string(), start)?;
    let mut sent = 0;
    let mut heard = [false; 2];
    for ms in 0..2000 {
        let now = tick(start, ms);
        a.pump(now)?;
        b.pump(now)?;
        if ms % 20 != 0 || !matches!(a.link, Link::Live) || !matches!(b.link, Link::Live) {
            continue;
        }
        for (index, peer) in [&mut a, &mut b].into_iter().enumerate() {
            peer.capture(now, &frame(sent))?;
            let mut out = [0; FRAME];
            peer.playout.render(now, &mut out);
            heard[index] |= out.iter().any(|s| s.unsigned_abs() > 500);
        }
        if heard == [true, true] {
            return Ok(());
        }
        sent += 1;
    }
    bail!("no bidirectional audio after {sent} frames: {heard:?}")
}

#[test]
fn reordered_doubled_and_late_packets_across_wrap() -> Result<()> {
    let t = Instant::now();
    let mut enc = opus::Encoder::new(RATE, opus::Channels::Mono, opus::Application::Voip)?;
    let mut clean = Playout::new()?;
    let mut disturbed = Playout::new()?;
    let packets = (0..8)
        .map(|i| enc.encode_vec(&frame(i), 1275).map(Arc::<[u8]>::from))
        .collect::<opus::Result<Vec<_>>>()?;
    let stamp = |i: usize| ((i * FRAME) as u32).wrapping_sub(2 * FRAME as u32);
    for i in 0..8 {
        clean.insert(t, stamp(i), packets[i].clone());
    }
    for i in [1, 0, 3, 2, 1, 4, 6, 7, 5, 7] {
        disturbed.insert(t, stamp(i), packets[i].clone());
    }
    let mut out = [0; FRAME];
    disturbed.render(tick(t, 79), &mut out);
    assert_eq!(out, [0; FRAME]);
    for i in 0..8 {
        let now = tick(t, 80 + i * 20);
        let mut reference = [0; FRAME];
        clean.render(now, &mut reference);
        disturbed.render(now, &mut out);
        assert_eq!(out, reference);
        disturbed.insert(now, stamp(i), packets[i].clone());
    }
    Ok(())
}

#[test]
fn missing_frame_uses_prediction_then_a_long_gap_becomes_silence() -> Result<()> {
    let t = Instant::now();
    let mut enc = opus::Encoder::new(RATE, opus::Channels::Mono, opus::Application::Voip)?;
    let mut q = Playout::new()?;
    for i in 0..5 {
        q.insert(
            t,
            (i * FRAME) as u32,
            enc.encode_vec(&frame(i), 1275)?.into(),
        );
    }
    let mut out = [0; FRAME];
    for i in 0..9 {
        q.render(tick(t, 80 + 20 * i), &mut out);
        if i == 5 {
            assert!(out.iter().any(|s| s.unsigned_abs() > 100));
        }
    }
    assert_eq!(out, [0; FRAME]);
    let next: Arc<[u8]> = enc.encode_vec(&frame(10), 1275)?.into();
    q.insert(tick(t, 300), 0, next.clone());
    q.render(tick(t, 400), &mut out);
    assert_eq!(out, [0; FRAME]);
    q.insert(tick(t, 500), 25 * FRAME as u32, next);
    q.render(tick(t, 580), &mut out);
    assert!(out.iter().any(|s| s.unsigned_abs() > 100));
    Ok(())
}

// Capture the device monitor into VOICE_FIXTURE/input.raw to listen to the two
// runs. By default this runs entirely in memory on generated PCM.
#[test]
fn five_percent_loss_and_eighty_ms_jitter() -> Result<()> {
    let dir = std::env::var_os("VOICE_FIXTURE").map(std::path::PathBuf::from);
    let samples = match &dir {
        Some(folder) => std::fs::read(folder.join("input.raw"))?
            .chunks_exact(2)
            .map(|p| i16::from_le_bytes([p[0], p[1]]))
            .collect::<Vec<_>>(),
        None => (0..500).flat_map(frame).collect(),
    };
    let t = Instant::now();
    let mut peer = Peer::offer(IpAddr::V4(Ipv4Addr::LOCALHOST), t)?;
    let mut packets = Vec::new();
    for pcm in samples.chunks_exact(FRAME) {
        packets.push(Arc::<[u8]>::from(peer.encoder.encode_vec(pcm, 1275)?));
    }
    let frames = packets.len() / 20 * 20;
    ensure!(frames >= 100);
    let mut runs = Vec::new();
    for impaired in [false, true] {
        let mut q = Playout::new()?;
        let mut events = vec![];
        for (i, p) in packets.iter().take(frames).enumerate() {
            if impaired && i % 20 == (i / 20 * 13 + 7) % 20 {
                continue;
            }
            let jitter = if impaired {
                (i * 47 + i * i % 23) % 81
            } else {
                0
            };
            events.push((20 * i + jitter, (i * FRAME) as u32, p.clone()));
        }
        events.sort_by_key(|e| e.0);
        assert_eq!(
            events.len(),
            if impaired { frames * 19 / 20 } else { frames }
        );
        let mut events = events.into_iter().peekable();
        let mut pcm = Vec::new();
        for ms in (0..frames * 20 + 80).step_by(10) {
            while let Some((at, stamp, p)) = events.next_if(|e| e.0 <= ms) {
                q.insert(tick(t, at), stamp, p);
            }
            let mut block = [0; FRAME / 2];
            q.render(tick(t, ms), &mut block);
            if ms >= 80 {
                pcm.extend(block);
            } else {
                assert!(block.iter().all(|s| *s == 0));
            }
        }
        if let Some(folder) = &dir {
            let name = if impaired { "loss.raw" } else { "clean.raw" };
            std::fs::write(
                folder.join(name),
                pcm.iter().flat_map(|s| s.to_le_bytes()).collect::<Vec<_>>(),
            )?;
        }
        runs.push(pcm);
    }
    let power = |v: &[i16]| v.iter().map(|&s| f64::from(s).powi(2)).sum::<f64>();
    let relative = power(&runs[1]) / power(&runs[0]);
    assert!((0.75..1.25).contains(&relative), "power ratio {relative}");
    Ok(())
}

#[test]
fn time_to_a_local_answer() -> Result<()> {
    let ip = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let start = Instant::now();
    let mut a = Peer::offer(ip, start)?;
    let sdp = String::from_utf8(a.call(101, &[])?)?;
    let (mut rtc, socket) = endpoint(ip, start)?;
    let answer = rtc
        .sdp_api()
        .accept_offer(SdpOffer::from_sdp_string(&sdp)?)?;
    let mut b = Peer::new(rtc, socket, a.mid, Link::Connecting(tick(start, 10000)))?;
    a.accept(&answer.to_sdp_string(), Instant::now())?;
    while !matches!(a.link, Link::Live) || !matches!(b.link, Link::Live) {
        ensure!(start.elapsed() < Duration::from_secs(5));
        a.pump(Instant::now())?;
        b.pump(Instant::now())?;
        std::thread::sleep(Duration::from_millis(1));
    }
    // A fake respondent starts its first frame as soon as speech is audible.
    let spoke = Instant::now();
    let mut answer = None;
    let mut count = 0;
    loop {
        let now = Instant::now();
        ensure!(spoke.elapsed() < Duration::from_secs(5));
        a.pump(now)?;
        b.pump(now)?;
        if now >= tick(spoke, count * 20) {
            if count > 0 {
                a.capture(now, &frame(count))?;
            }
            let mut out = [0; FRAME];
            b.playout.render(now, &mut out);
            if answer.is_some() {
                b.capture(now, &frame(count))?;
            } else if out.iter().any(|s| s.unsigned_abs() > 500) {
                answer = Some(now);
            }
            a.playout.render(now, &mut out);
            if out.iter().any(|s| s.unsigned_abs() > 500) {
                println!(
                    "Local speech to reply {:?}, including two playout buffers",
                    now - spoke
                );
                return Ok(());
            }
            count += 1;
        }
        std::thread::sleep(Duration::from_millis(1));
    }
}

#[test]
fn a_muted_microphone_is_heard_by_the_canceller_alone() -> Result<()> {
    let start = Instant::now();
    let ip = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let mut app = Peer::offer(ip, start)?;
    let offer = String::from_utf8(app.call(101, &[])?)?;
    let (mut rtc, socket) = endpoint(ip, start)?;
    let answer = rtc
        .sdp_api()
        .accept_offer(SdpOffer::from_sdp_string(&offer)?)?;
    let mut bot = Peer::new(rtc, socket, app.mid, Link::Connecting(tick(start, 10000)))?;
    app.accept(&answer.to_sdp_string(), start)?;
    app.call(107, b"1")?;
    let (mut sent, mut muted, mut open) = (0, 0, 0);
    for ms in 0..3000 {
        let now = tick(start, ms);
        app.pump(now)?;
        bot.pump(now)?;
        if ms % 20 != 0 || !matches!(app.link, Link::Live) || !matches!(bot.link, Link::Live) {
            continue;
        }
        let words: Vec<u8> = frame(sent).into_iter().flat_map(i16::to_le_bytes).collect();
        // Muted for a second, and then heard. What is on its way counts for neither.
        app.call(if sent < 50 { 108 } else { 104 }, &words)?;
        app.call(105, &[])?;
        let mut out = [0; FRAME];
        bot.playout.render(now, &mut out);
        let loudest = out.iter().map(|s| s.unsigned_abs()).max().unwrap_or(0);
        match sent {
            0..50 => muted = muted.max(loudest),
            65.. => open = open.max(loudest),
            _ => {}
        }
        sent += 1;
    }
    ensure!(sent > 80, "only {sent} frames");
    assert!(muted < 50, "the bot heard {muted} of a muted microphone");
    assert!(open > 500, "the bot heard {open} of an open microphone");
    Ok(())
}
