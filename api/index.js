const server = require("../server");

module.exports = async (req, res) => {
  await server.ensureInitialized();
  const rawUrl = req.url || "/";
  const original = req.headers["x-vercel-original-url"] || req.headers["x-invoke-path"] || rawUrl;
  const normalized = original.startsWith("/api/") ? original : `/api${original.startsWith("/") ? "" : "/"}${original}`;
  req.url = normalized.includes("?") ? normalized : `${normalized}${rawUrl.includes("?") ? rawUrl.slice(rawUrl.indexOf("?")) : ""}`;
  await server.handleVercelRequest(req, res);
};
