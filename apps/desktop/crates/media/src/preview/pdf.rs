mod raster;
#[cfg(not(target_os = "macos"))]
mod view;
mod worker;
#[cfg(not(target_os = "macos"))]
pub(super) use view::Document;
#[cfg(any(target_os = "linux", windows))]
pub use worker::run_pdf_worker;

use super::{DeviceFile, Snapshot};
use anyhow::{Result, ensure};
use gpui::RenderImage;
use std::{sync::Arc, time::Duration};
use tokio::{sync::Semaphore, time::timeout};

const PREVIEW_EDGE: u32 = 2048;
const MARKUP_EDGE: u32 = raster::MAX_EDGE;
const POSTER_LIMIT: u64 = 16 * 1024 * 1024;
static RENDERERS: Semaphore = Semaphore::const_new(2);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Position {
    index: usize,
    count: usize,
}

impl Position {
    fn for_page(index: usize, count: usize) -> Option<Self> {
        (index < count).then_some(Self { index, count })
    }

    fn next(self, delta: isize) -> Option<usize> {
        self.index
            .checked_add_signed(delta)
            .filter(|&index| index < self.count)
    }

    fn number(self) -> usize {
        self.index + 1
    }

    fn title(self) -> String {
        format!("Page {} of {}", self.number(), self.count)
    }
}

async fn page(bytes: Arc<Vec<u8>>, index: usize, edge: u32) -> Result<raster::Page> {
    timeout(Duration::from_secs(30), async move {
        let _permit = RENDERERS.acquire().await?;
        worker::render(bytes, index, edge).await
    })
    .await
    .map_err(|_| anyhow::anyhow!("This PDF page took too long to load."))?
}

pub(super) async fn poster(file: &DeviceFile, edge: u32) -> Result<Arc<RenderImage>> {
    let bytes = file.bytes(POSTER_LIMIT).await?;
    Ok(page(Arc::new(bytes), 0, edge.min(480)).await?.image)
}

pub struct Capture {
    bytes: Arc<Vec<u8>>,
    position: Position,
}

impl Capture {
    #[cfg(not(target_os = "macos"))]
    pub(super) fn matches(&self, page: u32) -> bool {
        self.position.index == page as usize
    }

    pub async fn render(self) -> Result<Snapshot> {
        let frame = page(self.bytes, self.position.index, MARKUP_EDGE).await?;
        ensure!(
            frame.count == self.position.count,
            "Reopen this PDF to mark it up."
        );
        Ok(Snapshot {
            image: frame.image,
            context: format!("page {}", self.position.number()),
            video: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn standard_fonts_are_visible_on_the_poster_full_page_and_selected_annotation()
    -> Result<()> {
        let source = raster::tests::document(
            &[
                "/MediaBox [0 0 200 120] /Resources <</Font <</F1 <</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>>>>> /Contents 5 0 R",
                "/MediaBox [0 0 200 120] /Resources <</Font <</F1 <</Type /Font /Subtype /Type1 /BaseFont /Courier>>>>>> /Contents 6 0 R",
            ],
            &[
                ("", "BT /F1 24 Tf 15 65 Td (One) Tj ET"),
                ("", "BT /F1 24 Tf 15 10 Td (Two) Tj ET"),
            ],
        );
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("pages.pdf");
        std::fs::write(&path, source.as_slice())?;
        let device =
            DeviceFile::staged("pages.pdf".into(), move || Ok(std::fs::File::open(&path)?))
                .unwrap();
        let thumb = poster(&device, 160).await?;
        let first = page(source.clone(), 0, PREVIEW_EDGE).await?.image;
        let capture = Capture {
            bytes: source.clone(),
            position: Position::for_page(1, 2).unwrap(),
        }
        .render()
        .await?;
        assert_eq!(capture.context, "page 2");
        let ink_by_half = |image: &RenderImage| {
            let data = image.as_bytes(0).unwrap();
            let (above, below) = data.split_at(data.len() / 2);
            [above, below].map(|part| part.iter().filter(|&&v| v < 100).count() > 20)
        };
        assert_eq!(ink_by_half(&thumb), [true, false]);
        assert_eq!(ink_by_half(&first), [true, false]);
        assert_eq!(ink_by_half(&capture.image), [false, true]);
        let stale = Capture {
            bytes: source,
            position: Position::for_page(1, 3).unwrap(),
        };
        assert!(stale.render().await.is_err());
        Ok(())
    }

    #[test]
    fn pages_do_not_wrap_between_attachments_or_overflow() {
        assert!(Position::for_page(0, 0).is_none());
        assert!(Position::for_page(2, 2).is_none());
        let first = Position::for_page(0, 3).unwrap();
        assert_eq!(first.next(-1), None);
        assert_eq!(first.next(1), Some(1));
        assert_eq!(first.title(), "Page 1 of 3");
        let last = Position::for_page(2, 3).unwrap();
        assert_eq!(last.next(1), None);
        assert_eq!(last.next(-1), Some(1));
        assert_eq!(last.title(), "Page 3 of 3");
        assert_eq!(
            Position::for_page(usize::MAX - 1, usize::MAX)
                .unwrap()
                .next(5),
            None
        );
    }
}
