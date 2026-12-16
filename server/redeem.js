import crypto from "crypto";
import { metric } from "@vercel/functions";
import { loadDb, mutateDb } from "./db.js";
import {
  getGeminiBaseUrl,
  mapGeminiError,
  validateGeminiInputs
} from "./gemini.js";

function deriveEncryptionKey() {
  const seed = String(
    process.env.REDEEM_ENCRYPTION_KEY ||
      process.env.ADMIN_TOKEN ||
      process.env.CHEAPTOOLS_WEBHOOK_SECRET ||
      "birrdrop-redeem-local-key"
  ).trim();
  return crypto.createHash("sha256").update(seed).digest();
}

function encryptCredentials(obj) {
  const iv = crypto.randomBytes(12);
  const key = deriveEncryptionKey();
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = JSON.stringify(obj);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    alg: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    data: enc.toString("base64")
  };
}

function maskEmail(email) {
  const clean = String(email || "").trim();
  const at = clean.indexOf("@");
  if (at <= 1) return clean;
  return `${clean.slice(0, 2)}***${clean.slice(at)}`;
}

function normalizeCode(raw) {
  return String(raw || "").trim();
}

function findMatchingOrder(db, code) {
  const target = normalizeCode(code).toLowerCase();
  if (!target) return null;
  return (
    (db.orders || []).find((o) => {
      const candidates = [o.sdkCode, o.voucherCode, o.cheaptools?.deliveredCode]
        .filter(Boolean)
        .map((c) => String(c).trim().toLowerCase());
      return candidates.includes(target);
    }) || null
  );
}

function findActiveUpstreamGeminiCdk(db, deliveredCode) {
  const cleanDelivered = normalizeCode(deliveredCode);
  if (/^G3M-/i.test(cleanDelivered)) {
    return cleanDelivered;
  }
  const activeEntry = (db.reseller_cdks || []).find(
    (c) => c && c.status === "active" && Number(c.remaining_uses || 0) > 0 && String(c.cdk || "").trim()
  );
  if (activeEntry) return String(activeEntry.cdk).trim();
  const envCdk = String(process.env.GEMINI_3M_CDK || "").trim();
  return envCdk || null;
}

async function submitDirectGeminiActivation({ cdk, orderId, inputs }) {
  const base = getGeminiBaseUrl();
  const idempotencyKey = `birrdrop-redeem-${String(orderId || Date.now()).replace(/[^A-Za-z0-9_-]/g, "")}`.slice(
    0,
    120
  );
  const body = {
    email: inputs.email,
    password: inputs.password,
    verification_method: inputs.verification_method,
    ...(inputs.verification_method === "authenticator"
      ? { secret_key: inputs.secret_key }
      : { backup_code_1: inputs.backup_code_1, backup_code_2: inputs.backup_code_2 })
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${base}/tasks`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cdk}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "Idempotency-Key": idempotencyKey
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return {
      ok: false,
      status: 504,
      data: { error: "upstream_unreachable", message: err?.message || "Upstream unreachable" }
    };
  } finally {
    clearTimeout(timer);
  }
}

async function pollDirectGeminiTaskStatus({ cdk, taskId }) {
  const base = getGeminiBaseUrl();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${base}/batch/status`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cdk}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({ task_ids: [taskId] }),
      signal: controller.signal
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }
    if (!res.ok) return null;
    const list = Array.isArray(data.tasks) ? data.tasks : Array.isArray(data.items) ? data.items : [];
    return list.find((t) => String(t.task_id || t.id) === String(taskId)) || list[0] || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildPublicRedemptionView(redemption, order) {
  return {
    id: redemption.id,
    code: redemption.code,
    orderId: redemption.orderId || order?.id || null,
    productName: redemption.productName || order?.productName || "SDK Activation",
    packageLabel: redemption.packageLabel || order?.packageLabel || "",
    emailMasked: redemption.emailMasked || null,
    verificationMethod: redemption.verificationMethod || null,
    mode: redemption.mode || "queued_admin",
    status: redemption.status || "queued",
    taskId: redemption.taskId || null,
    queuePosition: redemption.queuePosition ?? null,
    queueTotal: redemption.queueTotal ?? null,
    etaMinMinutes: redemption.etaMinMinutes ?? null,
    etaMaxMinutes: redemption.etaMaxMinutes ?? null,
    message: redemption.message || null,
    errorCode: redemption.errorCode || null,
    errorMessage: redemption.errorMessage || null,
    credentialsPurged: !redemption.encryptedCredentials,
    submittedAt: redemption.submittedAt || null,
    completedAt: redemption.completedAt || null,
    updatedAt: redemption.updatedAt || null
  };
}

