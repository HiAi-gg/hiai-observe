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

## Send the result to Observe

This is optional. Keys in the environment alone never cause an upload.

```bash
export HIAI_OBSERVE_URL=https://observe.example.com
export HIAI_OBSERVE_API_KEY=ho_your_key
npx @hiai-gg/hiai-observe doctor --upload --environment dev-01
```

`--upload` and `--environment` belong together. The name of the environment is free: up to 63 letters, digits, dots, dashes or underscores. The project comes from the key. The report is printed first, so it is not lost when the upload fails. A failed upload ends with exit code 2. Addresses other than this machine need `https`.

**What is sent:** codes, levels, clients, areas, counts, the time, the version of doctor, the name of the environment, and keyed hashes of the checked folders and objects.

**What stays on the machine:** paths, names of Skills, servers and users, contents, URLs, commands, variables and explanations. The server rejects any field it does not know.

The hashes use a private key in `~/.config/hiai-observe/agent-health/<environment>.key` (or under `XDG_CONFIG_HOME`). Keep the file. Without it, the next check starts a new history. Machines that are created anew for each job lose the key unless you store it.

### Regular checks

Use your own scheduler. Run it as the same user, in the same folder and with the same options. Otherwise the results are not comparable. For cron, put the two variables into a file that only you can read:

```cron
17 9 * * * . "$HOME/.config/observe.env" && cd "$HOME/project" && npx -y @hiai-gg/hiai-observe doctor --upload --environment dev-01 >/dev/null
```

The file needs `export` in front of both variables. If cron does not find `npx`, set `PATH` in the crontab. The [host agent](agent-protocol.md) does not run these checks and does not read home folders.

### How checks are compared

| Case | Result |
|---|---|
| First complete check | Baseline. Its problems are known, not new |
| Complete check | Problems are new, fixed, or back after a fix |
| Incomplete check | Can add problems, never closes any |
| Older check that arrives late | Stored, but changes nothing |
| Other folders, areas or environment name | A separate history |
| The same check sent again | Stored once |

A place that is always incomplete, for example a folder without read permission, never gets a baseline. Fix the access or check a smaller area with `--root`, `--skills`, `--mcp` or `--plugins`.

The **Agent Health** page shows the environments, their history and what each code means. "Old data" means that no check arrived for a week. It does not mean that a server is down. Names and files are only visible on the machine, so the page gives you the command to run there.

### Notifications

The first upload of a project creates the alert rule **New Agent Health errors**, which is off. Turn it on on the **Agent Health** page. It reports each new or returned `error` and `critical` once, but not the problems of the baseline. A complete check that no longer finds the problem closes the event. If no channel accepts the message, Observe tries again.

### Storage

Checks and fixed problems are kept for `RETENTION_DAYS` (30 by default), which you can change for the tables `agent_health_scans` and `agent_health_findings`. The baseline and open problems stay. The routes are described in the [API reference](api.md#agent-health).

## Limits

- At most 500 entries in one folder, 1 MB for a `SKILL.md` or a plugin file and 8 MB for a settings file.
- Not checked: settings managed by an organization, `/etc/codex`, plugins that a client installed from a marketplace, Skills in subfolders of the project, Skills that Claude Code syncs from the web app, inline `--mcp-config` files, profiles and command-line overrides.
- Codex loads project settings only in projects you trust. Doctor checks them in any case.
- Observe cannot delete a single environment. Deleting the project deletes all its checks.
- Two folders with the same options and a different environment name have separate histories, even on one machine.
