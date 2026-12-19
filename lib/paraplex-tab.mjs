import { randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";

import { imageContent } from "./mcp.mjs";
import { serveWebSocket } from "./ws-server.mjs";

/**
 * The agent bridge attached to the person's own tab (roadmap v11, wave 5):
 * where `npm run agent` opens a headless editor of its own, `npm run agent
 * -- attach` waits for the Paraplex tab the person has open to connect —
 * Menu → Connect an agent, with the port and the code the agent gives —
 * and sends its calls there. Only the named calls the tab's connector
 * answers exist (agent-connector.ts); no code is sent into the tab.
 *
 * Who may attach (0.4.1, after a report of 2026-12): a page from exactly
 * https://app.paraplex.ai (or an origin PARAPLEX_ORIGIN names), presenting
 * the code in force. A code is made when the agent asks for one, works
 * once, lapses after 10 minutes unused, and is retired after 5 wrong
 * codes; a tab attached stays attached until it disconnects or the agent
 * lets it go — another tab cannot take over. A connection that has not
 * attached is heard only for its hello.
 *
 * Where a file goes on this computer is this server's to say, never the
 * tab's (0.4.2): the tab gives names, not paths.
 */

export const PARAPLEX_ATTACH_PORT = 47821;

/** The editor's own origin: the one page that may attach unless PARAPLEX_ORIGIN adds another. */
export const PARAPLEX_APP_ORIGINS = Object.freeze(["https://app.paraplex.ai"]);

/** How long a code works, unused. */
export const PARAPLEX_CODE_LIFETIME_MS = 10 * 60 * 1000;

/** Wrong codes, across every connection, before the code in force is retired. */
export const PARAPLEX_CODE_MAX_FAILURES = 5;

/** How long a connection has to present a code before it is closed. */
export const PARAPLEX_HELLO_TIMEOUT_MS = 10_000;

/** The largest message a connection may send before it has attached: a hello is a few dozen bytes. */
const HELLO_MAX_BYTES = 4 * 1024;

/** A piece of a file each way (roadmap v22 W5): 768 KB, about 1 MB as base64. */
export const PARAPLEX_CHUNK_BYTES = 768 * 1024;

/** A name the tab gave, as one plain name in a folder: no path in it, and never "." or "..". */
function plainName(name, fallback) {
  const safe = basename(String(name || fallback)).replace(/[\\/:*?"<>|]+/g, "-");

  return /^\.*$/.test(safe) ? fallback : safe;
}

/** A path in `dir` for `fileName` that is not taken: "name.mp4", then "name-2.mp4". */
export function paraplexFreePath(dir, fileName) {
  const safe = plainName(fileName, "paraplex-export");
  const extension = extname(safe);
  const stem = safe.slice(0, safe.length - extension.length);
  let candidate = join(dir, safe);

  for (let index = 2; existsSync(candidate); index += 1) {
    candidate = join(dir, `${stem}-${index}${extension}`);
  }

  return candidate;
}

/** What a file's extension says it is, for the tab's import. */
export function paraplexMimeType(path) {
  const types = {
    ".aac": "audio/aac", ".avif": "image/avif", ".csv": "text/csv", ".flac": "audio/flac", ".gif": "image/gif", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
    ".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".json": "application/json", ".lottie": "application/zip", ".m4a": "audio/mp4", ".mov": "video/quicktime", ".mp3": "audio/mpeg",
    ".mp4": "video/mp4", ".ogg": "audio/ogg", ".otf": "font/otf", ".png": "image/png", ".ply": "application/octet-stream", ".splat": "application/octet-stream", ".spz": "application/octet-stream",
    ".svg": "image/svg+xml", ".ttf": "font/ttf", ".wav": "audio/wav", ".webm": "video/webm", ".webp": "image/webp", ".woff": "font/woff", ".woff2": "font/woff2",
  };

  return types[extname(path).toLowerCase()] ?? "application/octet-stream";
}

/** What a project folder may send the tab: past this, its media will not fit a layer anyway. */
const PROJECT_MAX_BYTES = 96 * 1024 * 1024;
const PROJECT_MAX_FILES = 4000;
const PROJECT_SKIPPED = new Set([".git", ".DS_Store", "__MACOSX", "node_modules"]);

/**
 * A HyperFrames project for the tab (roadmap v20 WB.2): a folder's files as
 * path → base64 (system and dependency folders left out), or a zip's bytes
 * as base64 — the tab makes it one code layer.
 */
export function readParaplexProject(path) {
  const root = resolve(path);
  const stat = statSync(root);

  if (stat.isFile()) {
    if (!/\.zip$/i.test(root)) {
      throw new Error(`${path} is a file: give the project's folder, or a .zip of it.`);
    }

    if (stat.size > PROJECT_MAX_BYTES) {
      throw new Error(`${path} is ${Math.round(stat.size / 1024 / 1024)} MB, more than a project can bring.`);
    }

    return { name: basename(root).replace(/\.zip$/i, ""), zip: readFileSync(root).toString("base64") };
  }

  const files = {};
  let bytes = 0;
  let count = 0;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (PROJECT_SKIPPED.has(entry.name)) {
        continue;
      }

      const full = join(dir, entry.name);

      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        count += 1;
        bytes += statSync(full).size;

        if (count > PROJECT_MAX_FILES || bytes > PROJECT_MAX_BYTES) {
          throw new Error(`${path} holds more than a project can bring (${PROJECT_MAX_FILES} files, ${PROJECT_MAX_BYTES / 1024 / 1024} MB). Leave renders and other large files out.`);
        }

        files[relative(root, full).split("\\").join("/")] = readFileSync(full).toString("base64");
      }
    }
  };

  walk(root);

  return { files, name: basename(root) };
}

