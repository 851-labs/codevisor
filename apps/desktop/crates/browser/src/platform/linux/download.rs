use super::*;
use crate::downloads::{Progress, Transfer};
use std::{cell::Cell, path::Path};
use webkit2gtk::{Download, DownloadError, DownloadExt, URIRequestExt, URIResponseExt};

struct TransferHandle {
    download: Download,
    result: Rc<Cell<Option<Progress>>>,
    _pump: Rc<Task<()>>,
}

pub(super) fn install(
    context: &WebContext,
    web: &webkit2gtk::WebView,
    events: &Events,
    pump: Rc<Task<()>>,
) -> glib::SignalHandlerId {
    let weak = web.downgrade();
    let events = events.clone();
    context.connect_download_started(move |_, download| {
        let Some(source) = download.web_view() else {
            download.cancel();
            return;
        };
        if weak.upgrade().as_ref() == Some(&source) {
            watch(download, events.clone(), pump.clone());
        }
    })
}

fn watch(download: &Download, events: Events, pump: Rc<Task<()>>) {
    let result = Rc::new(Cell::new(None));
    let offered = Rc::new(Cell::new(false));
    let terminal = result.clone();
    let started = offered.clone();
    let sink = events.clone();
    download.connect_failed(move |_, error| {
        if error.matches(DownloadError::CancelledByUser) {
            terminal.set(Some(Progress::Canceled));
        } else {
            terminal.set(Some(Progress::Failed));
            if !started.get() {
                sink.send(Event::DownloadFailed);
            }
        }
    });
    let terminal = result.clone();
    download.connect_finished(move |_| {
        if terminal.get().is_none() {
            terminal.set(Some(Progress::Complete));
        }
    });
    download.connect_decide_destination(move |download, name| {
        if offered.replace(true) {
            return true;
        }
        if download
            .response()
            .is_some_and(|response| response.status_code() >= 400)
        {
            download.cancel();
            events.send(Event::DownloadFailed);
            return true;
        }
        let transfer = TransferHandle {
            download: download.clone(),
            result: result.clone(),
            _pump: pump.clone(),
        };
        let source = download
            .response()
            .and_then(|r| r.uri())
            .or_else(|| download.request().and_then(|r| r.uri()))
            .unwrap_or_default();
        events.download(&source, name.to_owned(), Box::new(transfer));
        true
    });
}

impl Transfer for TransferHandle {
    fn start(&mut self, path: &Path) -> bool {
        let Ok(uri) = Url::from_file_path(path) else {
            return false;
        };
        if self.result.get().is_some() {
            return false;
        }
        self.download.set_allow_overwrite(false);
        self.download.set_destination(uri.as_str());
        true
    }

    fn progress(&self) -> Progress {
        self.result.get().unwrap_or_else(|| Progress::Receiving {
            received: self.download.received_data_length(),
            total: self
                .download
                .response()
                .map(|r| r.content_length())
                .filter(|n| *n != u64::MAX)
                .unwrap_or(0),
        })
    }
}

impl Drop for TransferHandle {
    fn drop(&mut self) {
        if self.result.get().is_none() {
            self.download.cancel();
        }
    }
}
