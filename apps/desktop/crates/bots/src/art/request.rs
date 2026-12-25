use super::{DECODE, Picture, Pose};
use anyhow::{Result, ensure};
use desktop_core::Client;
use desktop_ui::raster::Budget;
use gpui::RenderImage;
use reqwest::{Method, StatusCode};
use std::{sync::Arc, time::Duration};
use tokio::sync::Semaphore;

const STILL: Budget = Budget {
    edge: 512,
    bytes: 8 * 1024 * 1024,
    frames: 1,
};
const MAX_DOWNLOAD: usize = 1024 * 1024;

pub(super) enum Download {
    Still(Arc<RenderImage>),
    Loop(Arc<[u8]>),
}

impl Picture {
    pub(super) async fn load(&self, client: Client, slots: Arc<Semaphore>) -> Result<Download> {
        let mut failures = 0;
        let bytes = loop {
            let result = {
                let _permit = slots.acquire().await?;
                self.download(&client).await
            };
            match result {
                Ok(bytes) => break bytes,
                Err(error) => {
                    let Some(wait) = retry(&error, failures) else {
                        return Err(error);
                    };
                    failures += 1;
                    tokio::time::sleep(wait).await;
                }
            }
        };
        let edge = match self.pose {
            Pose::Figure => 128,
            Pose::Portrait => 384,
            _ => return Ok(Download::Loop(bytes.into())),
        };
        let permit = DECODE.acquire().await?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            STILL.png(&bytes, edge).map(Download::Still)
        })
        .await?
    }

    async fn download(&self, client: &Client) -> Result<Vec<u8>> {
        let path = match self.pose {
            Pose::Portrait => "/v1/bot-mascots/image?framing=portrait",
            Pose::Figure => "/v1/bot-mascots/image?framing=figure",
            Pose::Idle => "/v1/bot-mascots/animation?loop=idle",
            Pose::Working => "/v1/bot-mascots/animation?loop=working",
            Pose::Waiting => "/v1/bot-mascots/animation?loop=waiting",
        };
        let mut response = client
            .request(Method::GET, path)?
            .query(&self.mascot)
            .timeout(Duration::from_secs(20))
            .send()
            .await?
            .error_for_status()?;
        ensure!(
            response.status() == StatusCode::OK,
            "Invalid mascot response"
        );
        let mut data = Vec::with_capacity(capacity(response.content_length())?);
        while let Some(chunk) = response.chunk().await? {
            append(&mut data, &chunk)?;
        }
        ensure!(!data.is_empty(), "Empty mascot image");
        Ok(data)
    }
}

fn capacity(length: Option<u64>) -> Result<usize> {
    let length = length.unwrap_or(0);
    ensure!(length <= MAX_DOWNLOAD as u64, "Mascot image is too large");
    Ok(length as usize)
}

fn append(data: &mut Vec<u8>, chunk: &[u8]) -> Result<()> {
    ensure!(
        data.len().saturating_add(chunk.len()) <= MAX_DOWNLOAD,
        "Mascot image is too large"
    );
    data.extend_from_slice(chunk);
    Ok(())
}

fn retry(error: &anyhow::Error, failures: u8) -> Option<Duration> {
    let error = error.downcast_ref::<reqwest::Error>()?;
    let temporary = error.is_timeout()
        || error.is_connect()
        || error.is_body()
        || error.status().is_some_and(|s| s.is_server_error());
    (temporary && failures < 3).then(|| Duration::from_secs(1 << failures))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_declared_and_streamed_image_sizes_are_bounded() {
        assert!(capacity(Some(u64::MAX)).is_err());
        assert!(capacity(Some(MAX_DOWNLOAD as u64 + 1)).is_err());
        assert_eq!(capacity(Some(MAX_DOWNLOAD as u64)).unwrap(), MAX_DOWNLOAD);
        let mut data = Vec::with_capacity(capacity(None).unwrap());
        append(&mut data, &vec![1; MAX_DOWNLOAD - 1]).unwrap();
        append(&mut data, &[2]).unwrap();
        assert!(append(&mut data, &[3]).is_err());
        assert_eq!(data.last(), Some(&2));
    }

    #[test]
    fn oversized_or_invalid_images_are_not_retried() {
        assert_eq!(retry(&capacity(Some(u64::MAX)).unwrap_err(), 0), None);
    }
}
