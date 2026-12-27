
import express from "express";
import { chromium } from "playwright";

const app = express();

// ==================================================
// 1. CONFIG
// ==================================================

const PORT = process.env.PORT || 10000;
const RENDER_KEY = process.env.RENDER_KEY || "";

const WMS_TARGET = 217;
const WMS_PAGE_SIZE = 20;
const REPORT_HOURS = 6;

const SEATALK_GROUP_ID = "OTQ1NDAwMzQ5Njk5";

const WMS_API =
  "https://wms.ssc.shopee.vn/mgmt/api/wms_pc/forward_wms_be/api/v2/openapi/mgmt/workspace/pc/data_wms__warehouse_operation_whs__outbound_productivity_info_ri";

let browserPromise = null;
let seatalkToken = "";
let seatalkTokenExpiry = 0;

// ==================================================
// 2. BODY PARSER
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
// 3. HELPERS
// ==================================================

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function toSafeNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function formatNumber(value) {
  return toSafeNumber(value).toLocaleString("vi-VN");
}

function getVietnamParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);

  const get = type =>
    Number(parts.find(part => part.type === type).value);

  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour")
  };
}

// Tạo khoảng thời gian 6 tiếng theo giờ Việt Nam.
// Bao gồm giờ hiện tại và 5 giờ liền trước.
function getVietnamSixHourRange() {
  const now = new Date();
  const parts = getVietnamParts(now);

  // Chuyển đầu giờ Việt Nam sang Unix timestamp.
  const currentHourStart =
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour
    ) / 1000 - 7 * 3600;

  const from_time =
    currentHourStart - (REPORT_HOURS - 1) * 3600;

  const to_time = Math.floor(now.getTime() / 1000);

  const hourLabels = [];

  for (let i = 0; i < REPORT_HOURS; i++) {
    const timestamp =
      (currentHourStart + i * 3600) * 1000;

    const label = new Intl.DateTimeFormat("vi-VN", {
      timeZone: "Asia/Ho_Chi_Minh",
      hour: "2-digit",
      hourCycle: "h23"
    }).format(new Date(timestamp));

    hourLabels.push(`${label}:00`);
  }

  return {
    from_time,
    to_time,
    hourLabels
  };
}

function normalizeHourlyCounts(countList) {
  const hours = Array(REPORT_HOURS).fill(0);

  if (!Array.isArray(countList)) {
    return hours;
  }

  for (
    let i = 0;
    i < Math.min(countList.length, REPORT_HOURS);
    i++
  ) {
    hours[i] = toSafeNumber(countList[i]);
  }

  return hours;
}

// ==================================================
// 4. PLAYWRIGHT
// ==================================================

async function getBrowser() {
  if (!browserPromise) {
    browserPromise = chromium.launch({
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu"
      ]
    }).catch(error => {
      browserPromise = null;
      throw error;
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
// 5. HEALTH CHECK
// ==================================================

app.get("/health", (req, res) => {
  res.status(200).send("ok");
});

// ==================================================
// 6. SEATALK BOT ACCESS TOKEN
// ==================================================

async function getSeaTalkToken() {
  if (
    seatalkToken &&
    Date.now() < seatalkTokenExpiry
  ) {
    return seatalkToken;
  }

  const appId = process.env.SEATALK_APP_ID;
  const appSecret = process.env.SEATALK_APP_SECRET;

  if (!appId || !appSecret) {
    throw new Error(
      "Thiếu SEATALK_APP_ID hoặc SEATALK_APP_SECRET."
    );
  }

  const response = await fetch(
    "https://openapi.seatalk.io/auth/app_access_token",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        app_id: appId,
        app_secret: appSecret
      })
    }
  );

  const data = await response.json();

  if (
    !response.ok ||
    Number(data.code) !== 0 ||
    !data.app_access_token
  ) {
    throw new Error(
      "SeaTalk lấy Access Token thất bại: " +
      JSON.stringify(data)
    );
  }

  seatalkToken = data.app_access_token;

  const expireSeconds = toSafeNumber(data.expire, 0);

  seatalkTokenExpiry = expireSeconds > 0
    ? expireSeconds * 1000 - 60000
    : Date.now() + 7000 * 1000;

  console.log("SeaTalk Access Token đã sẵn sàng.");

  return seatalkToken;
}

