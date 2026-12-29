# Agent Health

`hiai-observe doctor` finds broken Skills, MCP settings and plugins before your coding agent silently ignores them.

It only reads files. It starts no MCP server, hook or command, opens no network connection and needs neither a server nor a key.

```bash
npx @hiai-gg/hiai-observe doctor                              # home folder and current project
npx @hiai-gg/hiai-observe doctor --root ./project             # only this folder
npx @hiai-gg/hiai-observe doctor --root ./my-plugin --plugins # one plugin
npx @hiai-gg/hiai-observe doctor --skills --mcp --json        # two of three areas, as JSON
```

## What it checks

| Area | Places | Checks |
|---|---|---|
| Codex MCP servers | `.codex/config.toml` | Syntax, transport, field types, fields that Codex rejects or ignores, missing variables |
| Claude Code MCP servers | `.mcp.json`, and `.claude.json` for you and the current project | Syntax, type, URL, reserved names, `${VAR}` without a value or default |
| Codex Skills | `.agents/skills` | `SKILL.md`, frontmatter, name, description, name clashes |
| Claude Code Skills | `.claude/skills` | The same. A missing name is allowed, because Claude Code uses the folder name |
| Portable plugins | A folder, or `plugins/<name>`, whose `plugin.json` has an [Agent Plugins](https://agent-plugins.org) `$schema` | Specifications 1.0.0 and 1.1.0, with `hooks.json`: everything that [Agent Plugins Doctor](https://www.npmjs.com/package/@hiai-gg/agent-plugins-doctor) checks |
| Native plugins | `.claude-plugin`, `.codex-plugin` | Only the JSON syntax of the manifest |

Without `--root`, doctor reads your home folder, the current folder and its parents up to the repository root. `CODEX_HOME` and `CLAUDE_CONFIG_DIR` are respected. With `--root`, it reads nothing outside that folder.

The rules were compared with Codex 0.180 and the documentation of Claude Code 2.1.

## Read the result

Every place gets one result: `checked`, `absent`, `unsupported`, `skipped` or `failed`. The last line tells these cases apart:

| Exit code | Meaning |
|---|---|
| 0 | No errors, or nothing to check. Warnings are allowed |
| 1 | The check is complete and found errors |
| 2 | The check could not start or is incomplete |

- Codes that start with `AH-` come from Observe. Codes that start with `DOC-` come from Agent Plugins Doctor.
- `AH-3006` means that a variable is not set **where doctor runs**. Your client may start with other variables. It says nothing about whether the server works.
- `unsupported` for a portable plugin means that the installed Doctor does not know its specification version. The plugin itself may be fine.
- A missing configuration file does not prove that the client is not installed.

`--json` prints one document with `schemaVersion`, `scanId`, `scannedAt`, `scannerVersion`, `coverage`, `summary` and `findings`.

## What it never does

- Print values of variables, arguments of commands, URLs, text of Skills or messages of parsers. You see names, relative paths and line numbers.
- Open `.env`, `auth.json`, key files and similar, even through a link.
- Follow a link out of the checked folders.
- Repair anything.

Plugins are checked in a temporary copy that has no links and no content of unrelated files. The copy is deleted afterwards.

## Limits

- At most 500 entries in one folder, 1 MB for a `SKILL.md` or a plugin file and 8 MB for a settings file.
- Not checked: settings managed by an organization, `/etc/codex`, plugins that a client installed from a marketplace, Skills in subfolders of the project, Skills that Claude Code syncs from the web app, inline `--mcp-config` files, profiles and command-line overrides.
- Codex loads project settings only in projects you trust. Doctor checks them in any case.
