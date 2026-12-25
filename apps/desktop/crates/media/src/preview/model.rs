mod mesh;
mod poster;
mod raster;
mod software;

pub use poster::ModelPoster;
pub(super) use software::Software;

use super::Phase;
use super::{Kind, Request, Snapshot, Source, Viewer, bytes, fetch, load::check_size, picture};
use anyhow::{Result, ensure};
use gpui::{AnyElement, App, Context, Global, Image, RenderImage, Window};
use std::{pin::Pin, sync::Arc};

const MODEL_LIMIT: u64 = 32 * 1024 * 1024;

pub type ModelTask<T> = Pin<Box<dyn Future<Output = Result<T>> + Send>>;
pub type ModelImage = ModelTask<Vec<u8>>;

pub trait ModelSurface {
    fn element(&self, cx: &App) -> AnyElement;
    fn ready(&self) -> bool;
    fn failure(&self) -> Option<&'static str>;
    fn capture(&self) -> ModelImage;
    fn show_marks(&self, png: &[u8]) -> ModelTask<()>;
    fn clear_marks(&self);
}

type Create =
    fn(&str, Arc<Vec<u8>>, &mut Window, &mut Context<Viewer>) -> Result<Box<dyn ModelSurface>>;

pub struct ModelFactory(pub Create);

impl Global for ModelFactory {}

pub(super) struct Asset {
    format: String,
    data: Arc<Vec<u8>>,
}

impl Asset {
    pub(super) async fn load(request: Request, source: Source) -> Result<Self> {
        ensure!(
            Kind::media(&request.name) == Some(Kind::Model),
            "Invalid model type."
        );
        let format = crate::paths::extension(&request.name);
        let data = match source {
            Source::Device(file) => file.bytes(MODEL_LIMIT).await?,
            Source::Original(client) | Source::Server(client) => {
                if let Some(text) = request.text {
                    check_size(text.len() as u64, MODEL_LIMIT)?;
                    tokio::task::spawn_blocking(move || text.to_string().into_bytes()).await?
                } else {
                    check_size(request.size.unwrap_or(0), MODEL_LIMIT)?;
                    bytes(fetch(&client, &request.url).await?, MODEL_LIMIT).await?
                }
            }
        };
        ensure!(!data.is_empty(), "The model file is empty.");
        check_size(data.len() as u64, MODEL_LIMIT)?;
        Ok(Self {
            format,
            data: Arc::new(data),
        })
    }

    pub(super) fn present(self, window: &mut Window, cx: &mut Context<Viewer>) -> Result<Phase> {
        let supported = mesh::Mesh::supports(&self.format);
        if let Some(&ModelFactory(create)) = cx.try_global() {
            match create(&self.format, self.data.clone(), window, cx) {
                Ok(surface) => return Ok(Phase::Model(surface, supported.then_some(self))),
                Err(error) if !supported => return Err(error),
                _ => {}
            }
        }
        Ok(Software::open(self, cx))
    }
}

pub enum ModelCapture {
    Native(ModelImage),
    Software(ModelTask<Arc<RenderImage>>),
}

impl Viewer {
    pub(super) fn check_model(&mut self, cx: &mut Context<Self>) {
        if let Phase::Model(view, backup) = &mut self.phase {
            if view.ready() {
                *backup = None;
            } else if view.failure().is_some()
                && let Some(asset) = backup.take()
            {
                self.phase = Software::open(asset, cx);
            }
        }
    }

    pub fn capture_model(&self) -> Option<ModelCapture> {
        match &self.phase {
            Phase::Model(view, _) if view.ready() => Some(ModelCapture::Native(view.capture())),
            Phase::Mesh(view) => Some(ModelCapture::Software(view.capture())),
            _ => None,
        }
    }

    pub fn show_model_marks(&mut self, layer: Image, cx: &mut Context<Self>) -> ModelTask<()> {
        match &mut self.phase {
            Phase::Model(view, _) if view.ready() => view.show_marks(&layer.bytes),
            Phase::Mesh(scene) => {
                scene.set_marks(Some(Arc::new(layer)), cx);
                Box::pin(async { Ok(()) })
            }
            _ => Box::pin(async { anyhow::bail!("The 3D preview is no longer available.") }),
        }
    }

    pub fn clear_model_marks(&mut self, cx: &mut Context<Self>) {
        match &mut self.phase {
            Phase::Model(view, _) => view.clear_marks(),
            Phase::Mesh(scene) => scene.set_marks(None, cx),
            _ => {}
        }
    }
}

impl ModelCapture {
    pub async fn render(self) -> Result<Snapshot> {
        let image = match self {
            Self::Native(capture) => {
                let bytes = capture.await?;
                ensure!(
                    bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
                    "Invalid model snapshot"
                );
                tokio::task::spawn_blocking(move || picture::thumbnail(&bytes, 2048)).await??
            }
            Self::Software(capture) => capture.await?,
        };
        Ok(Snapshot {
            image,
            context: "3D view".to_owned(),
            #[cfg(target_os = "macos")]
            video: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::preview::DeviceFile;
    use std::io::Write;

    fn request(name: &str) -> Request {
        Request {
            name: name.to_owned(),
            url: String::new(),
            kind: Kind::Model,
            size: None,
            text: None,
        }
    }

    #[tokio::test]
    async fn staged_models_load_the_original_bytes_without_resolving_references() {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        let obj = b"mtllib ../hidden.mtl\nv 0 0 0\n";
        file.write_all(obj).unwrap();
        let path = file.path().to_owned();
        let source = Source::Device(
            DeviceFile::staged("local.OBJ".into(), move || Ok(std::fs::File::open(&path)?))
                .unwrap(),
        );
        let model = Asset::load(request("local.OBJ"), source.clone())
            .await
            .unwrap();
        assert_eq!(model.data.as_slice(), obj);
        assert_eq!(model.format, "obj");
        assert!(
            Asset::load(request("local.obj.html"), source.clone())
                .await
                .is_err()
        );
        file.as_file().set_len(0).unwrap();
        assert!(
            Asset::load(request("local.obj"), source.clone())
                .await
                .is_err()
        );
        file.as_file().set_len(MODEL_LIMIT + 1).unwrap();
        assert!(Asset::load(request("local.obj"), source).await.is_err());
    }

    #[tokio::test]
    async fn selected_and_staged_model_thumbnails_use_the_exact_bounded_device_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("part.OBJ");
        std::fs::write(&path, b"v 0 0 1\nv 1 0 1\nv 0 1 1\nf 1 2 3").unwrap();
        let original = path.clone();
        let staged = DeviceFile::staged("part.obj".into(), move || {
            Ok(std::fs::File::open(&original)?)
        })
        .unwrap();
        let selected = DeviceFile::selected(path.clone()).unwrap();
        for file in [&selected, &staged] {
            assert!(file.supports_thumbnail(Kind::Model));
            let image = file.thumbnail(Kind::Model, 480).await.unwrap();
            assert_eq!((image.size(0).width.0, image.size(0).height.0), (480, 360));
            assert!(
                image
                    .as_bytes(0)
                    .unwrap()
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .any(|pixel| pixel[3] != 0)
            );
        }
        std::fs::File::create(path)
            .unwrap()
            .set_len(4 * 1024 * 1024 + 1)
            .unwrap();
        assert!(staged.thumbnail(Kind::Model, 480).await.is_err());
    }

    #[tokio::test]
    async fn markup_requires_a_png_snapshot() {
        let frame = ModelCapture::Native(Box::pin(async { Ok(b"<html>".to_vec()) }));
        assert!(frame.render().await.is_err());
    }
}
