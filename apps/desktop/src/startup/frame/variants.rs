use super::{Desk, Frame, FrameDesk, window};
use anyhow::{Context as _, Result, ensure};
use gpui::{HeadlessAppContext, WindowHandle, px, size};
use gpui_component::Root;
use image::{
    ImageEncoder as _,
    codecs::png::{CompressionType, FilterType, PngEncoder},
};
use serde::Deserialize;
use std::{
    collections::HashSet,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    time::Instant,
};
use tempfile::NamedTempFile;
use tokio::runtime::Runtime;

const MAX_VARIANTS: usize = 7;
const MAX_PIXELS: u64 = 64 * 1024 * 1024;

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Variant {
    width: u16,
    height: u16,
    scale: u8,
    dark: bool,
    output: PathBuf,
}

pub(super) enum Surface<'a, 'spec> {
    Worktree(&'a mut FrameDesk<'spec>, &'a Runtime),
    Settings,
}

pub(super) struct Image {
    output: PathBuf,
    file: NamedTempFile,
}

fn fresh_png(path: &Path) -> bool {
    path.extension().is_some_and(|e| e == "png")
        && fs::symlink_metadata(path).is_err_and(|e| e.kind() == ErrorKind::NotFound)
}

impl Variant {
    pub(super) fn fits_settings(&self) -> bool {
        super::settings::valid_size(self.width, self.height)
    }

    fn sibling(&self, base: &Path) -> Result<PathBuf> {
        let stem = base.file_stem().context("Missing output file stem.")?;
        let mut name = stem.to_os_string();
        let appearance = if self.dark { "dark" } else { "light" };
        name.push(format!(
            "-{}x{}-{}x-{appearance}.png",
            self.width, self.height, self.scale
        ));
        Ok(base.with_file_name(name))
    }

    fn apply(&self, spec: &mut Frame) {
        spec.width = self.width;
        spec.height = self.height;
        spec.scale = self.scale;
        spec.dark = self.dark;
        spec.output.clone_from(&self.output);
    }
}

impl Frame {
    pub(crate) fn needs_bot_portrait(&self) -> bool {
        !self.sidebar_visible()
            || self.sidebar_drawer
            || self
                .variants
                .iter()
                .any(|view| view.width < Desk::SIDEBAR_DOCK_WIDTH)
    }

    pub(super) fn validate_displays(&self) -> Result<()> {
        self.validate_hover(self.width, self.height)?;
        ensure!(fresh_png(&self.output), "Expected a new PNG file.");
        ensure!(
            self.variants.len() <= MAX_VARIANTS,
            "Choose at most {MAX_VARIANTS} additional views."
        );
        if self.variants.is_empty() {
            return Ok(());
        }
        let folder = self.output.parent().context("Missing output directory.")?;
        ensure!(
            self.output.is_absolute() && folder.symlink_metadata()?.is_dir(),
            "Choose an existing output directory."
        );
        let mut seen = HashSet::from([(self.width, self.height, self.scale, self.dark)]);
        let mut total = pixels(self.width, self.height, self.scale);
        for view in &self.variants {
            ensure!(
                valid_size(view.width, view.height, view.scale),
                "Invalid variant dimensions."
            );
            self.validate_hover(view.width, view.height)?;
            ensure!(
                !self.sidebar_drawer || view.width < Desk::SIDEBAR_DOCK_WIDTH,
                "The sidebar drawer needs a compact window."
            );
            ensure!(
                seen.insert((view.width, view.height, view.scale, view.dark)),
                "Duplicate frame variant."
            );
            ensure!(
                view.output.as_os_str() == view.sibling(&self.output)?.as_os_str()
                    && fresh_png(&view.output),
                "Expected a new adjacent variant PNG."
            );
            total += pixels(view.width, view.height, view.scale);
        }
        ensure!(total <= MAX_PIXELS, "Combined frame pixel limit exceeded.");
        Ok(())
    }

