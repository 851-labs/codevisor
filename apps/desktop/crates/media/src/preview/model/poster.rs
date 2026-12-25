use super::{mesh::Mesh, raster::Camera, software::worker};
use crate::{
    paths::extension,
    preview::{
        DeviceFile, bytes, fetch,
        load::{POSTER_DOWNLOADS, POSTER_LIMIT},
    },
};
use anyhow::{Context, Result, ensure};
use desktop_core::{Client, download_name::is_portable_component, segment};
use gpui::RenderImage;
use std::sync::Arc;

const EDGE: u32 = 480;

#[derive(Clone, PartialEq, Eq)]
pub struct ModelPoster {
    id: String,
    format: String,
    size: u64,
}

impl ModelPoster {
    pub fn uploaded(id: &str, name: &str, mime: &str, size: u64) -> Option<Self> {
        let format = extension(name);
        if !(1..=POSTER_LIMIT).contains(&size)
            || !is_portable_component(id)
            || !Mesh::supports(&format)
            || !compatible(&format, mime)
        {
            return None;
        }
        Some(Self {
            id: id.to_owned(),
            format,
            size,
        })
    }

    pub async fn load(self, client: &Client) -> Result<Arc<RenderImage>> {
        ensure!(!client.is_runner(), "Attachments are unavailable here.");
        let _slot = POSTER_DOWNLOADS.acquire().await?;
        let url = format!("/v1/files/{}", segment(&self.id));
        let data = bytes(fetch(client, &url).await?, self.size).await?;
        ensure!(data.len() as u64 == self.size, "The attachment changed.");
        draw(self.format, data, EDGE).await
    }

    pub(in crate::preview) fn supports(name: &str) -> bool {
        Mesh::supports(&extension(name))
    }

    pub(in crate::preview) async fn local(
        file: &DeviceFile,
        edge: u32,
    ) -> Result<Arc<RenderImage>> {
        let name = file
            .poster_name(super::Kind::Model)
            .context("Invalid model name")?;
        let _slot = POSTER_DOWNLOADS.acquire().await?;
        draw(extension(name), file.bytes(POSTER_LIMIT).await?, edge).await
    }
}

fn compatible(format: &str, mime: &str) -> bool {
    let essence = mime
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    matches!(
        (format, essence.as_str()),
        (_, "" | "application/octet-stream" | "text/plain")
            | ("obj", "model/obj" | "application/x-tgif")
            | ("ply", "model/ply" | "application/x-ply")
            | ("glb", "model/gltf-binary")
            | ("gltf", "model/gltf+json" | "application/json")
            | (
                "stl",
                "model/stl" | "application/sla" | "application/vnd.ms-pki.stl"
            )
    )
}

async fn draw(format: String, data: Vec<u8>, edge: u32) -> Result<Arc<RenderImage>> {
    let height = (edge.min(EDGE) * 3 / 4).max(1);
    worker(move || Mesh::parse(&format, &data)?.draw(Camera::default(), height as usize)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_posters_only_request_small_uploads_with_compatible_metadata() {
        for (name, mime) in [
            ("shape.GLB", "model/gltf-binary"),
            ("shape.gltf", "Application/JSON; charset=UTF-8"),
            ("shape.stl", "application/vnd.ms-pki.stl"),
            ("shape.obj", "application/x-tgif"),
            ("shape.ply", "application/octet-stream"),
        ] {
            assert!(ModelPoster::uploaded("file + 1", name, mime, POSTER_LIMIT).is_some());
            for id in ["..", "./x", " ", "https://host/model", "file\nname"] {
                assert!(ModelPoster::uploaded(id, name, mime, 32).is_none());
            }
            for size in [0, POSTER_LIMIT + 1, u64::MAX] {
                assert!(ModelPoster::uploaded("id", name, mime, size).is_none());
            }
            for other in [
                "audio/mpeg",
                "video/mp4",
                "image/png",
                "application/x-mpegurl",
            ] {
                assert!(ModelPoster::uploaded("id", name, other, 64).is_none());
            }
        }
        for (name, mime) in [
            ("movie.m3u8", "model/obj"),
            ("a.fbx", "application/octet-stream"),
            ("shape.stl", "model/gltf-binary"),
            ("small.obj", "text/html"),
        ] {
            assert!(ModelPoster::uploaded("id", name, mime, 15).is_none());
        }
    }
}
