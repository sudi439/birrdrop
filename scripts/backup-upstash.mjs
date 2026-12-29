#!/usr/bin/env node
/**
 * Strictly READ-ONLY Upstash Redis backup script for BirrDrop.
 * Uses a single MGET command (zero SET, DEL, or pipeline writes).
 *
 * Usage:
 *   node scripts/backup-upstash.mjs
 *   node scripts/backup-upstash.mjs --out "C:\Users\you\Backups\birrdrop"
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";

const KEYS = [
  { key: "birrdrop:db:v1", file: "birrdrop-db-v1.json", required: true },
  { key: "birrdrop:catalog", file: "birrdrop-catalog.json", required: true },
  { key: "birrdrop:db:v1:backup", file: "birrdrop-db-v1-backup.json", required: false },
  { key: "birrdrop:catalog:backup", file: "birrdrop-catalog-backup.json", required: false }
];

function parseArgs(argv) {
  let outDir = path.join(os.homedir(), "Backups", "birrdrop");
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out" && argv[i + 1]) {
      outDir = path.resolve(argv[++i]);
    } else if (arg.startsWith("--out=")) {
      outDir = path.resolve(arg.slice("--out=".length));
    }
  }
  return { outDir };
}

function getCommitSha() {
  const fromEnv = String(process.env.GITHUB_SHA || process.env.VERCEL_GIT_COMMIT_SHA || "").trim();
  if (fromEnv) return fromEnv;
  try {
    return execSync("git rev-parse HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString("utf8")
      .trim();
  } catch {
    return null;
  }
}

function parseJsonObject(raw, label) {
  if (raw == null) return null;
  const text = typeof raw === "string" ? raw : JSON.stringify(raw);
  if (!text || !text.trim()) {
    throw new Error(`Key "${label}" returned empty content.`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`Key "${label}" is not valid JSON: ${err?.message || err}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Key "${label}" JSON root is not an object.`);
  }
  return { text, parsed };
}

async function main() {
  const { outDir } = parseArgs(process.argv.slice(2));
  const restUrl = String(process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/+$/, "");
  const restToken = String(process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();

  if (!restUrl || !restToken) {
    console.error(
      "ERROR: UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be set in environment variables."
    );
    process.exit(1);
  }

  // Strictly read-only MGET request (never SET, DEL, or pipeline writes)
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  let res;
  try {
    res = await fetch(restUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${restToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(["MGET", ...KEYS.map((k) => k.key)]),
      signal: controller.signal
    });
  } finally {
    clearTimeout(timeout);
  }

  const rawResp = await res.text();
  let envelope;
  try {
    envelope = JSON.parse(rawResp);
  } catch (err) {
    throw new Error(`Upstash MGET returned non-JSON response (HTTP ${res.status}): ${err?.message || err}`);
  }

  if (!res.ok || !envelope || envelope.error) {
    throw new Error(`Upstash MGET failed: ${envelope?.error || `HTTP ${res.status}`}`);
  }
  if (!Array.isArray(envelope.result) || envelope.result.length !== KEYS.length) {
    throw new Error(`Upstash MGET returned unexpected result length (${envelope.result?.length ?? "none"}).`);
  }

  const parsedEntries = KEYS.map((spec, idx) => {
    const rawVal = envelope.result[idx];
    if (rawVal == null) {
      if (spec.required) {
        throw new Error(`Required Upstash key "${spec.key}" is missing (null). Aborting backup.`);
      }
      return { ...spec, present: false, text: null, parsed: null };
    }
    const { text, parsed } = parseJsonObject(rawVal, spec.key);
    return { ...spec, present: true, text, parsed };
  });

  const stateObj = parsedEntries[0].parsed;
  const catalogObj = parsedEntries[1].parsed;
  const counts = {
    users: Array.isArray(stateObj?.users) ? stateObj.users.length : 0,
    orders: Array.isArray(stateObj?.orders) ? stateObj.orders.length : 0,
    deposits: Array.isArray(stateObj?.deposits) ? stateObj.deposits.length : 0,
    products: Array.isArray(catalogObj?.products) ? catalogObj.products.length : 0
  };

  if (counts.products === 0) {
    throw new Error("Validation failed: birrdrop:catalog contains 0 products. Refusing to write empty backup.");
  }

  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, "-").replace(/-\d{3}Z$/, "Z");
  const snapshotDir = path.join(outDir, stamp);
  fs.mkdirSync(snapshotDir, { recursive: true });

  const files = {};
  for (const entry of parsedEntries) {
    if (!entry.present) {
      files[entry.key] = { present: false, file: null, bytes: 0, sha256: null };
      continue;
    }
    const filePath = path.join(snapshotDir, entry.file);
    fs.writeFileSync(filePath, entry.text, "utf8");
    const bytes = Buffer.byteLength(entry.text, "utf8");
    const sha256 = crypto.createHash("sha256").update(entry.text, "utf8").digest("hex");
    files[entry.key] = { present: true, file: entry.file, bytes, sha256 };
  }

  const manifest = {
    timestamp: now.toISOString(),
    commitSha: getCommitSha(),
    counts,
    files
  };
  fs.writeFileSync(path.join(snapshotDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

  console.log(
    JSON.stringify(
      {
        ok: true,
        snapshotDir,
        ...manifest
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error("Backup failed:", err?.message || err);
  process.exit(1);
});
