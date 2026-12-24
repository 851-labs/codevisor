use anyhow::{Context, Result};
use resvg::{
    tiny_skia::{Pixmap, Transform},
    usvg::{Options, Tree},
};

const MARK: &str =
    include_str!("../../../../../packages/swift/CodevisorUI/Symbols/codevisor-mark.svg");

pub(crate) struct Mark(Tree);

impl Mark {
    pub(crate) fn load() -> Result<Self> {
        Ok(Self(Tree::from_str(MARK, &Options::default())?))
    }

    #[cfg(any(target_os = "macos", test))]
    pub(crate) fn template(&self, size: u32) -> Result<Pixmap> {
        let mut image = canvas(size)?;
        self.draw(&mut image, 1.);
        for pixel in image.data_mut().as_chunks_mut::<4>().0 {
            pixel[..3].fill(0);
        }
        Ok(image)
    }

    #[cfg(any(windows, target_os = "linux", test))]
    pub(crate) fn tile(&self, size: u32) -> Result<Pixmap> {
        use resvg::tiny_skia::{FillRule, Paint, PathBuilder};

        const MARK_FRACTION: f32 = 639. / 824.;
        let mut image = canvas(size)?;
        let side = size as f32;
        let radius = side * 0.224;
        let far = side - radius;
        let mut path = PathBuilder::new();
        path.move_to(radius, 0.);
        path.line_to(far, 0.);
        path.quad_to(side, 0., side, radius);
        path.line_to(side, far);
        path.quad_to(side, side, far, side);
        path.line_to(radius, side);
        path.quad_to(0., side, 0., far);
        path.line_to(0., radius);
        path.quad_to(0., 0., radius, 0.);
        path.close();

        let mut paint = Paint::default();
        paint.set_color_rgba8(28, 28, 30, 255);
        let shape = path.finish().context("Invalid tray icon shape")?;
        image.fill_path(
            &shape,
            &paint,
            FillRule::Winding,
            Transform::identity(),
            None,
        );
        self.draw(&mut image, MARK_FRACTION);
        Ok(image)
    }

    fn draw(&self, image: &mut Pixmap, fraction: f32) {
        let side = image.width() as f32;
        let bounds = self.0.size();
        let scale = side * fraction / bounds.width().max(bounds.height());
        let x = (side - bounds.width() * scale) / 2.;
        let y = (side - bounds.height() * scale) / 2.;
        let transform = Transform::from_scale(scale, scale).post_translate(x, y);
        resvg::render(&self.0, transform, &mut image.as_mut());
    }
}

fn canvas(size: u32) -> Result<Pixmap> {
    Pixmap::new(size, size).context("Invalid Codevisor tray icon size")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn template_keeps_the_marks_transparent_cutouts_and_antialiasing() -> Result<()> {
        let image = Mark::load()?.template(36)?;
        let alpha = |x, y| image.pixel(x, y).unwrap().alpha();
        assert_eq!(alpha(8, 10), 255);
        assert_eq!(alpha(27, 10), 255);
        assert_eq!(alpha(17, 10), 0);
        assert_eq!(alpha(18, 34), 0);
        assert!(image.pixels().iter().any(|p| (1..255).contains(&p.alpha())));
        assert!(
            image
                .data()
                .as_chunks::<4>()
                .0
                .iter()
                .all(|p| p[..3] == [0; 3])
        );
        Ok(())
    }
}
