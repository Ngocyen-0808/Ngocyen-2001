
import express from "express";
import { chromium } from "playwright";

const app = express();

// Lưu raw body để chuẩn bị xác thực chữ ký SeaTalk ở bước tiếp theo.
app.use(
  express.json({
    limit: "2mb",
    verify: (req, res, buf) => {
      req.rawBody = buf.toString("utf8");
    }
  })
);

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

// ========================================
// 1. HEALTH CHECK
// ========================================

app.get("/health", (req, res) => {
  res.status(200).send("ok");
});

// ========================================
// 2. SEATALK CALLBACK
// ========================================

app.post("/callback", (req, res) => {
  try {
    const body = req.body || {};

    // SeaTalk connection verification
    const challenge =
      body.seatalk_challenge ??
      req.query.seatalk_challenge;

    if (challenge !== undefined && challenge !== null) {
      console.log("SeaTalk callback verification received.");

      return res
        .status(200)
        .type("text/plain")
        .send(String(challenge));
    }

    // Record event structure for the next integration step.
    const eventType =
      body.event_type ||
      body.event ||
      body.type ||
      "UNKNOWN_EVENT";

    console.log("========== SEATALK EVENT ==========");
    console.log("Event type:", eventType);
    console.log("Top-level keys:", Object.keys(body));
    console.log("Event keys:",
      body.event && typeof body.event === "object"
        ? Object.keys(body.event)
        : []
    );
    console.log("===================================");

    // Acknowledge receipt only.
    // Do not execute commands until signature verification is implemented.
    return res.status(200).json({
      success: true,
      received: true
    });

  } catch (err) {
    console.error("SeaTalk callback error:", err);

    return res.status(500).json({
      success: false
    });
  }
});

// ========================================
// 3. RENDER PICK PNG
// ========================================

app.post("/render-pick-png", async (req, res) => {
  if (
    RENDER_KEY &&
    req.headers["x-render-key"] !== RENDER_KEY
  ) {
    return res.status(401).json({
      error: "Unauthorized"
    });
  }

  let page = null;

  try {
    const bodyData =
      req.body && typeof req.body === "object"
        ? req.body
        : {};

    const date = String(bodyData.date ?? "");
    const hour = toSafeNumber(bodyData.hour, 0);

    const targetProd = Math.max(
      0,
      toSafeNumber(bodyData.targetProd, 217)
    );

    const rawRows = Array.isArray(bodyData.rows)
      ? bodyData.rows.slice(0, 300)
      : [];

    const sorted = [...rawRows].sort(
      (a, b) =>
        toSafeNumber(b?.hourValue, 0) -
        toSafeNumber(a?.hourValue, 0)
    );

    const trHtml = sorted
      .map((r, idx) => {
        const val = toSafeNumber(r?.hourValue, 0);
        const total = toSafeNumber(r?.total, 0);

        const bg =
          val >= targetProd ? "#dcfce7" : "#fee2e2";

        const color =
          val >= targetProd ? "#166534" : "#991b1b";

        return `
          <tr>
            <td>${idx + 1}</td>
            <td class="left">${escapeHtml(r?.name)}</td>
            <td>${total}</td>
            <td style="
              background:${bg};
              color:${color};
              font-weight:700;
            ">${val}</td>
          </tr>
        `;
      })
      .join("");

    const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * {
    box-sizing: border-box;
  }

  body {
    margin: 0;
    padding: 18px;
    width: 780px;
    font-family: "DejaVu Sans", Arial, sans-serif;
    background: #fff;
    color: #111827;
  }

  .title {
    font-size: 20px;
    font-weight: 700;
    margin-bottom: 4px;
  }

  .meta {
    font-size: 13px;
    color: #374151;
    margin-bottom: 12px;
  }

  table {
    border-collapse: collapse;
    width: 100%;
    font-size: 13px;
    table-layout: fixed;
  }

  th, td {
    border: 1px solid #d1d5db;
    padding: 7px 10px;
    text-align: center;
    word-break: break-word;
  }

  th {
    background: #1f2937;
    color: #fff;
  }

  th:nth-child(1),
  td:nth-child(1) {
    width: 56px;
  }

  th:nth-child(3),
  td:nth-child(3) {
    width: 90px;
  }

  th:nth-child(4),
  td:nth-child(4) {
    width: 120px;
  }

  td.left {
    text-align: left;
    font-weight: 600;
  }
</style>
</head>
<body>
  <div id="report">
    <div class="title">
      BÁO CÁO Prod PICK — KHUNG ${escapeHtml(hour)}h
    </div>

    <div class="meta">
      Ngày: ${escapeHtml(date)}
      | KPI: ${escapeHtml(targetProd)}
      | Số HC có SL: ${sorted.length}
    </div>

    <table>
      <thead>
        <tr>
          <th>#</th>
          <th style="text-align:left;">Name</th>
          <th>Tổng</th>
          <th>Giờ ${escapeHtml(hour)}h</th>
        </tr>
      </thead>

      <tbody>
        ${
          trHtml ||
          `<tr><td colspan="4">Không có dữ liệu &gt; 0</td></tr>`
        }
      </tbody>
    </table>
  </div>
</body>
</html>`;

    const browser = await getBrowser();

    page = await browser.newPage({
      viewport: {
        width: 780,
        height: 600
      }
    });

    page.setDefaultTimeout(20000);

    await page.setContent(html, {
      waitUntil: "domcontentloaded"
    });

    const reportEl = await page.$("#report");

    const pngBuffer = await reportEl.screenshot({
      type: "png"
    });

    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");

    res.send(pngBuffer);

  } catch (err) {
    console.error("Render error:", err);

    res.status(500).json({
      error: err?.message || String(err)
    });

  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }
});

// ========================================
// 4. START SERVER
// ========================================

const port = process.env.PORT || 8080;

const server = app.listen(port, () => {
  console.log("Listening on :" + port);
});

async function shutdown() {
  server.close();

  if (browserPromise) {
    const browser = await browserPromise.catch(() => null);

    if (browser) {
      await browser.close().catch(() => {});
    }
  }

  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
