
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

const AUTO_REPORT_ENABLED =
  process.env.AUTO_REPORT_ENABLED !== "false";

const SEATALK_GROUP_ID = "OTQ1NDAwMzQ5Njk5";

const WMS_API =
  "https://wms.ssc.shopee.vn/mgmt/api/wms_pc/forward_wms_be/api/v2/openapi/mgmt/workspace/pc/data_wms__warehouse_operation_whs__outbound_productivity_info_ri";

let browserPromise = null;
let seatalkToken = "";
let seatalkTokenExpiry = 0;

let lastScheduledReportKey = "";
let scheduledReportRunning = false;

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
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);

  const get = type =>
    Number(parts.find(part => part.type === type).value);

  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second")
  };
}

function vietnamHourToEpoch(parts) {
  return Math.floor(
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour
    ) / 1000 - 7 * 3600
  );
}

function formatVietnamHour(timestamp) {
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    hourCycle: "h23"
  }).format(new Date(timestamp * 1000));
}

function formatVietnamDate(timestamp) {
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).format(new Date(timestamp * 1000));
}

// Khoảng 6 tiếng gần nhất:
// 5 giờ đã kết thúc + giờ hiện tại.

function getVietnamSixHourRange() {
  const now = new Date();
  const parts = getVietnamParts(now);

  const currentHourStart = vietnamHourToEpoch(parts);

  const from_time =
    currentHourStart - (REPORT_HOURS - 1) * 3600;

  const to_time = Math.floor(now.getTime() / 1000);

  const hourLabels = [];

  for (let i = 0; i < REPORT_HOURS; i++) {
    const timestamp = from_time + i * 3600;

    hourLabels.push(
      `${formatVietnamHour(timestamp)}:00`
    );
  }

  return {
    from_time,
    to_time,
    hourLabels,
    startHour: Number(formatVietnamHour(from_time))
  };
}

