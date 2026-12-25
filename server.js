import express from "express";
import { chromium } from "playwright";

const app = express();
app.use(express.json({ limit: "2mb" }));

const RENDER_KEY = process.env.RENDER_KEY || "";
let browserPromise = null;

async function getBrowser() {
  if (!browserPromise) {
    browserPromise = chromium
      .launch({
        headless: true,
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
          "--disable-gpu"
        ]
      })
      .catch((err) => {
        browserPromise = null;
        throw err;
      });
  }

  const browser = await browserPromise;
  if (!browser.isConnected()) {
    browserPromise = null;
    return getBrowser();
  }
  return browser;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function toSafeNumber(val, fallback = 0) {
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

app.get("/health", (req, res) => res.status(200).send("ok"));

app.post("/render-pick-png", async (req, res) => {
  if (RENDER_KEY && req.headers["x-render-key"] !== RENDER_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  let page = null;

  try {
    const bodyData = req.body && typeof req.body === "object" ? req.body : {};
    const date = String(bodyData.date ?? "");
    const hour = toSafeNumber(bodyData.hour, 0);
    const targetProd = Math.max(0, toSafeNumber(bodyData.targetProd, 217));
    const rawRows = Array.isArray(bodyData.rows) ? bodyData.rows.slice(0, 300) : [];

    const sorted = [...rawRows].sort(
      (a, b) => toSafeNumber(b?.hourValue, 0) - toSafeNumber(a?.hourValue, 0)
    );

    const trHtml = sorted
      .map((r, idx) => {
        const val = toSafeNumber(r?.hourValue, 0);
        const total = toSafeNumber(r?.total, 0);
        const pass = val >= targetProd;

        let bg = "#fee2e2";
        let color = "#991b1b";
        if (pass) {
          bg = "#dcfce7";
          color = "#166534";
        } else if (val >= targetProd * 0.7) {
          bg = "#fef9c3";
          color = "#854d0e";
        }

        const status = pass ? "ĐẠT" : "CHƯA ĐẠT";

        return `
          <tr>
            <td>${idx + 1}</td>
            <td class="left">${escapeHtml(r?.name)}</td>
            <td>${total}</td>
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
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 18px;
    width: 780px;
    font-family: "DejaVu Sans", Arial, sans-serif;
    background: #fff;
    color: #111827;
  }
  .title { font-size: 20px; font-weight: 700; margin-bottom: 4px; }
  .meta { font-size: 13px; color: #374151; margin-bottom: 12px; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; table-layout: fixed; }
  th, td { border: 1px solid #d1d5db; padding: 7px 10px; text-align: center; word-break: break-word; }
  th { background: #1f2937; color: #fff; }
  th:nth-child(1), td:nth-child(1) { width: 56px; }
  th:nth-child(3), td:nth-child(3) { width: 90px; }
  th:nth-child(4), td:nth-child(4) { width: 105px; }
  th:nth-child(5), td:nth-child(5) { width: 115px; }
  td.left { text-align: left; font-weight: 600; }
</style>
</head>
<body>
  <div id="report">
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
  </div>
</body>
</html>`;

    const browser = await getBrowser();
    page = await browser.newPage({ viewport: { width: 780, height: 600 } });
    page.setDefaultTimeout(20000);
    await page.setContent(html, { waitUntil: "domcontentloaded" });

    const reportEl = await page.$("#report");
    const pngBuffer = await reportEl.screenshot({ type: "png" });

    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.send(pngBuffer);
  } catch (err) {
    console.error("Render error:", err);
    res.status(500).json({ error: err?.message || String(err) });
  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }
});

const port = process.env.PORT || 8080;
const server = app.listen(port, () => console.log("Listening on :" + port));

async function shutdown() {
  server.close();
  if (browserPromise) {
    const browser = await browserPromise.catch(() => null);
    if (browser) await browser.close().catch(() => {});
  }
  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
