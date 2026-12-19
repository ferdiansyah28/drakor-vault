import { parseJsonBody, searchAsianwiki } from "../_asianwiki.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  const body = parseJsonBody(req);
  const query = String(body.query || "").trim();
  const limit = Math.max(1, Math.min(15, Number(body.limit || 8)));
  const mediaHint = body.media_hint || null;

  if (!query) {
    return res.status(400).json({ error: "Masukkan judul drama/film atau URL AsianWiki." });
  }

  try {
    const results = await searchAsianwiki(query, limit, mediaHint);
    return res.status(200).json({ query, results });
  } catch (err) {
    return res.status(502).json({ error: `Gagal mencari di AsianWiki: ${err.message}` });
  }
}
