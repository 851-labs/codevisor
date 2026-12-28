use super::{Kind, Loaded, Phase, Request, Source, Viewer, load, picture};
use crate::paths;
use anyhow::{Context as _, Result, bail, ensure};
use desktop_core::Client;
use gpui::Window;
use image::{
    ImageFormat, Limits,
    codecs::{png::PngDecoder, webp::WebPDecoder},
};
use percent_encoding::percent_decode_str;
use reqwest::{Response, StatusCode, header};
use std::io::Cursor;

const MAX_FRAME_BYTES: u64 = 32 * 1024 * 1024;

pub fn check_frame_image(name: &str, size: u64) -> Result<()> {
    frame_format(name)?;
    check_size(size)
}

impl Viewer {
    pub fn file_frame_ready(
        &self,
        client: &Client,
        path: &str,
        size: u64,
        window: &Window,
        cx: &gpui::App,
    ) -> Result<bool> {
        ensure!(
            matches!(&self.source, Source::Server(origin) if origin.connection_id() == client.connection_id())
                && client.is_worktree_preview()
                && client.verified_server_id().is_some()
                && self.request.kind == Kind::Image
                && self.request.name == paths::name(path)
                && self.request.url == paths::fs("file", path)
                && !self.zoom.lightbox
                && self.poster.is_none(),
            "The viewer no longer shows the requested worktree image."
        );
        if !self.phase.frame_image_ready(size)? || !self.image_ready(window.scale_factor(), cx) {
            return Ok(false);
        }
        ensure!(
            self.fitted.has_display_image(),
            "Could not fit the image to the frame."
        );
        let bounds = self.zoom.viewport.bounds();
        Ok(self.focus.is_rendered(window)
            && !self.zoom.animating()
            && self.zoom.factor == 1.
            && self.zoom.measured == bounds.size
            && window.fully_visible_bounds().contains(&bounds.center()))
    }
}

impl Phase {
    fn frame_image_ready(&self, size: u64) -> Result<bool> {
        match self {
            Self::Loading { .. } => Ok(false),
            Self::Picture {
                image,
                frame_bytes: Some(bytes),
            } => {
                ensure!(
                    *bytes == size && image.frame_count() == 1,
                    "The image changed during rendering."
                );
                Ok(true)
            }
            Self::Failed(error) => bail!("Could not load the worktree image. {error}"),
            _ => bail!("Expected a decoded original image."),
        }
    }
}

impl Request {
    pub(super) async fn load_frame_image(self, client: &Client) -> Result<Loaded> {
        let format = self.original_format(client)?;
        let response = load::fetch(client, &self.url).await?;
        let data = original_bytes(response, self.size).await?;
        tokio::task::spawn_blocking(move || decode(format, &data)).await?
    }

    fn original_format(&self, client: &Client) -> Result<ImageFormat> {
        let encoded = self
            .url
            .strip_prefix("/v1/fs/file?path=")
            .context("Missing image path.")?;
        let path = percent_decode_str(encoded).decode_utf8()?;
        ensure!(
            client.is_worktree_preview()
                && client.verified_server_id().is_some()
                && self.kind == Kind::Image
                && self.text.is_none()
                && path.starts_with('/')
                && !path.contains(char::is_control)
                && !path
                    .split('/')
                    .skip(1)
                    .any(|part| matches!(part, "" | "." | ".."))
                && paths::name(&path) == self.name
                && paths::fs("file", &path) == self.url,
            "Expected an original worktree image request."
        );
        if let Some(size) = self.size {
            check_size(size)?;
        }
        frame_format(&self.name)
    }
}

fn frame_format(name: &str) -> Result<ImageFormat> {
    match paths::extension(name).as_str() {
        "png" => Ok(ImageFormat::Png),
        "jpg" | "jpeg" => Ok(ImageFormat::Jpeg),
        "webp" => Ok(ImageFormat::WebP),
        _ => bail!("Choose a PNG, JPEG or static WebP file."),
    }
}

fn check_size(size: u64) -> Result<()> {
    ensure!(
        (1..=MAX_FRAME_BYTES.min(load::IMAGE_LIMIT)).contains(&size),
        "The image is empty or too large for the viewer."
    );
    Ok(())
}

async fn original_bytes(response: Response, expected: Option<u64>) -> Result<Vec<u8>> {
    ensure!(
        response.status() == StatusCode::OK
            && !response.headers().contains_key(header::CONTENT_RANGE),
        "Expected a complete image response."
    );
    let size = response.content_length().context("Missing image length.")?;
    check_size(size)?;
    ensure!(
        expected.is_none_or(|length| length == size),
        "The image size changed before loading."
    );
    let data = load::bytes(response, size).await?;
    ensure!(data.len() as u64 == size, "Incomplete image response.");
    Ok(data)
}

