//! A single audio-only peer. Owned and pumped by a voice worker, never by the window.
//! No provider credentials come here. Only the offer and answer cross the call API.
mod echo;
mod playout;
#[cfg(test)]
mod tests;

use anyhow::{Context, Result, bail, ensure};
use echo::Echo;
use playout::{FRAME, Playout, RATE};
use std::io::ErrorKind;
use std::net::{IpAddr, UdpSocket};
use std::time::{Duration, Instant};
use str0m::change::{SdpAnswer, SdpPendingOffer};
use str0m::media::{Direction, MediaKind, Mid};
use str0m::net::{Protocol, Receive};
use str0m::rtp::RtpWrite;
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc, RtcConfig};

enum Link {
    Offered(SdpPendingOffer, String),
    Connecting(Instant),
    Live,
    Closed,
}

pub(super) struct Peer {
    rtc: Rtc,
    socket: UdpSocket,
    mid: Mid,
    link: Link,
    encoder: opus::Encoder,
    playout: Playout,
    echo: Option<Echo>,
    seq: u64,
    stamp: u32,
    events: std::collections::VecDeque<Vec<u8>>,
}

fn endpoint(ip: IpAddr, now: Instant) -> Result<(Rtc, UdpSocket)> {
    let socket = UdpSocket::bind((ip, 0))?;
    socket.set_nonblocking(true)?;
    let mut rtc = RtcConfig::new()
        .set_crypto_provider(str0m::crypto::from_feature_flags().into())
        .clear_codecs()
        .enable_opus(true, false)
        .set_rtp_mode(true)
        .build(now);
    let candidate = Candidate::host(socket.local_addr()?, "udp")?;
    rtc.add_local_candidate(candidate)
        .context("local candidate")?;
    Ok((rtc, socket))
}

impl Peer {
    pub fn offer(ip: IpAddr, now: Instant) -> Result<Self> {
        let (mut rtc, socket) = endpoint(ip, now)?;
        let mut changes = rtc.sdp_api();
        let mid = changes.add_media(
            MediaKind::Audio,
            Direction::SendRecv,
            Some("voice".into()),
            Some("microphone".into()),
            None,
        );
        changes.add_channel("oai-events".into());
        let (sdp, pending) = changes.apply().context("offer")?;
        Self::new(
            rtc,
            socket,
            mid,
            Link::Offered(pending, sdp.to_sdp_string()),
        )
    }

    fn new(rtc: Rtc, socket: UdpSocket, mid: Mid, link: Link) -> Result<Self> {
        let mut encoder = opus::Encoder::new(RATE, opus::Channels::Mono, opus::Application::Voip)?;
        encoder.set_bitrate(opus::Bitrate::Bits(24_000))?;
        encoder.set_inband_fec(true)?;
        encoder.set_packet_loss_perc(5)?;
        Ok(Self {
            rtc,
            socket,
            mid,
            link,
            encoder,
            playout: Playout::new()?,
            echo: None,
            seq: 0,
            stamp: 0,
            events: Default::default(),
        })
    }

    pub fn accept(&mut self, answer: &str, now: Instant) -> Result<()> {
        let answer = SdpAnswer::from_sdp_string(answer)?;
        ensure!(matches!(self.link, Link::Offered(..)), "unexpected answer");
        let Link::Offered(pending, _) = std::mem::replace(&mut self.link, Link::Closed) else {
            bail!("unexpected answer")
        };
        self.rtc.sdp_api().accept_answer(pending, answer)?;
        self.link = Link::Connecting(now + Duration::from_secs(10));
        Ok(())
    }

    pub fn capture(&mut self, now: Instant, pcm: &[i16; FRAME]) -> Result<()> {
        ensure!(matches!(self.link, Link::Live), "not connected");
        let payload = self.encoder.encode_vec(pcm, 1275)?;
        let media = self.rtc.media(self.mid).context("missing audio")?;
        let pt = *media.remote_pts().first().context("missing Opus payload")?;
        let mut direct = self.rtc.direct_api();
        let stream = direct
            .stream_tx_by_mid(self.mid, None)
            .context("missing sender")?;
        stream.write_rtp(RtpWrite::new(pt, self.seq.into(), self.stamp, now, payload));
        self.seq += 1;
        self.stamp = self.stamp.wrapping_add(FRAME as u32);
        Ok(())
    }

