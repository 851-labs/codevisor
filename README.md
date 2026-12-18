<div align="center">
  <a href="https://www.codevisor.dev">
    <img src="apps/www/public/codevisor-icon.png" alt="Codevisor logo" width="128">
  </a>
  <h1><b>Codevisor</b></h1>
  <p>The fastest native app for agentic engineering.</p>
</div>

<div align="center">
  <a href="https://github.com/851-labs/codevisor/stargazers">
    <img src="https://img.shields.io/github/stars/851-labs/codevisor?style=flat&logo=github&logoColor=white&label=Stars" alt="GitHub stars">
  </a>
  <a href="https://discord.gg/WzX6BpfaRH">
    <img src="https://img.shields.io/badge/Discord-5865F2?logo=discord&logoColor=white&style=flat" alt="Join the Codevisor Discord">
  </a>
  <a href="https://github.com/851-labs/codevisor/releases/latest">
    <img src="https://img.shields.io/github/v/release/851-labs/codevisor?label=Release&style=flat" alt="Latest release">
  </a>
  <a href="https://github.com/851-labs/homebrew-tap">
    <img src="https://img.shields.io/badge/Homebrew-851--labs%2Ftap-fbb040?logo=homebrew&logoColor=white&style=flat" alt="Homebrew tap">
  </a>
  <br>
  <a href="https://www.codevisor.dev/download/macos">
    <img src="https://img.shields.io/badge/Download-macOS-black?logo=apple&logoColor=white&style=flat" alt="Download Codevisor for macOS">
  </a>
  <a href="https://github.com/851-labs/codevisor/releases">
    <img src="https://img.shields.io/github/downloads/851-labs/codevisor/total?label=Downloads&style=flat" alt="Total GitHub release downloads">
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-AGPL--3.0-blue?style=flat" alt="AGPL-3.0 license">
  </a>
</div>

---

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/images/codevisor-hero-dark.png">
  <img src=".github/images/codevisor-hero-light.png" alt="Codevisor on Mac, iPad, and iPhone with the same “Add skin tones to the picker” chat open on each, and projects on This Mac, Mac Studio, and VPS in the sidebar">
</picture>

**Run Claude Code, Codex, Pi, and any ACP-compatible coding agent on your machines in one native macOS app.**

- **lightweight and fast** — no electron bloat, no webviews, pure Swift. (the one deliberate exception: plugin panes render plugin-served content in a contained webview.)
- **remote machines** — connect your Mac Mini, VPS, or any remote server.
- **a real terminal** — embedded [Ghostty](https://github.com/ghostty-org/ghostty) with all the bells and whistles.

---

## Installation

```bash
# Install script: macOS app or Codevisor Server on Linux
curl -fsSL https://www.codevisor.dev/install.sh | sh

# Homebrew
brew install --cask 851-labs/tap/codevisor
```

On x64 Windows, install [Codevisor Server](apps/server/WINDOWS.md) from 64-bit PowerShell.

```powershell
Invoke-RestMethod https://www.codevisor.dev/install.ps1 | Invoke-Expression
```

### Direct Download

Download the [latest release](https://www.codevisor.dev/download/macos), open the disk image, and drag Codevisor to your Applications folder.

[![Download macOS](https://img.shields.io/badge/Download-macOS-black?logo=apple&logoColor=white&style=for-the-badge)](https://www.codevisor.dev/download/macos)

## License

This project is released under the GNU Affero General Public License v3.0. See [LICENSE](LICENSE) for details.

## Support

If you like this project, please consider giving it a star.
