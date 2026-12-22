import express from "express";
import { chromium } from "playwright";

const app = express();
app.use(express.json({ limit: "2mb" }));

const RENDER_KEY = process.env.RENDER_KEY || "";
let browserPromise = null;

function getBrowser() {
  if (!browserPromise) {
    browserPromise = chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"]
    });
  }
  return browserPromise;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

app.get("/health", (req, res) => res.send("ok"));

app.post("/render-pick-png", async (req, res) => {
  if (RENDER_KEY && req.headers["x-render-key"] !== RENDER_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const { date = "", hour = 0, targetProd = 217, rows = [] } = req.body || {};
    const sorted = [...rows].sort((a, b) => Number(b.hourValue) - Number(a.hourValue));

    const trHtml = sorted
      .map((r, idx) => {
        const val = Number(r.hourValue) || 0;
        const pass = val >= Number(targetProd);
        const bg = pass ? "#dcfce7" : val >= Number(targetProd) * 0.7 ? "#fef9c3" : "#fee2e2";
        const color = pass ? "#166534" : val >= Number(targetProd) * 0.7 ? "#854d0e" : "#991b1b";
        const status = pass ? "ĐẠT" : "CHƯA ĐẠT";

        return `
          <tr>
            <td>${idx + 1}</td>
            <td class="left">${escapeHtml(r.name)}</td>
            <td>${Number(r.total) || 0}</td>
            <td style="background:${bg};color:${color};font-weight:700;">${val}</td>
            <td style="background:${bg};color:${color};font-weight:700;">${status}</td>
          </tr>
        `;
      })
      .join("");

    const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body { margin: 0; padding: 18px; font-family: Arial, sans-serif; background: #fff; color: #111827; }
  .title { font-size: 20px; font-weight: 700; margin-bottom: 4px; }
  .meta { font-size: 13px; color: #374151; margin-bottom: 12px; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; }
  th, td { border: 1px solid #d1d5db; padding: 7px 10px; text-align: center; }
  th { background: #1f2937; color: #fff; }
  td.left { text-align: left; font-weight: 600; }
</style>
</head>
<body>
  <div class="title">BÁO CÁO Prod PICK — KHUNG ${escapeHtml(hour)}h</div>
  <div class="meta">Ngày: ${escapeHtml(date)} | KPI: ${escapeHtml(targetProd)} | Số HC có SL: ${sorted.length}</div>
  <table>
    <thead>
      <tr>
        <th>#</th>
        <th style="text-align:left;">Name</th>
        <th>Tổng</th>
        <th>Giờ ${escapeHtml(hour)}h</th>
        <th>Trạng thái</th>
      </tr>
    </thead>
    <tbody>
      ${trHtml || `<tr><td colspan="5">Không có dữ liệu &gt; 0</td></tr>`}
    </tbody>
  </table>
</body>
</html>`;

    const browser = await getBrowser();
    const page = await browser.newPage({ viewport: { width: 780, height: 420 } });
    await page.setContent(html, { waitUntil: "networkidle" });
    const body = await page.$("body");
    const pngBuffer = await body.screenshot({ type: "png" });
    await page.close();

    res.setHeader("Content-Type", "image/png");
    res.send(pngBuffer);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: String(err) });
  }
});

const port = process.env.PORT || 8080;
app.listen(port, () => console.log("Listening on :" + port));
