// Konsistente Sicherung der SQLite-Datenbank (auch während der Server läuft).
// Aufruf im Container: node scripts/backup.js   – behält die letzten KEEP Sicherungen.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const KEEP = Number(process.env.BACKUP_KEEP) || 30;
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "data", "app.db");
const dir = path.join(root, "data", "backups");

if (!fs.existsSync(src)) { console.log("Keine Datenbank vorhanden – nichts zu sichern."); process.exit(0); }
fs.mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const target = path.join(dir, `app-${stamp}.db`);
const db = new DatabaseSync(src);
db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
db.close();

const count = new DatabaseSync(target, { readOnly: true }).prepare("SELECT COUNT(*) AS n FROM rsvps").get().n;
console.log(`Sicherung: ${path.basename(target)} (${count} Einträge)`);

const files = fs.readdirSync(dir).filter((f) => /^app-.*\.db$/.test(f)).sort();
for (const f of files.slice(0, Math.max(0, files.length - KEEP))) fs.unlinkSync(path.join(dir, f));