/**
 * Whether a page from `origin` may connect: exactly the editor's origin,
 * or one PARAPLEX_ORIGIN names (exact origins, comma-separated — a local
 * dev server, say). No pattern, no subdomain, no localhost by default: an
 * origin anyone can register (a Netlify subdomain) or serve (a page on
 * some local dev server) is not Paraplex's. A sandboxed frame's "null"
 * never passes.
 */
export function paraplexOriginAllowed(origin, env = process.env) {
  if (typeof origin !== "string" || origin === "" || origin === "null") {
    return false;
  }

  if (PARAPLEX_APP_ORIGINS.includes(origin)) {
    return true;
  }

  return String(env.PARAPLEX_ORIGIN ?? "")
    .split(",")
    .map((entry) => {
      try {
        return new URL(entry.trim()).origin;
      } catch {
        return null;
      }
    })
    .some((allowed) => allowed !== null && allowed !== "null" && allowed === origin);
}

/** A code a person can type into Menu → Connect an agent: six digits. */
function makeCode() {
  return String(randomInt(100000, 1000000));
}

/** `given` and `expected` the same, compared in constant time. */
function sameCode(given, expected) {
  const a = Buffer.from(String(given ?? ""), "utf8");
  const b = Buffer.from(String(expected), "utf8");

  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Starts the local endpoint and returns `call(method, params)`: sent to the
 * attached tab, answered by it; waits (up to a few minutes) for a tab when
 * none is attached yet and a code is out.
 *
 * `code` puts a code in force from the start (tests, and a person who
 * typed one); otherwise none exists until `connectCode()` makes one —
 * which the `connection` tool does when the agent asks.
 */
export async function attachParaplexTab({
  allowOrigin = paraplexOriginAllowed,
  code: firstCode,
  codeLifetimeMs = PARAPLEX_CODE_LIFETIME_MS,
  helloTimeoutMs = PARAPLEX_HELLO_TIMEOUT_MS,
  log = () => {},
  maxFailures = PARAPLEX_CODE_MAX_FAILURES,
  now = () => Date.now(),
  port = PARAPLEX_ATTACH_PORT,
} = {}) {
  let tab = null;
  let next = 1;
  const pending = new Map();
  let waiters = [];
  // The code a tab may attach with now, and until when; null when none is out.
  let current = firstCode === undefined ? null : { code: String(firstCode), expires: now() + codeLifetimeMs, failures: 0 };
  // Wrong codes and turned-away connections since the agent last asked, for its notice.
  let refused = 0;
  let retiredSinceAsked = false;
  // Whether the last code went for wrong guesses, for the reason a tab is told.
  let retiredForFailures = false;
  // Every open connection, attached or not, so closing the server closes them all.
  const peers = new Set();
  const minutes = Math.max(1, Math.round(codeLifetimeMs / 60_000));

  const codeInForce = () => {
    if (current && now() >= current.expires) {
      current = null;
    }

    return current?.code ?? null;
  };
  /** The code in force, or a new one when it was used, lapsed or retired. */
  const connectCode = () => {
    const inForce = codeInForce();

    if (inForce) {
      return inForce;
    }

    current = { code: makeCode(), expires: now() + codeLifetimeMs, failures: 0 };
    retiredForFailures = false;
    // The code itself goes only to the agent (the `connection` tool), never into the log.
    log(`A new code was given to the agent for port ${listening}; it works once, for ${minutes} minutes.`);

    return current.code;
  };

  /** Turns a connection away with a reason the tab shows the person. */
  const refuse = (peer, reason) => {
    refused += 1;
    peer.send(JSON.stringify({ reason, type: "refused" }));
    peer.close();
  };

  /** Lets the attached tab go: its calls fail, and a new code is needed to attach again. */
  const detach = (peer, message) => {
    if (tab !== peer) {
      return;
    }

    tab = null;

    for (const { files, reject } of pending.values()) {
      for (const file of files.values()) {
        closeSync(file.fd);
      }

      reject(new Error("The tab disconnected."));
    }

    pending.clear();
    log(message);
  };

  const hello = (peer, data) => {
    if (tab) {
      // An attached tab is never displaced: the person disconnects it, or asks the agent to let it go.
      refuse(peer, "Another tab is connected to this agent. Disconnect it there first, or ask the agent to let it go, then ask the agent for a new code.");
      return;
    }

    const inForce = codeInForce();

    if (!inForce) {
      refuse(peer, retiredForFailures
        ? "Too many wrong codes were tried, so the agent stopped taking that one. Ask the agent for a new code."
        : `That code no longer works: a code works once, for ${minutes} minutes. Ask the agent for a new one.`);
      return;
    }

    if (!sameCode(data.code, inForce)) {
      current.failures += 1;

      if (current.failures >= maxFailures) {
        current = null;
        retiredForFailures = true;
        retiredSinceAsked = true;
        log(`${maxFailures} wrong codes were tried, so the code was retired; the agent can ask for a new one.`);
      }

      refuse(peer, "That code does not match the one the agent gave you.");
      return;
    }

    // Used: the next tab, or this one after a reload, needs a new code.
    current = null;
    retiredForFailures = false;
    tab = peer;
    peer.maxMessageBytes = undefined;
    peer.send(JSON.stringify({ type: "welcome" }));
    log("A Paraplex tab is attached.");

    for (const wake of waiters) {
      wake();
    }

    waiters = [];
  };

  const server = await serveWebSocket({
    allowOrigin,
    onConnection: (peer) => {
      // Until it attaches, a connection may say hello and nothing more, briefly.
      peer.maxMessageBytes = HELLO_MAX_BYTES;

      const helloTimer = setTimeout(() => {
        if (tab !== peer) {
          peer.close();
        }
      }, helloTimeoutMs);

      helloTimer.unref?.();

      peer.onMessage = (text) => {
        let data;

        try {
          data = JSON.parse(text);
        } catch {
          return;
        }

        if (data === null || typeof data !== "object") {
          return;
        }

        if (tab !== peer) {
          // Not attached: one hello, and only that. Results, files and pieces
          // from a connection without the code are never heard.
          clearTimeout(helloTimer);

          if (data.type === "hello") {
            hello(peer, data);
          } else {
            peer.close();
          }

          return;
        }

        if (data.type === "file" && pending.has(data.id)) {
          // A file the call sends back, in pieces: written as they come.
          const entry = pending.get(data.id);

          if (entry.files.has(data.file)) {
            return;
          }

          const dir = entry.into ?? join(process.cwd(), "paraplex-exports");

          mkdirSync(dir, { recursive: true });

          const path = paraplexFreePath(dir, data.fileName);

          entry.files.set(data.file, { bytes: 0, fd: openSync(path, "w"), path });
        } else if (data.type === "chunk" && pending.has(data.id)) {
          const file = pending.get(data.id).files.get(data.file);

          if (file && typeof data.data === "string") {
            file.bytes += writeSync(file.fd, Buffer.from(data.data, "base64"));
          }
        } else if (data.type === "result" && pending.has(data.id)) {
          const { files, into, reject, resolve } = pending.get(data.id);

          pending.delete(data.id);

          for (const file of files.values()) {
            closeSync(file.fd);
          }

          if (data.ok) {
            // A streamed file's number in the answer becomes where it was written.
            const value = data.value;

            if (into !== undefined && value && Array.isArray(value.files)) {
              // An export: only the files written here, where they were written. A path the tab names is not one.
              resolve({
                ...value,
                files: value.files.flatMap((entry) => {
                  const written = files.get(entry?.file);

                  return written ? [{ ...entry, bytes: written.bytes, path: written.path }] : [];
                }),
              });
            } else if (value && Array.isArray(value.files) && files.size > 0) {
              resolve({ ...value, files: value.files.map((entry) => (files.has(entry.file) ? { ...entry, bytes: files.get(entry.file).bytes, path: files.get(entry.file).path } : entry)) });
            } else {
              resolve(value);
            }
          } else {
            reject(new Error(data.error ?? "The tab could not do that."));
          }
        }
      };
      peer.onClose = () => {
        clearTimeout(helloTimer);
        peers.delete(peer);
        detach(peer, "The tab disconnected.");
      };
      peers.add(peer);
    },
    port,
  });
  const address = server.address();
  const listening = typeof address === "object" && address ? address.port : port;

  log(`Waiting for a Paraplex tab on port ${listening}: in Paraplex, Menu → Connect an agent, with the code the agent gives.`);

  /** What the agent tells the person when no tab is attached, with a code that works now. */
  const notAttached = () => `No Paraplex tab is attached. Tell the person: open Paraplex, Menu → Connect an agent, and enter port ${listening} and code ${connectCode()}.`;

  const waitForTab = async () => {
    if (tab) {
      return;
    }

    // No code out: nobody can attach, so say how at once rather than wait.
    if (!codeInForce()) {
      throw new Error(notAttached());
    }

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(notAttached())), 180_000);

      waiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  };

  /**
   * Sends a local file to the tab in pieces, ahead of the call that uses
   * it; resolves with its upload id.
   */
  const upload = async (path) => {
    await waitForTab();

    const uploadId = randomUUID();
    const mimeType = paraplexMimeType(path);
    const fd = openSync(path, "r");
    const buffer = Buffer.alloc(PARAPLEX_CHUNK_BYTES);

    try {
      for (;;) {
        const read = readSync(fd, buffer, 0, buffer.length, null);

        if (read <= 0) {
          break;
        }

        tab.send(JSON.stringify({ data: buffer.subarray(0, read).toString("base64"), mimeType, type: "upload", upload: uploadId }));
      }
    } finally {
      closeSync(fd);
    }

    // An empty file still arrives, as nothing.
    tab.send(JSON.stringify({ mimeType, type: "upload", upload: uploadId }));

    return uploadId;
  };

  /** A call to the tab; `into` is where files it streams back are written. */
  const call = async (method, params = {}, { into } = {}) => {
    await waitForTab();

    const id = next++;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending.delete(id)) {
          reject(new Error("The tab did not answer in time."));
        }
      }, 600_000);

      pending.set(id, {
        files: new Map(),
        into,
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
      });
      tab.send(JSON.stringify({ id, method, params, type: "call" }));
    });
  };

  return {
    attached: () => tab !== null,
    call,
    upload,
    close: () => new Promise((resolve) => {
      for (const peer of peers) {
        peer.close();
      }

      server.close(() => resolve());
    }),
    /** The code a tab may attach with now: the one in force, or a new one. */
    connectCode,
    /** How long a code works, unused, in minutes. */
    codeMinutes: minutes,
    /** Lets the attached tab go, at the person's word; false when none was. */
    letGo: () => {
      const attached = tab;

      if (!attached) {
        return false;
      }

      detach(attached, "The agent let the tab go.");
      attached.close();

      return true;
    },
    /** Connections turned away since the last call, and whether a code was retired for wrong guesses; then counted afresh. */
    takeRefusals: () => {
      const taken = { count: refused, retired: retiredSinceAsked };

      refused = 0;
      retiredSinceAsked = false;

      return taken;
    },
    port: listening,
  };
}

