
import express from "express";
import { chromium } from "playwright";

const app = express();

const RENDER_KEY = process.env.RENDER_KEY || "";

let browserPromise = null;

// ==================================================
// 1. BODY PARSER
// ==================================================

app.use(
  express.raw({
    type: () => true,
    limit: "2mb"
  })
);

function parseRequestBody(req) {
  if (!Buffer.isBuffer(req.body)) {
    return req.body || {};
  }

  const raw = req.body.toString("utf8");
  const contentType = String(
    req.headers["content-type"] || ""
  ).toLowerCase();

  if (!raw) return {};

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

  if (
    contentType.includes("application/x-www-form-urlencoded")
  ) {
    return Object.fromEntries(
      new URLSearchParams(raw)
    );
  }

  try {
    return JSON.parse(raw);
  } catch {
    return Object.fromEntries(
      new URLSearchParams(raw)
    );
  }
}

// ==================================================
// 2. HELPER
// ==================================================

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
// 3. HEALTH CHECK
// ==================================================

app.get("/health", (req, res) => {
  return res.status(200).send("ok");
});

// ==================================================
// 4. SEATALK CALLBACK
// ==================================================

app.post("/callback", (req, res) => {
  const startedAt = Date.now();

  let body;

  try {
    body = parseRequestBody(req);
  } catch (err) {
    console.error("Cannot parse callback body:", err);
    return res.status(400).end();
  }

  const eventType = body?.event_type;

  console.log("========== SEATALK CALLBACK ==========");
  console.log("Event type:", eventType || "UNKNOWN");

  // ----------------------------------------------
  // SEATALK CONNECTION VERIFICATION
  // ----------------------------------------------

  if (eventType === "event_verification") {
    const challenge = body?.event?.seatalk_challenge;

    if (
      typeof challenge !== "string" ||
      challenge.length === 0
    ) {
      console.error("Invalid or missing seatalk_challenge");
      return res.status(400).end();
    }

    res.statusCode = 200;

    res.setHeader(
      "Content-Type",
      "text/plain; charset=utf-8"
    );

    res.setHeader("Cache-Control", "no-store");

    res.setHeader(
      "Content-Length",
      Buffer.byteLength(challenge, "utf8")
    );

    console.log("Challenge:", challenge);
    console.log(
      "Response time:",
      Date.now() - startedAt,
      "ms"
    );

    res.on("finish", () => {
      console.log("========== RESPONSE SENT ==========");
      console.log("HTTP STATUS:", res.statusCode);
      console.log(
        "CONTENT TYPE:",
        res.getHeader("Content-Type")
      );
      console.log(
        "CONTENT LENGTH:",
        res.getHeader("Content-Length")
      );
      console.log(
        "EXPECTED BODY:",
        JSON.stringify(challenge)
      );
      console.log(
        "BODY BYTES:",
        Buffer.byteLength(challenge, "utf8")
      );
      console.log(
        "RESPONSE FINISHED:",
        res.writableFinished
      );
      console.log("===================================");
    });

    return res.end(challenge, "utf8");
  }

  // ----------------------------------------------
  // OTHER CHALLENGE FORMATS
  // ----------------------------------------------

  const challenge =
    body?.seatalk_challenge ??
    body?.event?.seatalk_challenge ??
    body?.data?.seatalk_challenge;

  if (
    typeof challenge === "string" &&
    challenge.length > 0
  ) {
    res.statusCode = 200;

    res.setHeader(
      "Content-Type",
      "text/plain; charset=utf-8"
    );

    res.setHeader(
      "Content-Length",
      Buffer.byteLength(challenge, "utf8")
    );

    return res.end(challenge, "utf8");
  }

  // ----------------------------------------------
  // NORMAL SEATALK EVENTS
  // ----------------------------------------------

  console.log(
    "Event keys:",
    Object.keys(body?.event || {})
  );

  console.log("Event received successfully.");
  console.log("======================================");

  return res.status(200).json({
    success: true,
    received: true
  });
});

// ==================================================
// 5. RENDER PICK PNG
// ==================================================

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
    const bodyData = parseRequestBody(req);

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
  font-family: Arial, sans-serif;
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

th:nth-child(1), td:nth-child(1) {
  width: 56px;
}

th:nth-child(3), td:nth-child(3) {
  width: 90px;
}

th:nth-child(4), td:nth-child(4) {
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
// 6. START SERVER
// ==================================================

const port = process.env.PORT || 8080;

const server = app.listen(port, () => {
  console.log("Listening on :" + port);
});

// ==================================================
// 7. GRACEFUL SHUTDOWN
// ==================================================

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
