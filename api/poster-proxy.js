import { httpGet } from "./_asianwiki.js";

export default async function handler(req, res) {
  const rawUrl = String(req.query?.url || "").trim();
  if (!rawUrl) {
    return res.status(400).json({ error: "Parameter url wajib diisi." });
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return res.status(400).json({ error: "URL tidak valid." });
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    (host !== "asianwiki.com" && host !== "www.asianwiki.com") ||
    !parsed.pathname.startsWith("/images/")
  ) {
    return res.status(400).json({ error: "Hanya gambar dari asianwiki.com/images/ yang diizinkan." });
  }

  try {
    const { data, contentType } = await httpGet(rawUrl, { binary: true, timeoutMs: 14000 });
    res.setHeader("Content-Type", contentType || "image/jpeg");
    res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=604800");
    return res.status(200).send(data);
  } catch (err) {
    return res.status(502).json({ error: `Gagal memuat poster AsianWiki: ${err.message}` });
  }
}
