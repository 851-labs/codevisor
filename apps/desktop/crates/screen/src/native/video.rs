use crate::session::{Picture, Pictures, Updates, render_image};
use anyhow::{Context, Result, ensure};
use codevisor_media::{Event, MediaSession, ReceivedFrame};
use gpui::RenderImage;
use image::{RgbaImage, imageops};
use rust_h265::{DecodeLimits, Decoder, parse_nal};
use std::sync::Arc;
use tokio::sync::mpsc;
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

fn decode(decoder: &mut Decoder, mut data: &[u8], expected: (u32, u32)) -> Result<RgbaImage> {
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
    // The transport supplies access-unit boundaries, including for multi-slice
    // pictures. Mark the boundary without ending the decoder's reference chain.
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
        "Unexpected tile dimensions or format"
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
    let mut pixels = RgbaImage::new(width, height);
    let convert = if full { yuv444_to_bgra } else { yuv420_to_bgra };
    convert(
        &planes,
        &mut pixels,
        width * 4,
        YuvRange::Limited,
        YuvStandardMatrix::Bt709,
    )?;
    Ok(pixels)
}

struct Decoded {
    layout: Layout,
    id: u8,
    turns: u8,
    token: Option<u64>,
    image: Arc<RenderImage>,
}
type Work = (ReceivedFrame, u8);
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

fn worker(layout: Layout, id: u8, output: mpsc::Sender<Completed>) -> mpsc::Sender<Work> {
    let (tx, mut rx) = mpsc::channel::<Work>(3);
    let lane = tx.downgrade();
    tokio::task::spawn_blocking(move || {
        let size = (layout.width, layout.stripe_height(id));
        let mut decoder = None;
        while let Some((frame, turns)) = rx.blocking_recv() {
            if output.is_closed() || lane.strong_count() == 0 {
                break;
            }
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
            let result = decode(codec, &frame.data, size).map(|image| {
                let rotated = match turns {
                    1 => imageops::rotate90(&image),
                    2 => imageops::rotate180(&image),
                    3 => imageops::rotate270(&image),
                    _ => image,
                };
                Decoded {
                    layout,
                    id,
                    turns,
                    token: frame.ltr_token,
                    image: render_image(rotated),
                }
            });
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

pub async fn receive(media: &MediaSession, pictures: Pictures, updates: &Updates) -> Result<()> {
    let (send, mut decoded) = mpsc::channel::<Completed>(8);
    let mut layout: Option<Layout> = None;
    let mut lanes: Vec<Lane> = Vec::new();
    let mut stripes = Vec::new();
    let mut failures = 0;
    let mut turns = 0;
    enum Update {
        Video(Event),
        Tile(Completed),
    }
    loop {
        let update = tokio::select! {
            event = media.next_event() => Update::Video(event.context("Media connection closed.")?),
            Some(tile) = decoded.recv() => Update::Tile(tile),
        };
        match update {
            Update::Video(event) => match event {
                Event::Frame(frame) => {
                    let id = frame.stream;
                    let next = Layout::parse(&frame.meta, id)?;
                    let rotation = updates.borrow().device.turns();
                    if layout != Some(next) || rotation != turns {
                        if layout.is_some_and(|old| {
                            (next.generation.wrapping_sub(old.generation) as i32) < 0
                        }) {
                            continue;
                        }
                        let rotated = rotation != turns;
                        layout = Some(next);
                        stripes = vec![None; next.count as usize];
                        lanes = vec![Lane::default(); next.count as usize];
                        turns = rotation;
                        if rotated || !frame.keyframe {
                            for i in 0..next.count {
                                media.request_refresh(i, true);
                            }
                        }
                    }
                    let lane = &mut lanes[id as usize];
                    if (lane.sender.is_none() || lane.waiting_for_keyframe) && !frame.keyframe {
                        media.request_refresh(id, true);
                        continue;
                    }
                    let queue = lane
                        .sender
                        .get_or_insert_with(|| worker(next, id, send.clone()));
                    // Let already accepted pictures finish even when decode falls behind.
                    // Once a reference is dropped, resume only on an independent frame.
                    lane.waiting_for_keyframe = queue.try_send((frame, rotation)).is_err();
                    if lane.waiting_for_keyframe {
                        media.request_refresh(id, true);
                    }
                }
                Event::FrameSkipped { stream, .. } => {
                    if let Some(lane) = lanes.get_mut(stream as usize) {
                        lane.waiting_for_keyframe = true;
                        media.request_refresh(stream, true);
                    }
                }
                _ => {}
            },
            Update::Tile(Completed { lane, id, result }) => {
                // A cancelled worker may have been decoding the previous stream
                // when a refresh, rotation or display switch superseded it.
                if lane.strong_count() == 0 {
                    continue;
                }
                let tile = match result {
                    Ok(tile) => tile,
                    Err(error) => {
                        failures += 1;
                        if failures > 4 {
                            return Err(error.context("Unable to decode the host video."));
                        }
                        lanes[id as usize] = Lane::default();
                        media.request_refresh(id, true);
                        continue;
                    }
                };
                if Some(tile.layout) != layout || tile.turns != turns {
                    continue;
                }
                if let Some(token) = tile.token {
                    media.ack_ltr(tile.id, token);
                }
                stripes[tile.id as usize] = Some(tile.image);
                if let Some(images) = stripes.iter().cloned().collect::<Option<Vec<_>>>() {
                    failures = 0;
                    pictures.send_replace(Some(Arc::new(Picture {
                        width: tile.layout.width,
                        height: tile.layout.height,
                        turns,
                        stripes: images,
                    })));
                }
            }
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
    fn decodes_length_prefixed_hevc_to_bgra() {
        // Solid red 64x64 SDR IDR generated with x265 (VPS, SPS, PPS, IDR).
        let frame=hex::decode(concat!(
            "0000001840010c01ffff01600000030090000003000003001e928090",
            "0000002942010101600000030090000003000003001ea0208105964a924caf016808000003000800000300c840",
            "000000074401c172b42240",
            "000000132801af1d80f7cf80fff1cc1fca5e173395af1f"
        )).unwrap();
        let image = decode(&mut Decoder::new(), &frame, (64, 64)).unwrap();
        let [b, g, r, a] = image.get_pixel(32, 32).0;
        assert!(r > 220 && g < 40 && b < 40 && a == 255);
        assert!(decode(&mut Decoder::new(), &frame[..frame.len() - 1], (64, 64)).is_err());
    }
}
