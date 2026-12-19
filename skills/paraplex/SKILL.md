---
name: paraplex
description: Make or change a motion piece in the person's own open Paraplex tab from Claude Code — attach through the Paraplex MCP server (attach mode), build with the assistant's verbs (build_scene for a whole piece), look at frames as you go, and export. Use when the person asks for a video, a promo, a title sequence, a UI animation or any Paraplex scene to be made or edited from the terminal.
---

# Paraplex from Claude Code

Paraplex is a browser editor for motion design: 3D panels, type, particles,
formations, generators, code layers, a keyframe timeline, and exports. The
Paraplex MCP server in **attach mode** drives the tab the person already has
open — their scene, their undo — rather than an editor of its own.

## Connect

1. The server is registered once (it waits on this computer for the
   person's tab; nothing is installed in the browser):
   `claude mcp add paraplex -- npx -y paraplex-mcp`
   (Working in the Paraplex repo itself, `npm run agent --silent -- attach`
   is the same server.)
2. Call `connection`. Until a tab is attached it gives a port and a
   one-time code: tell the person, word for word, to open Paraplex and go to
   **Menu → Connect an agent**, then enter that port and code. A banner in
   their tab shows while you are connected; they can disconnect any time.
   A code works once, for 10 minutes: when the tab disconnects or reloads,
   call `connection` again for a new one. Pass on any `notice` it gives (a
   connection was turned away). A connected tab is never replaced by
   another; call `disconnect` only when the person asks to switch tabs.
3. Call `scene` to see what is there before changing anything.

Everything you run lands in their tab, each verb one undo step for them. Say
what you changed after each step; never clear their scene without asking.

## Build

- `list_tools` gives every verb with its schema; `run_tool` runs one.
- A whole piece in one call: `run_tool` with `build_scene` — each layer the
  fields of its add verb plus `props`, `keys` (`[seconds, value, easing]`,
  the easing arriving at the key), `clip`, `children` and `then` (any other
  verb, `$id` naming another layer). Read its `warnings`: what could not be
  built is skipped and said.
- Small changes: the verbs themselves (`set_property`, `set_keyframes`,
  `add_camera_move`, `set_text_animation`, `set_layout` …), addressed by the
  layer names the spec gave.
- Procedural geometry: `add_generator` (a starter or your own module);
  many cards or dots in one shape: `add_formation` + `key_formation`; live
  HTML or a React component: `write_code_layer`.
- A HyperFrames project you wrote (or the person has): `import_hyperframes`
  with its folder or .zip. The whole project becomes one code layer —
  nested compositions, media and HyperFrames' runtime driven by the
  playhead — and each `<audio>` clip a sound layer at its start. Then build
  around it: Paraplex layers over or behind it, camera moves, effects.
- A Remotion composition: `write_code_layer` with the one file (component
  and `<Composition>` together). Its `remotion` import is Paraplex's own
  version on the layer's clock — `useCurrentFrame`, `Sequence`, `Series`,
  `interpolate`, `spring`, `@remotion/google-fonts` — and `<Composition>`
  sets the layer's size and length. `<Audio>` is silent: add sound with
  the audio verbs; `staticFile` has no folder: use web addresses.

## Look, then fix

After every section, look: `frames` (one picture per time), `frame` at a
moment, `scene_facts` (where each layer lands on the frame, type sizes, the
camera). `review_sheet` does the checking for you: the frames as one sheet
and the flags — anything past the frame, type under 14 px, contrast under
3:1, motion hitches; `review_artboards` shows the piece on 9:16, 4:5, 1:1
and 16:9. Check frame fit (nothing the piece is about half out of frame at
a hold), type, motion (one ease per move, holds long enough to read) — fix
what you see, then look again. `undo` takes back a step that went wrong.
Work section by section for anything longer than a few seconds: plan the
sections, block a storyboard with `build_scene`, show the person the
frames, and build once they agree.

## Their library

- Files from this computer: `import_file` with a path (a picture, video,
  sound, model, Lottie, Figma frames, SVG or font), optionally onto a
  layer by id. Read the layers it says it added.
- Their projects: `list_projects`, `open_project` (ask before leaving a
  scene they are working on), `save_project`.
- A brand: `list_design_systems`, `apply_design_system` by name (adds its tokens), `restyle_in_design_system` to put a template or a finished piece into it (recolors, retypes, its look).
- The assistant's skills: `list_skills`, `load_skill` before a kind of
  piece a skill covers; `write_skill` saves one to their library.

## Deliver

`export` writes the file (in `./paraplex-exports`, where the server was
started) and says where; pass only the options the person asked for —
`kind`, `format` (png, jpg, webp, mp4, webm, gif, animated-webp, png-sequence), `scale`, `fps`,
`inSeconds`/`outSeconds`, `background: false` for transparency, `artboard`
(a name, or `all`), `deliver` (app-store, keynote, powerpoint,
google-slides, dribbble, behance, pinterest with `shape` pin or video). Their own Export settings stay as they were; a Pro-only
export on Free comes back with the reason, as the Export button gives it.
`render_variants` makes a file per row of data. `export_png` returns a
still to look at.

## Publishing an embed

Publish only when the person asks for it: `publish_embed` puts the scene
on the web under their account and counts against their plan. It updates
the embed the scene already is rather than making another (or the one
`id` names), so every page showing it gets the change with its snippet.
`scroll` (`none` by default: it plays by itself; `section`; `page`) and
`controls: false` shape the snippet. A plan's limit or a signed-out tab
comes back with Paraplex's own message: tell the person what it says.

It answers with `snippet` and `forAi`. Either hand them `forAi` (Markdown
with the snippet, steps for plain HTML, React, Next.js, Webflow and Framer,
and the scene's slots) to paste into their coding tool, or, when you are
working in their site's code, wire `snippet` in yourself the way `forAi`
says: add it as given, never rebuild the scene in code. `embed_code`
gives the same for a scene already published, without publishing.

## Handing the motion to code

When the person wants the motion itself in their own code (an app screen
in SwiftUI or Compose, a React component, plain CSS) rather than the piece
on a page, call `handoff`. It writes a folder: `motion-spec.json` is the
source of truth (each layer's box in px, its keys in ms, every easing
named, interactions and states), `motion-tokens.json` is the easings and
durations as Design Tokens, `snippets/` is code written from the spec, and
`MOTION.md`, which the call also returns as `brief`, says how to read it
all. Read the brief, then build from the spec's numbers: never estimate a
duration or a curve it gives. What the spec lists under `beyondCss`
(glass, light, 3D models, particles, a moving camera) stays the embed or
the video: do not try to rebuild it.