// ==================================================
// 7. GỬI TIN NHẮN BẰNG BOT PROD PICK
// ==================================================

async function sendBotMessage(message) {
  const token = await getSeaTalkToken();

  const response = await fetch(
    "https://openapi.seatalk.io/messaging/v2/group_chat",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify({
        group_id: SEATALK_GROUP_ID,
        message
      })
    }
  );

  const result = await response.json();

  if (
    !response.ok ||
    Number(result.code) !== 0
  ) {
    throw new Error(
      "Bot gửi tin thất bại: " +
      JSON.stringify(result)
    );
  }

  return result;
}

async function sendBotText(content) {
  return sendBotMessage({
    tag: "text",
    text: {
      format: 2,
      content: String(content)
    }
  });
}

async function sendBotImage(buffer) {
  if (buffer.length > 3500000) {
    throw new Error(
      "Ảnh báo cáo quá lớn. Vui lòng giảm kích thước ảnh."
    );
  }

  return sendBotMessage({
    tag: "image",
    image: {
      content: buffer.toString("base64")
    }
  });
}

// ==================================================
// 8. SEATALK CALLBACK
// ==================================================

function extractCommand(message) {
  const text = String(
    message?.text?.plain_text || ""
  ).trim();

  const mentions = message?.text?.mentioned_list || [];

  let command = text;

  for (const mention of mentions) {
    const username = String(
      mention.username || ""
    ).trim();

    if (!username) continue;

    const escaped = username.replace(
      /[.*+?^${}()|[\]\\]/g,
      "\\$&"
    );

    command = command.replace(
      new RegExp(`@?${escaped}`, "i"),
      ""
    );
  }

  command = command.replace(
    /^@?Prod\s+Picker\s*/i,
    ""
  );

  return command.trim();
}

app.post("/callback", (req, res) => {
  const startedAt = Date.now();

  let body;

  try {
    body = parseRequestBody(req);
  } catch (error) {
    console.error("Callback parse error:", error.message);

    return res.status(400).json({
      error: "Invalid request body"
    });
  }

  const eventType = body?.event_type;

  console.log("========== SEATALK CALLBACK ==========");
  console.log("Event:", eventType);

  if (eventType === "event_verification") {
    const challenge = body?.event?.seatalk_challenge;

    if (
      typeof challenge !== "string" ||
      !challenge
    ) {
      return res.status(400).json({
        error: "Missing seatalk_challenge"
      });
    }

    return res.status(200).json({
      seatalk_challenge: challenge
    });
  }

  if (
    eventType !==
    "new_mentioned_message_received_from_group_chat"
  ) {
    return res.status(200).json({
      success: true,
      ignored: true
    });
  }

  const event = body?.event || {};
  const message = event.message || {};

  console.log("Group:", event.group_id);
  console.log("Message:", message.text?.plain_text);

  if (event.group_id !== SEATALK_GROUP_ID) {
    return res.status(200).json({
      success: true,
      ignored: true
    });
  }

  const command = extractCommand(message);

  console.log("Command:", command);

  if (!command) {
    return res.status(200).json({
      success: true,
      received: true
    });
  }

  res.status(200).json({
    success: true,
    received: true
  });

  console.log(
    "Callback response:",
    Date.now() - startedAt,
    "ms"
  );

  setImmediate(async () => {
    try {
      console.log("Bắt đầu tạo báo cáo:", command);

      await sendPickReport(command);

      console.log("Đã gửi báo cáo thành công.");
    } catch (error) {
      console.error("PROD PICK BOT ERROR:", error);

      try {
        await sendBotText(
          "Không tạo được báo cáo PROD PICK.\nLỗi: " +
          error.message
        );
      } catch (sendError) {
        console.error(
          "Không gửi được thông báo lỗi:",
          sendError.message
        );
      }
    }
  });
});

