export function builtInHarness(id) {
  return builtInHarnesses.has(id)
}

const builtInHarnesses = new Set([
  "amp",
  "antigravity",
  "auggie",
  "autohand",
  "blackbox",
  "claude-code",
  "cline",
  "codebuddy-code",
  "codex",
  "construct",
  "cortex-code",
  "cursor",
  "devin",
  "dimcode",
  "dirac",
  "factory-droid",
  "gemini",
  "github-copilot",
  "github-copilot-cli",
  "glm-acp-agent",
  "goose",
  "grok-build",
  "harn",
  "junie",
  "kilo",
  "kimchi",
  "kimi",
  "kiro",
  "minimax-code",
  "mistral-vibe",
  "muse-code",
  "nova",
  "opencode",
  "openhands",
  "pi",
  "poolside",
  "qwen-code",
  "sigit",
  "stakpak",
  "vtcode"
])

const multiple = new Set(["codex", "claude-code", "muse-code", "antigravity", "opencode"])

export function canSwitchHarness(id) {
  return multiple.has(id)
}
