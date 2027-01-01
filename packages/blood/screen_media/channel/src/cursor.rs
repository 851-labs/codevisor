use anyhow::{ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;

pub fn shape(payload: &[u8]) -> Result<Vec<u8>> {
    ensure!(payload.len() <= 32768);
    let envelope: Value = serde_json::from_slice(payload)?;
    ensure!(envelope["version"] == 1);
    let shape = &envelope["message"]["shape"]["_0"];
    let bytes = STANDARD.decode(shape["png"].as_str().unwrap_or_default())?;
    let x = shape["hotspotX"].as_u64().unwrap_or(u64::MAX);
    let y = shape["hotspotY"].as_u64().unwrap_or(u64::MAX);
    let mut decoder =
        png::Decoder::new_with_limits(bytes.as_slice(), png::Limits { bytes: 1024 * 1024 });
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info()?;
    let (w, h) = (reader.info().width as u64, reader.info().height as u64);
    ensure!(w <= 256 && h <= 256 && x < w && y < h);
    let mut data = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut data)?;
    ensure!(info.width as u64 == w && info.height as u64 == h);
    let mut out = vec![6];
    for n in [w, h, x, y] {
        out.extend_from_slice(&(n as u16).to_be_bytes());
    }
    match info.color_type {
        png::ColorType::Rgba => out.extend_from_slice(&data[..info.buffer_size()]),
        png::ColorType::Rgb => {
            for rgb in data[..info.buffer_size()].chunks_exact(3) {
                out.extend_from_slice(rgb);
                out.push(255);
            }
        }
        _ => anyhow::bail!("unexpected cursor pixels"),
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cursor_contains_rgba_and_hotspot() -> Result<()> {
        let mut image = vec![];
        let mut encoder = png::Encoder::new(&mut image, 2, 1);
        encoder.set_color(png::ColorType::Rgba);
        encoder
            .write_header()?
            .write_image_data(&[1, 2, 3, 4, 5, 6, 7, 8])?;
        let mut envelope = serde_json::json!({"version":1,"message":{"shape":{"_0":{
            "png":STANDARD.encode(image),"hotspotX":1,"hotspotY":0}}}});
        assert_eq!(
            shape(&serde_json::to_vec(&envelope)?)?,
            vec![6, 0, 2, 0, 1, 0, 1, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]
        );
        envelope["message"]["shape"]["_0"]["hotspotX"] = serde_json::json!(2);
        assert!(shape(&serde_json::to_vec(&envelope)?).is_err());
        Ok(())
    }
}
