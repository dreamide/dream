# Dream

[Dream](https://dream.umami.is) brings the AI agents you use in your
terminal into one desktop workspace. Chat, create images, and write code
with your choice of provider. Run agents side by side in separate Git
worktrees and review their changes in the same window.

## Download

| Platform | Installer |
| --- | --- |
| macOS | [Apple silicon](https://github.com/umami-software/dream/releases/latest/download/Dream-mac-arm64.dmg) · [Intel](https://github.com/umami-software/dream/releases/latest/download/Dream-mac-x64.dmg) |
| Windows | [x64](https://github.com/umami-software/dream/releases/latest/download/Dream-windows-x64.exe) |
| Linux x64 | [AppImage](https://github.com/umami-software/dream/releases/latest/download/Dream-linux-x86_64.AppImage) · [DEB](https://github.com/umami-software/dream/releases/latest/download/Dream-linux-amd64.deb) · [RPM](https://github.com/umami-software/dream/releases/latest/download/Dream-linux-x86_64.rpm) |

## Get started

1. Install and sign in to at least one agent CLI on your computer. Dream
   supports **Codex** (`codex`), **Claude Code** (`claude`), **OpenCode**
   (`opencode`), **Grok Build** (`grok`), and **Google Antigravity** (`agy`).
2. Open Dream and go to **Settings → Providers**. Enable your provider,
   refresh its model list, and select at least one model.
3. Choose **Chat** to start a conversation or **Code → Open Folder** to
   work in an existing project.

If a provider is missing, check that you can run its command in a terminal
and that it's on your `PATH`. For GitHub pull requests, install and sign in
to the GitHub CLI (`gh`).

## Workspaces

Use the switcher in the header to move between four views.

- **Chat** gives each conversation its own folder. Choose **Turn into project**
  to move the files into a folder you pick and keep the conversation in Code.
- **Bots** lets you save a model and instructions for a recurring task.
  Conversations stay separate, but all chats with a bot share its files.
- **Imagine** keeps generated images in collections alongside their chats.
  Select an image to request an edit and compare versions. Image generation
  requires a Codex, Grok Build, or Antigravity account with image access.
- **Code** opens projects in tabs. Split chats side by side, edit files, run
  terminal commands, and preview a site in the built-in browser. In a Git
  repository, branch a chat into a new worktree, review diffs, commit, push,
  and open a pull request.

Type `$` in the composer to pick a skill, or start a message with `/` to
browse supported agent commands. Manage skills, saved prompts, and Model
Context Protocol (MCP) servers in **Settings**.

## Dream Host

Dream starts a local Host automatically. It stores your projects and chat
history and runs agents, terminals, and Git. Active work continues
after you close the desktop. Manage the Host in **Settings → Advanced → Host**
or with [Dream Host Manager](docs/host-service.md#dream-host-manager).

To continue the same chat or follow a running agent from another computer,
[pair the second desktop with the same Host](docs/desktop-connections.md)
over HTTPS. Each desktop connects to one Host at a time and keeps its own
layout. Install and authenticate the agent CLIs on the computer running
the Host.

You can also [run a standalone Host](docs/host-service.md) and give other
apps scoped access to projects, files, and agent runs through the
[Hub API or MCP](docs/host-service.md#call-it-from-an-app).

## Development

Use Node.js 24 and pnpm 11.3.0 to match the [CI checks](.github/workflows/checks.yml).
If you also use the installed app, set `DREAM_DB_PATH` in the checkout's
`.env` before the first launch. Use an absolute path to a separate database
outside the repository.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` starts Electron and Vite. After changing Host code, let active
work finish and restart the Host in **Settings → Advanced → Host**.
Relaunching the desktop reuses a running Host.

| Command | Purpose |
| --- | --- |
| `pnpm check` | Check for scratch files, lint, typecheck, and run the test suite. |
| `pnpm host:manager` | Open Dream Host Manager independently of the IDE. |
| `pnpm host help` | Show the standalone Host commands and options. |
| `pnpm vite:build` | Build the renderer into `dist/`. |
| `pnpm start` | Run Electron with the previously built renderer. |

See the [development tools guide](docs/development-tools.md) for app inspection,
fixtures, and benchmarks. [AGENTS.md](AGENTS.md), the [glossary](GLOSSARY.md),
and [coding standards](CODING_STANDARDS.md) cover repository navigation,
domain terms, and review conventions.

## License

[MIT](LICENSE)
