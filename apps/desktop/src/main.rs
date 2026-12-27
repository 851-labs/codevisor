#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

mod appearance;
mod confirm;
mod controls;
mod desk;
mod drafts;
mod launch;
mod layout;
mod metrics;
mod overlay;
mod picker;
mod profile;
mod shell;
mod startup;

use anyhow::Result;

fn main() -> Result<()> {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--render-frame")) {
        #[cfg(all(
            debug_assertions,
            feature = "ui-frames",
            any(target_os = "macos", target_os = "linux")
        ))]
        return startup::frame::render();
        #[cfg(not(all(
            debug_assertions,
            feature = "ui-frames",
            any(target_os = "macos", target_os = "linux")
        )))]
        anyhow::bail!("Frame rendering requires a debug build with ui-frames on macOS or Linux.");
    }
    #[cfg(any(target_os = "linux", windows))]
    if let Some(result) = desktop_inspector::preview::run_pdf_worker() {
        return result;
    }
    #[cfg(target_os = "macos")]
    profile::launch::prepare()?;
    #[cfg(any(target_os = "linux", windows))]
    if let Some(launch) = desktop_callbacks::Launch::parse(std::env::args_os().skip(1))? {
        return Ok(tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?
            .block_on(launch.forward())?);
    }
    with_io(|| {
        let writer = startup::run();
        Ok(async move {
            if let Some(writer) = writer {
                writer.finish().await;
            }
        })
    })
}

fn with_io<F: Future<Output = ()>>(run: impl FnOnce() -> Result<F>) -> Result<()> {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(3)
        .enable_all()
        .build()?;
    let shutdown = {
        let _context = runtime.enter();
        run()?
    };
    runtime.block_on(shutdown);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::task::{Context, Poll, Waker};

    #[test]
    fn ui_thread_can_receive_events_across_many_tokio_poll_budgets() -> Result<()> {
        with_io(|| {
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            let mut cx = Context::from_waker(Waker::noop());
            for index in 0..4096 {
                tx.send(index)?;
                assert_eq!(rx.poll_recv(&mut cx), Poll::Ready(Some(index)));
            }
            let worker = desktop_core::spawn(async { 42 });
            Ok(async move {
                assert_eq!(worker.await.unwrap(), 42);
            })
        })
    }
}
