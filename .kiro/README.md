# .kiro/ — Kiro CLI Configuration for This Project

This folder contains the local [Kiro CLI](https://kiro.dev) configuration. These settings are **project-specific** and let Kiro understand how work should be done in this repository.

## Structure

```
.kiro/
├── README.md                    ← this file
├── agents/
│   └── local-agent.json         ← agent identity, tools, resources, hooks
├── settings/
│   └── mcp.json                 ← project MCP servers
└── steering/                    ← persistent RULES loaded into context every turn
    ├── workflow.md              ← how work should be done (verification, secrets, git, commits, docs index)
    ├── product.md               ← product context and independence rules that drive decisions
    ├── tech.md                  ← stack defaults (versions, runtimes, packaging)
    ├── terraform.md             ← Terraform conventions
    ├── structure.md             ← where things live
    ├── ui-icons.md              ← icons and visual symbols (no emojis)
    ├── ui-consistency.md        ← reuse existing controls and patterns before creating new UI
    └── frontend.md              ← Angular conventions, design tokens, i18n, sync, design-system mirror
```

## Steering vs. Documentation (an intentional split)

Steering files are loaded into the agent's context on **every turn**, so they are treated strictly as **rules and conventions**: how to verify a change, what must never be committed, naming and style conventions, and the principles behind product decisions.

Project **documentation** deliberately does NOT live here. It lives in [`docs/`](../docs/) and [`README.md`](../README.md), and the agent reads those files on demand. Putting design detail in steering would burn context on every turn and duplicate what `docs/` already maintains for humans. `steering/workflow.md` carries only a short index of which doc covers what, so the agent knows where to look.

Practical rule when adding content: if it tells the agent *how to behave*, it belongs in `steering/`. If it describes *how the system works*, it belongs in `docs/`.

The same rules exist for Claude Code in the root `CLAUDE.md`. The two are kept equivalent so either tool works the same way here; when a rule changes in one, change it in the other (`CLAUDE.md` wins if they disagree).

## What Each File Does

### `agents/local-agent.json`

| Field | Purpose |
|---|---|
| `prompt` | Agent identity and working style. Kept deliberately thin, since conventions live in steering rather than being duplicated here |
| `tools` | Available tools (read/write files, run commands, AWS access, MCP tools) |
| `toolsSettings` | Per-tool settings; read-only AWS and shell operations are auto-approved, plus the same command allowlist as `.claude/settings.json` (`terraform version/fmt/validate/plan/init`, `npm start/test/run`, `git status/diff/log/show`). `terraform apply` is deliberately not on it |
| `resources` | The steering rules (always loaded) and the skills (`skill://`, only their name and description until a task needs one) |
| `hooks` | `agentSpawn` prints one line with the Terraform and Node versions (the same command and 15 s timeout as Claude Code's `SessionStart` hook) to confirm both toolchains are present |

Note: custom agents do not load steering automatically, which is why `resources` declares `file://.kiro/steering/**/*.md` explicitly.

### `settings/mcp.json`

| Server | Type | Why it is here |
|---|---|---|
| `awslabs.aws-documentation-mcp-server` | Local (stdio, `uvx`) | Official AWS documentation lookup |
| `aws-knowledge-mcp-server` | Remote (AWS-managed) | Broader AWS content: docs, API references, regional availability, guidance |
| `terraform` | Local (Docker) | Terraform registry: provider schemas and module docs, which AWS documentation does not cover. Useful because the AWS provider is pinned `~> 6.0` |
| `awslabs.amazon-bedrock-agentcore-mcp-server` | Local (stdio, `uvx`) | The review agent runs on Bedrock AgentCore, which has no native Terraform resource. Restricted to the `runtime` and `gateway` tool sets via `AGENTCORE_ENABLE_TOOLS` to keep the tool surface small |
| `awslabs.cloudwatch-mcp-server` | Local (stdio, `uvx`) | Debugging the Lambdas, Step Functions executions, and AgentCore runtime logs. Reads the profile from the `AWS_PROFILE` environment variable, so no real profile name is committed |

## Prerequisites

- [Kiro CLI](https://kiro.dev)
- [uv](https://docs.astral.sh/uv/getting-started/installation/) — provides `uvx`, used by the AWS MCP servers
- [Docker](https://www.docker.com/) — required only by the Terraform MCP server
- An AWS profile exported as `AWS_PROFILE` for the CloudWatch MCP server

## Usage

```bash
kiro-cli chat --agent local-agent
```

Run it from the repository root. Steering and the agent's `resources` are resolved relative to the directory where Kiro starts; started from `frontend/`, or with another agent, the project rules are silently absent. The `agentSpawn` hook prints a warning when `.kiro/steering` is not found.

Kiro will detect the local agent, load the MCP servers, load the steering rules into context, and run the version hooks.

## Local vs Global

| Level | Path | Scope |
|---|---|---|
| **Local** (this project) | `.kiro/agents/`, `.kiro/settings/`, `.kiro/steering/` | This repository only |
| **Global** (user-wide) | `~/.kiro/agents/`, `~/.kiro/settings/`, `~/.kiro/steering/` | All projects |

Local configuration takes precedence over global for same-named entries.

## References

- [Kiro CLI documentation](https://kiro.dev/docs)
- [MCP Servers for AWS — awslabs/mcp](https://github.com/awslabs/mcp)
- [HashiCorp Terraform MCP Server](https://github.com/hashicorp/terraform-mcp-server)
- [Model Context Protocol specification](https://modelcontextprotocol.io)

## Steering vs. skills

Steering is for rules that must hold on every task, and costs context on every turn, so it stays short: conventions, verification, what must never happen. A rule belongs in steering when breaking it in any new chat would leave an inconsistency behind (the per-page width caps that crept into the workspace screens are the example: each chat picked its own value because no rule said otherwise).

Skills are for procedures used now and then: a step-by-step workflow with commands and checks, loaded only when the request matches the skill's description (Kiro's progressive disclosure: only `name` and `description` are read at startup). Bulk-syncing notes, deploying with its checks, and updating the design-system mirror are the ones here. Each was split so the always-loaded part keeps only the rule (for example: a token change is mirrored to `design-system/styles.css`) and the skill holds the steps. Custom agents load skills only when listed in `resources`, which is why `local-agent.json` has the `skill://` entries (see "Shared skills" below).

A rule that can be checked by a script should also be one: `frontend/scripts/check-*.mjs` (i18n keys, no emoji, layout width) catch what a rule in prose may miss.

## Shared skills (Kiro and Claude Code)

Skills live once in `../.claude/skills/<name>/SKILL.md`, as real folders, and both tools read that same folder:

- Claude Code reads `.claude/skills/` natively.
- Kiro reads it because `local-agent.json` lists `skill://.claude/skills/*/SKILL.md` in `resources` (custom agents load only the skills listed there; the `skill://` scheme accepts any path).

There are no symlinks, so a clone works the same on macOS, Linux and Windows. Frontmatter uses only the Agent Skills fields both tools read (`name`, `description`); Claude-only fields such as `disable-model-invocation` are not used, since Kiro would ignore them. To add a skill, create `.claude/skills/<name>/SKILL.md`; nothing else to run.
