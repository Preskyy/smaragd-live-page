# Kondolenzveranstaltung – Anmeldung & Livestream

Node.js/Express mit eingebautem SQLite (`node:sqlite`). Benötigt **Node.js ≥ 22.13**.

| Route | Inhalt |
|---|---|
| `/management/` | Infos, Teilnahmebestätigung, Admin-Bereich (Login über „Admin“ oben rechts) |
| `/livestream/` | Reiner Videoplayer mit Wartezustand und automatischem Reconnect |

## Lokal starten

```bash
npm install
cp .env.example .env          # falls noch keine .env existiert
npm run hash-password         # Passwort eingeben -> Ausgabe als ADMIN_PASSWORD_HASH in .env
npm start                     # http://localhost:3000/management/
```

`npm run dev` startet mit automatischem Neustart bei Änderungen.

## STREAM_URL

In der `.env`:

```
STREAM_URL=https://example.com/live/stream.m3u8
```

Unterstützt werden HLS (`.m3u8`), direkte Videodateien (z. B. MP4) und Embed-URLs (YouTube, Vimeo).
Nach einer Änderung den Server neu starten. Geöffnete Livestream-Seiten übernehmen die neue URL
beim nächsten Verbindungsversuch automatisch (alle 10 Sekunden).

## Daten

- Anmeldungen liegen in `data/app.db` (SQLite, nicht im Repo). Gleiche E-Mail = Eintrag wird aktualisiert.
- `.env` (Passwort-Hash) ist ebenfalls nicht im Repo.

## Produktion

Hinter HTTPS (z. B. nginx/Caddy als Reverse-Proxy) in der `.env` setzen:

```
COOKIE_SECURE=true
TRUST_PROXY=true
```
