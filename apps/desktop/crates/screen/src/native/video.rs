use super::{assembly::Assembly, timing::Timing};
use crate::metrics::Rate;
use crate::session::{Picture, Pictures, Updates, render_image, turned_image};
use anyhow::{Context, Result, ensure};
use codevisor_media::{Event, MediaSession, ReceivedFrame};
use gpui::RenderImage;
use image::RgbaImage;
use rust_h265::{DecodeLimits, Decoder, parse_nal};
use std::sync::Arc;
use tokio::sync::{mpsc, watch};
use yuv::{YuvPlanarImage, YuvRange, YuvStandardMatrix, yuv420_to_bgra, yuv444_to_bgra};

#[derive(Clone, Copy, PartialEq, Debug)]
struct Layout {
    width: u32,
    height: u32,
    rows: u32,
    count: u8,
    generation: u32,
}

impl Layout {
    fn parse(meta: &[u8], id: u8) -> Result<Self> {
        ensure!(meta.len() >= 46 && meta[0] == 2, "Invalid v2 frame header");
        let number = |i: usize| u16::from_be_bytes([meta[i], meta[i + 1]]) as u32;
        let layout = Self {
            width: number(8),
            height: number(10),
            rows: number(12),
            count: meta[7],
            generation: meta
                .get(46..50)
                .map_or(0, |n| u32::from_be_bytes(n.try_into().unwrap())),
        };
        ensure!(
            layout.width > 0
                && layout.height > 0
                && layout.width <= 4096
                && layout.height <= 4096
                && layout.rows > 0
                && layout.count <= 8
                && id < layout.count
                && layout.rows * ((layout.count - 1) as u32) < layout.height,
            "Invalid video layout"
        );
        Ok(layout)
    }
    fn stripe_height(self, id: u8) -> u32 {
        if id + 1 == self.count {
            self.height - self.rows * id as u32
        } else {
            self.rows
        }
    }
}

fn decode(
    decoder: &mut Decoder,
    mut data: &[u8],
    expected: (u32, u32),
) -> Result<(RgbaImage, bool)> {
    let mut result = None;
    while !data.is_empty() {
        let length = u32::from_be_bytes(data.get(..4).context("Truncated HEVC length")?.try_into()?)
            as usize;
        let (unit, tail) = data[4..]
            .split_at_checked(length)
            .context("Truncated HEVC payload")?;
        let nal = parse_nal(unit).context("Invalid HEVC unit")?;
        if let Some(frame) = decoder
            .decode_nal(&nal)
            .map_err(|e| anyhow::anyhow!("{e:?}"))?
        {
            ensure!(result.is_none(), "Multiple frames in a tile");
            result = Some(frame);
        }
        data = tail;
    }
    if result.is_none() {
        let aud = parse_nal(&[0x46, 1, 0x50]).context("Invalid HEVC delimiter")?;
        result = decoder
            .decode_nal(&aud)
            .map_err(|e| anyhow::anyhow!("{e:?}"))?;
    }
    let f = result.context("Incomplete HEVC frame")?;
    let (width, height) = (f.width, f.height);
    ensure!(
        (width, height) == expected && matches!(f.chroma_format_idc, 1 | 3),
        "Unexpected tile {width} × {height}, format {}",
        f.chroma_format_idc
    );
    let full = f.chroma_format_idc == 3;
    let stride = if full { width } else { width.div_ceil(2) };
    let planes = YuvPlanarImage {
        y_plane: f.y.as_u8().context("Expected SDR")?,
        y_stride: width,
        u_plane: f.u.as_u8().context("Expected SDR")?,
        u_stride: stride,
        v_plane: f.v.as_u8().context("Expected SDR")?,
        v_stride: stride,
        width,
        height,
    };
    Ok((convert_planes(&planes, full)?, full))
}

