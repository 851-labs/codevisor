#[cfg(any(target_os = "linux", windows))]
mod limits;
#[cfg(test)]
mod tests;

use super::raster::{self, MAX_EDGE, MAX_PAGES, MAX_PDF_BYTES, Page};
use anyhow::{Context as _, Result, ensure};
use gpui::RenderImage;
use image::{Frame, RgbaImage};
use std::{
    io::{Read, Write},
    sync::Arc,
};
use tokio::io::{AsyncRead, AsyncReadExt};

const FAILED: &str = "Couldn’t render this PDF page.";
#[cfg(any(target_os = "linux", windows))]
const ARG: &str = "--codevisor-pdf-page";

#[cfg(any(target_os = "linux", windows))]
pub fn run_pdf_worker() -> Option<Result<()>> {
    std::env::args_os().skip(1).eq([ARG]).then(|| {
        limits::apply()?;
        serve(std::io::stdin().lock(), std::io::stdout().lock())
    })
}

pub(super) async fn render(bytes: Arc<Vec<u8>>, index: usize, edge: u32) -> Result<Page> {
    let header = request(bytes.len(), index, edge)?;
    exchange(bytes, header, index, edge)
        .await
        .map_err(|_| anyhow::anyhow!(FAILED))
}

fn request(length: usize, index: usize, edge: u32) -> Result<[u8; 12]> {
    ensure!(
        length <= MAX_PDF_BYTES,
        "This PDF is too large to preview here."
    );
    ensure!(
        length >= 5 && index < MAX_PAGES && (1..=MAX_EDGE).contains(&edge),
        FAILED
    );
    Ok([length as u32, index as u32, edge]
        .map(u32::to_le_bytes)
        .as_flattened()
        .try_into()?)
}

fn serve(mut input: impl Read, mut output: impl Write) -> Result<()> {
    let mut integer = || -> Result<u32> {
        let mut bytes = [0; 4];
        input.read_exact(&mut bytes)?;
        Ok(u32::from_le_bytes(bytes))
    };
    let length = integer()? as usize;
    let index = integer()? as usize;
    let edge = integer()?;
    request(length, index, edge)?;
    let mut bytes = vec![0; length];
    input.read_exact(&mut bytes)?;
    ensure!(input.read(&mut [0])? == 0, FAILED);
    let page = raster::render(Arc::new(bytes), index, edge)?;
    let size = page.image.size(0);
    for value in [page.count as u32, size.width.0 as u32, size.height.0 as u32] {
        output.write_all(&value.to_le_bytes())?;
    }
    for size in page.sizes {
        output.write_all(size.map(f32::to_le_bytes).as_flattened())?;
    }
    output.write_all(page.image.as_bytes(0).context(FAILED)?)?;
    output.flush()?;
    Ok(())
}

#[cfg(not(test))]
async fn exchange(bytes: Arc<Vec<u8>>, header: [u8; 12], index: usize, edge: u32) -> Result<Page> {
    use std::process::Stdio;
    use tokio::{io::AsyncWriteExt, process::Command};

    #[cfg(target_os = "linux")]
    let mut command = Command::new("/proc/self/exe");
    #[cfg(windows)]
    let mut command = {
        let mut process = Command::new(std::env::current_exe()?);
        process.creation_flags(0x0800_0000);
        process
    };
    command.arg(ARG).env_clear();
    #[cfg(windows)]
    if let Some(root) = std::env::var_os("SystemRoot") {
        command.env("SystemRoot", root);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let mut input = child.stdin.take().context(FAILED)?;
    input.write_all(&header).await?;
    input.write_all(&bytes).await?;
    drop(input);
    let page = response(child.stdout.take().context(FAILED)?, index, edge).await?;
    ensure!(child.wait().await?.success(), FAILED);
    Ok(page)
}

#[cfg(test)]
async fn exchange(bytes: Arc<Vec<u8>>, header: [u8; 12], index: usize, edge: u32) -> Result<Page> {
    let output = tokio::task::spawn_blocking(move || {
        let mut output = Vec::new();
        serve(
            Read::chain(header.as_slice(), bytes.as_slice()),
            &mut output,
        )?;
        Ok::<_, anyhow::Error>(output)
    })
    .await??;
    response(output.as_slice(), index, edge).await
}

async fn response(mut input: impl AsyncRead + Unpin, index: usize, edge: u32) -> Result<Page> {
    let count = input.read_u32_le().await? as usize;
    let width = input.read_u32_le().await?;
    let height = input.read_u32_le().await?;
    ensure!(index < count && count <= MAX_PAGES, FAILED);
    let allowed = 1..=edge.min(MAX_EDGE);
    ensure!(
        allowed.contains(&width) && allowed.contains(&height),
        FAILED
    );
    let mut sizes = Vec::new();
    if raster::needs_sizes(index, edge) {
        let mut layout = vec![0; count * 8];
        input.read_exact(&mut layout).await?;
        for pair in layout.as_chunks::<8>().0 {
            let size = [
                f32::from_le_bytes(pair[..4].try_into()?),
                f32::from_le_bytes(pair[4..].try_into()?),
            ];
            ensure!(raster::valid_size(size), FAILED);
            sizes.push(size);
        }
    }
    let mut pixels = vec![0; (width * height * 4) as usize];
    input.read_exact(&mut pixels).await?;
    ensure!(input.read(&mut [0]).await? == 0, FAILED);
    let image = RgbaImage::from_raw(width, height, pixels).context(FAILED)?;
    Ok(Page {
        image: Arc::new(RenderImage::new([Frame::new(image)])),
        count,
        sizes,
    })
}
