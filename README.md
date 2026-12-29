# AgentCenter

A sidebar panel for [Orca](https://github.com/stablyai/orca) that shows who is working in a Claude Code session, on what, and how long it will take. In English and German.

A port of [Claude Live Status](https://github.com/kromminga15-prog/Claude-Live-Status), a Claude Code plugin. Not made by Anthropic or Orca.

## Load it

```
orca plugin dev load .
```

It runs its own code, so Orca lists the access it asks for and prints the command that approves it. Then open **AgentCenter** in the right sidebar.

## What it shows

- **Usage limits:** 5 hours and week, when they reset, and whether they last at your pace.
- **Agents:** a figure for each trade, what it is doing, for how long, and an estimate of the time left. Click one for its task and last calls.
- **Steps** of the current task.
- **Suggestions** from the agents. Pick some and they are typed into the session's terminal; you send them yourself.
- **The newest pictures** of the project (Windows and macOS).
- **Road map** from `docs/roadmap.json`, in the [original's format](https://github.com/kromminga15-prog/Claude-Live-Status#your-road-map). A phase in `review` shows an Approve button.

The status bar shows the current phase. A tone sounds when Claude is done or needs you; the bell turns it off. The arrows on each card move it. The language is under the plugin in Orca's Settings.

## Good to know

- It follows the focused workspace's Claude session by reading its transcript in `~/.claude/projects`. Orca does not pass `CLAUDE_CONFIG_DIR` on to plugins, so a custom folder is not found. Workspaces on SSH or WSL are not shown.
- **Agents are asked to report.** A short note is added to each subagent's task in Claude sessions Orca runs. The percentages and suggestions come from it, and it costs a few extra tokens for each agent.
- The usage limits come from a file Orca keeps for itself and does not document. If its format changes, the card stays empty.
- Nothing leaves your computer.
- Not in this port: Clawd above the prompt box and "View conversation", since Orca plugins have no place for them.

## Develop

```
orca plugin test .
orca plugin check .
npx -p typescript@5 tsc -p .
```

## Licence

MIT, see [LICENSE](LICENSE). The drawings and most of the logic are by the author of Claude Live Status. The tones are cut from "100 CC0 SFX" by rubberduck (OpenGameArt, CC0).
