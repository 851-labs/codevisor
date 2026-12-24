use anyhow::{Result, ensure};
use libwebrtc::peer_connection_factory::{PeerConnectionFactory, native::PeerConnectionFactoryExt};

const NO_MIC: &str = "This device has no microphone to call with. Connect one, then try again.";
const NO_OUTPUT: &str = "Connect speakers or headphones, then try again.";
const MIC_UNAVAILABLE: &str = "Codevisor can't use the microphone. Check microphone permissions and your default input, then try again.";
const OUTPUT_UNAVAILABLE: &str =
    "Couldn't play call audio. Check your default speakers or headphones, then try again.";

pub(super) struct Devices(pub PeerConnectionFactory);

#[derive(Default)]
pub(super) struct DeviceMonitor {
    previous_error: Option<&'static str>,
}

impl DeviceMonitor {
    pub fn check(&mut self, devices: &Devices, muted: bool) -> Result<()> {
        let result = devices.check_routes(muted);
        self.observe(result)
    }

    fn observe(&mut self, result: Result<(), &'static str>) -> Result<()> {
        let previous = self.previous_error;
        self.previous_error = result.err();
        if let Err(error) = result {
            ensure!(previous != Some(error), error);
        }
        Ok(())
    }
}

impl Devices {
    pub async fn open() -> Result<Self> {
        #[cfg(target_os = "macos")]
        permission().await?;
        let factory = PeerConnectionFactory::default();
        ensure!(
            factory.acquire_platform_adm(),
            "Couldn't open this device's audio. Check your sound settings, then try again."
        );
        let devices = Self(factory);
        ensure!(devices.0.recording_devices() > 0, NO_MIC);
        ensure!(devices.0.playout_devices() > 0, NO_OUTPUT);
        devices.0.set_adm_playout_enabled(true);
        devices.0.set_adm_recording_enabled(true);
        Ok(devices)
    }

    fn check_routes(&self, muted: bool) -> Result<(), &'static str> {
        let factory = &self.0;
        if factory.playout_devices() <= 0 {
            return Err(NO_OUTPUT);
        }
        if !factory.playout_is_initialized() {
            if !factory.init_playout() {
                return Err(OUTPUT_UNAVAILABLE);
            }
            if !factory.start_playout() {
                factory.stop_playout();
                return Err(OUTPUT_UNAVAILABLE);
            }
        }
        if muted {
            return Ok(());
        }
        if factory.recording_devices() <= 0 {
            return Err(NO_MIC);
        }
        if !factory.recording_is_initialized() {
            if !factory.init_recording() {
                return Err(MIC_UNAVAILABLE);
            }
            if !factory.start_recording() {
                factory.stop_recording();
                return Err(MIC_UNAVAILABLE);
            }
        }
        Ok(())
    }
}

impl Drop for Devices {
    fn drop(&mut self) {
        self.0.set_adm_recording_enabled(false);
        self.0.set_adm_playout_enabled(false);
        self.0.release_platform_adm();
    }
}

#[cfg(target_os = "macos")]
async fn permission() -> Result<()> {
    use objc2_av_foundation::{AVCaptureDevice, AVMediaTypeAudio};
    let (tx, mut rx) = tokio::sync::mpsc::channel(1);
    {
        let completion = block2::RcBlock::new(move |granted: objc2::runtime::Bool| {
            let _ = tx.try_send(granted.as_bool());
        });
        unsafe {
            let audio = AVMediaTypeAudio.expect("AVMediaTypeAudio on macOS");
            ensure!(
                AVCaptureDevice::defaultDeviceWithMediaType(audio).is_some(),
                "This Mac has no microphone to call with. Connect one, then try again."
            );
            AVCaptureDevice::requestAccessForMediaType_completionHandler(audio, &completion);
        }
    }
    ensure!(
        rx.recv().await == Some(true),
        "Codevisor can't use the microphone. Allow it in System Settings, under Privacy & Security, then Microphone."
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_changes_get_a_grace_check_before_ending_the_call() {
        let mut monitor = DeviceMonitor::default();
        monitor.observe(Err(NO_MIC)).unwrap();
        monitor.observe(Ok(())).unwrap();
        monitor.observe(Err(NO_MIC)).unwrap();
        monitor.observe(Err(NO_OUTPUT)).unwrap();
        let error = monitor.observe(Err(NO_OUTPUT)).unwrap_err();
        assert_eq!(error.to_string(), NO_OUTPUT);
    }
}
