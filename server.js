
import express from "express";
import { chromium } from "playwright";

const app = express();

const RENDER_KEY = process.env.RENDER_KEY || "";
const WMS_TARGET = 217;
const WMS_PAGE_SIZE = 20;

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
    return Object.fromEntries(new URLSearchParams(raw));
  }

  try {
    return JSON.parse(raw);
  } catch {
    return Object.fromEntries(new URLSearchParams(raw));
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

function getVietnamDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const get = (type) =>
    parts.find((p) => p.type === type).value;

  return `${get("year")}-${get("month")}-${get("day")}`;
}

function getVietnamDayRange() {
  const day = getVietnamDate();

  return {
    from_time: Math.floor(
      new Date(`${day}T00:00:00+07:00`).getTime() / 1000
    ),
    to_time: Math.floor(
      new Date(`${day}T23:59:59+07:00`).getTime() / 1000
    )
  };
}

function normalizeHourlyCounts(countList) {
  const hours = Array(23).fill(0);

  if (!Array.isArray(countList)) {
    return hours;
  }

  for (let i = 0; i < Math.min(countList.length, 23); i++) {
    hours[i] = toSafeNumber(countList[i], 0);
  }

  return hours;
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

// ==================================================
// 3. PLAYWRIGHT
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
// 4. HEALTH CHECK
// ==================================================

app.get("/health", (req, res) => {
  return res.status(200).send("ok");
});

// ==================================================
// 5. SEATALK CALLBACK - GIỮ PHẦN ĐÃ PASS
// ==================================================

app.post("/callback", (req, res) => {
  const startedAt = Date.now();

  let body;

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

  // SeaTalk connection verification
  if (eventType === "event_verification") {
    const challenge = body?.event?.seatalk_challenge;

    if (
      typeof challenge !== "string" ||
      challenge.length === 0
    ) {
      return res.status(400).json({
        error: "Missing seatalk_challenge"
      });
    }

    const responseData = {
      seatalk_challenge: challenge
    };

    console.log("Verification response time:",
      Date.now() - startedAt,
      "ms"
    );

    return res.status(200).json(responseData);
  }

// Các event SeaTalk khác
const event = body?.event || {};

console.log("Event keys:", Object.keys(event));
console.log("GROUP ID:", event.group_id);
console.log("MESSAGE BODY:", JSON.stringify(event.message, null, 2));

console.log("Event received successfully.");
console.log("======================================");
  return res.status(200).json({
    success: true,
    received: true
  });
});

// ==================================================
// 6. RENDER PICK PNG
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
      toSafeNumber(bodyData.targetProd, WMS_TARGET)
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
            <td>${total.toLocaleString("vi-VN")}</td>
            <td style="
              background:${bg};
              color:${color};
              font-weight:700;
            ">${val.toLocaleString("vi-VN")}</td>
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
        `<tr><td colspan="4">Không có dữ liệu</td></tr>`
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
      type: "png",
      fullPage: true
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
// 7. WMS PROD PICK API
// ==================================================

const WMS_API =
  "https://wms.ssc.shopee.vn/mgmt/api/wms_pc/forward_wms_be/api/v2/openapi/mgmt/workspace/pc/data_wms__warehouse_operation_whs__outbound_productivity_info_ri";

// ==================================================
// 8. GET WMS PROD PICK DATA - TỰ ĐỘNG PHÂN TRANG
// ==================================================

async function getWmsProdPickData() {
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

  const seenEmails = new Set();

  while (true) {
    const payload = {
      ...timeRange,
      task_type: 40,
      dim_type: "individual",
      query_column: "item_count",
      time_interval: 3600,
      staff_email: "",
      department_id_list: "",
      order_by_column_key: "",
      order_type: "desc",
      pageno: page,
      count: WMS_PAGE_SIZE,
      user_email: userEmail
    };

    console.log(`WMS PROD PICK: đang lấy trang ${page}`);

    const response = await fetch(WMS_API, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "accept": "application/json",
        "cookie": cookie,
        "x-csrftoken": csrf,
        "origin": "https://wms.ssc.shopee.vn",
        "referer":
          "https://wms.ssc.shopee.vn/mgmt/dashboard/wmsmgmtpc/outbound/productivity"
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      throw new Error(
        `WMS HTTP ${response.status} ở trang ${page}`
      );
    }

    const result = await response.json();

    if (Number(result?.retcode) !== 0) {
      throw new Error(
        `WMS trả lỗi: ${result?.message || "Không xác định"}`
      );
    }

    const data = result?.data || {};

    // ĐÚNG CẤU TRÚC RESPONSE WMS
    const staffList = Array.isArray(data.list)
      ? data.list
      : [];

    total = toSafeNumber(data.total, total);

    for (const person of staffList) {
      const email = String(person?.staff_email || "").toLowerCase();

      if (email && seenEmails.has(email)) {
        continue;
      }

      if (email) {
        seenEmails.add(email);
      }

      allStaff.push(person);
    }

    console.log(
      `WMS trang ${page}: nhận ${staffList.length}, tổng đã lấy ${allStaff.length}/${total}`
    );

    // Đã lấy đủ nhân viên
    if (
      staffList.length === 0 ||
      allStaff.length >= total
    ) {
      break;
    }

    page++;

    // Chặn vòng lặp bất thường
    if (page > 20) {
      throw new Error(
        "Dừng phân trang: số trang vượt giới hạn an toàn."
      );
    }
  }

  const employees = allStaff.map((person) => ({
    name:
      person.local_staff_name ||
      person.staff_name ||
      "Không rõ tên",

    email: person.staff_email || "",
    station: person.station_name || "",

    hourly: normalizeHourlyCounts(
      person.count_list
    ),

    total: toSafeNumber(person.sum_count, 0),

    productivity: toSafeNumber(
      person.productivity,
      0
    ),

    manHour: toSafeNumber(
      person.man_hour,
      0
    ),

    isAttainmentTargets:
      Boolean(person.is_attainment_targets)
  }));

  employees.sort(
    (a, b) => b.productivity - a.productivity
  );

  // Tổng sản lượng theo từng khung giờ của toàn đội
  const teamHourly = Array(23).fill(0);

  for (const person of employees) {
    for (let hour = 0; hour < 23; hour++) {
      teamHourly[hour] += toSafeNumber(
        person.hourly[hour],
        0
      );
    }
  }

  const teamTotal = employees.reduce(
    (sum, person) => sum + person.total,
    0
  );

  const achieved = employees.filter(
    (person) => person.productivity >= WMS_TARGET
  ).length;

  const belowTarget = employees.length - achieved;

  const extra = employees.length > 0
    ? null
    : null;

  return {
    success: true,

    date: new Date().toLocaleDateString("vi-VN", {
      timeZone: "Asia/Ho_Chi_Minh"
    }),

    task_type: 40,
    task_name: "PROD PICK",

    target: WMS_TARGET,

    total_staff: total,
    received_staff: employees.length,

    team_total: teamTotal,

    team_hourly: teamHourly,

    achieved_staff: achieved,
    below_target_staff: belowTarget,

    employees
  };
}

// ==================================================
// 9. API BÁO CÁO PROD PICK TOÀN ĐỘI / CÁ NHÂN
// ==================================================

app.get("/wms-pick-report", async (req, res) => {
  try {
    const name = String(req.query.name || "").trim();
    const email = String(req.query.email || "")
      .trim()
      .toLowerCase();

    const hourParam = req.query.hour;

    const report = await getWmsProdPickData();

    let employees = [...report.employees];

    // Lọc theo email nếu có
    if (email) {
      employees = employees.filter(
        (person) =>
          person.email.toLowerCase() === email
      );
    }

    // Lọc theo tên không phân biệt dấu
    if (name) {
      const keyword = normalizeText(name);

      employees = employees.filter((person) =>
        normalizeText(person.name).includes(keyword) ||
        normalizeText(person.station).includes(keyword)
      );
    }

    // Trả về dữ liệu theo giờ nếu có yêu cầu
    let selectedHour = null;

    if (hourParam !== undefined) {
      selectedHour = Number(hourParam);

      if (
        !Number.isInteger(selectedHour) ||
        selectedHour < 0 ||
        selectedHour > 22
      ) {
        return res.status(400).json({
          success: false,
          error: "Giờ phải nằm trong khoảng 0 đến 22."
        });
      }
    }

    const result = {
      ...report,

      report_type:
        name || email ? "individual_search" : "team",

      filtered_staff: employees.length,

      employees
    };

    if (selectedHour !== null) {
      result.selected_hour = selectedHour;

      result.hourly_rows = employees.map((person) => ({
        name: person.name,
        email: person.email,
        hour: selectedHour,
        hour_value: person.hourly[selectedHour] || 0,
        total: person.total,
        productivity: person.productivity,
        status:
          person.productivity >= WMS_TARGET
            ? "PASS"
            : "BELOW_TARGET"
      })).sort(
        (a, b) => b.hour_value - a.hour_value
      );
    }

    return res.status(200).json(result);

  } catch (error) {
    console.error(
      "WMS PROD PICK ERROR:",
      error.message
    );

    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// ==================================================
// 10. START SERVER
// ==================================================

const port = process.env.PORT || 8080;

const server = app.listen(port, () => {
  console.log("Listening on :" + port);
  console.log("SeaTalk callback: /callback");
  console.log("WMS report: /wms-pick-report");
  console.log("PNG render: /render-pick-png");
});

// ==================================================
// 11. GRACEFUL SHUTDOWN
// ==================================================

async function shutdown() {
  console.log("Shutting down server...");

  server.close();

  if (browserPromise) {
    const browser = await browserPromise.catch(
      () => null
    );

    if (browser) {
      await browser.close().catch(() => {});
    }
  }

  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
