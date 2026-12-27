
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

  // 1. Parse dữ liệu SeaTalk gửi đến
  try {
    body = parseRequestBody(req);
  } catch (err) {
    console.error("Cannot parse callback body:", err);

    return res.status(400).json({
      error: "Invalid request body"
    });
  }

  const eventType = body?.event_type;

  console.log("========== SEATALK CALLBACK ==========");
  console.log("Event type:", eventType || "UNKNOWN");

  // 2. XÁC MINH CALLBACK URL
  if (eventType === "event_verification") {
    const challenge = body?.event?.seatalk_challenge;

    if (
      typeof challenge !== "string" ||
      challenge.length === 0
    ) {
      console.error("Missing seatalk_challenge");

      return res.status(400).json({
        error: "Missing seatalk_challenge"
      });
    }

    // Phản hồi đúng định dạng JSON theo tài liệu SeaTalk
    const responseData = {
      seatalk_challenge: challenge
    };

    const responseBody = JSON.stringify(responseData);

    console.log("Challenge:", challenge);
    console.log("Response JSON:", responseBody);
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
        "RESPONSE FINISHED:",
        res.writableFinished
      );
      console.log("===================================");
    });

    return res.status(200).json(responseData);
  }

  // 3. CÁC EVENT KHÁC TỪ SEATALK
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
// WMS PROD PICK - LẤY DỮ LIỆU 4 TRANG
// ==================================================

const WMS_API =
  "https://wms.shopee.vn/mgmt/api/wms_pc/forward_wms_be/api/v2/openapi/mgmt/workspace/pc/data_wms__warehouse_operation_whs__outbound_productivity_info_ri";

function getVietnamDayRange() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const get = (type) => parts.find(p => p.type === type).value;
  const day = `${get("year")}-${get("month")}-${get("day")}`;

  return {
    from_time: Math.floor(new Date(`${day}T00:00:00+07:00`).getTime() / 1000),
    to_time: Math.floor(new Date(`${day}T23:59:59+07:00`).getTime() / 1000)
  };
}

function normalizeHourlyCounts(countList) {
  const hours = Array(24).fill(0);

  if (!Array.isArray(countList)) return hours;

  for (let i = 0; i < countList.length; i++) {
    const item = countList[i];

    if (typeof item === "number") {
      hours[i] = item;
      continue;
    }

    if (item && typeof item === "object") {
      const hour = Number(item.time_index);
      const value = Number(item.sum_count ?? item.count ?? 0);

      if (Number.isInteger(hour) && hour >= 0 && hour < 24) {
        hours[hour] = value;
      } else if (i >= 0 && i < 24) {
        hours[i] = value;
      }
    }
  }

  return hours;
}

async function getWmsProdPickData(staffEmail = "") {
  const cookie = process.env.WMS_COOKIE;
  const csrf = process.env.WMS_CSRF_TOKEN;
  const userEmail = process.env.WMS_USER_EMAIL;

  if (!cookie || !csrf || !userEmail) {
    throw new Error(
      "Thiếu WMS_COOKIE, WMS_CSRF_TOKEN hoặc WMS_USER_EMAIL trong Render Environment."
    );
  }

  const timeRange = getVietnamDayRange();
  let allStaff = [];
  let total = 0;
  let page = 1;

  while (true) {
    const payload = {
      ...timeRange,
      task_type: 40,
      dim_type: "individual",
      query_column: "item_count",
      time_interval: 3600,
      staff_email: staffEmail,
      department_id_list: "",
      order_by_column_key: "",
      order_type: "desc",
      pageno: page,
      count: 20,
      user_email: userEmail
    };

    const response = await fetch(WMS_API, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cookie": cookie,
        "x-csrftoken": csrf
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      throw new Error(`WMS HTTP ${response.status} ở trang ${page}`);
    }

    const result = await response.json();

    if (result.retcode !== 0) {
      throw new Error(
        `WMS trả lỗi retcode ${result.retcode}: ${JSON.stringify(result).slice(0, 500)}`
      );
    }

    const data = result.data || {};
    const staffList = Array.isArray(data.list) ? data.list : [];

    total = Number(data.total || total);
    allStaff.push(...staffList);

    if (staffList.length === 0 || allStaff.length >= total) {
      break;
    }

    page++;

    if (page > 10) {
      throw new Error("Dừng phân trang để tránh gọi API vô hạn.");
    }
  }

  const employees = allStaff.map(person => ({
    name: person.local_staff_name || person.staff_name || "Không rõ tên",
    email: person.staff_email || "",
    station: person.station_name || "",
    hourly: normalizeHourlyCounts(person.count_list),
    total: Number(person.sum_count || 0),
    productivity: Number(person.productivity || 0),
    manHour: Number(person.man_hour || 0)
  }));

  return {
    date: new Date().toLocaleDateString("vi-VN", {
      timeZone: "Asia/Ho_Chi_Minh"
    }),
    task_type: 40,
    total_staff: total,
    received_staff: employees.length,
    employees
  };
}

// ==================================================
// API KIỂM TRA DỮ LIỆU PROD PICK
// ==================================================

app.get("/wms-pick-report", async (req, res) => {
  try {
    const staffEmail = String(req.query.email || "").trim();
    const staffName = String(req.query.name || "").trim().toLowerCase();

    const report = await getWmsProdPickData(staffEmail);

    if (staffName) {
      report.employees = report.employees.filter(person =>
        person.name.toLowerCase().includes(staffName)
      );
    }

    res.json({
      success: true,
      ...report
    });
  } catch (error) {
    console.error("WMS PROD PICK ERROR:", error.message);
    res.status(500).json({
      success: false,
      error: error.message
    });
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
