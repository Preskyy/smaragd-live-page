# Kondolenzveranstaltung – Anmeldung & Livestream

Node.js/Express mit eingebautem SQLite (`node:sqlite`). Benötigt **Node.js ≥ 22.13**.

| Route | Inhalt |
|---|---|
| `/management/` | Infos und Teilnahmebestätigung (öffentlich, ohne Admin-Zugang) |
| `/management/login` | Admin-Anmeldung und Teilnehmerliste (nicht verlinkt) |
| `/livestream/` | Reiner Videoplayer mit Wartezustand und automatischer Aktualisierung |

## Livestream-Link eintragen (am Veranstaltungstag)

1. `/management/login` öffnen → anmelden.
2. Im Feld **Livestream** den YouTube-Link einfügen und **Speichern**.
   Akzeptiert werden alle gängigen Formen (`youtube.com/live/…`, `watch?v=…`, `youtu.be/…`, Video-ID)
   sowie HLS (`.m3u8`) und MP4.
3. Offene Livestream-Seiten übernehmen den Link innerhalb von 10 Sekunden – kein Neuladen nötig.

YouTube-Videos müssen **„Nicht gelistet“** sein („Privat“ lässt sich nicht einbetten).
Sie werden über `youtube-nocookie.com` und erst nach Klick auf „Livestream laden“ geladen.

Optional kann ein Standard-Link als `STREAM_URL` in der `.env` stehen; ein im Admin-Bereich
gespeicherter Wert hat Vorrang.

## Rundmail an alle Zusagen

Im Admin-Bereich unter **Rundmail an alle Zusagen**: Betreff und Text eingeben, `[NAME]` wird pro
Empfänger durch den Nachnamen ersetzt (inkl. Zusätzen wie „von“). Ablauf: Testmail an eine beliebige
Adresse → **Prüfen** (Vorschau und Empfängerliste) → **Senden** → Sicherheitsabfrage. Jede Mail geht
einzeln an genau einen Empfänger mit Status „Ja“. Jeder Versand wird in der Tabelle `mail_log` protokolliert.

Voraussetzung: SMTP-Zugang in der `.env` (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`,
optional `MAIL_REPLY_TO`), danach Container neu starten.

Produktiv läuft der Versand über **Resend** (`smtp.resend.com`, Benutzer `resend`, Passwort = API-Key,
Absender-Domain `notify.smaragdmedia.tv`). Wichtig: Hetzner sperrt ausgehend Port 465 – daher **Port 587**.

## Lokal starten

```bash
npm install
cp .env.example .env          # falls noch keine .env existiert
npm run hash-password         # Passwort eingeben -> Ausgabe als ADMIN_PASSWORD_HASH in .env
npm start                     # http://localhost:3000/management/
```

## Produktion (Hetzner)

Läuft als Docker-Container `smaragd_live` in `/opt/smaragd-live` hinter dem bestehenden
nginx-proxy + acme-companion (Let's Encrypt). DNS: `live` → CNAME `hub.smaragdmedia.tv`.

Update einspielen:

```bash
rsync -az --exclude node_modules --exclude data --exclude .git --exclude .env ./ root@2.28.75.153:/opt/smaragd-live/
ssh root@2.28.75.153 'cd /opt/smaragd-live && docker compose up -d --build'
```

## Daten & Sicherungen

- Anmeldungen: `/opt/smaragd-live/data/app.db` (SQLite, nicht im Repo).
- Stündliche Sicherung per Cron (`/etc/cron.d/smaragd-live-backup`) nach `data/backups/`, 7 Tage Aufbewahrung.
- Manuell: `docker exec smaragd_live node scripts/backup.js`
- `.env` (Passwort-Hash) ist nicht im Repo.
