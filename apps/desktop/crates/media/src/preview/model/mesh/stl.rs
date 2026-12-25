use super::*;

pub(super) fn parse(data: &[u8]) -> Result<Mesh> {
    if let Some(faces) = data.get(84..)
        && faces.len().is_multiple_of(50)
        && le_u32(&data[80..])? as usize == faces.len() / 50
    {
        return binary(faces);
    }
    ascii(std::str::from_utf8(data)?)
}

fn append(mesh: &mut Mesh, [x, y, z]: Point) -> Result<()> {
    mesh.vertex([x, z, -y], DEFAULT)?;
    let n = mesh.vertices.len() as u32;
    if n.is_multiple_of(3) {
        mesh.face([n - 3, n - 2, n - 1])?;
    }
    Ok(())
}

fn binary(faces: &[u8]) -> Result<Mesh> {
    ensure!(faces.len() / 50 <= MAX_FACES, TooComplex);
    let mut mesh = Mesh::default();
    for face in faces.as_chunks::<50>().0 {
        for vertex in face[12..48].as_chunks::<12>().0 {
            let floats = [
                le_u32(vertex)?,
                le_u32(&vertex[4..])?,
                le_u32(&vertex[8..])?,
            ];
            append(&mut mesh, floats.map(f32::from_bits))?;
        }
    }
    Ok(mesh)
}

fn ascii(text: &str) -> Result<Mesh> {
    ensure!(text.trim_start().starts_with("solid"), INVALID);
    let mut mesh = Mesh::default();
    for line in text.lines() {
        let mut words = line.split_ascii_whitespace();
        if words.next() == Some("vertex") {
            append(&mut mesh, triple(&mut words)?)?;
        }
    }
    ensure!(mesh.vertices.len().is_multiple_of(3), INVALID);
    Ok(mesh)
}
