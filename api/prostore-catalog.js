import { handleProstoreCatalog } from "../server/prostore.js";

export default async function handler(req, res) {
  return handleProstoreCatalog(req, res);
}
