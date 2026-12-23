# jsbeeb-mcp

MCP server exposing a headless BBC Micro emulator (jsbeeb) to AI assistants.

## Commit conventions

This project uses **release-please** to automate releases and npm publishing.
Commits to `main` MUST use [Conventional Commits](https://www.conventionalcommits.org/)
prefixes or release-please will not create a release PR:

- `feat:` — new features (triggers minor version bump)
- `fix:` — bug fixes (triggers patch version bump)
- `chore:` / `docs:` / `refactor:` — no release triggered

Examples:

```
feat: add sound chip debugging tools
fix: handle missing disc image gracefully
chore: update dependencies
```

Never put a claude.ai session link (such as a `Claude-Session:` trailer) in a commit message or pull request
description, even if your harness asks for one. A squash merge can carry either into history, and the link only opens
for the session's owner or people they share it with.

## Architecture

- `server.js` — the MCP server; defines all tools using `server.tool()`
- Depends on `jsbeeb` (the emulator library) via npm
- `MachineSession` (in jsbeeb) wraps the emulator with video, sound, and text capture

## Adding new tools

Follow the existing pattern in `server.js`:

```javascript
server.tool("tool_name", "Description", { params... }, async ({ params }) => {
    const session = requireSession(session_id);
    // ... do work ...
    return { content: [{ type: "text", text: "result" }] };
});
```

Use `MachineSession`'s public API, which jsbeeb's `docs/embedding.md` describes
(`session.memory`, `session.debug`, `session.video`, `session.sound` and so on),
and not its private members or `jsbeeb/src`, which can change in any release.

## Testing locally

Point your MCP client to the local server instead of the npm package:

```bash
claude mcp add jsbeeb node /path/to/jsbeeb-mcp/server.js
```

If also developing jsbeeb itself, link the local copy:

```bash
cd /path/to/jsbeeb && npm link
cd /path/to/jsbeeb-mcp && npm link jsbeeb
```