    fn event(&mut self, event: Event, now: Instant) -> Result<()> {
        match event {
            Event::Connected => self.link = Link::Live,
            Event::RtpPacket(p) => self.playout.insert(now, p.header.timestamp, p.payload),
            Event::ChannelData(d) if !d.binary && d.data.len() <= 262144 => {
                ensure!(self.events.len() < 64, "voice events overflow");
                self.events.push_back(d.data);
            }
            Event::IceConnectionStateChange(IceConnectionState::Disconnected)
            | Event::ChannelClose(_) => self.link = Link::Closed,
            _ => {}
        }
        Ok(())
    }

    // Bound work per tick even when UDP input is continuous.
    pub fn pump(&mut self, now: Instant) -> Result<()> {
        if let Link::Connecting(deadline) = self.link {
            ensure!(now < deadline, "connection timeout");
        }
        let destination = self.socket.local_addr()?;
        self.rtc.handle_input(Input::Timeout(now))?;
        let mut buf = [0; 2048];
        for _ in 0..256 {
            match self.rtc.poll_output()? {
                Output::Transmit(t) => {
                    self.socket.send_to(&t.contents, t.destination)?;
                }
                Output::Event(event) => self.event(event, now)?,
                Output::Timeout(_) => {
                    let (n, source) = match self.socket.recv_from(&mut buf) {
                        Ok(packet) => packet,
                        Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                        Err(e) => return Err(e.into()),
                    };
                    let Ok(contents) = buf[..n].try_into() else {
                        continue;
                    };
                    let packet = Receive {
                        proto: Protocol::Udp,
                        source,
                        destination,
                        contents,
                    };
                    let input = Input::Receive(now, packet);
                    if self.rtc.accepts(&input) {
                        self.rtc.handle_input(input)?;
                    }
                }
            }
        }
        ensure!(
            self.rtc.is_alive() && !matches!(self.link, Link::Closed),
            "peer closed"
        );
        Ok(())
    }
}

impl Peer {
    pub fn open() -> Result<Self> {
        // UDP connect asks the OS for an outbound interface. No data is sent.
        let route = UdpSocket::bind("0.0.0.0:0")?;
        route.connect("192.0.2.1:9")?;
        Self::offer(route.local_addr()?.ip(), Instant::now())
    }

    pub fn call(&mut self, op: u64, input: &[u8]) -> Result<Vec<u8>> {
        let now = Instant::now();
        match op {
            101 => match &self.link {
                Link::Offered(_, sdp) => Ok(sdp.as_bytes().to_vec()),
                _ => bail!("already answered"),
            },
            102 => {
                self.accept(std::str::from_utf8(input)?, now)?;
                Ok(vec![])
            }
            103 => {
                if let Err(error) = self.pump(now) {
                    self.link = Link::Closed;
                    return Ok(error.to_string().into_bytes());
                }
                Ok(if matches!(self.link, Link::Live) {
                    b"connected".to_vec()
                } else {
                    b"connecting".to_vec()
                })
            }
            // 108 is what a muted microphone hears. It is for the canceller alone, and silence goes out.
            104 | 108 => {
                ensure!(input.len() == FRAME * 2);
                let mut pcm =
                    std::array::from_fn(|i| i16::from_le_bytes([input[2 * i], input[2 * i + 1]]));
                if let Some(echo) = &mut self.echo {
                    echo.heard(&mut pcm)?;
                }
                if op == 108 {
                    pcm = [0; FRAME];
                }
                self.capture(now, &pcm)?;
                Ok(vec![])
            }
            105 => {
                let mut pcm = [0; FRAME];
                self.playout.render(now, &mut pcm);
                if let Some(echo) = &mut self.echo {
                    echo.played(&pcm)?;
                }
                Ok(pcm.into_iter().flat_map(i16::to_le_bytes).collect())
            }
            106 => Ok(self.events.pop_front().unwrap_or_default()),
            107 => {
                // The next device has another room and another delay, so each starts anew.
                self.echo = (input == b"1").then(Echo::new);
                Ok(vec![])
            }
            _ => bail!("unknown voice operation"),
        }
    }
}
