use super::{Kind, Request, Snapshot, Source, Viewer, bytes, fetch, load::check_size, picture};
use anyhow::{Result, ensure};
use gpui::{AnyElement, App, Context, Global, Window};
use std::pin::Pin;

const MODEL_LIMIT: u64 = 32 * 1024 * 1024;

pub type ModelImage = Pin<Box<dyn Future<Output = Result<Vec<u8>>> + Send>>;

pub trait ModelSurface {
    fn element(&self, cx: &App) -> AnyElement;
    fn ready(&self) -> bool;
    fn failure(&self) -> Option<&'static str>;
    fn capture(&self) -> ModelImage;
}

type Create = fn(&str, Vec<u8>, &mut Window, &mut Context<Viewer>) -> Result<Box<dyn ModelSurface>>;

pub struct ModelFactory(pub Create);

impl Global for ModelFactory {}

pub(super) struct Asset {
    format: String,
    data: Vec<u8>,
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
        Ok(Self { format, data })
    }

    pub(super) fn present(
        self,
        window: &mut Window,
        cx: &mut Context<Viewer>,
    ) -> Result<Box<dyn ModelSurface>> {
        let Some(&ModelFactory(create)) = cx.try_global() else {
            anyhow::bail!("This device cannot display 3D models.");
        };
        create(&self.format, self.data, window, cx)
    }
}

pub struct ModelCapture(ModelImage);

impl Viewer {
    pub fn capture_model(&self) -> Option<ModelCapture> {
        match &self.phase {
            super::Phase::Model(view) if view.ready() => Some(ModelCapture(view.capture())),
            _ => None,
        }
    }
}

impl ModelCapture {
    pub async fn render(self) -> Result<Snapshot> {
        let bytes = self.0.await?;
        ensure!(
            bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            "Invalid model snapshot"
        );
        let image = tokio::task::spawn_blocking(move || picture::thumbnail(&bytes, 2048)).await??;
        Ok(Snapshot {
            image,
            context: "3D view".to_owned(),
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
        assert_eq!(model.data, obj);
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
    async fn markup_requires_a_png_snapshot() {
        let frame = ModelCapture(Box::pin(async { Ok(b"<html>".to_vec()) }));
        assert!(frame.render().await.is_err());
    }
}
