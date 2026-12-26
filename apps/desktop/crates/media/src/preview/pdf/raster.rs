mod limits;
#[cfg(test)]
pub(super) mod tests;

use anyhow::{Context as _, Result, anyhow, ensure};
use gpui::RenderImage;
use hayro::{
    RenderCache, RenderSettings,
    hayro_interpret::InterpreterSettings,
    hayro_syntax::{LoadPdfError, Pdf, page::Page as PdfPage},
    vello_cpu::{Pixmap, color::palette::css::WHITE},
};
use image::{Frame, RgbaImage};
use std::{panic::catch_unwind, sync::Arc};

pub(super) const MAX_PDF_BYTES: usize = 32 * 1024 * 1024;
pub(super) const MAX_PAGES: usize = 10_000;
const MAX_PAGE_POINTS: f64 = 14_400.0;
pub(super) const MAX_EDGE: u32 = 4_000;
const MAX_EXPORT_SCALE: f64 = 3.0;
const OPEN_ERROR: &str = "Couldn’t open this PDF.";
const PAGE_ERROR: &str = "Couldn’t render this PDF page.";

#[derive(Debug)]
pub(super) struct Page {
    pub image: Arc<RenderImage>,
    pub count: usize,
    pub sizes: Vec<[f32; 2]>,
}

pub(super) fn needs_sizes(index: usize, edge: u32) -> bool {
    index == 0 && edge == super::PREVIEW_EDGE
}

pub(super) fn valid_size(size: [f32; 2]) -> bool {
    size.into_iter()
        .all(|n| (1.0..=MAX_PAGE_POINTS).contains(&f64::from(n)))
}

fn size(page: &PdfPage<'_>) -> Option<[f32; 2]> {
    let crop = page.intersected_crop_box();
    let valid = 1.0..=MAX_PAGE_POINTS;
    if !valid.contains(&crop.width()) || !valid.contains(&crop.height()) {
        return None;
    }
    let (width, height) = page.render_dimensions();
    valid_size([width, height]).then_some([width, height])
}

pub(super) fn render(bytes: Arc<Vec<u8>>, index: usize, max_edge: u32) -> Result<Page> {
    ensure!(
        (1..=MAX_EDGE).contains(&max_edge),
        "Invalid PDF preview size."
    );
    ensure!(
        bytes.len() <= MAX_PDF_BYTES,
        "This PDF is too large to preview here."
    );
    ensure!(bytes.starts_with(b"%PDF-"), OPEN_ERROR);

    catch_unwind(|| {
        let pdf = Pdf::new(bytes).map_err(|error| match error {
            LoadPdfError::Invalid => anyhow!(OPEN_ERROR),
            LoadPdfError::Decryption(_) => anyhow!("Couldn’t unlock this PDF."),
        })?;
        let pages = pdf.pages();
        ensure!(!pages.is_empty(), "This PDF has no pages.");
        ensure!(
            pages.len() <= MAX_PAGES,
            "This PDF has too many pages to preview here."
        );
        let page = pages.get(index).context("This PDF page doesn’t exist.")?;
        let dimensions = size(page).context("This PDF page has an unsupported size.")?;
        let settings = settings(dimensions, max_edge);
        limits::check(page)?;
        let sizes = if needs_sizes(index, max_edge) {
            pages
                .iter()
                .map(|p| size(p).unwrap_or(dimensions))
                .collect()
        } else {
            Vec::new()
        };

        let interpreter = InterpreterSettings {
            render_annotations: false,
            ..Default::default()
        };
        let pixmap = hayro::render(page, &RenderCache::new(), &interpreter, &settings);
        Ok(Page {
            image: image(pixmap)?,
            count: pages.len(),
            sizes,
        })
    })
    .map_err(|_| anyhow!(PAGE_ERROR))?
}

fn settings([width, height]: [f32; 2], max_edge: u32) -> RenderSettings {
    let edge = f64::from(max_edge);
    let fit = edge / f64::from(width.max(height));
    let scale = if max_edge == super::PREVIEW_EDGE {
        fit
    } else {
        fit.min(MAX_EXPORT_SCALE)
    };
    let pixels = |points: f32| (f64::from(points) * scale).ceil().min(edge) as u16;
    RenderSettings {
        width: Some(pixels(width)),
        height: Some(pixels(height)),
        x_scale: scale as f32,
        y_scale: scale as f32,
        bg_color: WHITE,
    }
}

fn image(pixmap: Pixmap) -> Result<Arc<RenderImage>> {
    let width = u32::from(pixmap.width());
    let height = u32::from(pixmap.height());
    let bgra = pixmap
        .take()
        .into_iter()
        .map(|p| [p.b, p.g, p.r, p.a])
        .collect::<Vec<_>>()
        .into_flattened();
    let buffer = RgbaImage::from_raw(width, height, bgra).context(PAGE_ERROR)?;
    Ok(Arc::new(RenderImage::new([Frame::new(buffer)])))
}
