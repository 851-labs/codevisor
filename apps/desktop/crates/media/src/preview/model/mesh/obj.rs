use super::*;

pub(super) fn parse(data: &[u8]) -> Result<Mesh> {
    let mut mesh = Mesh::default();
    for line in std::str::from_utf8(data)?.lines() {
        let prefix = line.split('#').next().unwrap_or_default();
        let mut words = prefix.split_ascii_whitespace();
        match words.next() {
            Some("v") => {
                let xyz = triple(&mut words)?;
                let color = if words.clone().take(3).count() == 3 {
                    triple(&mut words)?.map(|v| (v.clamp(0., 1.) * 255.).round() as u8)
                } else {
                    DEFAULT
                };
                mesh.vertex(xyz, color)?;
            }
            Some("f") => {
                let count = mesh.vertices.len() as i64;
                mesh.polygon(words.map(|word| {
                    let index: i64 = word.split('/').next().context(INVALID)?.parse()?;
                    ensure!(index != 0, INVALID);
                    let index = if index < 0 { count + index } else { index - 1 };
                    Ok(u32::try_from(index)?)
                }))?;
            }
            _ => {}
        }
    }
    Ok(mesh)
}
