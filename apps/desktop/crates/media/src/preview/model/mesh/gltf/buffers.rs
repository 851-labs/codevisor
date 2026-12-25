use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::borrow::Cow;

pub(super) fn unpack<'a>(format: &str, bytes: &'a [u8]) -> Result<(&'a [u8], Option<&'a [u8]>)> {
    let (json, bin) = if format == "glb" {
        let (header, rest) = bytes.split_first_chunk::<12>().context(INVALID)?;
        ensure!(
            &header[..4] == b"glTF" && le_u32(&header[4..])? == 2,
            INVALID
        );
        ensure!(le_u32(&header[8..])? as usize == bytes.len(), INVALID);
        let mut body = rest;
        let json = chunk(&mut body, b"JSON")?;
        let binary = chunk(&mut body, b"BIN\0")?;
        ensure!(body.is_empty(), INVALID);
        (json, Some(binary))
    } else {
        (bytes, None)
    };
    ensure!(
        json.iter()
            .filter(|b| matches!(b, b'[' | b'{' | b','))
            .take(200_001)
            .count()
            <= 200_000,
        TooComplex
    );
    Ok((json, bin))
}

fn chunk<'a>(body: &mut &'a [u8], kind: &[u8; 4]) -> Result<&'a [u8]> {
    let (head, bytes) = body.split_first_chunk::<8>().context(INVALID)?;
    let length = le_u32(head)? as usize;
    ensure!(&head[4..] == kind && length.is_multiple_of(4), INVALID);
    let (content, rest) = bytes.split_at_checked(length).context(INVALID)?;
    *body = rest;
    Ok(content)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Buffer<'a> {
    byte_length: usize,
    #[serde(borrow)]
    uri: Option<&'a str>,
}

impl Buffer<'_> {
    pub(super) fn data<'a>(&self, binary: Option<&'a [u8]>) -> Result<Cow<'a, [u8]>> {
        match (self.uri, binary) {
            (None, Some(bytes)) => {
                let body = bytes.get(..self.byte_length).context(INVALID)?;
                ensure!(bytes.len() - body.len() <= 3, INVALID);
                Ok(Cow::Borrowed(body))
            }
            (Some(uri), None) => {
                let encoded = uri
                    .strip_prefix("data:application/octet-stream;base64,")
                    .or_else(|| uri.strip_prefix("data:application/gltf-buffer;base64,"))
                    .context(INVALID)?;
                let data = STANDARD.decode(encoded)?;
                ensure!(data.len() == self.byte_length, INVALID);
                Ok(Cow::Owned(data))
            }
            _ => bail!(INVALID),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct View {
    buffer: usize,
    byte_length: usize,
    #[serde(default)]
    byte_offset: usize,
    byte_stride: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Accessor {
    pub buffer_view: usize,
    count: usize,
    component_type: u16,
    #[serde(rename = "type")]
    shape: String,
    #[serde(default)]
    byte_offset: usize,
    #[serde(default)]
    normalized: bool,
    #[serde(default)]
    sparse: Option<serde::de::IgnoredAny>,
}

pub(super) struct Reader<'a> {
    data: &'a [u8],
    count: usize,
    stride: usize,
    kind: u16,
    width: usize,
    normalized: bool,
}

impl Accessor {
    pub fn reader<'a>(&self, view: &View, bytes: &'a [u8]) -> Result<Reader<'a>> {
        ensure!(self.sparse.is_none() && view.buffer == 0, INVALID);
        ensure!(self.count > 0, INVALID);
        ensure!(self.count <= MAX_VERTICES, TooComplex);
        let width = match self.shape.as_str() {
            "SCALAR" => 1,
            "VEC3" => 3,
            "VEC4" => 4,
            _ => bail!(INVALID),
        };
        let size = width
            * match self.component_type {
                5121 => 1,
                5123 => 2,
                5125 | 5126 => 4,
                _ => bail!(INVALID),
            };
        let stride = view.byte_stride.unwrap_or(size);
        ensure!((size..=252).contains(&stride), INVALID);
        let data = bytes
            .get(view.byte_offset..)
            .and_then(|v| v.get(..view.byte_length))
            .and_then(|v| v.get(self.byte_offset..))
            .context(INVALID)?;
        ensure!((self.count - 1) * stride + size <= data.len(), INVALID);
        Ok(Reader {
            data,
            count: self.count,
            stride,
            kind: self.component_type,
            width,
            normalized: self.normalized,
        })
    }
}

impl Reader<'_> {
    pub fn count(&self) -> usize {
        self.count
    }

    fn entry(&self, index: usize) -> Result<&[u8]> {
        ensure!(index < self.count, INVALID);
        Ok(&self.data[index * self.stride..])
    }

    pub fn index(&self, index: usize) -> Result<u32> {
        ensure!(self.width == 1 && !self.normalized, INVALID);
        let bytes = self.entry(index)?;
        match self.kind {
            5121 => Ok(bytes[0] as u32),
            5123 => Ok(u16::from_le_bytes(bytes[..2].try_into()?) as u32),
            5125 => le_u32(bytes),
            _ => bail!(INVALID),
        }
    }

    pub fn position(&self, index: usize) -> Result<Point> {
        ensure!(
            self.kind == 5126 && !self.normalized && self.width == 3,
            INVALID
        );
        floats(self.entry(index)?)
    }

    pub fn color(&self, index: usize) -> Result<Point> {
        ensure!(self.width >= 3, INVALID);
        let b = self.entry(index)?;
        match self.kind {
            5121 if self.normalized => Ok([b[0], b[1], b[2]].map(|n| n as f32 / 255.)),
            5123 if self.normalized => Ok(std::array::from_fn(|i| {
                u16::from_le_bytes([b[2 * i], b[2 * i + 1]]) as f32 / 65535.
            })),
            5126 => floats(b),
            _ => bail!(INVALID),
        }
    }
}

fn floats(b: &[u8]) -> Result<Point> {
    let values = [le_u32(b)?, le_u32(&b[4..])?, le_u32(&b[8..])?].map(f32::from_bits);
    ensure!(values.iter().all(|v| v.is_finite()), INVALID);
    Ok(values)
}