// ==================================================
// 9. WMS API - PROD PICK 6 TIẾNG
// ==================================================

async function getWmsProdPickData() {
  const cookie = process.env.WMS_COOKIE;
  const csrf = process.env.WMS_CSRF_TOKEN;
  const userEmail = process.env.WMS_USER_EMAIL;

  if (!cookie || !csrf || !userEmail) {
    throw new Error(
      "Thiếu WMS_COOKIE, WMS_CSRF_TOKEN hoặc WMS_USER_EMAIL trong Render."
    );
  }

  const timeRange = getVietnamSixHourRange();

  let allStaff = [];
  let total = 0;
  let page = 1;

  const seenEmails = new Set();

  while (true) {
    const payload = {
      from_time: timeRange.from_time,
      to_time: timeRange.to_time,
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

    console.log(
      `WMS PROD PICK 6H: đang lấy trang ${page}`
    );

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
        `WMS HTTP ${response.status}, trang ${page}.`
      );
    }

    const result = await response.json();

    if (Number(result?.retcode) !== 0) {
      throw new Error(
        "WMS trả lỗi: " +
        (result?.message || JSON.stringify(result))
      );
    }

    const data = result?.data || {};

    const staffList = Array.isArray(data.list)
      ? data.list
      : [];

    total = toSafeNumber(data.total, total);

    for (const person of staffList) {
      const email = String(
        person?.staff_email || ""
      ).toLowerCase();

      if (email && seenEmails.has(email)) {
        continue;
      }

      if (email) {
        seenEmails.add(email);
      }

      allStaff.push(person);
    }

    console.log(
      `Trang ${page}: ${staffList.length} nhân viên; đã lấy ${allStaff.length}/${total}`
    );

    if (
      staffList.length === 0 ||
      (total > 0 && allStaff.length >= total)
    ) {
      break;
    }

    page++;

    if (page > 20) {
      throw new Error(
        "Số trang WMS vượt giới hạn an toàn."
      );
    }
  }

  const employees = allStaff.map(person => ({
    name:
      person.local_staff_name ||
      person.staff_name ||
      "Không rõ tên",

    email: person.staff_email || "",

    station: person.station_name || "",

    hourly: normalizeHourlyCounts(
      person.count_list
    ),

    total: toSafeNumber(person.sum_count),

    productivity: toSafeNumber(
      person.productivity
    ),

    manHour: toSafeNumber(person.man_hour),

    isAttainmentTargets:
      toSafeNumber(person.productivity) >= WMS_TARGET
  }));

  employees.sort(
    (a, b) => b.productivity - a.productivity
  );

  const teamHourly = Array(REPORT_HOURS).fill(0);

  for (const person of employees) {
    for (let hour = 0; hour < REPORT_HOURS; hour++) {
      teamHourly[hour] += person.hourly[hour];
    }
  }

  const teamTotal = employees.reduce(
    (sum, person) => sum + person.total,
    0
  );

  const achieved = employees.filter(
    person => person.productivity >= WMS_TARGET
  ).length;

  return {
    success: true,

    date: new Date().toLocaleDateString(
      "vi-VN",
      { timeZone: "Asia/Ho_Chi_Minh" }
    ),

    task_type: 40,
    task_name: "PROD PICK",

    target: WMS_TARGET,

    period: "6 giờ gần nhất",
    hour_labels: timeRange.hourLabels,

    from_time: timeRange.from_time,
    to_time: timeRange.to_time,

    total_staff: total,
    received_staff: employees.length,

    team_total: teamTotal,
    team_hourly: teamHourly,

    achieved_staff: achieved,
    below_target_staff: employees.length - achieved,

    employees
  };
}

// ==================================================
// 10. TẠO ẢNH BÁO CÁO PROD PICK
// ==================================================

