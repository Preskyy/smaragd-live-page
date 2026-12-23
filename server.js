import express from "express";
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nodemailer from "nodemailer";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* ---------- Konfiguration (.env) ---------- */
try { process.loadEnvFile(path.join(__dirname, ".env")); } catch { /* keine .env vorhanden */ }

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_USER = process.env.ADMIN_USER || "Administrator";
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH || "";
const ENV_STREAM_URL = (process.env.STREAM_URL || "").trim();
const COOKIE_SECURE = process.env.COOKIE_SECURE === "true";
const SESSION_HOURS = 8;
const COOKIE_NAME = "sid";

// Mailversand (Rundmail an alle Zusagen)
const SMTP_HOST = (process.env.SMTP_HOST || "").trim();
const SMTP_PORT = Number(process.env.SMTP_PORT) || 587;
const SMTP_USER = (process.env.SMTP_USER || "").trim();
const SMTP_PASS = process.env.SMTP_PASS || "";
const MAIL_FROM = (process.env.MAIL_FROM || "").trim();
const MAIL_REPLY_TO = (process.env.MAIL_REPLY_TO || "").trim();
const MAIL_DELAY_MS = Math.max(0, Number(process.env.MAIL_DELAY_MS) || 400);

if (!ADMIN_PASSWORD_HASH) {
  console.warn("⚠  ADMIN_PASSWORD_HASH fehlt in .env – Admin-Login ist deaktiviert. (npm run hash-password)");
}

/* ---------- Datenbank ---------- */
const dataDir = path.join(__dirname, "data");
fs.mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, "app.db"));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS rsvps (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    attending  INTEGER NOT NULL CHECK (attending IN (0, 1)),
    name       TEXT    NOT NULL,
    email      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT    NOT NULL,
    updated_at TEXT    NOT NULL
  );
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS mail_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id     TEXT    NOT NULL,
    kind       TEXT    NOT NULL,
    email      TEXT    NOT NULL,
    subject    TEXT    NOT NULL,
    ok         INTEGER NOT NULL,
    error      TEXT,
    sent_at    TEXT    NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  );
`);

// Organisatorische Felder (nur für Admins) – bestehende Datenbanken werden ergänzt
const ORG_COLUMNS = {
  parking:    "INTEGER NOT NULL DEFAULT 0",
  placement:  "TEXT NOT NULL DEFAULT ''",
  misc1:      "TEXT NOT NULL DEFAULT ''",
  misc2:      "TEXT NOT NULL DEFAULT ''",
  misc3_flag: "INTEGER NOT NULL DEFAULT 0",
};
{
  const existing = new Set(db.prepare("PRAGMA table_info(rsvps)").all().map((c) => c.name));
  for (const [col, def] of Object.entries(ORG_COLUMNS)) {
    if (!existing.has(col)) db.exec(`ALTER TABLE rsvps ADD COLUMN ${col} ${def}`);
  }
}

const q = {
  all: db.prepare("SELECT * FROM rsvps ORDER BY created_at DESC, id DESC"),
  get: db.prepare("SELECT * FROM rsvps WHERE id = ?"),
  byEmail: db.prepare("SELECT * FROM rsvps WHERE email = ?"),
  insert: db.prepare("INSERT INTO rsvps (attending, name, email, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"),
  update: db.prepare("UPDATE rsvps SET attending = ?, name = ?, email = ?, updated_at = ? WHERE id = ?"),
  adminInsert: db.prepare(
    `INSERT INTO rsvps (attending, name, email, parking, placement, misc1, misc2, misc3_flag, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ),
  adminUpdate: db.prepare(
    `UPDATE rsvps SET attending = ?, name = ?, email = ?, parking = ?, placement = ?, misc1 = ?, misc2 = ?, misc3_flag = ?,
     updated_at = ? WHERE id = ?`
  ),
  remove: db.prepare("DELETE FROM rsvps WHERE id = ?"),
  sessionAdd: db.prepare("INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)"),
  sessionGet: db.prepare("SELECT expires_at FROM sessions WHERE token_hash = ?"),
  sessionDel: db.prepare("DELETE FROM sessions WHERE token_hash = ?"),
  sessionPurge: db.prepare("DELETE FROM sessions WHERE expires_at < ?"),
  settingGet: db.prepare("SELECT value FROM settings WHERE key = ?"),
  settingSet: db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"),
  settingDel: db.prepare("DELETE FROM settings WHERE key = ?"),
};