export function registerRedeemRoutes(app, { wrap, requireAdmin }) {
  app.get(
    "/api/redeem/status",
    wrap(async (req, res) => {
      const code = normalizeCode(req.query?.code);
      if (!code) {
        return res.status(400).json({ ok: false, error: "Activation code is required." });
      }

      const db = await loadDb();
      const order = findMatchingOrder(db, code);
      const existing = (db.redemptions || []).find(
        (r) => r && String(r.code || "").trim().toLowerCase() === code.toLowerCase()
      );

      if (!order && !existing) {
        return res.status(404).json({
          ok: false,
          valid: false,
          error: "SDK Activation Code not found. Verify the code from your BirrDrop Orders tab."
        });
      }

      if (order && order.status === "pending_approval") {
        return res.status(409).json({
          ok: false,
          valid: false,
          error: "This order is still awaiting admin approval before redemption can begin."
        });
      }

      if (order && order.status === "Refunded") {
        return res.status(410).json({
          ok: false,
          valid: false,
          error: "This order was refunded and its activation code is no longer valid."
        });
      }

      // If actively running against upstream Gemini 3M API, poll live progress
      if (
        existing &&
        existing.mode === "direct_gemini_api" &&
        existing.taskId &&
        ["pending", "queued", "processing", "running"].includes(existing.status)
      ) {
        const cdk = findActiveUpstreamGeminiCdk(db, existing.code);
        if (cdk) {
          const liveTask = await pollDirectGeminiTaskStatus({ cdk, taskId: existing.taskId });
          if (liveTask) {
            const liveStatus = String(liveTask.status || "").toLowerCase();
            await mutateDb((draft) => {
              const target = (draft.redemptions || []).find((r) => r.id === existing.id);
              if (!target) return { save: false };
              const nowIso = new Date().toISOString();
              target.queuePosition = liveTask.queue_position ?? target.queuePosition;
              target.queueTotal = liveTask.queue_total ?? target.queueTotal;
              target.etaMinMinutes = liveTask.eta_min_minutes ?? target.etaMinMinutes;
              target.etaMaxMinutes = liveTask.eta_max_minutes ?? target.etaMaxMinutes;
              target.updatedAt = nowIso;

              if (liveStatus === "success" || liveStatus === "completed") {
                target.status = "completed";
                target.completedAt = nowIso;
                target.message = "Activation completed! Your plan is now active on your Google account.";
                delete target.encryptedCredentials;
              } else if (liveStatus === "failed" || liveStatus === "cancelled") {
                target.status = "failed";
                target.errorCode = liveTask.error_code || "activation_failed";
                target.errorMessage = mapGeminiError(liveTask.error_code, liveTask.error_message || liveTask.message);
                delete target.encryptedCredentials;
              } else if (["pending", "queued", "processing", "running"].includes(liveStatus)) {
                target.status = liveStatus === "running" ? "processing" : liveStatus;
              }

              const ord = (draft.orders || []).find((o) => o.id === target.orderId);
              if (ord) {
                ord.redemption = {
                  ...(ord.redemption || {}),
                  status: target.status,
                  updatedAt: nowIso
                };
              }
              return { save: true };
            });
            const refreshedDb = await loadDb({ bypassCache: true });
            const refreshed = (refreshedDb.redemptions || []).find((r) => r.id === existing.id);
            return res.json({
              ok: true,
              valid: true,
              redemption: buildPublicRedemptionView(refreshed, order)
            });
          }
        }
      }

      if (existing) {
        return res.json({
          ok: true,
          valid: true,
          redemption: buildPublicRedemptionView(existing, order)
        });
      }

      return res.json({
        ok: true,
        valid: true,
        status: "ready",
        order: {
          id: order.id,
          productName: order.productName,
          packageLabel: order.packageLabel,
          status: order.status
        },
        redemption: null
      });
    })
  );

  app.post(
    "/api/redeem/submit",
    wrap(async (req, res) => {
      const startedAt = performance.now();
      const body = req.body || {};
      const code = normalizeCode(body.code || body.sdkCode);
      if (!code) {
        return res.status(400).json({ ok: false, error: "SDK Activation Code is required." });
      }

      const validated = validateGeminiInputs(body);
      if (validated.error) {
        return res.status(400).json({ ok: false, error: validated.error });
      }

      const dbSnap = await loadDb({ bypassCache: true });
      const order = findMatchingOrder(dbSnap, code);
      if (!order) {
        return res.status(404).json({
          ok: false,
          error: "Invalid SDK Activation Code. Copy your code directly from your BirrDrop Orders tab."
        });
      }
      if (order.status === "pending_approval") {
        return res.status(409).json({
          ok: false,
          error: "This order is still pending admin approval. Try again once approved."
        });
      }
      if (order.status === "Refunded") {
        return res.status(410).json({
          ok: false,
          error: "This order was refunded and cannot be redeemed."
        });
      }

      const existing = (dbSnap.redemptions || []).find(
        (r) =>
          r &&
          String(r.code || "").trim().toLowerCase() === code.toLowerCase() &&
          ["queued", "pending", "processing", "completed"].includes(r.status)
      );
      if (existing) {
        return res.status(409).json({
          ok: false,
          error:
            existing.status === "completed"
              ? "This SDK Activation Code has already been redeemed."
              : "An activation request for this SDK code is already in progress.",
          redemption: buildPublicRedemptionView(existing, order)
        });
      }

      // Check whether direct upstream Gemini 3M Reseller API submission is available for this code
      const upstreamCdk = findActiveUpstreamGeminiCdk(dbSnap, code);
      let directResult = null;
      if (upstreamCdk && (order.productId === "gemini-pro-3m" || /gemini/i.test(order.productName || ""))) {
        const apiRes = await submitDirectGeminiActivation({
          cdk: upstreamCdk,
          orderId: order.id,
          inputs: validated.data
        });
        if (apiRes.ok && (apiRes.data?.task_id || apiRes.data?.id)) {
          directResult = apiRes.data;
        }
      }

      const nowIso = new Date().toISOString();
      const redemptionId = `RDM-${Date.now()}-${crypto.randomInt(100, 999)}`;

      const saved = await mutateDb((db) => {
        if (!Array.isArray(db.redemptions)) db.redemptions = [];

        const record = directResult
          ? {
              id: redemptionId,
              code,
              orderId: order.id,
              telegramId: String(order.telegramId || ""),
              productName: order.productName,
              packageLabel: order.packageLabel,
              emailMasked: maskEmail(validated.data.email),
              verificationMethod: validated.data.verification_method,
              mode: "direct_gemini_api",
              status: "pending",
              taskId: String(directResult.task_id || directResult.id),
              queuePosition: directResult.queue_position ?? null,
              queueTotal: directResult.queue_total ?? null,
              etaMinMinutes: directResult.eta_min_minutes ?? 3,
              etaMaxMinutes: directResult.eta_max_minutes ?? 15,
              message: "Submitted directly to automated activation queue. Credentials were not stored.",
              errorCode: null,
              errorMessage: null,
              submittedAt: nowIso,
              completedAt: null,
              updatedAt: nowIso
            }
          : {
              id: redemptionId,
              code,
              orderId: order.id,
              telegramId: String(order.telegramId || ""),
              productName: order.productName,
              packageLabel: order.packageLabel,
              emailMasked: maskEmail(validated.data.email),
              verificationMethod: validated.data.verification_method,
              mode: "queued_admin",
              status: "queued",
              taskId: null,
              queuePosition: 1,
              queueTotal:
                (db.redemptions || []).filter((r) => ["queued", "pending", "processing"].includes(r.status)).length +
                1,
              etaMinMinutes: 5,
              etaMaxMinutes: 20,
              message:
                "Activation request queued securely (AES-256-GCM encrypted). Credentials are auto-deleted immediately upon completion or failure.",
              errorCode: null,
              errorMessage: null,
              encryptedCredentials: encryptCredentials(validated.data),
              submittedAt: nowIso,
              completedAt: null,
              updatedAt: nowIso
            };

        // Remove any prior failed redemption attempt for the same code before saving
        db.redemptions = db.redemptions.filter(
          (r) => String(r.code || "").trim().toLowerCase() !== code.toLowerCase()
        );
        db.redemptions.unshift(record);

        const targetOrder = db.orders.find((o) => o.id === order.id);
        if (targetOrder) {
          targetOrder.redemption = {
            id: record.id,
            status: record.status,
            mode: record.mode,
            emailMasked: record.emailMasked,
            submittedAt: nowIso,
            updatedAt: nowIso
          };
        }

        return { save: true, record };
      });

      metric("redeem.submitted", 1, { mode: saved.record.mode });
      metric("redeem.duration_ms", performance.now() - startedAt);

      return res.status(201).json({
        ok: true,
        redemption: buildPublicRedemptionView(saved.record, order)
      });
    })
  );

  // Admin redemption queue inspection & completion (auto-wipes encrypted credentials!)
  app.get(
    "/api/admin/redemptions",
    requireAdmin,
    wrap(async (_req, res) => {
      const db = await loadDb();
      const orderById = new Map((db.orders || []).map((o) => [o.id, o]));
      const list = (db.redemptions || []).map((r) =>
        buildPublicRedemptionView(r, orderById.get(r.orderId))
      );
      return res.json({ ok: true, count: list.length, redemptions: list });
    })
  );

  app.post(
    "/api/admin/redemptions/:id/complete",
    requireAdmin,
    wrap(async (req, res) => {
      const note = String(req.body?.message || req.body?.note || "").trim();
      const out = await mutateDb((db) => {
        const target = (db.redemptions || []).find((r) => r.id === req.params.id);
        if (!target) return { save: false, status: 404, error: "Redemption request not found." };
        const nowIso = new Date().toISOString();
        target.status = "completed";
        target.completedAt = nowIso;
        target.updatedAt = nowIso;
        target.message = note || "Activation completed! Your account plan is now active.";
        // Permanently delete encrypted credentials upon completion
        delete target.encryptedCredentials;

        const ord = (db.orders || []).find((o) => o.id === target.orderId);
        if (ord) {
          ord.redemption = { ...(ord.redemption || {}), status: "completed", completedAt: nowIso, updatedAt: nowIso };
        }
        return { save: true, target, ord };
      });
      if (out.error) return res.status(out.status).json({ ok: false, error: out.error });
      return res.json({ ok: true, redemption: buildPublicRedemptionView(out.target, out.ord) });
    })
  );

  app.post(
    "/api/admin/redemptions/:id/fail",
    requireAdmin,
    wrap(async (req, res) => {
      const reason = String(req.body?.reason || req.body?.message || "").trim();
      const out = await mutateDb((db) => {
        const target = (db.redemptions || []).find((r) => r.id === req.params.id);
        if (!target) return { save: false, status: 404, error: "Redemption request not found." };
        const nowIso = new Date().toISOString();
        target.status = "failed";
        target.updatedAt = nowIso;
        target.errorCode = "activation_failed";
        target.errorMessage =
          reason || "Activation failed — please double-check your Google password/2FA and re-submit using your SDK code.";
        // Permanently delete encrypted credentials upon failure
        delete target.encryptedCredentials;

        const ord = (db.orders || []).find((o) => o.id === target.orderId);
        if (ord) {
          ord.redemption = { ...(ord.redemption || {}), status: "failed", updatedAt: nowIso };
        }
        return { save: true, target, ord };
      });
      if (out.error) return res.status(out.status).json({ ok: false, error: out.error });
      return res.json({ ok: true, redemption: buildPublicRedemptionView(out.target, out.ord) });
    })
  );
}
