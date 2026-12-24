mod favorites;

pub use favorites::MachineFavorites;
use gpui::{App, AppContext, Global, Task};
use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    rc::{Rc, Weak},
};
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

#[derive(Clone, Default, Deserialize, Serialize, Eq, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Preferences {
    pub collapsed: BTreeSet<Uuid>,
    pub archived_expanded: bool,
    pub last_bot_id: Option<String>,
}

pub(super) struct Profile {
    machine: String,
    queue: Queue,
    active: Weak<()>,
}

#[derive(Default)]
struct Writers(HashMap<PathBuf, Rc<Writer>>);

impl Global for Writers {}

struct Writer {
    queue: Queue,
    machines: RefCell<HashMap<String, Rc<()>>>,
}

type Queue = mpsc::UnboundedSender<Command>;
type Reply = oneshot::Sender<io::Result<()>>;

enum Command {
    Read(String, oneshot::Sender<Preferences>),
    Save(String, Preferences),
    Favorites(oneshot::Sender<Vec<String>>),
    Favorite(favorites::Edit),
    Reset(Option<String>, Reply),
    Flush(Reply),
}

impl Profile {
    pub fn open(directory: &Path, machine: &str, cx: &mut App) -> Self {
        let writer = writer(directory, cx);
        MachineFavorites::initialize(&writer.queue, cx);
        writer.open(machine)
    }

    pub fn invalidate_menus(&self, cx: &mut App) {
        MachineFavorites::invalidate_menus(&self.queue, cx);
    }

    pub fn is_current(&self) -> bool {
        self.active.upgrade().is_some()
    }

    pub fn read(&self) -> oneshot::Receiver<Preferences> {
        let (reply, receive) = oneshot::channel();
        let _ = self.queue.send(Command::Read(self.machine.clone(), reply));
        receive
    }

    pub fn save(&self, preferences: &Preferences) {
        if !self.is_current() {
            return;
        }
        let _ = self
            .queue
            .send(Command::Save(self.machine.clone(), preferences.clone()));
    }

    pub fn reset(directory: &Path, machine: Option<&str>, cx: &mut App) -> Task<io::Result<()>> {
        let writer = writer(directory, cx);
        let receive = writer.reset(machine);
        MachineFavorites::reset(&writer.queue, machine, cx);
        cx.background_spawn(async move {
            receive
                .await
                .map_err(|_| io::Error::other("Bot preferences unavailable"))?
        })
    }
}

impl Writer {
    fn new(queue: Queue) -> Self {
        Self {
            queue,
            machines: RefCell::default(),
        }
    }

    fn open(&self, machine: &str) -> Profile {
        let mut machines = self.machines.borrow_mut();
        let active = machines.entry(machine.to_owned()).or_default();
        Profile {
            machine: machine.to_owned(),
            queue: self.queue.clone(),
            active: Rc::downgrade(active),
        }
    }

    fn reset(&self, machine: Option<&str>) -> oneshot::Receiver<io::Result<()>> {
        if let Some(id) = machine {
            self.machines.borrow_mut().remove(id);
        } else {
            self.machines.borrow_mut().clear();
        }
        let (reply, receive) = oneshot::channel();
        let _ = self
            .queue
            .send(Command::Reset(machine.map(str::to_owned), reply));
        receive
    }
}

fn writer(directory: &Path, cx: &mut App) -> Rc<Writer> {
    if let Some(writer) = cx.default_global::<Writers>().0.get(directory) {
        return writer.clone();
    }
    let (queue, commands) = mpsc::unbounded_channel();
    cx.background_spawn(run(directory.to_owned(), commands))
        .detach();
    let shutdown = queue.clone();
    cx.on_app_quit(move |_| {
        let (reply, receive) = oneshot::channel();
        let _ = shutdown.send(Command::Flush(reply));
        async move {
            if !matches!(receive.await, Ok(Ok(()))) {
                eprintln!("Could not finish saving bot preferences.");
            }
        }
    })
    .detach();
    let writer = Rc::new(Writer::new(queue));
    cx.default_global::<Writers>()
        .0
        .insert(directory.to_owned(), writer.clone());
    writer
}