async function createPickReportImage(
  employees,
  report,
  title,
  individual = false
) {
  const browser = await getBrowser();

  let page = null;

  try {
    const hourlyHeaders = report.hour_labels
      .map(hour => `<th>${escapeHtml(hour)}</th>`)
      .join("");

    const rows = employees.map((person, index) => {
      const pass =
        person.productivity >= WMS_TARGET;

      const hourlyCells = person.hourly
        .slice(0, REPORT_HOURS)
        .map(value =>
          `<td>${formatNumber(value)}</td>`
        )
        .join("");

      return `
        <tr>
          <td>${index + 1}</td>

          <td class="name">
            ${escapeHtml(person.name)}
          </td>

          <td>${formatNumber(person.total)}</td>

          <td class="${pass ? "pass" : "fail"}">
            ${formatNumber(person.productivity)}
          </td>

          ${hourlyCells}
        </tr>
      `;
    }).join("");

    const subtitle = individual
      ? `Nhân viên: ${employees[0]?.name || ""}`
      : `Tổng nhân viên: ${report.received_staff}
         | Đạt KPI: ${report.achieved_staff}
         | Chưa đạt: ${report.below_target_staff}`;

    const html = `
      <!doctype html>
      <html>
      <head>
        <meta charset="utf-8">

        <style>
          * {
            box-sizing: border-box;
          }

          body {
            margin: 0;
            padding: 26px;
            font-family: Arial, sans-serif;
            background: #f1f5f9;
            color: #111827;
          }

          .container {
            background: white;
            padding: 24px;
            border-radius: 14px;
          }

          .title {
            font-size: 30px;
            font-weight: 800;
            margin-bottom: 12px;
            color: #111827;
          }

          .subtitle {
            font-size: 16px;
            margin-bottom: 10px;
            color: #475569;
          }

          .summary {
            display: flex;
            gap: 14px;
            margin: 20px 0;
          }

          .summary-card {
            flex: 1;
            padding: 15px;
            border-radius: 10px;
            background: #f1f5f9;
          }

          .summary-label {
            font-size: 13px;
            color: #64748b;
            margin-bottom: 7px;
          }

          .summary-value {
            font-size: 23px;
            font-weight: 800;
          }

          .green {
            color: #15803d;
          }

          .red {
            color: #dc2626;
          }

          table {
            border-collapse: collapse;
            width: 100%;
            table-layout: auto;
            font-size: 14px;
          }

          th, td {
            border: 1px solid #cbd5e1;
            padding: 10px 8px;
            text-align: center;
            white-space: nowrap;
          }

          th {
            background: #1e293b;
            color: white;
            font-weight: 700;
          }

          td.name {
            text-align: left;
            font-weight: 700;
            min-width: 190px;
          }

          .pass {
            background: #dcfce7;
            color: #166534;
            font-weight: 800;
          }

          .fail {
            background: #fee2e2;
            color: #991b1b;
            font-weight: 800;
          }

          tbody tr:nth-child(even) {
            background-color: #f8fafc;
          }

          tbody tr:nth-child(even) .pass {
            background: #dcfce7;
          }

          tbody tr:nth-child(even) .fail {
            background: #fee2e2;
          }

          .footer {
            margin-top: 18px;
            font-size: 13px;
            color: #64748b;
          }
        </style>
      </head>

      <body>
        <div class="container">

          <div class="title">
            ${escapeHtml(title)}
          </div>

          <div class="subtitle">
            Ngày: ${escapeHtml(report.date)}
            | Thời gian: 6 giờ gần nhất
            | KPI: ${WMS_TARGET} sản phẩm/giờ
          </div>

          <div class="subtitle">
            ${escapeHtml(subtitle)}
          </div>

          <div class="summary">

            <div class="summary-card">
              <div class="summary-label">
                Tổng sản lượng 6H
              </div>
              <div class="summary-value">
                ${formatNumber(
                  individual
                    ? employees[0]?.total
                    : report.team_total
                )}
              </div>
            </div>

            <div class="summary-card">
              <div class="summary-label">
                Đạt KPI
              </div>
              <div class="summary-value green">
                ${individual
                  ? (employees[0]?.productivity >= WMS_TARGET ? 1 : 0)
                  : report.achieved_staff}
              </div>
            </div>

            <div class="summary-card">
              <div class="summary-label">
                Chưa đạt KPI
              </div>
              <div class="summary-value red">
                ${individual
                  ? (employees[0]?.productivity < WMS_TARGET ? 1 : 0)
                  : report.below_target_staff}
              </div>
            </div>

          </div>

          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>NHÂN VIÊN</th>
                <th>TỔNG 6H</th>
                <th>PROD</th>
                ${hourlyHeaders}
              </tr>
            </thead>

            <tbody>
              ${
                rows ||
                `<tr><td colspan="10">Không có dữ liệu</td></tr>`
              }
            </tbody>
          </table>

          <div class="footer">
            PROD PICK | 6 giờ gần nhất
            | KPI ${WMS_TARGET}
            | Xanh: đạt KPI | Đỏ: dưới KPI
          </div>

        </div>
      </body>
      </html>
    `;

    page = await browser.newPage({
      viewport: {
        width: 1700,
        height: 1200
      },
      deviceScaleFactor: 1
    });

    page.setDefaultTimeout(30000);

    await page.setContent(html, {
      waitUntil: "domcontentloaded"
    });

    const image = await page.locator("body").screenshot({
      type: "png",
      fullPage: true,
      animations: "disabled"
    });

    if (image.length > 3500000) {
      throw new Error(
        "Ảnh báo cáo quá lớn để gửi qua SeaTalk."
      );
    }

    return image;

  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }
}

