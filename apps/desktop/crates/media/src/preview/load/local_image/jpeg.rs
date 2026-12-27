const SEQUENTIAL: u8 = 0xc0;
const EXTENDED: u8 = 0xc1;
const PROGRESSIVE: u8 = 0xc2;
const START_OF_SCAN: u8 = 0xda;
const BLOCK_SIDE: u64 = 8;
const COEFFICIENTS: u64 = BLOCK_SIDE * BLOCK_SIDE;

pub(super) fn coefficient_bytes(data: &[u8]) -> Option<u64> {
    let mut remaining = data.strip_prefix(&[0xff, 0xd8])?;
    let mut frame = None;
    while remaining.starts_with(&[0xff]) {
        while let Some(rest) = remaining.strip_prefix(&[0xff]) {
            remaining = rest;
        }
        let (&marker, segment) = remaining.split_first()?;
        let length = usize::from(u16::from_be_bytes(*segment.first_chunk()?));
        let body = segment.get(2..length)?;
        remaining = &segment[length..];
        match marker {
            SEQUENTIAL | EXTENDED | PROGRESSIVE if frame.is_none() => frame = Some((marker, body)),
            START_OF_SCAN => {
                let (kind, header) = frame?;
                return scan_bytes(kind, header, *body.first()?);
            }
            0xc4 | 0xdb | 0xdd | 0xe0..=0xef | 0xfe => {}
            _ => return None,
        }
    }
    None
}

fn scan_bytes(kind: u8, header: &[u8], scan_components: u8) -> Option<u64> {
    let [8, h1, h2, w1, w2, components, sampling @ ..] = header else {
        return None;
    };
    if sampling.len() != 3 * usize::from(*components) {
        return None;
    }
    if kind != PROGRESSIVE && scan_components == *components {
        return Some(0);
    }

    let mut horizontal = 1;
    let mut vertical = 1;
    let mut blocks = 0;
    for component in sampling.as_chunks::<3>().0 {
        let h = u64::from(component[1] >> 4);
        let v = u64::from(component[1] & 15);
        horizontal = horizontal.max(h);
        vertical = vertical.max(v);
        blocks += h * v;
    }
    let width = u64::from(u16::from_be_bytes([*w1, *w2]));
    let height = u64::from(u16::from_be_bytes([*h1, *h2]));
    let columns = width.div_ceil(BLOCK_SIDE * horizontal);
    let rows = height.div_ceil(BLOCK_SIDE * vertical);
    let block_bytes = if kind == PROGRESSIVE {
        COEFFICIENTS * size_of::<i16>() as u64 + size_of::<u64>() as u64
    } else {
        COEFFICIENTS * size_of::<i32>() as u64
    };
    Some(columns * rows * blocks * block_bytes)
}