/* ---------- Stream-Quelle ---------- */
// Erkennt YouTube-Links in allen gängigen Formen (oder eine reine Video-ID)
function youTubeId(input) {
  const s = String(input).trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  let u;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, "");
  if (host === "youtu.be") return u.pathname.slice(1, 12) || null;
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.searchParams.get("v")) return u.searchParams.get("v");
    const m = u.pathname.match(/^\/(?:live|embed|shorts|v)\/([A-Za-z0-9_-]{11})/);
    if (m) return m[1];
  }
  return null;
}

// Liefert die normalisierte Stream-Beschreibung oder einen Fehler
function parseStream(input) {
  const raw = String(input ?? "").trim();
  if (!raw) return { stream: null };
  if (raw.length > 2048) return { error: "Die URL ist zu lang." };

  const id = youTubeId(raw);
  if (id && /^[A-Za-z0-9_-]{11}$/.test(id)) {
    return { stream: { type: "youtube", id, source: raw } };
  }
  if (/youtu\.?be/i.test(raw)) {
    return { error: "Das sieht nach einem YouTube-Link aus, aber die Video-ID wurde nicht erkannt." };
  }
  let u;
  try { u = new URL(raw); } catch { return { error: "Bitte einen gültigen Link eingeben (https://…)." }; }
  if (u.protocol !== "https:") return { error: "Der Link muss mit https:// beginnen." };
  const type = /\.m3u8$/i.test(u.pathname) ? "hls" : /\.(mp4|webm|mov)$/i.test(u.pathname) ? "video" : "embed";
  return { stream: { type, url: u.toString(), source: raw } };
}

function currentStream() {
  const row = q.settingGet.get("stream");
  if (row) {
    try { return JSON.parse(row.value); } catch { /* ungültig -> Fallback */ }
  }
  return parseStream(ENV_STREAM_URL).stream || null;
}

function publicStream(s) {
  if (!s) return null;
  if (s.type === "youtube") {
    const params = new URLSearchParams({ autoplay: "1", rel: "0", modestbranding: "1", playsinline: "1" });
    return { type: "youtube", url: `https://www.youtube-nocookie.com/embed/${s.id}?${params}` };
  }
  return { type: s.type, url: s.url };
}

