use serde::Deserialize;

#[derive(Default)]
pub(super) struct WorkspaceData {
    pub catalog: Catalog,
    pub projects: Vec<Project>,
    pub sessions: Vec<Session>,
    pub machine: Option<Machine>,
    pub git: Git,
    pub size: Option<u64>,
    pub changes: Changes,
    pub mirrors: Vec<Mirror>,
    pub subscriptions: Vec<Subscription>,
    pub tasks: Vec<Background>,
    pub commands: Vec<Command>,
    pub jobs: Vec<Job>,
    pub usage: Option<Usage>,
    pub limits: Option<Limits>,
    pub context: Option<SessionContext>,
    pub stats: Option<Stats>,
    pub latency: Option<u128>,
}

#[derive(Deserialize, Default)]
pub struct Catalog {
    pub workspaces: Vec<Workspace>,
    pub checkouts: Vec<Checkout>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub project_id: String,
    pub default_checkout_id: Option<String>,
    pub name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkout {
    pub id: String,
    pub path: String,
    pub worktree_name: Option<String>,
}

#[derive(Deserialize)]
pub struct Project {
    pub id: String,
    pub name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub title: String,
    pub project_id: String,
    pub worktree_name: Option<String>,
    pub created_by_agent_id: Option<String>,
    pub harness_id: String,
    pub sidebar_state: Option<String>,
    pub usage: Option<Usage>,
    #[serde(default)]
    pub is_archived: bool,
}

#[derive(Deserialize)]
pub struct Machine {
    pub name: String,
    pub platform: Option<String>,
    pub arch: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Git {
    pub branch: Option<String>,
    pub detached_head: Option<String>,
    pub pull_request: Option<PullRequest>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    pub url: String,
    pub state: String,
    pub checks: String,
    pub is_draft: bool,
}

#[derive(Deserialize)]
pub struct Size {
    pub bytes: Option<u64>,
}

#[derive(Deserialize, Default)]
pub struct Changes {
    pub files: Vec<Change>,
    pub truncated: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub path: String,
    pub status: Option<String>,
    pub added: u64,
    pub removed: u64,
    pub session_id: Option<String>,
}

#[derive(Deserialize)]
pub struct Items<T> {
    pub items: Vec<T>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub machine_id: String,
    pub name: String,
}

#[derive(Deserialize)]
pub struct Mirror {
    pub machine: Target,
    pub state: String,
    pub path: Option<String>,
    pub error: Option<String>,
}

#[derive(Deserialize)]
pub struct Subscriptions {
    pub subscriptions: Vec<Subscription>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Subscription {
    pub id: String,
    pub plugin_name: String,
    pub event: String,
    pub event_title: Option<String>,
    pub label: Option<String>,
    pub explained: String,
    pub fires_at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    #[serde(default)]
    pub background_tasks: Vec<Background>,
    pub usage: Option<Usage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Background {
    pub id: String,
    pub description: String,
    pub status: String,
    pub command: Option<String>,
    #[serde(default)]
    pub has_output: bool,
    #[serde(default)]
    pub can_stop: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Command {
    pub task_id: String,
    pub session_id: String,
    pub machine: Target,
    pub description: String,
    pub command: String,
}

#[derive(Deserialize)]
pub struct Lines {
    pub lines: Vec<String>,
}

#[derive(Deserialize)]
pub struct Jobs {
    pub jobs: Vec<Job>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub job_id: String,
    pub description: String,
    pub state: String,
    pub elapsed_ms: f64,
    pub running: Vec<String>,
    pub logs: Vec<String>,
    pub output_path: String,
    pub progress: Option<String>,
    pub error: Option<String>,
    pub result: Option<serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub used: Option<f64>,
    pub size: Option<f64>,
    pub total_tokens: Option<f64>,
    pub input_tokens: Option<f64>,
    pub output_tokens: Option<f64>,
    pub cached_input_tokens: Option<f64>,
    pub reasoning_output_tokens: Option<f64>,
    pub cost_amount: Option<f64>,
    pub cost_currency: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub state: String,
    pub windows: Vec<Period>,
    pub plan: Option<String>,
    pub account_label: Option<String>,
    pub account_email: Option<String>,
    pub credits: Option<Credits>,
    pub detail: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Period {
    pub label: String,
    pub used_percent: f64,
    pub resets_at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionContext {
    pub model: Option<String>,
    pub total_tokens: f64,
    pub max_tokens: f64,
    pub categories: Vec<Category>,
    pub mcp_tools: Vec<ContextTool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub name: String,
    pub tokens: f64,
    #[serde(default)]
    pub is_deferred: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextTool {
    pub name: String,
    pub server_name: String,
    pub tokens: f64,
    pub is_loaded: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub uptime_seconds: f64,
    pub cpu: Processor,
    pub gpu: Option<Processor>,
    pub memory: Storage,
    pub disk: Option<Storage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Processor {
    pub model: Option<String>,
    pub cores: Option<u64>,
    pub used_percent: Option<f64>,
    pub history: Vec<Sample>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub used_percent: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Storage {
    pub used_bytes: u64,
    pub total_bytes: u64,
}

impl WorkspaceData {
    pub fn session(&self, id: Option<&str>) -> Option<&Session> {
        let id = id?;
        self.sessions.iter().find(|s| s.id.eq_ignore_ascii_case(id))
    }
    pub fn usage(&self, id: Option<&str>) -> Option<&Usage> {
        self.usage
            .as_ref()
            .or_else(|| self.session(id)?.usage.as_ref())
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Credits {
    pub has_credits: bool,
    pub unlimited: bool,
    pub balance: Option<String>,
}