/**
 * An export through the tab, its files streamed into `path` (a folder, or
 * a file name when one file comes back) or the export folder; answers with
 * each file, where it went and its size.
 */
export async function exportToDisk(tab, options, { outDir, path }) {
  const asFile = typeof path === "string" && extname(path) !== "" && !(existsSync(path) && statSync(path).isDirectory());
  const into = path ? (asFile ? dirname(resolve(path)) : resolve(path)) : outDir;
  const result = await tab.call("exportFiles", options, { into });
  const files = Array.isArray(result?.files) ? result.files : [];

  if (asFile && files.length === 1 && files[0].path && resolve(path) !== files[0].path) {
    renameSync(files[0].path, resolve(path));
    files[0].path = resolve(path);
  }

  return {
    files: files.map(({ bytes, fileName, notice, path: written }) => ({ bytes, fileName, ...(notice ? { notice } : {}), path: written })),
    written: files.map((file) => file.path).join(", "),
  };
}

/**
 * The developer handoff through the tab (roadmap v26 W7b): the open scene's
 * motion spec, tokens, brief and snippets, written into `path` (a folder) or
 * a folder of the piece's name in the export folder; answers with where
 * each file went, the brief itself and what the spec holds.
 */
export async function handoffToDisk(tab, { name }, { outDir, path }) {
  const result = await tab.call("handoff", { ...(name ? { name } : {}) });
  // The folder's name comes from the tab: a name in the export folder, not a path out of it.
  const folder = resolve(path || join(outDir, plainName(result?.folder, "handoff")));
  const files = [];

  for (const file of Array.isArray(result?.files) ? result.files : []) {
    const target = resolve(folder, String(file.path));
    const inside = relative(folder, target);

    // A file's path comes from the tab: it stays inside the folder (and on
    // its drive, on Windows, where `relative` answers another drive whole).
    if (inside === "" || inside.startsWith("..") || isAbsolute(inside) || typeof file.text !== "string") {
      continue;
    }

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.text);
    files.push({ bytes: Buffer.byteLength(file.text), path: target });
  }

  return {
    brief: (Array.isArray(result?.files) ? result.files : []).find((file) => file.path === "MOTION.md")?.text ?? "",
    files,
    folder,
    name: result?.name,
    summary: result?.summary,
  };
}