fn convert_planes(planes: &YuvPlanarImage<'_, u8>, full: bool) -> Result<RgbaImage> {
    let mut pixels = RgbaImage::new(planes.width, planes.height);
    let convert = if full { yuv444_to_bgra } else { yuv420_to_bgra };
    convert(
        planes,
        &mut pixels,
        planes.width * 4,
        if full {
            YuvRange::Full
        } else {
            YuvRange::Limited
        },
        YuvStandardMatrix::Bt709,
    )?;
    Ok(pixels)
}

struct Decoded {
    update: Option<u32>,
    timing: Option<Timing>,
    full: bool,
    turns: u8,
    token: Option<u64>,
    image: Arc<RenderImage>,
}
enum Work {
    Frame(ReceivedFrame, u32),
    Rotate,
}
#[derive(Default, Clone)]
struct Lane {
    sender: Option<mpsc::Sender<Work>>,
    waiting_for_keyframe: bool,
}

struct Completed {
    lane: mpsc::WeakSender<Work>,
    id: u8,
    result: Result<Decoded>,
}

fn worker(
    layout: Layout,
    id: u8,
    output: mpsc::Sender<Completed>,
    orientation: watch::Receiver<u8>,
) -> mpsc::Sender<Work> {
    let (tx, mut rx) = mpsc::channel::<Work>(3);
    let lane = tx.downgrade();
    tokio::task::spawn_blocking(move || {
        let size = (layout.width, layout.stripe_height(id));
        let mut decoder = None;
        let mut latest = None;
        while let Some(work) = rx.blocking_recv() {
            if output.is_closed() || lane.strong_count() == 0 {
                break;
            }
            let turns = *orientation.borrow();
            let result = match work {
                Work::Frame(frame, update) => {
                    if frame.keyframe {
                        decoder = Some(Decoder::with_limits(DecodeLimits {
                            max_picture_pixels: size.0.next_multiple_of(64) as u64
                                * size.1.next_multiple_of(64) as u64,
                            ..DecodeLimits::default()
                        }));
                    }
                    let Some(codec) = decoder.as_mut() else {
                        continue;
                    };
                    decode(codec, &frame.data, size).map(|(pixels, full)| {
                        let image = render_image(pixels);
                        let turned = turned_image(&image, turns);
                        latest = Some((image, full));
                        Decoded {
                            update: Some(update),
                            timing: Timing::read(&frame),
                            full,
                            turns,
                            token: frame.ltr_token,
                            image: turned,
                        }
                    })
                }
                Work::Rotate => {
                    let Some((image, full)) = &latest else {
                        continue;
                    };
                    Ok(Decoded {
                        update: None,
                        timing: None,
                        full: *full,
                        turns,
                        token: None,
                        image: turned_image(image, turns),
                    })
                }
            };
            if result.is_err() {
                decoder = None;
            }
            if output
                .blocking_send(Completed {
                    lane: lane.clone(),
                    id,
                    result,
                })
                .is_err()
            {
                break;
            }
        }
    });
    tx
}

