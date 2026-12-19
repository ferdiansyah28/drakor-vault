import { fetchAsianwikiPage, parseJsonBody } from "../_asianwiki.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  const body = parseJsonBody(req);
  const urlOrSlug = String(body.url || body.query || "").trim();

  if (!urlOrSlug) {
    return res.status(400).json({ error: "URL atau judul AsianWiki wajib diisi." });
  }

  try {
    const info = await fetchAsianwikiPage(urlOrSlug);
    return res.status(200).json(info);
  } catch (err) {
    const status = err.status || 502;
    return res.status(status).json({ error: err.message || "Gagal mengambil data dari AsianWiki." });
  }
}
