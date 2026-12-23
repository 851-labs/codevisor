use super::{Backend, Failure, Key, Operation, Reply, Secret};
use oo7::dbus::{Collection, Service};

impl Backend {
    pub(super) fn execute(&mut self, key: Key, operation: Operation) -> Reply {
        futures_lite::future::block_on(access(key, operation))
    }
}

async fn access(key: Key, operation: Operation) -> Reply {
    let service = Service::encrypted().await?;
    let collection = match operation {
        Operation::Set(_) => service.default_collection().await?,
        _ => service
            .with_alias(Service::DEFAULT_COLLECTION)
            .await?
            .ok_or(Failure::Missing)?,
    };
    unlock(&collection).await?;
    let attributes = [("service", key.service), ("account", key.account.as_str())];
    match operation {
        Operation::Get => match collection.search_items(&attributes).await?.as_slice() {
            [] => Err(Failure::Missing),
            [item] => Ok(Some(Secret::new(item.secret().await?.to_vec()))),
            _ => Err(Failure::Unavailable),
        },
        Operation::Set(bytes) => {
            collection
                .create_item("Codevisor Rust Alpha", &attributes, bytes, true, None)
                .await?;
            Ok(None)
        }
        Operation::Delete => {
            for item in collection.search_items(&attributes).await? {
                item.delete(None).await?;
            }
            Ok(None)
        }
    }
}

async fn unlock(collection: &Collection) -> Result<(), Failure> {
    if collection.is_locked().await? {
        collection.unlock(None).await?;
        if collection.is_locked().await? {
            return Err(Failure::Unavailable);
        }
    }
    Ok(())
}

impl From<oo7::dbus::Error> for Failure {
    fn from(_: oo7::dbus::Error) -> Self {
        Self::Unavailable
    }
}