const FILE: &str = "bot-sidebar.json";
type Machines = BTreeMap<String, Record>;

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    #[serde(flatten)]
    sidebar: Preferences,
    #[serde(skip_serializing_if = "Option::is_none")]
    favorite_rank: Option<usize>,
}

struct Store {
    directory: PathBuf,
    machines: Option<Machines>,
    dirty: bool,
}

async fn run(directory: PathBuf, mut commands: mpsc::UnboundedReceiver<Command>) {
    let mut store = Store {
        machines: None,
        directory,
        dirty: false,
    };
    let mut batch = Vec::new();
    while commands.recv_many(&mut batch, 64).await > 0 {
        for command in batch.drain(..) {
            store.apply(command);
        }
        if let Err(error) = store.flush() {
            eprintln!("Could not save bot preferences. {error}");
        }
    }
}

impl Store {
    fn machines(&mut self) -> io::Result<&mut Machines> {
        match self.machines {
            Some(ref mut machines) => Ok(machines),
            None => Ok(self.machines.insert(load(&self.directory)?)),
        }
    }

    fn apply(&mut self, command: Command) {
        match command {
            Command::Read(machine, reply) => {
                let preferences = self
                    .machines()
                    .ok()
                    .and_then(|all| all.get(&machine))
                    .map(|record| record.sidebar.clone());
                let _ = reply.send(preferences.unwrap_or_default());
            }
            Command::Save(machine, preferences) => match self.machines() {
                Ok(machines) => {
                    machines.entry(machine).or_default().sidebar = preferences;
                    self.dirty = true;
                }
                Err(error) => eprintln!("Could not read bot preferences. {error}"),
            },
            Command::Favorites(reply) => {
                let ids = self.machines().map(|machines| favorites::ordered(machines));
                let _ = reply.send(ids.unwrap_or_default());
            }
            Command::Favorite(edit) => match self.machines() {
                Ok(machines) => {
                    if edit.persist(machines) {
                        self.dirty = true;
                    }
                }
                Err(error) => eprintln!("Could not read bot preferences. {error}"),
            },
            Command::Reset(machine, reply) => {
                let _ = reply.send(self.reset(machine));
            }
            Command::Flush(reply) => {
                let _ = reply.send(self.flush());
            }
        }
    }

    fn reset(&mut self, machine: Option<String>) -> io::Result<()> {
        match machine {
            Some(id) => {
                let machines = self.machines()?;
                machines.remove(&id);
                for record in machines.values_mut() {
                    let last = &mut record.sidebar.last_bot_id;
                    if last
                        .as_deref()
                        .and_then(|key| key.split_once('|'))
                        .is_some_and(|(machine, _)| machine == id.as_str())
                    {
                        *last = None;
                    }
                }
            }
            None => self.machines = Some(Machines::new()),
        }
        self.dirty = true;
        self.flush()
    }

    fn flush(&mut self) -> io::Result<()> {
        let Some(machines) = self.machines.as_ref().filter(|_| self.dirty) else {
            return Ok(());
        };
        let path = self.directory.join(FILE);
        if machines.is_empty() {
            match fs::remove_file(path) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
        } else {
            fs::create_dir_all(&self.directory)?;
            let mut staged = tempfile::NamedTempFile::new_in(&self.directory)?;
            serde_json::to_writer(&mut staged, machines)?;
            staged.flush()?;
            staged.persist(path)?;
        }
        self.dirty = false;
        Ok(())
    }
}

fn load(directory: &Path) -> io::Result<Machines> {
    let path = directory.join(FILE);
    match path.symlink_metadata() {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Machines::new()),
        Err(error) => return Err(error),
        Ok(info) if !info.is_file() => {
            return Err(io::Error::other("Expected a bot preferences file"));
        }
        Ok(_) => {}
    }
    let data = fs::read(path)?;
    let machines: BTreeMap<String, serde_json::Value> = serde_json::from_slice(&data)?;
    Ok(machines
        .into_iter()
        .filter_map(|(id, value)| serde_json::from_value(value).ok().map(|prefs| (id, prefs)))
        .collect())
}

#[cfg(test)]
mod tests;
