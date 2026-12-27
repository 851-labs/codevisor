use image::{DynamicImage, GenericImageView, Rgba, RgbaImage};

pub(super) fn fit(source: DynamicImage, edge: u32) -> RgbaImage {
    let (width, height) = source.dimensions();
    let longest = width.max(height);
    if longest <= edge {
        return source.into_rgba8();
    }

    let scaled = |side: u32| ((side * edge + longest / 2) / longest).max(1);
    let (cols, rows) = (scaled(width), scaled(height));
    let area = u64::from(width) * u64::from(height);
    RgbaImage::from_fn(cols, rows, |x, y| {
        let mut color = [0_u64; 3];
        let mut alpha = 0_u64;
        for (sy, dy) in coverage(y, height, rows) {
            for (sx, dx) in coverage(x, width, cols) {
                let [r, g, b, a] = source.get_pixel(sx, sy).0;
                let weight = u64::from(dx * dy) * u64::from(a);
                alpha += weight;
                color[0] += weight * u64::from(r);
                color[1] += weight * u64::from(g);
                color[2] += weight * u64::from(b);
            }
        }
        let opacity = ((alpha + area / 2) / area) as u8;
        if opacity == 0 {
            return Rgba([0; 4]);
        }
        let [r, g, b] = color.map(|sum| ((sum + alpha / 2) / alpha) as u8);
        Rgba([r, g, b, opacity])
    })
}

fn coverage(pixel: u32, source: u32, target: u32) -> impl Iterator<Item = (u32, u32)> {
    let start = pixel * source;
    let end = start + source;
    (start / target..end.div_ceil(target)).map(move |index| {
        let left = start.max(index * target);
        let right = end.min((index + 1) * target);
        (index, right - left)
    })
}