const toDto = (r) => ({
  id: r.id,
  attending: r.attending === 1,
  name: r.name,
  email: r.email,
  parking: r.parking === 1,
  placement: r.placement ?? "",
  misc1: r.misc1 ?? "",
  misc2: r.misc2 ?? "",
  misc3: r.misc3_flag === 1,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/* ---------- Validierung ---------- */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function validateEntry(body) {
  const errors = {};
  const attending = body?.attending;
  const name = String(body?.name ?? "").trim().replace(/\s+/g, " ");
  const email = String(body?.email ?? "").trim().toLowerCase();

  if (attending !== "yes" && attending !== "no") errors.attending = "Bitte wählen Sie eine Option.";
  if (name.length < 2 || name.length > 120) errors.name = "Bitte geben Sie Ihren Vor- und Nachnamen ein.";
  if (!EMAIL_RE.test(email) || email.length > 254) errors.email = "Bitte geben Sie eine gültige E-Mail-Adresse ein.";

  return { errors, value: { attending: attending === "yes" ? 1 : 0, name, email } };
}

// Organisatorische Felder – werden ausschließlich über die Admin-API gesetzt
function validateOrg(body) {
  const errors = {};
  const text = (key, label) => {
    const v = String(body?.[key] ?? "").trim();
    if (v.length > 500) errors[key] = `${label}: maximal 500 Zeichen.`;
    return v;
  };
  const value = {
    parking: body?.parking === true ? 1 : 0,
    placement: text("placement", "Platzierung"),
    misc1: text("misc1", "Sonstiges 1"),
    misc2: text("misc2", "Sonstiges 2"),
    misc3: body?.misc3 === true ? 1 : 0,
  };
  return { errors, value };
}

function validateAdminEntry(body) {
  const a = validateEntry(body);
  const b = validateOrg(body);
  return { errors: { ...a.errors, ...b.errors }, value: { ...a.value, ...b.value } };
}

const orgArgs = (v) => [v.parking, v.placement, v.misc1, v.misc2, v.misc3];

/* ---------- Passwort & Sessions ---------- */
// Format: scrypt$<salt hex>$<hash hex>
function verifyPassword(password, stored) {
  // Trenner ":" (aktuell) oder "$" (älteres Format)
  const [algo, saltHex, hashHex] = String(stored).split(/[:$]/);
  if (algo !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, "hex"), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

const hashToken = (t) => crypto.createHash("sha256").update(t).digest("hex");

function readCookie(req, name) {
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

function setSessionCookie(res, token, maxAgeSec) {
  const attrs = [
    `${COOKIE_NAME}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAgeSec}`,
  ];
  if (COOKIE_SECURE) attrs.push("Secure");
  res.setHeader("Set-Cookie", attrs.join("; "));
}

function isAuthenticated(req) {
  const token = readCookie(req, COOKIE_NAME);
  if (!token) return false;
  const row = q.sessionGet.get(hashToken(token));
  return !!row && row.expires_at > Date.now();
}

function requireAdmin(req, res, next) {
  if (!isAuthenticated(req)) return res.status(401).json({ error: "Nicht angemeldet." });
  next();
}

setInterval(() => q.sessionPurge.run(Date.now()), 60 * 60 * 1000).unref();

/* ---------- Einfaches Rate-Limiting (In-Memory) ---------- */
function rateLimit({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  }, windowMs).unref();

  return {
    check(key) {
      const now = Date.now();
      const entry = hits.get(key);
      if (!entry || entry.reset < now) return true;
      return entry.count < max;
    },
    hit(key) {
      const now = Date.now();
      const entry = hits.get(key);
      if (!entry || entry.reset < now) hits.set(key, { count: 1, reset: now + windowMs });
      else entry.count++;
    },
    clear(key) { hits.delete(key); },
  };
}

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 5 });
const rsvpLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 20 });

/* ---------- App ---------- */
const app = express();
app.disable("x-powered-by");
if (process.env.TRUST_PROXY === "true") app.set("trust proxy", 1);

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "media-src 'self' https: blob:",
      "connect-src 'self' https:",
      "frame-src https:",
      "worker-src 'self' blob:",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; ")
  );
  next();
});

app.use(express.json({ limit: "10kb" }));

// Schutz gegen Cross-Site-Requests: schreibende API-Aufrufe nur als JSON und von derselben Origin.
app.use("/api", (req, res, next) => {
  if (req.method === "GET") return next();
  if (!req.is("application/json")) return res.status(415).json({ error: "JSON erwartet." });
  const origin = req.headers.origin;
  let originHost = null;
  try { originHost = origin ? new URL(origin).host : null; } catch { originHost = "invalid"; }
  if (origin && originHost !== req.headers.host) {
    return res.status(403).json({ error: "Ungültige Herkunft." });
  }
  next();
});

/* Öffentlich: Teilnahmebestätigung */
app.post("/api/rsvp", (req, res) => {
  const ip = req.ip;
  if (!rsvpLimiter.check(ip)) return res.status(429).json({ error: "Zu viele Anfragen. Bitte später erneut versuchen." });
  rsvpLimiter.hit(ip);

  // Honeypot: Bots füllen das versteckte Feld aus – Erfolg vortäuschen, nichts speichern.
  if (req.body?.website) return res.status(201).json({ ok: true });

  if (req.body?.privacy !== true) {
    return res.status(400).json({ errors: { privacy: "Bitte bestätigen Sie den Datenschutzhinweis." } });
  }

  const { errors, value } = validateEntry(req.body);
  if (Object.keys(errors).length) return res.status(400).json({ errors });

  const now = new Date().toISOString();
  const existing = q.byEmail.get(value.email);
  if (existing) {
    q.update.run(value.attending, value.name, value.email, now, existing.id);
    return res.status(200).json({ ok: true, updated: true });
  }
  q.insert.run(value.attending, value.name, value.email, now, now);
  res.status(201).json({ ok: true, updated: false });
});

/* Öffentlich: Stream-Konfiguration */
app.get("/api/stream", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ stream: publicStream(currentStream()) });
});