/** The MCP tools over an attached tab: the headless server's, as far as named calls reach. */
export function attachedTabTools(tab, { outDir }) {
  return [
    {
      // The person cannot see this server's log from Claude Code: the agent
      // asks for the port and code here and tells them.
      description:
        "Whether a Paraplex tab is attached, and if not, what to tell the person: in Paraplex, Menu → Connect an agent, then this port and code. Call it first; say the code to the person exactly. A code works once, for 10 minutes: after a tab disconnects or reloads, call this again for a new one. `notice`, when there is one, is for the person too.",
      name: "connection",
      run: () => {
        const { count, retired } = tab.takeRefusals();
        const notice =
          count === 0
            ? undefined
            : `${count} connection${count === 1 ? " was" : "s were"} turned away since you last asked${retired ? ", and a code was retired after too many wrong guesses" : ""}. If the person did not mistype a code or open a second tab, a web page may be trying to connect: tell them.`;

        if (tab.attached()) {
          return { attached: true, port: tab.port, ...(notice ? { notice } : {}) };
        }

        const code = tab.connectCode();

        return {
          attached: false,
          code,
          port: tab.port,
          tell: `Open Paraplex in your browser, then Menu → Connect an agent, and enter port ${tab.port} and code ${code}. The code works once, in the next ${tab.codeMinutes} minutes.`,
          ...(notice ? { notice } : {}),
        };
      },
    },
    {
      description:
        "Let the attached tab go, so the person can connect another (with a new code from `connection`). Only when the person asks: a tab that is attached stays attached, and no other can take its place until it disconnects or this lets it go.",
      name: "disconnect",
      run: () => (tab.letGo() ? { attached: false, letGo: true } : { attached: false, letGo: false }),
    },
    {
      description: "The built-in templates: id, label and categories (the first is its section on the home page, e.g. app-promo, brand-promo, starter, website-hero-visuals, titles-text, infographics).",
      name: "list_templates",
      run: () => tab.call("templates"),
    },
    {
      description: "A blank 1920×1080 project in the attached tab (the scene being left is saved as the editor saves it).",
      name: "new_project",
      run: async () => {
        await tab.call("newProject");

        return "A new project.";
      },
    },
    {
      description: "Apply a built-in template by id, as the gallery does.",
      inputSchema: { properties: { id: { type: "string" } }, required: ["id"], type: "object" },
      name: "apply_template",
      run: async ({ id }) => {
        await tab.call("applyTemplate", { id });

        return tab.call("scene");
      },
    },
    {
      description: "The open scene: canvas, duration, current time, and every layer with its kind, name, clip and parent.",
      name: "scene",
      run: () => tab.call("scene"),
    },
    {
      description: "Move the playhead to a time in seconds.",
      inputSchema: { properties: { seconds: { type: "number" } }, required: ["seconds"], type: "object" },
      name: "set_time",
      run: async ({ seconds }) => `At ${await tab.call("setTime", { seconds })}s.`,
    },
    {
      description: "A picture of the frame at a time (or the current one), through the export path — the way to look at what you made.",
      inputSchema: { properties: { seconds: { type: "number" } }, type: "object" },
      name: "frame",
      run: async ({ seconds }) => {
        const dataUrl = await tab.call("exportPng", seconds === undefined ? {} : { seconds });

        return dataUrl ? imageContent(dataUrl, seconds === undefined ? "The frame now." : `The frame at ${seconds}s.`) : "No editor.";
      },
    },
    {
      description: "The frame at several times (default: four across the piece), one picture each.",
      inputSchema: { properties: { times: { items: { type: "number" }, type: "array" } }, type: "object" },
      name: "frames",
      run: async ({ times }) => {
        const scene = await tab.call("scene");
        const moments = times?.length ? times : Array.from({ length: 4 }, (_, index) => Number((((scene?.durationSeconds ?? 8) * (index + 0.5)) / 4).toFixed(2)));
        const content = [];

        for (const seconds of moments) {
          const dataUrl = await tab.call("exportPng", { seconds });

          if (dataUrl) {
            content.push(...imageContent(dataUrl, `${seconds}s`));
          }
        }

        return content.length > 0 ? content : "No editor.";
      },
    },
    {
      description: "The assistant's tools — every verb that edits the scene — with their input schemas. Run one with run_tool.",
      name: "list_tools",
      run: () => tab.call("tools"),
    },
    {
      description: "Run one of the assistant's tools in the attached tab (see list_tools), e.g. build_scene, add_text, set_property, add_camera_move — each call one undo step there.",
      inputSchema: { properties: { input: { type: "object" }, name: { type: "string" } }, required: ["name"], type: "object" },
      name: "run_tool",
      run: ({ input, name }) => tab.call("runTool", { input: input ?? {}, name }),
    },
    {
      description: "The scene at the current time through the export path (what a PNG export produces), as an image.",
      name: "export_png",
      run: async () => {
        const dataUrl = await tab.call("exportPng");

        return dataUrl ? imageContent(dataUrl, "The export.") : "No editor.";
      },
    },
    {
      description:
        "Export with any of the Export section's options, the files written on this computer as the tab renders them (no size limit): an image (png, jpg, webp) at `seconds`, or a video (mp4, webm, gif, animated-webp, png-sequence) over `inSeconds`–`outSeconds`; `scale` 0.5–4, `fps`, `background: false` for transparency (PNG, WebP, WebM, animated WebP, PNG sequence); `artboard` an artboard's id or label, or \"all\" for one file each; `deliver` a destination's preset (app-store with `device` iphone/ipad/mac, keynote, powerpoint, google-slides, dribbble, behance, pinterest with `shape` pin (2:3) or video (9:16)). Only what you pass changes, and only for this export: the person's settings stay. `path` is a folder, or a file name for a single file (default ./paraplex-exports). A Free account gets the reason a Pro export is refused.",
      inputSchema: {
        properties: {
          artboard: { type: "string" },
          background: { type: "boolean" },
          deliver: { enum: ["app-store", "keynote", "powerpoint", "google-slides", "dribbble", "behance", "pinterest"], type: "string" },
          device: { enum: ["iphone", "ipad", "mac"], type: "string" },
          format: { enum: ["png", "jpg", "webp", "mp4", "webm", "gif", "animated-webp", "png-sequence"], type: "string" },
          fps: { type: "number" },
          inSeconds: { type: "number" },
          kind: { enum: ["image", "video"], type: "string" },
          outSeconds: { type: "number" },
          path: { type: "string" },
          scale: { type: "number" },
          seconds: { type: "number" },
          shape: { enum: ["pin", "video"], type: "string" },
        },
        type: "object",
      },
      name: "export",
      run: async ({ path, ...options }) => exportToDisk(tab, options, { outDir, path }),
    },
    {
      description:
        "Render a variant per row, as Variants does: `rows` (objects) or `csv` (a header row, then a row per variant). Each column fills the layer named like it — its text, a counter's end value, a fill color, or a picture by its file name in the scene's media library — or the layer `bindings` maps it to (column → layer id or name). `nameColumn` names each file. Takes every option `export` takes (an image by default; kind video for a clip per row). Without rows, the sheet already set in Variants. Answers with the files and any column that bound to nothing.",
      inputSchema: {
        properties: {
          bindings: { additionalProperties: { type: "string" }, type: "object" },
          csv: { type: "string" },
          format: { enum: ["png", "jpg", "webp", "mp4", "webm", "gif", "animated-webp", "png-sequence"], type: "string" },
          kind: { enum: ["image", "video"], type: "string" },
          nameColumn: { type: "string" },
          options: { description: "Any other export option: scale, fps, seconds, inSeconds, outSeconds, background, artboard.", type: "object" },
          path: { type: "string" },
          rows: { items: { type: "object" }, type: "array" },
        },
        type: "object",
      },
      name: "render_variants",
      run: async ({ bindings, csv, format, kind, nameColumn, options, path, rows }) =>
        exportToDisk(tab, { ...(options ?? {}), ...(format ? { format } : {}), ...(kind ? { kind } : {}), variants: { ...(bindings ? { bindings } : {}), ...(csv !== undefined ? { csv } : {}), ...(nameColumn ? { nameColumn } : {}), ...(rows ? { rows } : {}) } }, { outDir, path: path ?? join(outDir, "variants") }),
    },
    {
      description: "Export the scene as a video with its own settings, written to a file in the export folder (or at `path`); answers with where it went. The `export` tool takes every option.",
      inputSchema: { properties: { path: { type: "string" } }, type: "object" },
      name: "export_video",
      run: async ({ path }) => exportToDisk(tab, { kind: "video" }, { outDir, path }),
    },
    {
      description:
        "Import a HyperFrames project (HeyGen's HTML-to-video format) into the attached tab: `path` is its folder (index.html at the top) or a .zip of it. The whole project becomes one code layer — nested data-composition-src files, pictures, videos, fonts and stylesheets embedded, HyperFrames' runtime driven by the playhead — and each <audio> clip a sound layer at its start. Then look at it with frames, and finish it by hand or with run_tool.",
      inputSchema: { properties: { name: { type: "string" }, path: { type: "string" } }, required: ["path"], type: "object" },
      name: "import_hyperframes",
      run: async ({ name, path }) => {
        const project = readParaplexProject(path);
        const result = await tab.call("importHyperFrames", { ...project, ...(name ? { name } : {}) });

        if (!result?.ok) {
          throw new Error(result?.message ?? "The tab did not import it.");
        }

        return { message: result.message, missing: result.missing ?? [], scene: await tab.call("scene") };
      },
    },
    {
      description:
        "Bring a file from this computer into the open scene, as dropping it on the canvas does: a picture or video becomes a layer (or fills the layer `target`, by id — a card, a phone screen, a component's slot), sound a clip at the playhead, a GLB/glTF/splat a model, a .lottie or Lottie .json an animation, an SVG a vector, a TTF/OTF/WOFF a font of the scene's. Answers with what happened and the layers it added.",
      inputSchema: { properties: { path: { type: "string" }, target: { type: "string" } }, required: ["path"], type: "object" },
      name: "import_file",
      run: async ({ path, target }) => {
        const full = resolve(path);

        if (!existsSync(full) || !statSync(full).isFile()) {
          throw new Error(`No file at ${full}.`);
        }

        const upload = await tab.upload(full);

        return tab.call("importFile", { name: basename(full), upload, ...(target ? { target } : {}) });
      },
    },
    {
      description: "Undo the last `steps` edits in the tab (default 1), as ⌘Z does — a run_tool call is one step. Answers with how many it took and whether more remain.",
      inputSchema: { properties: { steps: { type: "number" } }, type: "object" },
      name: "undo",
      run: ({ steps }) => tab.call("undo", { steps: steps ?? 1 }),
    },
    {
      description: "Redo `steps` undone edits (default 1), as ⇧⌘Z does.",
      inputSchema: { properties: { steps: { type: "number" } }, type: "object" },
      name: "redo",
      run: ({ steps }) => tab.call("redo", { steps: steps ?? 1 }),
    },
    {
      description:
        "A review sheet of the open scene, the way to judge a piece before calling it done: frames across it (default eight; or `times`) as one picture, and the flags — layers past the frame (more than 0.05 of the frame), text under 14 px on the frame, text under 3:1 contrast against what is behind it, motion hitches (a speed that jumps or a path that turns a corner mid-move). Fix what is flagged unless it is a deliberate choice you can name.",
      inputSchema: { properties: { times: { items: { type: "number" }, type: "array" }, width: { type: "number" } }, type: "object" },
      name: "review_sheet",
      run: async ({ times, width }) => {
        const review = await tab.call("review", { ...(times ? { times } : {}), ...(width ? { width } : {}) });

        if (!review) {
          return "No editor.";
        }

        const { sheet, ...facts } = review;

        return [...imageContent(sheet, "The frames, left to right, top to bottom."), { text: JSON.stringify(facts, null, 2), type: "text" }];
      },
    },
    {
      description:
        "The piece on every review artboard (9:16, 4:5, 1:1, 16:9) as Responsive lays it out, at `times`: what each artboard did, what its frame cuts, the smallest type and type at the edge, with all the frames as one picture.",
      inputSchema: { properties: { times: { items: { type: "number" }, type: "array" } }, type: "object" },
      name: "review_artboards",
      run: async ({ times }) => {
        const scene = await tab.call("scene");
        const moments = times?.length ? times : [0.25, 0.5, 0.9].map((share) => Number(((scene?.durationSeconds ?? 8) * share).toFixed(2)));
        const review = await tab.call("reviewArtboards", { times: moments });

        if (!review) {
          return "No editor.";
        }

        return [...imageContent(review.sheet, "Each artboard at each time."), { text: JSON.stringify(review.reviews, null, 2), type: "text" }];
      },
    },
    {
      description: "The person's projects, newest first: those in this browser and, when the tab is signed in, those kept in their account (in the cloud), each with its id, name, when it changed, and which one is open.",
      name: "list_projects",
      run: () => tab.call("projects"),
    },
    {
      description: "Open one of the person's projects by id (list_projects), as the editor opens it: the scene being left is saved first; a project kept only in the account is fetched. Answers with its name and its scene.",
      inputSchema: { properties: { id: { type: "string" } }, required: ["id"], type: "object" },
      name: "open_project",
      run: ({ id }) => tab.call("openProject", { id }),
    },
    {
      description: "Design systems the person can apply: Paraplex's and their own (made, imported or installed), each with what it holds (colors, text styles, materials, looks, fonts), and the one the scene follows now.",
      name: "list_design_systems",
      run: () => tab.call("designSystems"),
    },
    {
      description: "Apply a design system by id or name, as Use in project does: its colors, text styles, materials, looks and fonts merged into the scene, which then follows it. One undo step. Then build with its tokens (run_tool get_brand reads them).",
      inputSchema: { properties: { id: { type: "string" } }, required: ["id"], type: "object" },
      name: "apply_design_system",
      run: ({ id }) => tab.call("applyDesignSystem", { id }),
    },
    {
      description: "Restyle the open scene in a design system by id or name: every color moved onto the system's (its ground, ink and accents, light and dark kept apart), every text set in its type, its look's light and grain on the scene, words kept legible against what is behind them. Use it to put a template or a finished piece into a brand; apply_design_system only adds the tokens. One undo step.",
      inputSchema: { properties: { id: { type: "string" } }, required: ["id"], type: "object" },
      name: "restyle_in_design_system",
      run: ({ id }) => tab.call("restyleDesignSystem", { id }),
    },
    {
      description: "The person's skills and Paraplex's (Agent Skills: instructions and reference files), each with its description and whether it is on. Read one with load_skill when a task matches it.",
      name: "list_skills",
      run: () => tab.call("skills"),
    },
    {
      description: "A skill's instructions (its SKILL.md body) and the files inside it, by name. Read it before doing the work it describes.",
      inputSchema: { properties: { name: { type: "string" } }, required: ["name"], type: "object" },
      name: "load_skill",
      run: async ({ name }) => (await tab.call("loadSkill", { name })).content,
    },
    {
      description: "One file inside a skill — a reference, a template, a checklist — by the path load_skill listed.",
      inputSchema: { properties: { name: { type: "string" }, path: { type: "string" } }, required: ["name", "path"], type: "object" },
      name: "read_skill_file",
      run: async ({ name, path }) => (await tab.call("readSkillFile", { name, path })).content,
    },
    {
      description: "Write a skill's SKILL.md into the person's library: the whole file, frontmatter (name, description) then instructions. Rewrites the named skill's SKILL.md and keeps its reference files, or creates it. Paraplex's own skills are not rewritten.",
      inputSchema: { properties: { markdown: { type: "string" }, name: { type: "string" } }, required: ["name", "markdown"], type: "object" },
      name: "write_skill",
      run: ({ markdown, name }) => tab.call("writeSkill", { markdown, name }),
    },
    {
      description: "Save the open scene as a project of that browser's, by name.",
      inputSchema: { properties: { name: { type: "string" } }, required: ["name"], type: "object" },
      name: "save_project",
      run: async ({ name }) => `Saved as project ${await tab.call("saveProject", { name })}.`,
    },
    {
      description:
        "Publish the open scene as a hosted web embed, or update the embed it already is: only when the person asks to publish. It goes out under the account signed in to the tab, with its poster, counted against its plan, by the editor's own Publish; a scene already published (from this project, or `id`) is updated in place, so every page showing it gets the new version with the snippet it has. `name` names a new embed (the project's name by default); `scroll` (none, the default: it plays by itself; section; page) and `controls` (false hides a control bar) shape the snippet. Answers { id, url, snippet, forAi, used, limit, updated }: hand the person `forAi` (Markdown an AI coding tool pastes in) or put `snippet` into their site. A plan's limit or a signed-out tab answers with Paraplex's own message.",
      inputSchema: {
        properties: {
          controls: { type: "boolean" },
          id: { description: "One of the account's embeds to update with this scene.", type: "string" },
          name: { type: "string" },
          scroll: { enum: ["none", "section", "page"], type: "string" },
        },
        type: "object",
      },
      name: "publish_embed",
      run: async ({ controls, id, name, scroll }) => {
        const published = await tab.call("publishEmbed", { ...(controls !== undefined ? { controls } : {}), ...(id ? { id } : {}), ...(name ? { name } : {}), ...(scroll ? { scroll } : {}) });

        return { forAi: published.forAi, id: published.id, limit: published.limit, snippet: published.snippet, updated: published.updated, url: published.url, used: published.used };
      },
    },
    {
      description:
        "The snippet and the Copy for AI text (Markdown: the snippet, steps for plain HTML, React, Next.js, Webflow and Framer, the scene's slots and what a page can ask of it) for the embed the open project is published as, or the account's embed `id`. Publishes nothing. The slots and inputs are read from the open scene. A scene not yet published answers so: publish_embed publishes it, when the person asks.",
      inputSchema: {
        properties: {
          controls: { type: "boolean" },
          id: { type: "string" },
          scroll: { enum: ["none", "section", "page"], type: "string" },
        },
        type: "object",
      },
      name: "embed_code",
      run: async ({ controls, id, scroll }) => {
        const code = await tab.call("embedCode", { ...(controls !== undefined ? { controls } : {}), ...(id ? { id } : {}), ...(scroll ? { scroll } : {}) });

        return { forAi: code.forAi, id: code.id, name: code.name, snippet: code.snippet, url: code.url };
      },
    },
    {
      description:
        "The developer handoff for the open scene: its motion as files a developer or a coding agent builds from, written to a folder (`path`, or \"<piece>-handoff\" in the export folder). motion-spec.json is the source of truth (every layer's box in px, its keys in ms with each easing named, interactions, states, and under `beyondCss` what code cannot rebuild and should stay the embed or the video); motion-tokens.json is the easings and durations as Design Tokens (DTCG); MOTION.md is the brief; snippets/ holds code written from the spec; embed.html is there when the scene is published. Answers { folder, files, brief, summary }: `brief` is MOTION.md, so read it first, then the spec. Use it when the person wants the motion rebuilt in their own code (CSS, React, SwiftUI, Compose) or handed to engineers; to put the piece on a site as it is, publish_embed and embed_code are the way.",
      inputSchema: {
        properties: {
          name: { description: "The piece's name in the files; the project's name by default.", type: "string" },
          path: { description: "The folder to write into; made when it is not there.", type: "string" },
        },
        type: "object",
      },
      name: "handoff",
      run: ({ name, path }) => handoffToDisk(tab, { name }, { outDir, path }),
    },
    {
      description: "The review's facts at a time: where every layer lands on the frame (NDC boxes, ±1 is the frame's edge), each text's size on the frame in px and its fill, the camera.",
      inputSchema: { properties: { seconds: { type: "number" } }, required: ["seconds"], type: "object" },
      name: "scene_facts",
      run: ({ seconds }) => tab.call("sceneFacts", { seconds }),
    },
  ];
}
