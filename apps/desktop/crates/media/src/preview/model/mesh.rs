mod gltf;
mod obj;
mod ply;
mod stl;

use anyhow::{Context, Result, bail, ensure};

type Point = [f32; 3];
const MAX_VERTICES: usize = 450_000;
const MAX_FACES: usize = 150_000;
const DEFAULT: [u8; 3] = [133, 157, 183];
const INVALID: &str = "Check that the model is valid and its geometry is embedded.";

#[derive(Debug)]
struct TooComplex;

impl std::fmt::Display for TooComplex {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("This model is too complex for software rendering.")
    }
}

#[derive(Clone, Copy)]
pub(super) struct Vertex {
    pub position: Point,
    pub color: [u8; 3],
}

#[derive(Default)]
pub(super) struct Mesh {
    pub vertices: Vec<Vertex>,
    pub faces: Vec<[u32; 3]>,
}

impl Mesh {
    pub fn supports(format: &str) -> bool {
        matches!(format, "obj" | "stl" | "ply" | "glb" | "gltf")
    }

    pub fn parse(format: &str, data: &[u8]) -> Result<Self> {
        let mut mesh = match format {
            "obj" => obj::parse(data),
            "stl" => stl::parse(data),
            "ply" => ply::parse(data),
            "glb" | "gltf" => gltf::parse(format, data),
            _ => bail!("Software preview is unavailable for this format."),
        }
        .map_err(|error| {
            if error.is::<TooComplex>() {
                error
            } else {
                anyhow::anyhow!(INVALID)
            }
        })?;
        mesh.normalize()?;
        Ok(mesh)
    }

    fn vertex(&mut self, position: Point, color: [u8; 3]) -> Result<()> {
        ensure!(self.vertices.len() < MAX_VERTICES, TooComplex);
        ensure!(position.iter().all(|v| v.abs() <= 1e15), INVALID);
        self.vertices.push(Vertex { position, color });
        Ok(())
    }

    fn face(&mut self, indices: [u32; 3]) -> Result<()> {
        ensure!(self.faces.len() < MAX_FACES, TooComplex);
        ensure!(
            indices.iter().all(|&i| (i as usize) < self.vertices.len()),
            INVALID
        );
        self.faces.push(indices);
        Ok(())
    }

    fn polygon(&mut self, mut indices: impl Iterator<Item = Result<u32>>) -> Result<()> {
        let first = indices.next().context(INVALID)??;
        let mut second = indices.next().context(INVALID)??;
        let third = indices.next().context(INVALID)??;
        self.face([first, second, third])?;
        second = third;
        for next in indices {
            let next = next?;
            self.face([first, second, next])?;
            second = next;
        }
        Ok(())
    }

    fn normalize(&mut self) -> Result<()> {
        let mut min = self.vertices.first().context(INVALID)?.position;
        let mut max = min;
        for v in &self.vertices {
            for i in 0..3 {
                min[i] = min[i].min(v.position[i]);
                max[i] = max[i].max(v.position[i]);
            }
        }
        let center: Point = std::array::from_fn(|i| (min[i] + max[i]) * 0.5);
        let mut radius = 0.0_f32;
        for v in &mut self.vertices {
            v.position = std::array::from_fn(|i| v.position[i] - center[i]);
            let [x, y, z] = v.position;
            radius = radius.max(x * x + y * y + z * z);
        }
        ensure!(radius.is_normal(), INVALID);
        let scale = radius.sqrt().recip();
        for v in &mut self.vertices {
            v.position = v.position.map(|value| value * scale);
        }
        Ok(())
    }
}

fn triple<'a>(words: &mut impl Iterator<Item = &'a str>) -> Result<Point> {
    let mut value = [0.; 3];
    for component in &mut value {
        *component = words.next().context(INVALID)?.parse()?;
        ensure!(f32::is_finite(*component), INVALID);
    }
    Ok(value)
}

fn le_u32(bytes: &[u8]) -> Result<u32> {
    Ok(u32::from_le_bytes(
        bytes.get(..4).context(INVALID)?.try_into()?,
    ))
}

#[cfg(test)]
mod tests;