/* Admin: Login / Logout / Session */
app.post("/api/admin/login", (req, res) => {
  const ip = req.ip;
  if (!loginLimiter.check(ip)) {
    return res.status(429).json({ error: "Zu viele Fehlversuche. Bitte in 15 Minuten erneut versuchen." });
  }
  const { username, password } = req.body || {};
  const ok =
    ADMIN_PASSWORD_HASH &&
    safeEqual(username ?? "", ADMIN_USER) &&
    verifyPassword(password ?? "", ADMIN_PASSWORD_HASH);

  if (!ok) {
    loginLimiter.hit(ip);
    return res.status(401).json({ error: "Benutzername oder Passwort ist falsch." });
  }

  loginLimiter.clear(ip);
  const token = crypto.randomBytes(32).toString("base64url");
  q.sessionAdd.run(hashToken(token), Date.now() + SESSION_HOURS * 3600 * 1000);
  setSessionCookie(res, token, SESSION_HOURS * 3600);
  res.json({ ok: true });
});

app.post("/api/admin/logout", (req, res) => {
  const token = readCookie(req, COOKIE_NAME);
  if (token) q.sessionDel.run(hashToken(token));
  setSessionCookie(res, "", 0);
  res.json({ ok: true });
});

app.get("/api/admin/session", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ authenticated: isAuthenticated(req) });
});