pub async fn receive(
    media: &MediaSession,
    pictures: Pictures,
    updates: &Updates,
    mut orientation: watch::Receiver<u8>,
    sound: &crate::audio::Sink,
) -> Result<()> {
    let (send, mut decoded) = mpsc::channel::<Completed>(8);
    let mut layout: Option<Layout> = None;
    let mut lanes: Vec<Lane> = Vec::new();
    let mut tiles = Assembly::new(0);
    let mut failures = 0;
    let mut rate = Rate::new();
    let mut rtt = std::time::Duration::ZERO;
    let mut turns = *orientation.borrow_and_update();
    enum Update {
        Video(Event),
        Tile(Completed),
        Rotate,
        Sample,
    }
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(1));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        let update = tokio::select! {
            _=tick.tick()=>Update::Sample,
            changed = orientation.changed() => {changed?; Update::Rotate},
            event = media.next_event() => Update::Video(event.context("Media connection closed.")?),
            Some(tile) = decoded.recv() => Update::Tile(tile),
        };
        match update {
            Update::Sample => {
                let stats = media.stats();
                let direct = media
                    .transport()
                    .connection()
                    .paths()
                    .iter()
                    .any(|p| p.selected && !p.is_relay);
                rtt = stats.rtt;
                updates.send_modify(|s| {
                    if let Some(bps) = rate.sample(stats.bytes_received) {
                        s.metrics.bps = bps * 8.;
                    }
                    s.metrics.native(stats, direct);
                });
            }
            Update::Rotate => {
                turns = *orientation.borrow_and_update();
                tiles = Assembly::new(lanes.len() as u8);
                for sender in lanes.iter().filter_map(|lane| lane.sender.as_ref()) {
                    let _ = sender.try_send(Work::Rotate);
                }
            }
            Update::Video(event) => match event {
                Event::Frame(frame) => {
                    let id = frame.stream;
                    let next = Layout::parse(&frame.meta, id)?;
                    if layout != Some(next) {
                        if layout.is_some_and(|old| {
                            (next.generation.wrapping_sub(old.generation) as i32) < 0
                        }) {
                            continue;
                        }
                        layout = Some(next);
                        tiles = Assembly::new(next.count);
                        lanes = vec![Lane::default(); next.count as usize];
                        if !frame.keyframe {
                            for i in 0..next.count {
                                media.request_refresh(i, true);
                            }
                        }
                    }
                    let number = u32::from_be_bytes(frame.meta[2..6].try_into()?);
                    tiles.received(number, frame.meta[6], id);
                    let lane = &mut lanes[id as usize];
                    if (lane.sender.is_none() || lane.waiting_for_keyframe) && !frame.keyframe {
                        lane.waiting_for_keyframe = true;
                    } else {
                        let queue = lane.sender.get_or_insert_with(|| {
                            worker(next, id, send.clone(), orientation.clone())
                        });
                        lane.waiting_for_keyframe =
                            queue.try_send(Work::Frame(frame, number)).is_err();
                    }
                    if lane.waiting_for_keyframe {
                        tiles.resolve(Some(number), id, None);
                        media.request_refresh(id, true);
                    }
                }
                Event::Datagram {
                    kind: codevisor_media::DatagramKind::Cursor,
                    payload,
                } => {
                    crate::cursor::RemoteCursor::datagram(updates, &payload);
                }
                Event::Datagram {
                    kind: codevisor_media::DatagramKind::Audio,
                    payload,
                } => {
                    sound.receive(&payload);
                    continue;
                }
                Event::FrameSkipped { stream, .. } => {
                    if let Some(lane) = lanes.get_mut(stream as usize) {
                        lane.waiting_for_keyframe = true;
                        tiles.skipped(stream);
                        media.request_refresh(stream, true);
                    }
                }
                _ => {}
            },
            Update::Tile(Completed { lane, id, result }) => {
                if lane.strong_count() == 0 {
                    continue;
                }
                match result {
                    Err(error) => {
                        failures += 1;
                        if failures > 4 {
                            return Err(error.context("Unable to decode the host video."));
                        }
                        lanes[id as usize] = Lane::default();
                        tiles.reset_lane(id);
                        media.request_refresh(id, true);
                    }
                    Ok(tile) => {
                        if let Some(token) = tile.token {
                            media.ack_ltr(id, token);
                        }
                        if tile.turns == turns {
                            let format = if tile.full {
                                "HEVC 4:4:4"
                            } else {
                                "HEVC 4:2:0"
                            };
                            if updates.borrow().metrics.format != format {
                                updates.send_modify(|s| s.metrics.format = format);
                            }
                            if let (Some(n), Some(t)) = (tile.update, tile.timing) {
                                tiles.measure(n, t);
                            }
                            tiles.resolve(tile.update, id, Some(tile.image));
                        }
                    }
                }
            }
        }
        if let Some(layout) = layout
            && let Some(stripes) = tiles.snapshot()
        {
            failures = 0;
            pictures.send_replace(Some(Arc::new(Picture {
                timing: tiles.timing.map(|t| t.decoded(rtt)),
                width: layout.width,
                height: layout.height,
                turns,
                stripes,
            })));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn v2_layout_has_a_short_final_stripe_and_rejects_invalid_indices() {
        let mut meta = [0; 50];
        meta[..14].copy_from_slice(&[2, 0, 0, 0, 0, 1, 15, 4, 15, 0, 8, 112, 2, 32]);
        let layout = Layout::parse(&meta, 3).unwrap();
        assert_eq!(
            (layout.width, layout.height, layout.stripe_height(3)),
            (3840, 2160, 528)
        );
        assert!(Layout::parse(&meta, 4).is_err());
        assert!(Layout::parse(&meta[..45], 0).is_err());
        meta[12] = 4;
        assert!(Layout::parse(&meta, 0).is_err());
    }

    #[test]
    fn full_chroma_uses_the_hosts_full_video_range() {
        let planes = YuvPlanarImage {
            y_plane: &[16, 235, 128, 255],
            y_stride: 2,
            u_plane: &[128; 4],
            u_stride: 2,
            v_plane: &[128; 4],
            v_stride: 2,
            width: 2,
            height: 2,
        };
        let image = convert_planes(&planes, true).unwrap();
        assert_eq!(image.get_pixel(0, 0).0, [16, 16, 16, 255]);
        assert_eq!(image.get_pixel(1, 0).0, [235, 235, 235, 255]);
    }

    fn sample() -> Vec<u8> {
        hex::decode(concat!(
            "0000001840010c01ffff01600000030090000003000003001e928090",
            "0000002942010101600000030090000003000003001ea0208105964a924caf016808000003000800000300c840",
            "000000074401c172b42240",
            "000000132801af1d80f7cf80fff1cc1fca5e173395af1f"
        )).unwrap()
    }

    #[tokio::test]
    async fn rotates_a_static_tile_without_requesting_or_acknowledging_another_frame() {
        let layout = Layout {
            width: 64,
            height: 64,
            rows: 64,
            count: 1,
            generation: 1,
        };
        let (send, mut output) = mpsc::channel(2);
        let (rotate, orientation) = watch::channel(0);
        let input = worker(layout, 0, send, orientation);
        let now = std::time::Instant::now();
        input
            .send(Work::Frame(
                ReceivedFrame {
                    stream: 0,
                    frame: 1,
                    keyframe: true,
                    refresh: false,
                    ltr_token: Some(17),
                    meta: Vec::new(),
                    data: sample().into(),
                    first_packet_at: now,
                    completed_at: now,
                    recovery: Default::default(),
                },
                1,
            ))
            .await
            .unwrap();
        let first = output.recv().await.unwrap().result.unwrap();
        assert_eq!(first.token, Some(17));
        for turns in [1, 3, 0] {
            rotate.send_replace(turns);
            input.send(Work::Rotate).await.unwrap();
            let tile = output.recv().await.unwrap().result.unwrap();
            assert_eq!(tile.turns, turns);
            assert_eq!(tile.token, None);
            assert_eq!(Arc::ptr_eq(&first.image, &tile.image), turns == 0);
        }
    }

    #[test]
    fn decodes_length_prefixed_hevc_to_bgra() {
        let frame = sample();
        let (image, full) = decode(&mut Decoder::new(), &frame, (64, 64)).unwrap();
        assert!(!full);
        let [b, g, r, a] = image.get_pixel(32, 32).0;
        assert!(r > 220 && g < 40 && b < 40 && a == 255);
        assert!(decode(&mut Decoder::new(), &frame[..frame.len() - 1], (64, 64)).is_err());
    }
}