// ==================================================
// 11. XỬ LÝ LỆNH PROD TEAM / TÊN NHÂN VIÊN
// ==================================================

async function sendPickReport(command) {
  const report = await getWmsProdPickData();

  let employees = [...report.employees];

  const keyword = normalizeText(command);

  const teamCommands = [
    "prod team",
    "team",
    "all",
    "toan doi",
    "bao cao doi",
    "prod pick",
    "bao cao prod pick"
  ];

  const isTeam = teamCommands.includes(keyword);

  let title = "BÁO CÁO PROD PICK TOÀN ĐỘI";

  if (!isTeam) {
    const exactMatches = employees.filter(
      person => normalizeText(person.name) === keyword
    );

    if (exactMatches.length === 1) {
      employees = exactMatches;
    } else {
      employees = employees.filter(
        person =>
          normalizeText(person.name).includes(keyword)
      );
    }

    if (employees.length === 0) {
      await sendBotText(
        `Không tìm thấy nhân viên "${command}".\n` +
        `Bạn kiểm tra lại tên và thử lại nhé.`
      );
      return;
    }

    if (employees.length > 1) {
      const names = employees
        .slice(0, 15)
        .map((person, index) =>
          `${index + 1}. ${person.name}`
        )
        .join("\n");

      await sendBotText(
        `Có nhiều nhân viên trùng từ khóa "${command}".\n` +
        `Bạn nhập tên đầy đủ nhé:\n${names}`
      );

      return;
    }

    title = `BÁO CÁO PROD PICK - ${employees[0].name}`;
  }

  console.log(
    `Tạo ảnh ${isTeam ? "toàn đội" : "cá nhân"}: ${employees.length} nhân viên`
  );

  const image = await createPickReportImage(
    employees,
    report,
    title,
    !isTeam
  );

  await sendBotImage(image);
}

// ==================================================
// 12. API XEM BÁO CÁO WMS
// ==================================================