/* Admin: CRUD */
app.use("/api/admin/rsvps", requireAdmin, (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

app.get("/api/admin/rsvps", (req, res) => {
  res.json(q.all.all().map(toDto));
});

app.post("/api/admin/rsvps", (req, res) => {
  const { errors, value } = validateAdminEntry(req.body);
  if (Object.keys(errors).length) return res.status(400).json({ errors });
  if (q.byEmail.get(value.email)) {
    return res.status(409).json({ errors: { email: "Diese E-Mail-Adresse ist bereits eingetragen." } });
  }
  const now = new Date().toISOString();
  const info = q.adminInsert.run(value.attending, value.name, value.email, ...orgArgs(value), now, now);
  res.status(201).json(toDto(q.get.get(info.lastInsertRowid)));
});

app.put("/api/admin/rsvps/:id", (req, res) => {
  const id = Number(req.params.id);
  const current = q.get.get(id);
  if (!current) return res.status(404).json({ error: "Eintrag nicht gefunden." });

  const { errors, value } = validateAdminEntry(req.body);
  if (Object.keys(errors).length) return res.status(400).json({ errors });
  const clash = q.byEmail.get(value.email);
  if (clash && clash.id !== id) {
    return res.status(409).json({ errors: { email: "Diese E-Mail-Adresse ist bereits eingetragen." } });
  }
  q.adminUpdate.run(value.attending, value.name, value.email, ...orgArgs(value), new Date().toISOString(), id);
  res.json(toDto(q.get.get(id)));
});

app.delete("/api/admin/rsvps/:id", (req, res) => {
  const info = q.remove.run(Number(req.params.id));
  if (!info.changes) return res.status(404).json({ error: "Eintrag nicht gefunden." });
  res.status(204).end();
});

/* Admin: Livestream-URL */
app.get("/api/admin/stream", requireAdmin, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const s = currentStream();
  res.json({ source: s?.source ?? "", type: s?.type ?? null, embed: publicStream(s)?.url ?? null });
});

app.put("/api/admin/stream", requireAdmin, (req, res) => {
  const { stream, error } = parseStream(req.body?.url);
  if (error) return res.status(400).json({ error });
  if (stream) q.settingSet.run("stream", JSON.stringify(stream));
  else q.settingSet.run("stream", "null"); // bewusst leer – auch eine evtl. .env-URL wird ignoriert
  console.log(`[stream] ${stream ? `${stream.type}: ${stream.source}` : "entfernt"}`);
  res.json({ source: stream?.source ?? "", type: stream?.type ?? null, embed: publicStream(stream)?.url ?? null });
});

app.get("/api/admin/export.csv", requireAdmin, (req, res) => {
  // Schutz vor Formel-Injection in Excel
  const cell = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const fmt = (iso) => new Date(iso).toLocaleString("de-DE", { timeZone: "Europe/Berlin" });
  const yn = (v) => (v === 1 ? "Ja" : "Nein");
  const header = ["Status", "Vor- und Nachname", "E-Mail", "Parkschein", "Platzierung", "Sonstiges 1", "Sonstiges 2", "Sonstiges 3", "Zeitstempel"];
  const lines = [header.map(cell).join(";")];
  for (const r of q.all.all()) {
    lines.push(
      [yn(r.attending), r.name, r.email, yn(r.parking), r.placement, r.misc1, r.misc2, yn(r.misc3_flag), fmt(r.created_at)]
        .map(cell)
        .join(";")
    );
  }
  const date = new Date().toISOString().slice(0, 10);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="teilnehmer-${date}.csv"`);
  res.setHeader("Cache-Control", "no-store");
  res.send("\uFEFF" + lines.join("\r\n"));
});

/* Admin: Rundmail an alle Zusagen – jede Mail einzeln und personalisiert */
const mailer = SMTP_HOST && MAIL_FROM
  ? nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_PORT === 465,
      requireTLS: SMTP_PORT !== 465, // Zugangsdaten nie unverschlüsselt senden (STARTTLS erzwingen)
      auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
      pool: true,
      maxConnections: 1,
    })
  : null;

const mailQ = {
  recipients: db.prepare("SELECT id, name, email FROM rsvps WHERE attending = 1 ORDER BY name COLLATE NOCASE, id"),
  log: db.prepare("INSERT INTO mail_log (job_id, kind, email, subject, ok, error, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)"),
};

// [NAME] -> Nachname: letztes Wort, inkl. Namenszusätzen wie „von“, „van der“, „de“
const NAME_PARTICLES = new Set(["von", "vom", "van", "der", "den", "de", "du", "da", "di", "la", "le", "ten", "ter", "zu", "zum", "zur", "y"]);
function lastName(name) {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  let i = parts.length - 1;
  while (i > 0 && NAME_PARTICLES.has(parts[i - 1].toLowerCase()) && parts[i - 1] === parts[i - 1].toLowerCase()) i--;
  return parts.slice(Math.max(i, 0)).join(" ");
}
const personalize = (text, name) => text.replace(/\[NAME\]/gi, () => lastName(name));

function validateMail(body) {
  const subject = String(body?.subject ?? "").replace(/[\r\n]+/g, " ").trim();
  const text = String(body?.text ?? "").replace(/\r\n?/g, "\n").trim();
  const errors = {};
  if (!subject) errors.subject = "Bitte einen Betreff eingeben.";
  else if (subject.length > 200) errors.subject = "Der Betreff ist zu lang (max. 200 Zeichen).";
  if (!text) errors.text = "Bitte einen Text eingeben.";
  else if (text.length > 20000) errors.text = "Der Text ist zu lang.";
  return { errors, value: { subject, text } };
}

async function sendOne(to, name, { subject, text }) {
  await mailer.sendMail({
    from: MAIL_FROM,
    replyTo: MAIL_REPLY_TO || undefined,
    to,
    subject: personalize(subject, name),
    text: personalize(text, name),
  });
}

let mailJob = null; // { id, total, sent, failed: [{name,email,error}], running, startedAt, finishedAt }

const jobDto = (j) => j && {
  id: j.id, total: j.total, sent: j.sent, failed: j.failed, running: j.running,
  startedAt: j.startedAt, finishedAt: j.finishedAt,
};

async function runMailJob(job, recipients, mail) {
  for (const r of recipients) {
    const now = new Date().toISOString();
    try {
      await sendOne(r.email, r.name, mail);
      job.sent++;
      mailQ.log.run(job.id, "bulk", r.email, mail.subject, 1, null, now);
    } catch (err) {
      const error = String(err?.message || err).slice(0, 300);
      job.failed.push({ name: r.name, email: r.email, error });
      mailQ.log.run(job.id, "bulk", r.email, mail.subject, 0, error, now);
    }
    if (MAIL_DELAY_MS) await new Promise((ok) => setTimeout(ok, MAIL_DELAY_MS));
  }
  job.running = false;
  job.finishedAt = new Date().toISOString();
  console.log(`[mail] Rundmail ${job.id}: ${job.sent}/${job.total} gesendet, ${job.failed.length} Fehler`);
}

app.use("/api/admin/mail", requireAdmin, (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

app.get("/api/admin/mail", (req, res) => {
  res.json({
    configured: !!mailer,
    from: MAIL_FROM || null,
    recipients: mailQ.recipients.all().map((r) => ({ name: r.name, email: r.email, nameValue: lastName(r.name) })),
    job: jobDto(mailJob),
  });
});

app.post("/api/admin/mail/test", async (req, res) => {
  if (!mailer) return res.status(503).json({ error: "Der Mailversand ist noch nicht eingerichtet (SMTP in der .env)." });
  const { errors, value } = validateMail(req.body);
  const to = String(req.body?.to ?? "").trim();
  if (!EMAIL_RE.test(to) || to.length > 254) errors.to = "Bitte eine gültige E-Mail-Adresse eingeben.";
  if (Object.keys(errors).length) return res.status(400).json({ errors });
  const sample = String(req.body?.sampleName ?? "").trim().slice(0, 120) || "Mustermann";
  try {
    await sendOne(to, sample, { subject: `[TEST] ${value.subject}`, text: value.text });
    mailQ.log.run("test", "test", to, value.subject, 1, null, new Date().toISOString());
    res.json({ ok: true });
  } catch (err) {
    const error = String(err?.message || err).slice(0, 300);
    mailQ.log.run("test", "test", to, value.subject, 0, error, new Date().toISOString());
    console.warn(`[mail] Testmail fehlgeschlagen: ${error}`);
    res.status(502).json({ error: `Versand fehlgeschlagen: ${error}` });
  }
});

app.post("/api/admin/mail/send", (req, res) => {
  if (!mailer) return res.status(503).json({ error: "Der Mailversand ist noch nicht eingerichtet (SMTP in der .env)." });
  if (mailJob?.running) return res.status(409).json({ error: "Es läuft bereits ein Versand." });
  const { errors, value } = validateMail(req.body);
  if (Object.keys(errors).length) return res.status(400).json({ errors });

  const recipients = mailQ.recipients.all();
  if (!recipients.length) return res.status(400).json({ error: "Es gibt keine Empfänger mit Status „Ja“." });
  // Schutz: Bestätigt wurde eine bestimmte Anzahl – hat sich die Liste inzwischen geändert, erneut prüfen lassen.
  if (Number(req.body?.expectedCount) !== recipients.length) {
    return res.status(409).json({ error: "Die Empfängerliste hat sich geändert. Bitte erneut prüfen." });
  }

  mailJob = {
    id: crypto.randomUUID(),
    total: recipients.length,
    sent: 0,
    failed: [],
    running: true,
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
  console.log(`[mail] Rundmail ${mailJob.id} gestartet an ${recipients.length} Empfänger: ${value.subject}`);
  runMailJob(mailJob, recipients, value);
  res.status(202).json({ job: jobDto(mailJob) });
});

app.use("/api", (req, res) => res.status(404).json({ error: "Nicht gefunden." }));

/* Statische Dateien */
app.get("/vendor/hls.min.js", (req, res) => {
  res.setHeader("Cache-Control", "public, max-age=604800");
  res.sendFile(path.join(__dirname, "node_modules/hls.js/dist/hls.min.js"));
});
app.get("/", (req, res) => res.redirect(302, "/livestream/"));
// Versteckter Admin-Zugang: gleiche Seite, die Client-Logik zeigt hier Anmeldung bzw. Teilnehmerliste
app.get(/^\/management\/login\/?$/, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.join(__dirname, "public/management/index.html"));
});
app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"], maxAge: "5m" }));
app.use((req, res) => res.status(404).type("text/plain").send("Seite nicht gefunden."));

app.listen(PORT, () => {
  console.log(`✓ Server läuft auf http://localhost:${PORT}`);
  console.log(`  Anmeldung:   http://localhost:${PORT}/management/`);
  console.log(`  Admin:       http://localhost:${PORT}/management/login`);
  console.log(`  Livestream:  http://localhost:${PORT}/livestream/`);
  const s = currentStream();
  console.log(`  Stream:      ${s ? `${s.type} – ${s.source}` : "(nicht gesetzt)"}`);
  console.log(`  Mailversand: ${mailer ? `${SMTP_HOST}:${SMTP_PORT} als ${MAIL_FROM}` : "(nicht eingerichtet)"}`);
});
