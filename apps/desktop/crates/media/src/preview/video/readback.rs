use super::Time;
use crate::preview::picture;
use anyhow::{Context as _, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use gpui::RenderImage;
use serde::Deserialize;
use std::sync::Arc;

#[derive(Deserialize)]
struct Image<'a> {
    at: f64,
    clock: f64,
    duration: f64,
    #[serde(borrow)]
    png: std::borrow::Cow<'a, str>,
}

pub(in crate::preview) struct Readback {
    pub image: Arc<RenderImage>,
    pub position: Time,
    pub duration: Time,
}

pub(in crate::preview) fn decode(raw: &str, request: Option<(Time, Time)>) -> Result<Readback> {
    ensure!(raw.len() <= 32 * 1024 * 1024, "Frame too large");
    let frame: Image<'_> = serde_json::from_str(raw)?;
    let at = if request.is_some() {
        frame.clock
    } else {
        frame.at
    };
    let (position, duration) = timing(at, frame.duration, request).context("Invalid frame time")?;
    let png = frame
        .png
        .strip_prefix("data:image/png;base64,")
        .context("Missing frame image")?;
    ensure!(png.len() <= 24 * 1024 * 1024, "Frame too large");
    let bytes = STANDARD.decode(png)?;
    ensure!(
        bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "Invalid frame image"
    );
    Ok(Readback {
        image: picture::thumbnail(&bytes, 2048)?,
        position,
        duration,
    })
}

fn timing(at: f64, seconds: f64, request: Option<(Time, Time)>) -> Option<(Time, Time)> {
    if !seconds.is_finite()
        || !(0.0..=seconds).contains(&at)
        || seconds * 600_000. >= i64::MAX as f64
    {
        return None;
    }
    let duration = Time {
        value: (seconds * 600_000.).floor() as i64,
        scale: 600_000,
    };
    let position = match request {
        Some((target, previous)) => {
            if duration != previous
                || !target.before(duration)
                || (target.seconds() - at).abs() > 0.002
            {
                return None;
            }
            target
        }
        None => duration.position(at)?,
    };
    Some((position, duration))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageEncoder, codecs::png::PngEncoder};
    use serde_json::json;

    #[test]
    fn exact_seeks_reject_other_positions_and_changed_track_lengths() {
        let (time, duration) = timing(5.25, 6., None).unwrap();
        let requested = Some((time, duration));
        assert_eq!(time.label(), "0:05.25");
        assert_eq!(timing(5.250001, 6., requested), requested);
        assert!(timing(5.3, 6., requested).is_none());
        assert!(timing(5.25, 7., requested).is_none());
        assert!(timing(0., 0., None).is_none());
        assert!(timing(f64::NAN, 6., None).is_none());
        let (last, _) = timing(6., 6., None).unwrap();
        assert!(last.before(duration));
    }

    #[test]
    fn frame_images_are_bounded_real_pngs_and_use_the_native_color_order() {
        let frame = |width| {
            let mut png = Vec::new();
            PngEncoder::new(&mut png)
                .write_image(
                    &[255, 12, 5].repeat(width as usize),
                    width,
                    1,
                    image::ExtendedColorType::Rgb8,
                )
                .unwrap();
            json!({"at": 0.5, "clock": 0.4, "duration": 5., "png": format!("data:image/png;base64,{}",STANDARD.encode(&png))}).to_string()
        };
        let data = frame(1);
        let snapshot = decode(&data, None).unwrap();
        assert_eq!(snapshot.image.as_bytes(0).unwrap(), [5, 12, 255, 255]);
        assert_eq!(snapshot.duration.seconds(), 5.);
        assert_eq!(snapshot.position.seconds(), 0.5);
        let requested = snapshot.duration.position(0.4).unwrap();
        assert_eq!(
            decode(&data, Some((requested, snapshot.duration)))
                .unwrap()
                .position,
            requested
        );
        assert!(decode(&data, Some((snapshot.position, snapshot.duration))).is_err());
        assert!(decode(&frame(2049), None).is_err());
        assert!(decode(&data.replace("image/png", "image/svg+xml"), None).is_err());
        assert!(decode(&data.replace("iVBOR", "AAAAA"), None).is_err());
    }
}
