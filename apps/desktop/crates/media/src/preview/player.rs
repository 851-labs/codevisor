use super::View;
use crate::preview::{
    Phase, Snapshot, VideoFrame, Viewer, pdf,
    video::{Time, position::Timing, readback},
};
use anyhow::{Context as _, Result, ensure};
use std::{
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::sync::{mpsc, oneshot};

#[cfg(any(target_os = "linux", windows))]
#[path = "video/driver.rs"]
mod driver;
#[cfg(any(target_os = "linux", windows))]
pub(super) use driver::Player;

pub(in crate::preview) struct Staged {
    send: mpsc::Sender<Request>,
    sequence: Arc<AtomicU64>,
}

struct Request {
    sequence: u64,
    time: Option<Time>,
    reply: oneshot::Sender<String>,
}

pub struct Capture(Work);

enum Work {
    Page(pdf::Capture),
    Frame {
        source: Arc<Staged>,
        sequence: u64,
        seek: Option<(Time, Time)>,
    },
}

impl Staged {
    fn advance(&self) -> u64 {
        self.sequence
            .fetch_add(1, Ordering::Relaxed)
            .wrapping_add(1)
    }

    fn capture(self: &Arc<Self>, seek: Option<(Time, Time)>) -> Capture {
        Capture(Work::Frame {
            source: self.clone(),
            sequence: self.advance(),
            seek,
        })
    }

    async fn read(&self, sequence: u64, time: Option<Time>) -> Result<String> {
        let (reply, receive) = oneshot::channel();
        self.send
            .send(Request {
                sequence,
                time,
                reply,
            })
            .await
            .map_err(|_| anyhow::anyhow!("The player closed."))?;
        Ok(receive.await?)
    }
}

impl Viewer {
    pub fn capture(&self, page: Option<u32>) -> Option<Capture> {
        match (&self.phase, page) {
            (Phase::Pdf(doc), Some(page)) => {
                let capture = doc.capture()?;
                capture
                    .matches(page)
                    .then_some(Capture(Work::Page(capture)))
            }
            #[cfg(any(target_os = "linux", windows))]
            (Phase::Native(view), None) if view.can_capture() => {
                Some(view.player.as_ref()?.source.capture(None))
            }
            _ => None,
        }
    }
}

impl View {
    pub fn show_frame(&self, source: &Arc<Staged>, time: Time) {
        #[cfg(any(target_os = "linux", windows))]
        if let Some(player) = &self.player
            && Arc::ptr_eq(source, &player.source)
            && let Some(surface) = &self.surface
        {
            player.restore(&surface.0, time);
        }
    }
}

impl Capture {
    pub(in crate::preview) fn frame(source: Arc<Staged>, position: Time, duration: Time) -> Self {
        source.capture(Some((position, duration)))
    }

    pub async fn render(self) -> Result<Snapshot> {
        let (source, sequence, seek) = match self.0 {
            Work::Page(doc) => return doc.render().await,
            Work::Frame {
                source,
                sequence,
                seek,
            } => (source, sequence, seek),
        };
        let raw = tokio::time::timeout(
            Duration::from_secs(12),
            source.read(sequence, seek.map(|(time, _)| time)),
        )
        .await??;
        ensure!(
            sequence == source.sequence.load(Ordering::Relaxed),
            "Frame changed"
        );
        let frame = tokio::task::spawn_blocking(move || readback::decode(&raw, seek)).await??;
        ensure!(
            sequence == source.sequence.load(Ordering::Relaxed),
            "Frame changed"
        );
        let timing = Timing {
            duration: frame.duration,
            ..Timing::default()
        };
        let video =
            VideoFrame::new(source, frame.position, timing).context("Invalid frame time")?;
        Ok(Snapshot {
            image: frame.image,
            context: frame.position.context().context("Invalid frame time")?,
            video: Some(video),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_reply_after_cancel_is_rejected_before_decoding_and_close_releases_waiters() {
        let (send, mut receiver) = mpsc::channel(1);
        let source = Arc::new(Staged {
            send,
            sequence: Default::default(),
        });
        let capture = source.capture(None);
        let task = tokio::spawn(capture.render());
        let request = receiver.recv().await.unwrap();
        source.advance();
        request.reply.send("stale frame".to_string()).unwrap();
        assert_eq!(
            task.await.unwrap().err().unwrap().to_string(),
            "Frame changed"
        );
        drop(receiver);
        let error = source.capture(None).render().await.err().unwrap();
        assert_eq!(error.to_string(), "The player closed.");
    }
}
