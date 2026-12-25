use super::*;

#[derive(Clone, Copy)]
enum Number {
    Byte,
    Float,
    Double,
}

enum Values<'a> {
    Text(std::str::SplitAsciiWhitespace<'a>),
    Little(&'a [u8]),
}

impl Values<'_> {
    fn read(&mut self, kind: Number) -> Result<f32> {
        let Self::Little(bytes) = self else {
            return self.word()?.parse().context(INVALID);
        };
        Ok(match kind {
            Number::Byte => take::<1>(bytes)?[0] as f32,
            Number::Float => f32::from_le_bytes(take(bytes)?),
            Number::Double => f64::from_le_bytes(take(bytes)?) as f32,
        })
    }

    fn word(&mut self) -> Result<&str> {
        let Self::Text(words) = self else {
            bail!(INVALID)
        };
        words.next().context(INVALID)
    }

    fn count(&mut self) -> Result<u8> {
        match self {
            Self::Text(_) => Ok(self.word()?.parse()?),
            Self::Little(bytes) => Ok(take::<1>(bytes)?[0]),
        }
    }

    fn index(&mut self) -> Result<u32> {
        match self {
            Self::Text(_) => Ok(self.word()?.parse()?),
            Self::Little(bytes) => Ok(u32::from_le_bytes(take(bytes)?)),
        }
    }
}

fn take<const N: usize>(bytes: &mut &[u8]) -> Result<[u8; N]> {
    let (item, rest) = bytes.split_first_chunk().context(INVALID)?;
    *bytes = rest;
    Ok(*item)
}

#[derive(Default)]
struct Header<'a> {
    vertices: usize,
    faces: usize,
    properties: Vec<(&'a str, Number)>,
}

pub(super) fn parse(data: &[u8]) -> Result<Mesh> {
    let mut header = Header::default();
    let mut content = header.read(data)?;
    let mut mesh = Mesh::default();
    for _ in 0..header.vertices {
        let mut xyz = [0.; 3];
        let mut color = DEFAULT;
        for &(key, kind) in &header.properties {
            let value = content.read(kind)?;
            ensure!(value.is_finite(), INVALID);
            match key {
                "x" => xyz[0] = value,
                "y" => xyz[1] = value,
                "z" => xyz[2] = value,
                "red" => color[0] = value as u8,
                "green" => color[1] = value as u8,
                "blue" => color[2] = value as u8,
                _ => {}
            }
        }
        mesh.vertex(xyz, color)?;
    }
    for _ in 0..header.faces {
        let n = content.count()?;
        mesh.polygon((0..n).map(|_| content.index()))?;
    }
    Ok(mesh)
}

impl<'a> Header<'a> {
    fn read(&mut self, data: &'a [u8]) -> Result<Values<'a>> {
        let mut offset = 0;
        let mut mode = None;
        let mut element = "";
        let mut indices = false;
        for line in data[..data.len().min(16384)].split_inclusive(|b| *b == b'\n') {
            offset += line.len();
            let fields: Vec<_> = std::str::from_utf8(line)?
                .split_ascii_whitespace()
                .take(6)
                .collect();
            match fields.as_slice() {
                ["ply"] if offset == line.len() => {}
                _ if offset == line.len() => bail!(INVALID),
                ["format", "ascii", "1.0"] => mode = Some(false),
                ["format", "binary_little_endian", "1.0"] => mode = Some(true),
                ["element", "vertex", count] if element.is_empty() => {
                    self.vertices = count.parse()?;
                    ensure!(self.vertices <= MAX_VERTICES, TooComplex);
                    element = "vertex";
                }
                ["element", "face", count] if element == "vertex" => {
                    self.faces = count.parse()?;
                    ensure!(self.faces <= MAX_FACES, TooComplex);
                    element = "face";
                }
                ["property", kind, key] if element == "vertex" => {
                    ensure!(self.properties.len() < 32, TooComplex);
                    let number = match *kind {
                        "uchar" | "uint8" => Number::Byte,
                        "float" | "float32" => Number::Float,
                        "double" | "float64" => Number::Double,
                        _ => bail!(INVALID),
                    };
                    self.properties.push((key, number));
                }
                [
                    "property",
                    "list",
                    "uchar" | "uint8",
                    "int" | "uint" | "int32" | "uint32",
                    "vertex_indices" | "vertex_index",
                ] if element == "face" && !indices => indices = true,
                ["comment" | "obj_info", ..] | [] => {}
                ["end_header"] => {
                    ensure!(self.faces == 0 || indices, INVALID);
                    for axis in ["x", "y", "z"] {
                        ensure!(self.properties.iter().any(|p| p.0 == axis), INVALID);
                    }
                    let body = &data[offset..];
                    return if mode.context(INVALID)? {
                        Ok(Values::Little(body))
                    } else {
                        Ok(Values::Text(
                            std::str::from_utf8(body)?.split_ascii_whitespace(),
                        ))
                    };
                }
                _ => bail!(INVALID),
            }
        }
        bail!(INVALID)
    }
}
