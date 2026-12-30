# AgentCenter

A sidebar panel for [Orca](https://github.com/stablyai/orca), on Windows also a hovering popup, that shows who is working in your workspace — Claude, Antigravity, or other agents Orca runs — on what, and how long it will take. In English and German.

<p align="center">
  <img src="images/popup.png" width="32%" align="top" alt="The popup: tokens a second, CPU and RAM, a phase waiting for approval, and Claude, Antigravity and Codex at work with their steps">
  <img src="images/panel-dark.png" width="32%" align="top" alt="The sidebar panel in a dark theme: a project lead and four helpers, the newest project picture and the road map">
  <img src="images/panel-light.png" width="32%" align="top" alt="The sidebar panel in a light theme: one agent, its finished and open steps, the newest project picture and the road map">
</p>

The popup on Windows, and the sidebar panel in a dark and a light theme, with example data.

A port of [Claude Live Status](https://github.com/kromminga15-prog/Claude-Live-Status), a Claude Code plugin. Not made by Anthropic or Orca.

## Install

You need Orca 1.4.248 or newer.

```
orca plugin install lezmox/AgentCenter
```

It runs its own code, so Orca lists the access it asks for and prints the command that approves it. Then open **AgentCenter** in the right sidebar. On Windows, a click on the status bar item or **AgentCenter: show or hide the popup** in the command palette opens the popup, which stays on top. If the panel is open then, Orca's right sidebar closes, and with it the panel's page and its memory; a click on the panel brings it back with a button that moves AgentCenter from the popup into it.

## What it shows

- **Live:** how many tokens a second the agents write (average of the last minute), a counter of all they wrote in the sessions shown, and the computer's CPU and RAM. Claude and Antigravity only: other agents do not tell their tokens.
- **Agents:** every agent in the focused workspace (Claude, Antigravity, and other agents Orca lists), a figure for each trade, what it is doing in its own latest words, for how long, and an estimate of the time left where there is a basis for one. Click one for its task and last calls.
- **Steps** of the current task — unfolded from the start and foldable with a click (remembered). They come from the agent's step list or, where it keeps none, from a status table or checklist it wrote in the chat. With neither, its last 3 tool calls are shown under its row instead.
- **Background commands** of Claude, for as long as they run, and a minute longer with how they ended.
- **The newest pictures** of the project (Windows and macOS). A click shows one in full size, on Windows in the plugin's own viewer: the arrow keys go to the next one, the wheel zooms, Esc closes.
- **Road map** from `docs/roadmap.json`, in the [original's format](https://github.com/kromminga15-prog/Claude-Live-Status#your-road-map), unfolded from the start and foldable with a click. A phase in `review` shows an Approve button.

The status bar shows the current phase. A tone sounds when an agent is done or needs you; the bell turns it off. The arrows on each card move it. The language is under the plugin in Orca's Settings.

## Good to know

- It follows the focused workspace's agents by reading Claude transcripts in `~/.claude/projects`, Antigravity transcripts, and any other agents Orca lists. Orca does not pass `CLAUDE_CONFIG_DIR` on to plugins, so a custom folder is not found. Workspaces on SSH or WSL are not shown.
- On Windows a small helper (`windows/*.cs`) shows the popup and the pictures, looks for new pictures and plays the tones. The C# compiler in Windows builds it on first use into `%LOCALAPPDATA%\AgentCenter`, which you can delete. It paints the popup itself, without a browser engine, which keeps it at about 35 MB of memory. The popup closes with Orca.
- The popup is Windows only. On Mac and Linux its command is still listed, as Orca cannot hide it there, and does nothing.
- **It costs the agents nothing.** The panel only reads what they write anyway: it adds nothing to their tasks, never asks for a plan, and no tool call waits for it.
- Nothing leaves your computer.
- Not in this port: Clawd above the prompt box and "View conversation", since Orca plugins have no place for them.

## Develop

```
orca plugin dev load .
orca plugin test .
orca plugin check .
npx -p typescript@5 tsc -p .
```

## Licence

MIT, see [LICENSE](LICENSE). The drawings, the example pictures and most of the logic are by the author of Claude Live Status. The tones are cut from "100 CC0 SFX" by rubberduck (OpenGameArt, CC0).
