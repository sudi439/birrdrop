import crypto from "crypto";
import { handleProstoreOrder } from "../server/prostore.js";

function isAdminRequest(req) {
  const expected = String(process.env.ADMIN_TOKEN || "").trim();
  if (!expected) return false;
  const header = String(req.headers?.authorization || "");
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!given) return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  return handleProstoreOrder(req, res, { isAdminRequest });
}
