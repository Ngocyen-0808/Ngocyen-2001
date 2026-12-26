
import express from "express";
import { chromium } from "playwright";

const app = express();

// ==================================================
// 1. REQUEST BODY
// ==================================================

// Đọc dữ liệu thô để hỗ trợ nhiều định dạng gửi đến Callback.
app.use(
  express.raw({
    type: () => true,
    limit: "2mb"
  })
);

const RENDER_KEY = process.env.RENDER_KEY || "";

let browserPromise = null;

// Chuyển body thành dữ liệu có thể đọc được.
function parseRequestBody(req) {
  if (!Buffer.isBuffer(req.body)) {
    return req.body || {};
  }

  const raw = req.body.toString("utf8");
  const contentType = String(
    req.headers["content-type"] || ""
  ).toLowerCase();

  if (!raw) return {};

  // JSON
  if (
    contentType.includes("application/json") ||
    contentType.includes("+json")
  ) {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }

  // Form URL encoded
  if (
    contentType.includes("application/x-www-form-urlencoded")
  ) {
    return Object.fromEntries(
      new URLSearchParams(raw)
    );
  }

  // Văn bản thuần: thử đọc JSON trước.
  try {
    return JSON.parse(raw);
  } catch {
    // Nếu là dạng key=value thì đọc như form.
    if (raw.includes("=")) {
      return Object.fromEntries(
        new URLSearchParams(raw)
      );
    }

    return raw;
  }
}

function getChallenge(req, body) {
  if (
    body &&
    typeof body === "object" &&
    body.seatalk_challenge !== undefined
  ) {
    return body.seatalk_challenge;
  }

  if (
    body &&
    typeof body === "object" &&
    body.data &&
    typeof body.data === "object" &&
    body.data.seatalk_challenge !== undefined
  ) {
    return body.data.seatalk_challenge;
  }

  if (req.query?.seatalk_challenge !== undefined) {
    return req.query.seatalk_challenge;
  }

  return undefined;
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

// ==================================================
// 2. HEALTH CHECK
// ==================================================

app.get("/health", (req, res) => {
  res.status(200).type("text/plain").send("ok");
});

// ==================================================
// 3. SEATALK CALLBACK
// ==================================================

app.post("/callback", (req, res) => {
  try {
    const body = parseRequestBody(req);

    console.log("========== SEATALK CALLBACK ==========");
    console.log(
      "Content-Type:",
      req.headers["content-type"] || "unknown"
    );
    console.log(
      "Query keys:",
      Object.keys(req.query || {})
    );

    console.log(
      "Body keys:",
      body && typeof body === "object"
        ? Object.keys(body)
        : []
    );

    // SeaTalk connection verification.
    const challenge = getChallenge(req, body);

    if (challenge !== undefined && challenge !== null) {
      const challengeText = String(challenge);

      console.log("SeaTalk verification challenge received.");
      console.log("Challenge length:", challengeText.length);

      // Trả về nguyên giá trị Challenge, không JSON hóa.
      return res
        .status(200)
        .set("Content-Type", "text/plain; charset=utf-8")
        .send(challengeText);
    }

    // Chỉ ghi nhận cấu trúc sự kiện, chưa xử lý lệnh Bot.
    const eventType =
      body?.event_type ||
      body?.event?.event_type ||
      body?.event ||
      body?.type ||
      "UNKNOWN_EVENT";

    console.log("Event type:", eventType);

    console.log("========== END CALLBACK ==========");

    return res.status(200).json({
      success: true,
      received: true
    });

  } catch (err) {
    console.error("SeaTalk callback error:", err);

    return res.status(500).type("text/plain").send("Internal Server Error");
  }
});

// ==================================================
// 4. RENDER PICK PNG
// ==================================================

app.post("/render-pick-png", async (req, res) => {

  // Kiểm tra mã bảo vệ Render.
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
    const parsedBody = parseRequestBody(req);

    const bodyData =
      parsedBody && typeof parsedBody === "object"
        ? parsedBody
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

    // Sắp xếp số lượng giảm dần.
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

    // Khởi chạy trình duyệt.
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

    return res.send(pngBuffer);

  } catch (err) {
    console.error("Render error:", err);

    return res.status(500).json({
      error: err?.message || String(err)
    });

  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }
});

// ==================================================
// 5. BROWSER
// ==================================================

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

// ==================================================
// 6. START SERVER
// ==================================================

const port = process.env.PORT || 8080;

const server = app.listen(port, () => {
  console.log("Listening on :" + port);
});

async function shutdown() {
  console.log("Shutting down server...");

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
