// Copia externa minima de orbit.db en Supabase Storage (bucket privado).
// Sin variables de entorno no hace nada. La service key solo vive en Render.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const clean = (v) => String(v || "").replace(/[^\x21-\x7E]/g, "");
const url = clean(process.env.SUPABASE_URL).replace(/\/rest\/v1\/?$/, "").replace(/\/$/, "");
const key = clean(process.env.SUPABASE_SERVICE_ROLE_KEY);
const bucket = clean(process.env.SUPABASE_DB_BUCKET) || "chamacorbit-db";
const enabled = Boolean(url && key && bucket);
const objectUrl = `${url}/storage/v1/object/${encodeURIComponent(bucket)}/orbit.db`;
const headers = key.startsWith("sb_secret_") ? { apikey: key } : { apikey: key, authorization: `Bearer ${key}` };

export async function restoreDbFromSupabase(dbPath) {
  if (!enabled) return false;
  try {
    if (existsSync(dbPath) && statSync(dbPath).size > 0) return false;
    const response = await fetch(objectUrl, { headers });
    if (response.status === 404) { console.log("[db-backup] sin copia previa"); return false; }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length < 100 || body.subarray(0, 15).toString() !== "SQLite format 3") throw new Error("copia invalida");
    mkdirSync(dirname(dbPath), { recursive: true });
    const tmp = `${dbPath}.restore`;
    writeFileSync(tmp, body);
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
    renameSync(tmp, dbPath);
    console.log(`[db-backup] cuentas restauradas (${body.length} bytes)`);
    return true;
  } catch (error) {
    console.error("[db-backup] no se pudo restaurar:", error?.message || error);
    return false;
  }
}

let started = false;
let lastHash = "";
export function startDbBackup(rawDb, dbPath) {
  if (!enabled || started) return;
  started = true;
  const snapshot = join(dirname(dbPath), "orbit-backup.db");
  const upload = async () => {
    try {
      rmSync(snapshot, { force: true });
      rawDb.exec(`VACUUM INTO '${snapshot.replace(/'/g, "''")}'`);
      const body = readFileSync(snapshot);
      const hash = createHash("sha256").update(body).digest("hex");
      if (hash === lastHash) return;
      const response = await fetch(objectUrl, {
        method: "PUT",
        headers: { ...headers, "content-type": "application/octet-stream", "x-upsert": "true" },
        body,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      lastHash = hash;
      console.log(`[db-backup] copia subida (${body.length} bytes)`);
    } catch (error) {
      console.error("[db-backup] no se pudo subir:", error?.message || error);
    }
  };
  setTimeout(upload, 10_000).unref?.();
  setInterval(upload, 60_000).unref?.();
}
