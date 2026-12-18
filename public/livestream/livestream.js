"use strict";

/*
 * Livestream-Player
 * Die STREAM_URL wird serverseitig in der .env gesetzt und hier über /api/stream geladen.
 * Unterstützt: HLS (.m3u8, via hls.js bzw. nativ in Safari), direkte Videodateien (MP4 …)
 * und Embed-URLs (YouTube, Vimeo, …) als iframe.
 *
 * Solange der Stream nicht erreichbar ist, wird „Die Liveübertragung beginnt in Kürze“ angezeigt
 * und im Hintergrund alle RETRY_MS erneut versucht – ohne dass jemand neu laden muss.
 */

const RETRY_MS = 10000;

const player = document.getElementById("player");
const video = document.getElementById("video");
const waiting = document.getElementById("waiting");

let hls = null;
let retryTimer = null;
let currentUrl = null;
let live = false;

function showWaiting() {
  live = false;
  waiting.hidden = false;
  video.hidden = true;
}

function showLive() {
  live = true;
  waiting.hidden = true;
  video.hidden = false;
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(start, RETRY_MS);
}

function teardown() {
  if (hls) { hls.destroy(); hls = null; }
  video.removeAttribute("src");
  video.load();
}

function fail() {
  teardown();
  showWaiting();
  scheduleRetry();
}

async function fetchStreamUrl() {
  try {
    const res = await fetch("/api/stream", { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()).url || null;
  } catch {
    return null;
  }
}

const isHls = (url) => /\.m3u8(\?|#|$)/i.test(url);
const isEmbed = (url) => /youtube(-nocookie)?\.com|youtu\.be|vimeo\.com|\/embed\//i.test(url);

function tryPlay() {
  const p = video.play();
  if (p && p.catch) p.catch(() => { /* Autoplay blockiert – Nutzer startet über die Steuerelemente */ });
}

function playHls(url) {
  if (window.Hls && window.Hls.isSupported()) {
    hls = new window.Hls({ lowLatencyMode: true, backBufferLength: 30 });
    hls.on(window.Hls.Events.MANIFEST_PARSED, () => { showLive(); tryPlay(); });
    hls.on(window.Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return;
      // Netzwerkfehler mitten im Stream: einmal selbst erholen, sonst zurück in den Wartezustand
      if (live && data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
        hls.recoverMediaError();
        return;
      }
      fail();
    });
    hls.loadSource(url);
    hls.attachMedia(video);
  } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
    playNative(url); // Safari / iOS
  } else {
    fail();
  }
}

function playNative(url) {
  video.src = url;
  video.load();
}

function playEmbed(url) {
  const iframe = document.createElement("iframe");
  const u = new URL(url);
  if (!u.searchParams.has("autoplay")) u.searchParams.set("autoplay", "1");
  iframe.src = u.toString();
  iframe.title = "Livestream";
  iframe.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
  iframe.allowFullscreen = true;
  iframe.referrerPolicy = "strict-origin-when-cross-origin";
  video.remove();
  waiting.hidden = true;
  player.prepend(iframe);
}

async function start() {
  clearTimeout(retryTimer);
  const url = await fetchStreamUrl();

  if (!url) { showWaiting(); scheduleRetry(); return; }

  if (isEmbed(url)) { playEmbed(url); return; }

  if (url !== currentUrl) teardown();
  currentUrl = url;

  if (isHls(url)) playHls(url);
  else playNative(url);
}

/* Native Video-Events (MP4, Safari-HLS) */
video.addEventListener("loadedmetadata", () => { if (!hls) { showLive(); tryPlay(); } });
video.addEventListener("error", () => { if (!hls && currentUrl) fail(); });
// Stream beendet oder dauerhaft abgerissen -> Wartezustand und erneut versuchen
video.addEventListener("ended", fail);

/* Vollbild per Doppelklick (zusätzlich zum Vollbild-Button im Player) */
video.addEventListener("dblclick", () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (player.requestFullscreen) player.requestFullscreen();
  else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
});

document.addEventListener("DOMContentLoaded", start);
