mod buffers;
mod transform;

use super::*;
use buffers::{Accessor, Buffer, Reader, View};
use serde::Deserialize;
use transform::Transform;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Document<'a> {
    asset: Info,
    #[serde(borrow)]
    buffers: [Buffer<'a>; 1],
    buffer_views: Vec<View>,
    accessors: Vec<Accessor>,
    meshes: Vec<Geometry>,
    nodes: Vec<Node>,
    scene: Option<usize>,
    scenes: Vec<Scene>,
    #[serde(default)]
    materials: Vec<Material>,
}

#[derive(Deserialize)]
struct Info {
    version: String,
}

#[derive(Deserialize)]
struct Scene {
    nodes: Vec<usize>,
}

#[derive(Deserialize)]
struct Node {
    mesh: Option<usize>,
    skin: Option<usize>,
    #[serde(default)]
    children: Vec<usize>,
    matrix: Option<[f32; 16]>,
    rotation: Option<[f32; 4]>,
    scale: Option<Point>,
    translation: Option<Point>,
}

#[derive(Deserialize)]
struct Geometry {
    primitives: Vec<Primitive>,
}

#[derive(Deserialize)]
struct Primitive {
    attributes: Attributes,
    indices: Option<usize>,
    mode: Option<u8>,
    material: Option<usize>,
}

#[derive(Deserialize)]
struct Attributes {
    #[serde(rename = "POSITION")]
    position: usize,
    #[serde(rename = "COLOR_0")]
    color: Option<usize>,
}

#[derive(Deserialize)]
struct Material {
    #[serde(rename = "pbrMetallicRoughness")]
    pbr: Option<Surface>,
}

#[derive(Deserialize)]
struct Surface {
    #[serde(rename = "baseColorFactor")]
    color: Option<[f32; 4]>,
}

pub(super) fn parse(format: &str, data: &[u8]) -> Result<Mesh> {
    let (json, bin) = buffers::unpack(format, data)?;
    let document = serde_json::from_slice::<Document>(json)?;
    ensure!(document.asset.version == "2.0", INVALID);
    ensure!(document.nodes.len() <= 16_384, TooComplex);
    let bytes = document.buffers[0].data(bin)?;
    let scene = document
        .scenes
        .get(document.scene.unwrap_or(0))
        .context(INVALID)?;
    let mut mesh = Mesh::default();
    let mut visited = vec![false; document.nodes.len()];
    let mut stack: Vec<_> = scene
        .nodes
        .iter()
        .map(|&n| (n, Transform::IDENTITY))
        .collect();
    while let Some((index, parent)) = stack.pop() {
        let node = document.nodes.get(index).context(INVALID)?;
        ensure!(!visited[index] && node.skin.is_none(), INVALID);
        visited[index] = true;
        let transform = parent.combine(node);
        stack.extend(node.children.iter().map(|&n| (n, transform)));
        if let Some(id) = node.mesh {
            let geometry = document.meshes.get(id).context(INVALID)?;
            for primitive in &geometry.primitives {
                document.append(&mut mesh, primitive, transform, &bytes)?;
            }
        }
    }
    Ok(mesh)
}

impl Document<'_> {
    fn reader<'a>(&self, index: usize, bytes: &'a [u8]) -> Result<Reader<'a>> {
        let accessor = self.accessors.get(index).context(INVALID)?;
        let view = self
            .buffer_views
            .get(accessor.buffer_view)
            .context(INVALID)?;
        accessor.reader(view, bytes)
    }

    fn append(
        &self,
        mesh: &mut Mesh,
        primitive: &Primitive,
        transform: Transform,
        bytes: &[u8],
    ) -> Result<()> {
        ensure!(primitive.mode.unwrap_or(4) == 4, INVALID);
        let positions = self.reader(primitive.attributes.position, bytes)?;
        let colors = primitive
            .attributes
            .color
            .map(|i| self.reader(i, bytes))
            .transpose()?;
        let surface = primitive
            .material
            .map(|i| self.materials.get(i).context(INVALID))
            .transpose()?
            .and_then(|material| material.pbr.as_ref()?.color);
        let base = mesh.vertices.len() as u32;
        for i in 0..positions.count() {
            let vertex = positions.position(i)?;
            let rgb = colors.as_ref().map(|reader| reader.color(i)).transpose()?;
            mesh.vertex(transform.point(vertex), tint(rgb, surface))?;
        }
        let indices = primitive
            .indices
            .map(|i| self.reader(i, bytes))
            .transpose()?;
        let count = indices.as_ref().map_or(positions.count(), Reader::count);
        ensure!(count.is_multiple_of(3), INVALID);
        let index = |i: usize| -> Result<u32> {
            let n = if let Some(reader) = &indices {
                reader.index(i)?
            } else {
                i as u32
            };
            ensure!((n as usize) < positions.count(), INVALID);
            Ok(base + n)
        };
        for i in (0..count).step_by(3) {
            mesh.face([index(i)?, index(i + 1)?, index(i + 2)?])?;
        }
        Ok(())
    }
}

fn tint(rgb: Option<Point>, surface: Option<[f32; 4]>) -> [u8; 3] {
    if rgb.is_none() && surface.is_none() {
        return DEFAULT;
    }
    let base = surface.unwrap_or([1.; 4]);
    let rgb = rgb.unwrap_or([1.; 3]);
    std::array::from_fn(|i| {
        let value = (rgb[i] * base[i]).clamp(0., 1.);
        (value.powf(1. / 2.2) * 255.).round() as u8
    })
}