app.get("/wms-pick-report", async (req, res) => {
  try {
    const name = String(
      req.query.name || ""
    ).trim();

    const email = String(
      req.query.email || ""
    ).trim().toLowerCase();

    const hourParam = req.query.hour;

    const report = await getWmsProdPickData();

    let employees = [...report.employees];

    if (email) {
      employees = employees.filter(
        person =>
          person.email.toLowerCase() === email
      );
    }

    if (name) {
      const keyword = normalizeText(name);

      employees = employees.filter(
        person =>
          normalizeText(person.name).includes(keyword) ||
          normalizeText(person.station).includes(keyword)
      );
    }

    let selectedHour = null;

    if (hourParam !== undefined) {
      selectedHour = Number(hourParam);

      if (
        !Number.isInteger(selectedHour) ||
        selectedHour < 0 ||
        selectedHour >= REPORT_HOURS
      ) {
        return res.status(400).json({
          success: false,
          error: "Giờ phải từ 0 đến 5 trong 6 khung giờ gần nhất."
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
      result.selected_hour_label =
        report.hour_labels[selectedHour];

      result.hourly_rows = employees.map(person => ({
        name: person.name,
        email: person.email,
        hour: selectedHour,
        hour_label: report.hour_labels[selectedHour],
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
// 13. API TẠO PNG RIÊNG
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
    const body = parseRequestBody(req);

    const date = String(body.date || "");
    const hour = toSafeNumber(body.hour);

    const targetProd = toSafeNumber(
      body.targetProd,
      WMS_TARGET
    );

    const rawRows = Array.isArray(body.rows)
      ? body.rows.slice(0, 300)
      : [];

    const sorted = [...rawRows].sort(
      (a, b) =>
        toSafeNumber(b.hourValue) -
        toSafeNumber(a.hourValue)
    );

    const rows = sorted.map((row, index) => {
      const value = toSafeNumber(row.hourValue);
      const total = toSafeNumber(row.total);

      const pass = value >= targetProd;

      return `
        <tr>
          <td>${index + 1}</td>
          <td>${escapeHtml(row.name)}</td>
          <td>${formatNumber(total)}</td>
          <td class="${pass ? "pass" : "fail"}">
            ${formatNumber(value)}
          </td>
        </tr>
      `;
    }).join("");

    const html = `
      <!doctype html>
      <html>
      <head>
        <meta charset="utf-8">

        <style>
          body {
            margin: 0;
            padding: 20px;
            font-family: Arial, sans-serif;
            width: 780px;
            color: #111827;
          }

          h2 {
            font-size: 22px;
          }

          table {
            width: 100%;
            border-collapse: collapse;
            font-size: 13px;
          }

          th, td {
            border: 1px solid #d1d5db;
            padding: 8px;
            text-align: center;
          }

          th {
            background: #1f2937;
            color: white;
          }

          .pass {
            background: #dcfce7;
            color: #166534;
            font-weight: bold;
          }

          .fail {
            background: #fee2e2;
            color: #991b1b;
            font-weight: bold;
          }
        </style>
      </head>

      <body>
        <h2>BÁO CÁO PROD PICK — ${escapeHtml(hour)}h</h2>

        <p>
          Ngày: ${escapeHtml(date)}
          | KPI: ${targetProd}
          | Số nhân viên: ${sorted.length}
        </p>

        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Name</th>
              <th>Tổng</th>
              <th>Giờ ${escapeHtml(hour)}h</th>
            </tr>
          </thead>

          <tbody>
            ${
              rows ||
              `<tr><td colspan="4">Không có dữ liệu</td></tr>`
            }
          </tbody>
        </table>
      </body>
      </html>
    `;

    const browser = await getBrowser();

    page = await browser.newPage({
      viewport: {
        width: 820,
        height: 1000
      }
    });

    await page.setContent(html, {
      waitUntil: "domcontentloaded"
    });

    const image = await page.locator("body").screenshot({
      type: "png",
      fullPage: true
    });

    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");

    return res.send(image);

  } catch (error) {
    console.error("Render PNG error:", error);

    return res.status(500).json({
      error: error.message
    });

  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }
});

// ==================================================
// 14. START SERVER
// ==================================================

const server = app.listen(PORT, () => {
  console.log("==================================");
  console.log("PROD PICK BOT SERVER STARTED");
  console.log("Listening on:", PORT);
  console.log("Callback: /callback");
  console.log("Health: /health");
  console.log("WMS report: /wms-pick-report");
  console.log("PNG render: /render-pick-png");
  console.log("KPI target:", WMS_TARGET);
  console.log("Report hours:", REPORT_HOURS);
  console.log("SeaTalk group:", SEATALK_GROUP_ID);
  console.log("==================================");
});

// ==================================================
// 15. GRACEFUL SHUTDOWN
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
