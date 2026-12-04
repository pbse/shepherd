#!/usr/bin/env node
// Renders shepherd-flow.html into shepherd-flow.gif, shepherd-flow.mp4 and shepherd-flow.png.
// Needs Node 22+, Google Chrome (or Chromium) and ffmpeg. No npm packages.
//
//   node docs/media/render.mjs                  everything
//   node docs/media/render.mjs --only gif       or mp4, or png
//   node docs/media/render.mjs --stills 4.5,11  PNGs of single moments, for checking a change
//   node docs/media/render.mjs --speed 1.25     a shorter cut (the story at 1.25x)
//
// Other options: --fps 60 (capture and MP4), --gif-fps 20, --gif-width 1000, --scale 1.5 (1920x1080),
// --poster 20 (the moment the PNG shows), --work <dir> (frame scratch dir), --out <dir>.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const opt = { fps: 60, "gif-fps": 20, "gif-width": 1000, scale: 1.5, speed: 1, poster: 20, out: here, only: "" };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
	const key = argv[i].replace(/^--/, "");
	if (!(key in opt) && key !== "stills" && key !== "work") throw new Error(`unknown option --${key}`);
	opt[key] = argv[i + 1];
}
for (const k of ["fps", "gif-fps", "gif-width", "scale", "speed", "poster"]) opt[k] = Number(opt[k]);
if (opt.fps % opt["gif-fps"] !== 0) throw new Error("--fps must be a multiple of --gif-fps, so GIF frames stay evenly spaced");

function findChrome() {
	if (process.env.CHROME) return process.env.CHROME;
	const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
	if (existsSync(mac)) return mac;
	for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
		const r = spawnSync("which", [name], { encoding: "utf8" });
		if (r.status === 0) return r.stdout.trim();
	}
	throw new Error("Chrome not found: set CHROME to its executable");
}

async function launch() {
	const profile = mkdtempSync(join(tmpdir(), "shepherd-chrome-"));
	const proc = spawn(findChrome(), [
		"--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
		"--hide-scrollbars", "--mute-audio", "--no-first-run", "--no-default-browser-check", "about:blank",
	], { stdio: ["ignore", "ignore", "pipe"] });
	const port = await new Promise((resolve, reject) => {
		let log = "";
		const timer = setTimeout(() => reject(new Error("Chrome did not start:\n" + log)), 15000);
		proc.stderr.on("data", (d) => {
			log += d;
			const m = log.match(/DevTools listening on ws:\/\/[^:]+:(\d+)\//);
			if (m) { clearTimeout(timer); resolve(m[1]); }
		});
		proc.on("exit", (code) => reject(new Error(`Chrome exited (${code}):\n${log}`)));
	});
	const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
	const page = targets.find((t) => t.type === "page");
	const ws = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
	let id = 0;
	const pending = new Map();
	const waiters = [];
	ws.onmessage = (ev) => {
		const m = JSON.parse(ev.data);
		if (m.id && pending.has(m.id)) {
			const { resolve, reject } = pending.get(m.id);
			pending.delete(m.id);
			m.error ? reject(new Error(m.error.message)) : resolve(m.result);
		} else if (m.method) {
			for (const w of waiters.filter((w) => w.method === m.method)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m.params); }
		}
	};
	const send = (method, params = {}) => new Promise((resolve, reject) => {
		pending.set(++id, { resolve, reject });
		ws.send(JSON.stringify({ id, method, params }));
	});
	const once = (method) => new Promise((resolve) => waiters.push({ method, resolve }));
	const close = async () => {
		ws.close();
		const exited = new Promise((resolve) => proc.once("exit", resolve));
		proc.kill();
		await exited;
		rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	};
	return { send, once, close };
}

async function openPage(chrome, scale) {
	await chrome.send("Page.enable");
	await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: scale, mobile: false });
	const loaded = chrome.once("Page.loadEventFired");
	await chrome.send("Page.navigate", { url: pathToFileURL(join(here, "shepherd-flow.html")).href + "?capture" });
	await loaded;
	await chrome.send("Runtime.evaluate", { expression: "document.fonts.ready.then(() => true)", awaitPromise: true });
	const { result } = await chrome.send("Runtime.evaluate", { expression: "window.__DUR", returnByValue: true });
	if (typeof result.value !== "number") throw new Error("the page did not expose __DUR: check it in a browser for a script error");
	return result.value;
}

async function shot(chrome, t, file) {
	const r = await chrome.send("Runtime.evaluate", { expression: `window.__render(${t}); true`, returnByValue: true });
	if (r.exceptionDetails) throw new Error(`render(${t}) threw: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
	const { data } = await chrome.send("Page.captureScreenshot", { format: "png" });
	writeFileSync(file, Buffer.from(data, "base64"));
}

function ffmpeg(args) {
	const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" });
	if (r.status !== 0) throw new Error("ffmpeg failed: ffmpeg " + args.join(" "));
}

const chrome = await launch();
try {
	mkdirSync(opt.out, { recursive: true });
	if (opt.stills) {
		await openPage(chrome, 1);
		for (const t of String(opt.stills).split(",").map(Number)) {
			const file = join(opt.work ?? opt.out, `still-${t.toFixed(2)}.png`);
			await shot(chrome, t, file);
			console.log(file);
		}
	} else {
		const want = (k) => !opt.only || opt.only.split(",").includes(k);
		if (want("png")) {
			await openPage(chrome, 2);
			const file = join(opt.out, "shepherd-flow.png");
			await shot(chrome, opt.poster, file);
			console.log(file);
		}
		if (want("gif") || want("mp4")) {
			const dur = await openPage(chrome, opt.scale);
			const work = opt.work ?? mkdtempSync(join(tmpdir(), "shepherd-frames-"));
			mkdirSync(work, { recursive: true });
			const frames = Math.round((dur / opt.speed) * opt.fps);
			const started = Date.now();
			for (let i = 0; i < frames; i++) {
				await shot(chrome, (i / opt.fps) * opt.speed, join(work, `f${String(i).padStart(5, "0")}.png`));
				if (i % 60 === 59 || i === frames - 1) process.stdout.write(`\rframes ${i + 1}/${frames} (${((Date.now() - started) / 1000).toFixed(0)}s)`);
			}
			process.stdout.write("\n");
			const input = ["-framerate", String(opt.fps), "-i", join(work, "f%05d.png")];
			if (want("mp4")) {
				const file = join(opt.out, "shepherd-flow.mp4");
				ffmpeg([...input, "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", file]);
				console.log(file);
			}
			if (want("gif")) {
				// One palette for the whole loop keeps colours steady; ordered dithering and
				// rectangle diffs keep unchanged pixels identical between frames, so the file stays small.
				const file = join(opt.out, "shepherd-flow.gif");
				const vf = `fps=${opt["gif-fps"]},scale=${opt["gif-width"]}:-1:flags=lanczos,split[a][b];` +
					"[a]palettegen=max_colors=192:stats_mode=full[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle";
				ffmpeg([...input, "-vf", vf, "-loop", "0", file]);
				console.log(file);
			}
			if (!opt.work) rmSync(work, { recursive: true, force: true });
		}
	}
} finally {
	await chrome.close();
}
