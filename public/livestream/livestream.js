"use strict";

/*
 * Livestream-Player
 * Die Stream-Quelle wird im Admin-Bereich (/management/) eingetragen und hier über /api/stream geladen.
 *   - YouTube (empfohlen: „nicht gelistet“): Einbettung über youtube-nocookie.com,
 *     erst nach Klick auf „Livestream laden“ (DSGVO Zwei-Klick-Lösung).
 *   - HLS (.m3u8) via hls.js bzw. nativ in Safari, direkte Videodateien (MP4 …).
 *   - Sonstige https-Embeds als iframe (ebenfalls erst nach Klick).
 *
 * Solange keine Quelle eingetragen bzw. erreichbar ist, steht dort „Die Liveübertragung beginnt in Kürze“.
 * Die Seite fragt alle POLL_MS nach und übernimmt neue/geänderte Quellen ohne Neuladen.
 */

const POLL_MS = 10000;
const CONSENT_KEY = "stream-consent";

const player = document.getElementById("player");
const waiting = document.getElementById("waiting");
const consent = document.getElementById("consent");
const consentBtn = document.getElementById("consent-btn");
const video = document.getElementById("video");

let current = null;   // { type, url } der aktuell angezeigten Quelle
let hls = null;
let mediaFailed = false;

/* ---------- Ansichten ---------- */
function show(view) {
  waiting.hidden = view !== "waiting";
  consent.hidden = view !== "consent";
  video.hidden = view !== "video";
}

function removeIframe() {
  player.querySelector("iframe")?.remove();
}

function stopMedia() {
  if (hls) { hls.destroy(); hls = null; }
  if (video.getAttribute("src")) {
    video.removeAttribute("src");
    video.load();
  }
}

function reset() {
  stopMedia();
  removeIframe();
  mediaFailed = false;
}

/* ---------- Einwilligung (nur für Drittanbieter-Embeds) ---------- */
function hasConsent() {
  try { return sessionStorage.getItem(CONSENT_KEY) === "1"; } catch { return false; }
}

consentBtn.addEventListener("click", () => {
  try { sessionStorage.setItem(CONSENT_KEY, "1"); } catch { /* egal */ }
  if (current) mountIframe(current.url);
});

function mountIframe(url) {
  removeIframe();
  const iframe = document.createElement("iframe");
  iframe.src = url;
  iframe.title = "Livestream";
  iframe.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
  iframe.allowFullscreen = true;
  iframe.referrerPolicy = "strict-origin-when-cross-origin";
  show("none");
  player.prepend(iframe);
}

/* ---------- Eigene Videoquellen (HLS / MP4) ---------- */
function tryPlay() {
  const p = video.play();
  if (p && p.catch) p.catch(() => { /* Autoplay blockiert – Start über die Steuerelemente */ });
}

function playMedia(stream) {
  stopMedia();
  mediaFailed = false;
  show("waiting");

  const fail = () => { stopMedia(); mediaFailed = true; show("waiting"); };

  if (stream.type === "hls" && window.Hls && window.Hls.isSupported()) {
    hls = new window.Hls({ lowLatencyMode: true, backBufferLength: 30 });
    hls.on(window.Hls.Events.MANIFEST_PARSED, () => { show("video"); tryPlay(); });
    hls.on(window.Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return;
      if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
      fail();
    });
    hls.loadSource(stream.url);
    hls.attachMedia(video);
    return;
  }

  if (stream.type === "hls" && !video.canPlayType("application/vnd.apple.mpegurl")) { fail(); return; }

  video.onloadedmetadata = () => { show("video"); tryPlay(); };
  video.onerror = fail;
  video.src = stream.url;
  video.load();
}
video.addEventListener("ended", () => { stopMedia(); mediaFailed = true; show("waiting"); });

/* ---------- Abgleich mit dem Server ---------- */
async function fetchStream() {
  const res = await fetch("/api/stream", { cache: "no-store" });
  if (!res.ok) throw new Error(res.status);
  return (await res.json()).stream || null;
}

function apply(stream) {
  const changed = (stream?.url || null) !== (current?.url || null);

  if (!stream) {
    if (changed) reset();
    current = null;
    show("waiting");
    return;
  }

  const isEmbed = stream.type === "youtube" || stream.type === "embed";

  if (changed) {
    reset();
    current = stream;
    if (isEmbed) {
      if (hasConsent()) mountIframe(stream.url);
      else show("consent");
    } else {
      playMedia(stream);
    }
    return;
  }

  // Gleiche Quelle: eigene Streams nach Fehler erneut versuchen (z. B. Stream noch nicht live)
  if (!isEmbed && mediaFailed) playMedia(stream);
}

async function poll() {
  try {
    apply(await fetchStream());
  } catch {
    if (!current) show("waiting"); // Server nicht erreichbar – laufende Wiedergabe nicht unterbrechen
  }
  setTimeout(poll, POLL_MS);
}

/* ---------- Vollbild per Doppelklick (zusätzlich zum Button im Player) ---------- */
video.addEventListener("dblclick", () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (player.requestFullscreen) player.requestFullscreen();
  else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
});

/* ---------- Aktuelle Uhrzeit (zeigt, dass die Seite nicht hängt) ---------- */
const clock = document.getElementById("clock");
const clockFmt = new Intl.DateTimeFormat("de-DE", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Europe/Berlin",
});
function tick() {
  clock.textContent = clockFmt.format(new Date()) + " Uhr";
  setTimeout(tick, 1000 - (Date.now() % 1000));
}
tick();

poll();