function getCountForHour(
  countList,
  targetHour,
  relativeIndex,
  fallback = 0
) {
  if (!Array.isArray(countList) || countList.length === 0) {
    return toSafeNumber(fallback);
  }

  if (countList.length >= 24) {
    return toSafeNumber(countList[targetHour], fallback);
  }

  if (countList.length === 23) {
    if (targetHour < 23) {
      return toSafeNumber(countList[targetHour], fallback);
    }
    return toSafeNumber(fallback);
  }

  if (countList.length === REPORT_HOURS) {
    return toSafeNumber(countList[relativeIndex], fallback);
  }

  if (countList.length === 1) {
    return toSafeNumber(countList[0], fallback);
  }

  return toSafeNumber(
    countList[relativeIndex],
    fallback
  );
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
// 6. SEATALK ACCESS TOKEN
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
// 7. GỬI TIN NHẮN SEATALK
// ==================================================

// threadId có giá trị thì gửi vào luồng.
// Không có threadId thì gửi ra nhóm bình thường.

async function sendBotMessage(message, threadId = "") {
  const token = await getSeaTalkToken();

  const payload = {
    group_id: SEATALK_GROUP_ID,
    message
  };

  if (threadId) {
    payload.thread_id = String(threadId);
  }

  const response = await fetch(
    "https://openapi.seatalk.io/messaging/v2/group_chat",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify(payload)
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

// atAll chỉ dùng cho tin nhắn tự động ngoài thread.

async function sendBotText(
  content,
  options = {}
) {
  const textMessage = {
    tag: "text",
    text: {
      format: 2,
      content: String(content)
    }
  };

  if (options.atAll) {
    textMessage.text.at_all = true;
  }

  return sendBotMessage(
    textMessage,
    options.threadId || ""
  );
}

async function sendBotImage(
  buffer,
  threadId = ""
) {
  if (buffer.length > 3500000) {
    throw new Error(
      "Ảnh báo cáo quá lớn. Vui lòng giảm kích thước ảnh."
    );
  }

  return sendBotMessage(
    {
      tag: "image",
      image: {
        content: buffer.toString("base64")
      }
    },
    threadId
  );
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

// Tìm ID luồng hoặc ID tin nhắn gốc từ callback.
// SeaTalk có thể trả các trường khác nhau tùy loại tin nhắn.

function extractThreadId(event, message) {
  const candidates = [
    event?.thread_id,
    event?.message?.thread_id,
    message?.thread_id,
    message?.root_message_id,
    message?.message_id,
    message?.id,
    event?.message_id
  ];

  const found = candidates.find(value =>
    value !== undefined &&
    value !== null &&
    String(value).trim() !== ""
  );

  return found ? String(found) : "";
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
console.log("FULL CALLBACK EVENT:", JSON.stringify(event, null, 2));
  console.log("Group:", event.group_id);
  console.log("Message:", message.text?.plain_text);

  if (event.group_id !== SEATALK_GROUP_ID) {
    return res.status(200).json({
      success: true,
      ignored: true
    });
  }

  const command = extractCommand(message);
  const threadId = extractThreadId(event, message);

  console.log("Command:", command);
  console.log("Detected thread/message ID:", threadId || "KHÔNG CÓ");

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

      await sendPickReport(command, threadId);

      console.log("Đã gửi báo cáo thành công.");
    } catch (error) {
      console.error("PROD PICK BOT ERROR:", error);

      try {
        await sendBotText(
          "Không tạo được báo cáo PROD PICK.\nLỗi: " +
          error.message,
          { threadId }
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
// 9. WMS - LẤY DỮ LIỆU THEO KHOẢNG THỜI GIAN
// ==================================================

async function getWmsDataByRange(fromTime, toTime) {
  const cookie = process.env.WMS_COOKIE;
  const csrf = process.env.WMS_CSRF_TOKEN;
  const userEmail = process.env.WMS_USER_EMAIL;

  if (!cookie || !csrf || !userEmail) {
    throw new Error(
      "Thiếu WMS_COOKIE, WMS_CSRF_TOKEN hoặc WMS_USER_EMAIL trong Render."
    );
  }

  let allStaff = [];
  let total = 0;
  let page = 1;

  const seenEmails = new Set();

  while (true) {
    const payload = {
      from_time: fromTime,
      to_time: toTime,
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
      `WMS PROD PICK: trang ${page}; ${fromTime} -> ${toTime}`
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

  return {
    allStaff,
    total
  };
}

// ==================================================
// 10. BÁO CÁO THỦ CÔNG - 6 TIẾNG
// ==================================================

async function getWmsProdPickData() {
  const timeRange = getVietnamSixHourRange();

  const result = await getWmsDataByRange(
    timeRange.from_time,
    timeRange.to_time
  );

  const employees = result.allStaff.map(person => {
    const hourly = [];

    for (let i = 0; i < REPORT_HOURS; i++) {
      const targetHour =
        (timeRange.startHour + i) % 24;

      hourly.push(
        getCountForHour(
          person.count_list,
          targetHour,
          i,
          0
        )
      );
    }

    const total = hourly.reduce(
      (sum, value) => sum + value,
      0
    );

    return {
      name:
        person.local_staff_name ||
        person.staff_name ||
        "Không rõ tên",

      email: person.staff_email || "",
      station: person.station_name || "",
      hourly,
      total,

      productivity: toSafeNumber(
        person.productivity
      ),

      manHour: toSafeNumber(person.man_hour),

      isAttainmentTargets:
        toSafeNumber(person.productivity) >= WMS_TARGET
    };
  });

  employees.sort(
    (a, b) => b.productivity - a.productivity
  );

  const teamHourly = Array(REPORT_HOURS).fill(0);

  for (const person of employees) {
    for (let hour = 0; hour < REPORT_HOURS; hour++) {
      teamHourly[hour] += person.hourly[hour];
    }
  }

  const teamTotal = teamHourly.reduce(
    (sum, value) => sum + value,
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

    total_staff: result.total,
    received_staff: employees.length,

    team_total: teamTotal,
    team_hourly: teamHourly,

    achieved_staff: achieved,
    below_target_staff: employees.length - achieved,

    employees
  };
}

// ==================================================
// 11. BÁO CÁO TỰ ĐỘNG - 1 TIẾNG VỪA KẾT THÚC
// ==================================================

async function getWmsProdPickOneHour(hourStart) {
  const fromTime = hourStart;
  const toTime = hourStart + 3599;

  const result = await getWmsDataByRange(
    fromTime,
    toTime
  );

  const hourLabel =
    `${formatVietnamHour(fromTime)}:00–` +
    `${formatVietnamHour(fromTime)}:59`;

  const employees = result.allStaff.map(person => {
    const hourCount = toSafeNumber(
      person.sum_count,
      0
    );

    return {
      name:
        person.local_staff_name ||
        person.staff_name ||
        "Không rõ tên",

      email: person.staff_email || "",
      station: person.station_name || "",

      hourly: [hourCount],
      total: hourCount,

      productivity: hourCount,
      manHour: toSafeNumber(person.man_hour),

      isAttainmentTargets: hourCount >= WMS_TARGET
    };
  });

  employees.sort(
    (a, b) => b.productivity - a.productivity
  );

  const teamTotal = employees.reduce(
    (sum, person) => sum + person.total,
    0
  );

  const achieved = employees.filter(
    person => person.productivity >= WMS_TARGET
  ).length;

  return {
    success: true,

    date: formatVietnamDate(fromTime),

    task_type: 40,
    task_name: "PROD PICK",
    target: WMS_TARGET,

    period: "1 giờ",
    hour_labels: [hourLabel],

    from_time: fromTime,
    to_time: toTime,

    total_staff: result.total,
    received_staff: employees.length,

    team_total: teamTotal,
    team_hourly: [teamTotal],

    achieved_staff: achieved,
    below_target_staff: employees.length - achieved,

    employees
  };
}

// ==================================================
// 12. TẠO ẢNH BÁO CÁO RÕ NÉT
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
    const hourlyCount = report.hour_labels.length;

    const hourlyHeaders = report.hour_labels
      .map(hour => `<th>${escapeHtml(hour)}</th>`)
      .join("");

    const rows = employees.map((person, index) => {
      const overallPass =
        person.productivity >= WMS_TARGET;

      // Tô màu từng khung giờ theo KPI riêng của giờ đó.
      const hourlyCells = person.hourly
        .slice(0, hourlyCount)
        .map(value => {
          const hourValue = toSafeNumber(value);
          const hourPass = hourValue >= WMS_TARGET;

          return `
            <td class="${hourPass ? "hour-pass" : "hour-fail"}">
              ${formatNumber(hourValue)}
            </td>
          `;
        })
        .join("");

      return `
        <tr>
          <td class="rank">${index + 1}</td>

          <td class="name">
            ${escapeHtml(person.name)}
          </td>

          <td class="total-cell">
            ${formatNumber(person.total)}
          </td>

          <td class="${overallPass ? "pass" : "fail"}">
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

    const isOneHour = hourlyCount === 1;

    const periodTitle = isOneHour
      ? `Khung giờ: ${report.hour_labels[0]}`
      : "Thời gian: 6 giờ gần nhất";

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
            padding: 30px;
            font-family: Arial, "Segoe UI", sans-serif;
            background: #eef2f7;
            color: #111827;
          }

          .container {
            background: #ffffff;
            padding: 30px;
            border-radius: 16px;
          }

          .title {
            font-size: 34px;
            font-weight: 900;
            margin-bottom: 14px;
            color: #111827;
            letter-spacing: 0.3px;
          }

          .subtitle {
            font-size: 19px;
            line-height: 1.5;
            margin-bottom: 10px;
            color: #334155;
            font-weight: 600;
          }

          .summary {
            display: flex;
            gap: 16px;
            margin: 24px 0;
          }

          .summary-card {
            flex: 1;
            padding: 20px;
            border-radius: 12px;
            background: #f1f5f9;
            border: 1px solid #dbe3ed;
          }

          .summary-label {
            font-size: 16px;
            color: #475569;
            margin-bottom: 9px;
            font-weight: 700;
          }

          .summary-value {
            font-size: 29px;
            font-weight: 900;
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
            font-size: 17px;
          }

          th, td {
            border: 1px solid #cbd5e1;
            padding: 13px 10px;
            text-align: center;
            white-space: nowrap;
          }

          th {
            background: #172554;
            color: #ffffff;
            font-weight: 800;
            font-size: 16px;
          }

          td {
            font-weight: 700;
            color: #1e293b;
          }

          td.name {
            text-align: left;
            font-weight: 800;
            min-width: 210px;
            white-space: normal;
          }

          td.rank {
            color: #64748b;
          }

          td.total-cell {
            background: #f1f5f9;
            font-weight: 900;
          }

          .pass,
          .hour-pass {
            background: #bbf7d0 !important;
            color: #14532d !important;
            font-weight: 900;
          }

          .fail,
          .hour-fail {
            background: #fecaca !important;
            color: #991b1b !important;
            font-weight: 900;
          }

          tbody tr:nth-child(even) td:not(.pass):not(.fail):not(.hour-pass):not(.hour-fail) {
            background: #f8fafc;
          }

          .legend {
            display: flex;
            gap: 22px;
            align-items: center;
            margin-top: 20px;
            font-size: 16px;
            font-weight: 800;
          }

          .legend-item {
            display: flex;
            align-items: center;
            gap: 8px;
          }

          .legend-color {
            width: 22px;
            height: 22px;
            border-radius: 5px;
            display: inline-block;
          }

          .legend-green {
            background: #bbf7d0;
            border: 1px solid #16a34a;
          }

          .legend-red {
            background: #fecaca;
            border: 1px solid #dc2626;
          }

          .footer {
            margin-top: 22px;
            font-size: 15px;
            color: #64748b;
            font-weight: 700;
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
            | ${escapeHtml(periodTitle)}
            | KPI: ${WMS_TARGET} sản phẩm/giờ
          </div>

          <div class="subtitle">
            ${escapeHtml(subtitle)}
          </div>

          <div class="summary">

            <div class="summary-card">
              <div class="summary-label">
                Tổng sản lượng ${isOneHour ? "1H" : "6H"}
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
                <th>TỔNG ${isOneHour ? "1H" : "6H"}</th>
                <th>PROD</th>
                ${hourlyHeaders}
              </tr>
            </thead>

            <tbody>
              ${
                rows ||
                `<tr><td colspan="${4 + hourlyCount}">Không có dữ liệu</td></tr>`
              }
            </tbody>
          </table>

          <div class="legend">
            <div class="legend-item">
              <span class="legend-color legend-green"></span>
              Đạt KPI (≥ ${WMS_TARGET})
            </div>

            <div class="legend-item">
              <span class="legend-color legend-red"></span>
              Chưa đạt KPI (< ${WMS_TARGET})
            </div>
          </div>

          <div class="footer">
            PROD PICK | ${escapeHtml(report.period)}
            | KPI ${WMS_TARGET}
          </div>

        </div>
      </body>
      </html>
    `;

    page = await browser.newPage({
      viewport: {
        width: isOneHour ? 1500 : 1900,
        height: 1400
      },
      deviceScaleFactor: 2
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
// 13. GỬI BÁO CÁO THỦ CÔNG KHI ĐƯỢC @
// ==================================================

async function sendPickReport(command, threadId = "") {
  const report = await getWmsProdPickData();

  let employees = [...report.employees];

  const keyword = normalizeText(command);

  const teamCommands = [
    "",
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
        `Bạn kiểm tra lại tên và thử lại nhé.`,
        { threadId }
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
        `Bạn nhập tên đầy đủ nhé:\n${names}`,
        { threadId }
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

  await sendBotImage(image, threadId);
}

// ==================================================
// 14. TỰ ĐỘNG GỬI BÁO CÁO VÀO PHÚT THỨ 05
// ==================================================

async function sendScheduledHourlyReport() {
  if (scheduledReportRunning) {
    return;
  }

  const now = new Date();
  const parts = getVietnamParts(now);

  // Chỉ chạy vào phút thứ 05.
  if (parts.minute !== 5) {
    return;
  }

  const reportKey =
    `${parts.year}-${parts.month}-${parts.day}-${parts.hour}`;

  // Chống gửi lặp trong cùng một giờ.
  if (lastScheduledReportKey === reportKey) {
    return;
  }

  lastScheduledReportKey = reportKey;
  scheduledReportRunning = true;

  try {
    const currentHourStart = vietnamHourToEpoch(parts);

    // Lấy đúng giờ vừa kết thúc.
    const previousHourStart =
      currentHourStart - 3600;

    const previousHourLabel =
      `${formatVietnamHour(previousHourStart)}:00–` +
      `${formatVietnamHour(previousHourStart)}:59`;

    console.log("==================================");
    console.log("BẮT ĐẦU BÁO CÁO PROD PICK TỰ ĐỘNG");
    console.log("Khung giờ:", previousHourLabel);
    console.log("==================================");

    const report = await getWmsProdPickOneHour(
      previousHourStart
    );

    const image = await createPickReportImage(
      report.employees,
      report,
      `BÁO CÁO PROD PICK - ${previousHourLabel}`,
      false
    );

    // Gửi tin nhắn @all riêng trước ảnh.
    // @all không gửi trong thread reply.
    await sendBotText(
      `📢 BÁO CÁO PROD PICK ${previousHourLabel}\n` +
      `Mọi người vui lòng kiểm tra sản lượng khung giờ vừa qua nhé.\n` +
      `KPI: ${WMS_TARGET} sản phẩm/giờ.`,
      { atAll: true }
    );

    // Sau đó gửi ảnh báo cáo đúng một khung giờ.
    await sendBotImage(image);

    console.log(
      "Đã gửi báo cáo tự động thành công:",
      previousHourLabel
    );

  } catch (error) {
    console.error(
      "LỖI BÁO CÁO PROD PICK TỰ ĐỘNG:",
      error
    );

    try {
      await sendBotText(
        "Không tạo được báo cáo PROD PICK tự động.\n" +
        "Lỗi: " + error.message
      );
    } catch (sendError) {
      console.error(
        "Không gửi được thông báo lỗi:",
        sendError.message
      );
    }

  } finally {
    scheduledReportRunning = false;
  }
}

// Kiểm tra mỗi 10 giây.
// Không cần mở laptop hoặc trình duyệt.

if (AUTO_REPORT_ENABLED) {
  console.log(
    "Đã bật lịch báo cáo tự động: phút thứ 05 mỗi giờ."
  );

  setInterval(() => {
    sendScheduledHourlyReport().catch(error => {
      console.error("Scheduler error:", error);
    });
  }, 10000);

} else {
  console.log("Báo cáo tự động đang tắt.");
}

// ==================================================
// 15. API XEM BÁO CÁO WMS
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
          toSafeNumber(person.hourly[selectedHour]) >= WMS_TARGET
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
// 16. API TẠO PNG RIÊNG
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
            padding: 25px;
            font-family: Arial, sans-serif;
            width: 900px;
            color: #111827;
          }

          h2 {
            font-size: 28px;
          }

          table {
            width: 100%;
            border-collapse: collapse;
            font-size: 17px;
          }

          th, td {
            border: 1px solid #d1d5db;
            padding: 12px;
            text-align: center;
          }

          th {
            background: #172554;
            color: white;
          }

          .pass {
            background: #bbf7d0;
            color: #14532d;
            font-weight: 900;
          }

          .fail {
            background: #fecaca;
            color: #991b1b;
            font-weight: 900;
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
        width: 940,
        height: 1100
      },
      deviceScaleFactor: 2
    });

    await page.setContent(html, {
      waitUntil: "domcontentloaded"
    });

    const image = await page.locator("body").screenshot({
      type: "png",
      fullPage: true,
      animations: "disabled"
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
// 17. START SERVER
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
  console.log("Manual report:", REPORT_HOURS, "hours");
  console.log("Automatic report: minute 05 every hour");
  console.log("Automatic enabled:", AUTO_REPORT_ENABLED);
  console.log("SeaTalk group:", SEATALK_GROUP_ID);
  console.log("==================================");
});

// ==================================================
// 18. GRACEFUL SHUTDOWN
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
