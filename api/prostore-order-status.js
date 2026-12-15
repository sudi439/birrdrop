import { handleProstoreOrderStatus } from "../server/prostore.js";

export default async function handler(req, res) {
  return handleProstoreOrderStatus(req, res);
}