    pub(super) fn capture(
        &self,
        app: &mut HeadlessAppContext,
        handle: WindowHandle<Root>,
        mut surface: Surface<'_, '_>,
    ) -> Result<Vec<Image>> {
        let mut outputs = Vec::with_capacity(1 + self.variants.len());
        let mut current = self.clone();
        outputs.push(current.capture_one(app, handle, &mut surface)?);
        for (index, variant) in self.variants.iter().enumerate() {
            let theme_changed = current.dark != variant.dark;
            variant.apply(&mut current);
            if current.timings {
                eprintln!(
                    "frame variant {} {}x{} @{}x",
                    index + 1,
                    variant.width,
                    variant.height,
                    variant.scale
                );
            }
            if theme_changed {
                app.update(|cx| current.set_appearance(cx));
            }
            let bounds = size(px(f32::from(current.width)), px(f32::from(current.height)));
            app.update_window(handle.into(), |_, window, _| window.resize(bounds))?;
            app.simulate_window_scale_factor_change(handle.into(), f32::from(current.scale));
            app.run_until_parked();
            if let Surface::Worktree(desk, _) = &surface {
                desk.check()?;
            }
            app.update_window(handle.into(), |_, window, cx| {
                ensure!(
                    window.viewport_size() == bounds
                        && window.scale_factor() == f32::from(current.scale),
                    "The renderer did not apply the requested dimensions."
                );
                window::park_pointer(window, cx);
                match &mut surface {
                    Surface::Worktree(desk, _) => desk.apply_display(&current, window, cx),
                    Surface::Settings => Ok(()),
                }
            })??;
            outputs.push(
                current
                    .capture_one(app, handle, &mut surface)
                    .with_context(|| format!("Could not render variant {}.", index + 1))?,
            );
        }
        Ok(outputs)
    }

    fn capture_one(
        &self,
        app: &mut HeadlessAppContext,
        handle: WindowHandle<Root>,
        surface: &mut Surface<'_, '_>,
    ) -> Result<Image> {
        let start = Instant::now();
        match surface {
            Surface::Worktree(desk, runtime) => desk.settle(app, handle, runtime, self)?,
            Surface::Settings => window::settle_paints(app, handle)?,
        }
        self.apply_hover(app, handle)?;
        self.timing("settle", start);
        let start = Instant::now();
        let image = app.capture_screenshot(handle.into())?;
        if let Surface::Worktree(desk, _) = surface {
            desk.check()?;
        }
        self.timing("render", start);
        self.stage(&image)
    }

    pub(super) fn stage(&self, image: &image::RgbaImage) -> Result<Image> {
        let start = Instant::now();
        let scale = u32::from(self.scale);
        ensure!(
            image.dimensions()
                == (
                    u32::from(self.width) * scale,
                    u32::from(self.height) * scale
                ),
            "Unexpected frame size."
        );
        let mut file = tempfile::Builder::new()
            .suffix(".png")
            .tempfile_in(self.output.parent().context("Missing output directory")?)?;
        PngEncoder::new_with_quality(&mut file, CompressionType::Fast, FilterType::Sub)
            .write_image(
                image,
                image.width(),
                image.height(),
                image::ExtendedColorType::Rgba8,
            )?;
        file.as_file_mut().sync_all()?;
        self.timing("encode", start);
        Ok(Image {
            output: self.output.clone(),
            file,
        })
    }
}

impl Image {
    pub(super) fn publish(self, verify: impl FnOnce() -> Result<()>) -> Result<()> {
        verify()?;
        self.file.persist_noclobber(self.output)?;
        Ok(())
    }
}

pub(super) fn valid_size(width: u16, height: u16, scale: u8) -> bool {
    (420..=2560).contains(&width) && (320..=1600).contains(&height) && (1..=2).contains(&scale)
}

fn pixels(width: u16, height: u16, scale: u8) -> u64 {
    u64::from(width) * u64::from(height) * u64::from(scale).pow(2)
}
