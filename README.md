# paraplex-mcp

Connect Claude Code — or any MCP client — to the [Paraplex](https://paraplex.ai)
tab you have open. Paraplex is a 3D motion design studio in the browser, with an
AI assistant that edits real layers and keyframes. With this server, an agent in
your terminal can build and change scenes in your tab with the same tools the
assistant uses, look at frames as it goes, and export.

```bash
claude mcp add paraplex -- npx -y paraplex-mcp
```

Then ask Claude Code for a piece — "a 10-second launch video with three glass
cards and our logo" — and it will tell you how to connect:

1. Open Paraplex at <https://app.paraplex.ai>.
2. **Menu › Connect an agent**, and enter the port and the six-digit code Claude
   Code gives you.

A banner shows in your tab while an agent is connected; disconnect it there any
time.

## What it can do

| Tool | What it does |
| --- | --- |
| `connection` | Whether a tab is attached; if not, the port and a one-time code to give you |
| `disconnect` | Let the attached tab go when you ask, so another can connect. New in 0.4.1 |
| `scene` | The open scene: canvas, duration, time, every layer |
| `list_tools`, `run_tool` | The assistant's verbs (`build_scene`, `add_text`, `set_keyframes`, `add_camera_move`…) and running one |
| `list_templates`, `apply_template`, `new_project` | Start from a template or a blank file |
| `set_time`, `frame`, `frames`, `export_png` | Look at the piece at any time, as its export draws it |
| `scene_facts` | Where every layer lands in the frame, type sizes on the frame, the camera |
| `export` | Export to a file on this computer (`./paraplex-exports`, or `PARAPLEX_OUT_DIR`) with any of the Export section's options for that export only: image or video, format, scale, frame rate, part of the timeline, no background, one artboard or all, App Store / Keynote / PowerPoint / Google Slides presets. Large files stream in pieces, so there is no size ceiling |
| `render_variants` | A render per row of data (rows or CSV), each column filling the layer of its name |
| `export_video` | The video at the scene's own settings (kept from 0.2) |
| `import_file` | Send a file from this computer into the scene, as a drop takes it: a picture or video, sound, a 3D model, Lottie, Figma frames, an SVG, a font |
| `import_hyperframes` | Bring in a HyperFrames project from a folder or .zip on this computer: one code layer, its sound on the timeline |
| `undo`, `redo` | Step back or forward, as ⌘Z does |
| `review_sheet`, `review_artboards` | Frames across the piece as one sheet, with what runs past the frame, small or low-contrast type, and motion hitches; or the piece on 9:16, 4:5, 1:1 and 16:9 |
| `list_projects`, `open_project`, `save_project` | Your projects in this browser and your account; open one, or save the scene as one |
| `publish_embed` | Publish the open scene as a hosted web embed under your account (counted against your plan), or update the embed it already is. Answers with the snippet and `forAi`: Markdown with steps for plain HTML, React, Next.js, Webflow and Framer and the scene's slots, for an AI coding tool to wire it into your site. New in 0.4 |
| `embed_code` | The snippet and the `forAi` text for the open scene's embed (or another of yours by id), without publishing anything. New in 0.4 |
| `handoff` | The developer handoff for the open scene, written to a folder: `motion-spec.json` (every layer's keys in px and ms, easings by name, interactions), `motion-tokens.json` (Design Tokens, DTCG), `MOTION.md` (the brief), code snippets, and `embed.html` when the scene is published. For rebuilding the motion in your own code. New in 0.4 |
| `list_design_systems`, `apply_design_system` | Paraplex's design systems and yours; apply one in a single undo step |
| `restyle_in_design_system` | Restyle the open scene in a system: its colors, type and look, words kept legible |
| `list_skills`, `load_skill`, `read_skill_file`, `write_skill` | The assistant's skills: read them, or write one into your library |

Every edit lands in your tab as one undo step, so you can step back through
anything the agent did.

## Privacy and safety

- The server listens on this computer only (port 47821; pass another as
  `npx paraplex-mcp 48000`).
- Your browser can connect only from a page on `https://app.paraplex.ai`. No
  other website can, and neither can other pages on your own computer
  (`localhost`). To let another page connect, such as a local build of
  Paraplex, name its exact origin:
  `PARAPLEX_ORIGIN=http://localhost:3002`.
- The page must also enter the code the agent gives you. A code works once
  and expires after 10 minutes. After 5 wrong codes the agent stops taking
  it, and you ask the agent for a new one. The agent tells you if anyone was
  turned away.
- Once a tab is connected, no other tab can take its place. To switch tabs,
  disconnect from the banner, or ask the agent to let the tab go, then
  connect with a new code.
- Any program running on your computer can reach a local port. These checks
  keep out web pages, not software you have installed.
- Nothing is sent anywhere else: the scene stays in your tab, exports are
  written where you ran the server, and a file you send in goes only to your
  tab. An agent reaches only what you are signed in to in that tab.
- AI used inside Paraplex is metered by your Paraplex plan as usual; the agent's
  own model is your Claude Code's.

## Browsers

Chrome, Edge or Arc (other browsers may not let a website reach your own
computer). If your browser asks to let app.paraplex.ai connect to devices on
your local network, allow it: that is this server.

## License

MIT © Paraplex Digital, LLC
