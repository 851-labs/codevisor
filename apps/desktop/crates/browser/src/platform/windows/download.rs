use super::*;
use crate::downloads::{Progress, Transfer};
use std::path::Path;

struct Download {
    operation: ICoreWebView2DownloadOperation,
    pending: Option<(
        ICoreWebView2DownloadStartingEventArgs,
        ICoreWebView2Deferral,
    )>,
}

pub(super) fn install(
    web: &ICoreWebView2,
    sender: &Events,
    loading: Rc<Cell<bool>>,
) -> WinResult<()> {
    let events = sender.clone();
    let handler = DownloadStartingEventHandler::create(Box::new(move |_, args| {
        loading.set(false);
        if let Some(args) = args
            && begin(&args, &events).is_err()
        {
            events.send(Event::DownloadFailed);
            unsafe {
                args.SetCancel(true)?;
            }
        }
        Ok(())
    }));
    let mut token = 0;
    unsafe {
        web.cast::<ICoreWebView2_4>()?
            .add_DownloadStarting(&handler, &mut token)
    }
}

fn begin(args: &ICoreWebView2DownloadStartingEventArgs, events: &Events) -> WinResult<()> {
    // Hold WebView2's decision until the user has chosen a file. Keep the
    // default canceled even if the pane goes away with the dialog open.
    unsafe {
        args.SetCancel(true)?;
        args.SetHandled(true)?;
        let operation = args.DownloadOperation()?;
        let source = string(|out| operation.Uri(out))?;
        let suggested = string(|out| args.ResultFilePath(out))?;
        let name = Path::new(&suggested)
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let pending = Some((args.clone(), args.GetDeferral()?));
        events.download(&source, name, Box::new(Download { operation, pending }));
    }
    Ok(())
}

impl Transfer for Download {
    fn start(&mut self, path: &Path) -> bool {
        let Some((args, deferral)) = self.pending.take() else {
            return false;
        };
        unsafe {
            let accepted = args
                .SetResultFilePath(&HSTRING::from(path.as_os_str()))
                .and_then(|_| args.SetCancel(false));
            let resumed = deferral.Complete();
            accepted.is_ok() && resumed.is_ok()
        }
    }

    fn progress(&self) -> Progress {
        unsafe {
            let mut state = COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS;
            if self.operation.State(&mut state).is_err() {
                return Progress::Failed;
            }
            match state {
                COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED => Progress::Complete,
                COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS => {
                    let (mut received, mut total) = (0, 0);
                    let _ = self.operation.BytesReceived(&mut received);
                    let _ = self.operation.TotalBytesToReceive(&mut total);
                    Progress::Receiving {
                        received: received.max(0) as u64,
                        total: total.max(0) as u64,
                    }
                }
                _ => {
                    let mut reason = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NONE;
                    let _ = self.operation.InterruptReason(&mut reason);
                    if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED {
                        Progress::Canceled
                    } else {
                        Progress::Failed
                    }
                }
            }
        }
    }
}

impl Drop for Download {
    fn drop(&mut self) {
        unsafe {
            if let Some((_, deferral)) = self.pending.take() {
                let _ = deferral.Complete();
            } else if matches!(self.progress(), Progress::Receiving { .. }) {
                let _ = self.operation.Cancel();
            }
        }
    }
}
