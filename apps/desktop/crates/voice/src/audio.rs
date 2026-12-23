use anyhow::{Result, ensure};
use libwebrtc::peer_connection_factory::{PeerConnectionFactory, native::PeerConnectionFactoryExt};

pub(super) struct Devices(pub PeerConnectionFactory);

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
        ensure!(
            devices.0.recording_devices() > 0,
            "This device has no microphone to call with. Connect one, then try again."
        );
        ensure!(
            devices.0.playout_devices() > 0,
            "Connect speakers or headphones, then try again."
        );
        devices.0.set_adm_playout_enabled(true);
        devices.0.set_adm_recording_enabled(true);
        Ok(devices)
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
        // AVFoundation accepts the audio constant and copies the completion
        // block. Its callback may run on any queue, including after hangup.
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