fn decode(format: ImageFormat, data: &[u8]) -> Result<Loaded> {
    ensure!(
        image::guess_format(data)? == format,
        "The image contents do not match the file extension."
    );
    let animated = match format {
        ImageFormat::Png => {
            PngDecoder::with_limits(Cursor::new(data), Limits::default())?.is_apng()?
        }
        ImageFormat::WebP => WebPDecoder::new(Cursor::new(data))?.has_animation(),
        ImageFormat::Jpeg => false,
        _ => bail!("Unsupported image format."),
    };
    ensure!(!animated, "Animated images cannot be captured.");
    let image = picture::raster(data)?;
    ensure!(image.frame_count() == 1, "Expected a single image frame.");
    Ok(Loaded::FrameImage {
        image,
        bytes: data.len() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{
        ExtendedColorType, ImageEncoder,
        codecs::{jpeg::JpegEncoder, png::PngEncoder, webp::WebPEncoder},
    };
    use serde_json::json;

    fn still(format: ImageFormat) -> Vec<u8> {
        let mut data = Vec::new();
        let color = ExtendedColorType::Rgb8;
        let rgb = [10, 20, 30];
        match format {
            ImageFormat::Png => PngEncoder::new(&mut data).write_image(&rgb, 1, 1, color),
            ImageFormat::Jpeg => JpegEncoder::new(&mut data).write_image(&rgb, 1, 1, color),
            ImageFormat::WebP => {
                WebPEncoder::new_lossless(&mut data).write_image(&rgb, 1, 1, color)
            }
            _ => unreachable!(),
        }
        .unwrap();
        data
    }

    fn request(name: &str) -> Request {
        Request {
            name: name.to_owned(),
            url: paths::fs("file", &format!("/repo/{name}")),
            kind: Kind::Image,
            size: None,
            text: None,
        }
    }

    #[test]
    fn only_verified_original_file_requests_can_supply_frames() {
        let client = Client::read_only_worktree(1375, 27, "boot".into()).unwrap();
        let mut file = request("a #1&preview=1.PnG");
        assert!(file.original_format(&client).is_err());
        let machine = serde_json::from_value(json!({
            "id":"dev", "machineId":"installation", "name":"Studio", "version":"1", "platform":"linux"
        })).unwrap();
        client.bind_local(&machine).unwrap();
        assert_eq!(file.original_format(&client).unwrap(), ImageFormat::Png);
        let writable = Client::worktree(1375, 27, "boot".into()).unwrap();
        writable.bind_local(&machine).unwrap();
        assert!(file.original_format(&writable).is_err());

        for invalid in [
            load::poster_url(&file.url),
            paths::fs("file", "/repo/different.png"),
            paths::fs("file", &format!("/repo/../{}", file.name)),
            "/v1/files/attachment".into(),
        ] {
            file.url = invalid;
            assert!(file.original_format(&client).is_err());
        }
    }

    #[test]
    fn the_original_decoder_requires_matching_still_image_bytes() {
        for (name, format) in [
            ("image.PNG", ImageFormat::Png),
            ("photo.Jpg", ImageFormat::Jpeg),
            ("photo.jpeg", ImageFormat::Jpeg),
            ("plot.WebP", ImageFormat::WebP),
        ] {
            let data = still(format);
            let expected = frame_format(name).unwrap();
            let Loaded::FrameImage { image, bytes } = decode(expected, &data).unwrap() else {
                panic!("Missing original image");
            };
            assert_eq!(bytes, data.len() as u64);
            assert_eq!(image.frame_count(), 1);
            assert_eq!(image.as_bytes(0).unwrap().len(), 4);
            if format != ImageFormat::Jpeg {
                assert_eq!(image.as_bytes(0).unwrap(), &[30, 20, 10, 255]);
            }
            assert!(decode(expected, &data[..12]).is_err());
        }
        for data in [
            still(ImageFormat::WebP),
            b"%PDF-1.7".to_vec(),
            b"P6\n1 1\n255\n123".to_vec(),
        ] {
            assert!(decode(ImageFormat::Png, &data).is_err());
        }
    }

    #[test]
    fn animation_is_rejected_even_if_the_container_has_only_one_frame() {
        let mut png = still(ImageFormat::Png);
        let controls = [
            0, 0, 0, 8, 97, 99, 84, 76, 0, 0, 0, 1, 0, 0, 0, 0, 180, 45, 233, 160, 0, 0, 0, 26,
            102, 99, 84, 76, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0,
            10, 0, 0, 90, 127, 48, 208,
        ];
        png.splice(33..33, controls);
        let pixels = still(ImageFormat::WebP);
        let mut webp = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\x02".to_vec();
        webp.extend([0; 9]);
        webp.extend(b"ANIM\x06\0\0\0\0\0\0\0\0\0ANMF");
        webp.extend((pixels.len() as u32 + 4).to_le_bytes());
        webp.extend([0; 12]);
        webp.extend([100, 0, 0, 0]);
        webp.extend(&pixels[12..]);
        let length = webp.len() as u32 - 8;
        webp[4..8].copy_from_slice(&length.to_le_bytes());
        for (format, data) in [(ImageFormat::Png, png), (ImageFormat::WebP, webp)] {
            assert_eq!(picture::raster(&data).unwrap().frame_count(), 1);
            assert!(decode(format, &data).is_err());
        }
    }

    #[tokio::test]
    async fn partial_or_changed_server_responses_cannot_complete_a_frame() {
        let png = still(ImageFormat::Png);
        let size = png.len() as u64;
        let response = |status: u16| {
            gpui::http_client::Response::builder()
                .status(status)
                .body(png.clone())
                .unwrap()
                .into()
        };
        assert_eq!(original_bytes(response(200), None).await.unwrap(), png);
        assert!(original_bytes(response(206), Some(size)).await.is_err());
        assert!(original_bytes(response(200), Some(size + 1)).await.is_err());
    }

    #[test]
    fn a_spinner_waits_while_a_failed_load_or_unverified_picture_is_rejected() {
        let data = still(ImageFormat::Png);
        let size = data.len() as u64;
        let loading = Phase::Loading {
            _task: gpui::Task::ready(()),
        };
        assert!(!loading.frame_image_ready(size).unwrap());
        let failed = Phase::Failed("invalid data".into());
        assert!(failed.frame_image_ready(size).is_err());
        let poster = Phase::Picture {
            image: picture::raster(&data).unwrap(),
            frame_bytes: None,
        };
        assert!(poster.frame_image_ready(size).is_err());
    }
}
