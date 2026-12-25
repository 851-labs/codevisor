use super::{DECODE, Figure};
use desktop_ui::{raster::Budget, run};
use gpui::{App, AppContext, Context, Entity, Task, WeakEntity, Window};
use std::sync::Arc;
use tokio::sync::{Semaphore, SemaphorePermit};

const LOOP: Budget = Budget {
    edge: 160,
    bytes: 8 * 1024 * 1024,
    frames: 180,
};
const MAX_PLAYERS: usize = 12;
static PLAYERS: Semaphore = Semaphore::const_new(MAX_PLAYERS);

pub(super) struct Clip {
    bytes: Arc<[u8]>,
    player: Option<WeakEntity<Player>>,
}

struct Player {
    _load: Task<()>,
    ready: Option<Frames>,
}

struct Frames {
    figure: Figure,
    _slot: SemaphorePermit<'static>,
}

impl Clip {
    pub(super) fn new(bytes: Arc<[u8]>) -> Self {
        Self {
            bytes,
            player: None,
        }
    }

    pub(super) fn play(clip: Entity<Self>, window: &mut Window, cx: &mut App) -> Option<Figure> {
        let active = window.use_keyed_state(("mascot-clip", clip.entity_id()), cx, |_, cx| {
            let player = clip.update(cx, |clip, cx| {
                if let Some(player) = clip.player.as_ref().and_then(WeakEntity::upgrade) {
                    return player;
                }
                let player = cx.new(|cx| Player::start(clip.bytes.clone(), cx));
                clip.player = Some(player.downgrade());
                player
            });
            cx.observe(&player, |_, _, cx| cx.notify()).detach();
            player
        });
        active
            .read(cx)
            .read(cx)
            .ready
            .as_ref()
            .map(|frames| frames.figure.clone())
    }
}

impl Player {
    fn start(bytes: Arc<[u8]>, cx: &mut Context<Self>) -> Self {
        cx.on_release(|player, cx| {
            if let Some(frames) = player.ready.take() {
                cx.drop_image(frames.figure.image, None);
            }
        })
        .detach();
        let load = run(
            cx,
            async move {
                let slot = PLAYERS.acquire().await?;
                let permit = DECODE.acquire().await?;
                tokio::task::spawn_blocking(move || {
                    let _permit = permit;
                    let figure = Figure::new(LOOP.webp(&bytes)?);
                    Ok(Frames {
                        figure,
                        _slot: slot,
                    })
                })
                .await?
            },
            |player, result, _| player.ready = result.ok(),
        );
        Self {
            _load: load,
            ready: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playback_permits_bound_memory_and_are_reusable_on_departure() {
        let mut visible = Vec::new();
        while let Ok(permit) = PLAYERS.try_acquire() {
            visible.push(permit);
        }
        assert_eq!(visible.len(), MAX_PLAYERS);
        assert!(LOOP.bytes * visible.len() as u64 <= 96 * 1024 * 1024);
        assert!(PLAYERS.try_acquire().is_err());
        drop(visible.pop());
        let next = PLAYERS.try_acquire().unwrap();
        assert!(PLAYERS.try_acquire().is_err());
        drop((visible, next));
        assert_eq!(PLAYERS.available_permits(), MAX_PLAYERS);
    }
}
