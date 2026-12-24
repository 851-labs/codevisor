use super::{PAGE_ERROR, PdfPage};
use anyhow::{Context as _, Result, ensure};
use hayro::hayro_syntax::{
    content::{TypedIter, ops::TypedInstruction},
    object::{
        Array, Dict, Name, Stream,
        dict::keys::{CONTENTS, FORM, H, HEIGHT, IMAGE, MASK, RESOURCES, SMASK, SUBTYPE, W, WIDTH},
    },
    page::Resources,
};

const MAX_STREAMS: usize = 256;
const MAX_CONTENT_BYTES: usize = 8 * 1024 * 1024;
const MAX_OPERATIONS: usize = 250_000;
const MAX_FORM_DEPTH: usize = 12;
const MAX_SAVED_STATES: usize = 128;
const MAX_IMAGE_SIDE: u32 = 16_384;
const MAX_IMAGE_PIXELS: u32 = 24_000_000;
const TOO_COMPLEX: &str = "This PDF page is too complex to preview here.";

pub(super) fn check(page: &PdfPage<'_>) -> Result<()> {
    if !page.raw().contains_key(CONTENTS) {
        return Ok(());
    }
    if let Some(parts) = page.raw().get::<Array<'_>>(CONTENTS) {
        check_parts(page, parts)?;
    }
    let content = page.page_stream().context(PAGE_ERROR)?;
    let mut budget = Budget {
        bytes: MAX_CONTENT_BYTES,
        operations: MAX_OPERATIONS,
        pixels: MAX_IMAGE_PIXELS,
    };
    budget.content(content, page.resources(), 0)
}

fn check_parts(page: &PdfPage<'_>, parts: Array<'_>) -> Result<()> {
    let mut remaining = MAX_CONTENT_BYTES;
    for (index, part) in parts.raw_iter().enumerate() {
        ensure!(index < MAX_STREAMS, TOO_COMPLEX);
        let id = part.as_obj_ref().context(PAGE_ERROR)?;
        let stream = page
            .xref()
            .get::<Stream<'_>>(id.into())
            .context(PAGE_ERROR)?;
        let data = stream.decoded().ok().context(PAGE_ERROR)?;
        remaining = remaining.checked_sub(data.len() + 1).context(TOO_COMPLEX)?;
    }
    Ok(())
}

struct Budget {
    bytes: usize,
    operations: usize,
    pixels: u32,
}

impl Budget {
    fn content(&mut self, data: &[u8], resources: &Resources<'_>, depth: usize) -> Result<()> {
        self.bytes = self.bytes.checked_sub(data.len()).context(TOO_COMPLEX)?;
        let mut saved = 0usize;
        let mut instructions = TypedIter::new(data);
        while let Some(op) = instructions.next() {
            self.operations = self.operations.checked_sub(1).context(TOO_COMPLEX)?;
            match op {
                TypedInstruction::SaveState(_) => {
                    saved += 1;
                    ensure!(saved <= MAX_SAVED_STATES, TOO_COMPLEX);
                }
                TypedInstruction::RestoreState(_) => saved = saved.saturating_sub(1),
                TypedInstruction::InlineImage(image) => self.image(image.0.dict())?,
                TypedInstruction::XObject(object) => {
                    let stream = resources.get_x_object(object.0).context(PAGE_ERROR)?;
                    let dict = stream.dict();
                    match dict.get::<Name<'_>>(SUBTYPE).as_deref() {
                        Some(IMAGE) => self.image(dict)?,
                        Some(FORM) => {
                            ensure!(depth < MAX_FORM_DEPTH, TOO_COMPLEX);
                            let data = stream.decoded().ok().context(PAGE_ERROR)?;
                            let local = dict.get::<Dict<'_>>(RESOURCES).unwrap_or_default();
                            let nested = Resources::from_parent(local, resources.clone());
                            self.content(&data, &nested, depth + 1)?;
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn image(&mut self, dict: &Dict<'_>) -> Result<()> {
        self.reserve_pixels(dict)?;
        for key in [SMASK, MASK] {
            if let Some(mask) = dict.get::<Stream<'_>>(key) {
                self.reserve_pixels(mask.dict())?;
            }
        }
        Ok(())
    }

    fn reserve_pixels(&mut self, dict: &Dict<'_>) -> Result<()> {
        let dimension = |short: &[u8], long: &[u8]| {
            dict.get::<u32>(short)
                .or_else(|| dict.get::<u32>(long))
                .filter(|value| (1..=MAX_IMAGE_SIDE).contains(value))
                .context(TOO_COMPLEX)
        };
        let pixels = dimension(W, WIDTH)? * dimension(H, HEIGHT)?;
        self.pixels = self.pixels.checked_sub(pixels).context(TOO_COMPLEX)?;
        Ok(())
    }
}
