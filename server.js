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
const AUTO_REPORT_ENABLED = process.env.AUTO_REPORT_ENABLED !== "false";
const AUTO_REPORT_CHECK_MS = 15000;

const SEATALK_GROUP_ID = "OTQ1NDAwMzQ5Njk5";

const WMS_API =
  "https://wms.ssc.shopee.vn/mgmt/api/wms_pc/forward_wms_be/api/v2/openapi/mgmt/workspace/pc/data_wms__warehouse_operation_whs__outbound_productivity_info_ri";

let browserPromise = null;
let seatalkToken = "";
let seatalkTokenExpiry = 0;
let lastScheduledReportKey = "";
let scheduledReportInFlight = false;
const scheduledReportProgress = new Map();
const processedMessageIds = new Map();

// ==================================================
// 2. BODY PARSER
// ==================================================

app.use(
  express.raw({
    type: () => true,
    limit: "5mb"
  })
);

function parseRequestBody(req) {
  if (!Buffer.isBuffer(req.body)) return req.body || {};

  const raw = req.body.toString("utf8");
  const contentType = String(req.headers["content-type"] || "").toLowerCase();

  if (!raw) return {};

  if (contentType.includes("application/json") || contentType.includes("+json")) {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }

  if (contentType.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(raw));
  }

  try {
    return JSON.parse(raw);
  } catch {
    return Object.fromEntries(new URLSearchParams(raw));
  }
}

// ==================================================
// 3. COMMON HELPERS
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
    hourCycle: "h23"
  }).formatToParts(date);

  const get = type => Number(parts.find(part => part.type === type).value);

  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute")
  };
}

function vietnamHourStartUnix(date = new Date()) {
  const p = getVietnamParts(date);
  return Math.floor(
    Date.UTC(p.year, p.month - 1, p.day, p.hour) / 1000 - 7 * 3600
  );
}

function formatVietnamHour(unixSeconds) {
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    hourCycle: "h23"
  }).format(new Date(unixSeconds * 1000));
}

function getVietnamSixHourRange() {
  const now = new Date();
  const currentHourStart = vietnamHourStartUnix(now);
  const from_time = currentHourStart - (REPORT_HOURS - 1) * 3600;
  const to_time = Math.floor(now.getTime() / 1000);

  const hourLabels = [];
  for (let i = 0; i < REPORT_HOURS; i++) {
    hourLabels.push(`${formatVietnamHour(from_time + i * 3600)}:00`);
  }

  return { from_time, to_time, hourLabels };
}

function getPreviousCompletedHourRange(date = new Date()) {
  const currentHourStart = vietnamHourStartUnix(date);
  const from_time = currentHourStart - 3600;
  const to_time = currentHourStart - 1;

  return {
    from_time,
    to_time,
    hourLabels: [`${formatVietnamHour(from_time)}:00`],
    hourStart: from_time
  };
}

function normalizeHourlyCounts(countList, expectedLength = REPORT_HOURS) {
  const hours = Array(expectedLength).fill(0);
  if (!Array.isArray(countList)) return hours;

  for (let i = 0; i < Math.min(countList.length, expectedLength); i++) {
    hours[i] = toSafeNumber(countList[i]);
  }
  return hours;
}

function getLastActiveHourIndex(hourly) {
  for (let i = hourly.length - 1; i >= 0; i--) {
    if (toSafeNumber(hourly[i]) > 0) return i;
  }
  return -1;
}

function isDuplicateMessage(messageId) {
  if (!messageId) return false;
  const now = Date.now();
  for (const [id, timestamp] of processedMessageIds.entries()) {
    if (now - timestamp > 10 * 60 * 1000) processedMessageIds.delete(id);
  }

  if (processedMessageIds.has(messageId)) return true;
  processedMessageIds.set(messageId, now);
  return false;
}

// ==================================================
// 4. PLAYWRIGHT BROWSER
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
  if (seatalkToken && Date.now() < seatalkTokenExpiry) {
    return seatalkToken;
  }

  const appId = process.env.SEATALK_APP_ID;
  const appSecret = process.env.SEATALK_APP_SECRET;

  if (!appId || !appSecret) {
    throw new Error("Thiếu SEATALK_APP_ID hoặc SEATALK_APP_SECRET trong Render.");
  }

  const response = await fetch("https://openapi.seatalk.io/auth/app_access_token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      app_id: appId,
      app_secret: appSecret
    })
  });

  const data = await response.json();

  if (!response.ok || Number(data.code) !== 0 || !data.app_access_token) {
    throw new Error("SeaTalk lấy Access Token thất bại: " + JSON.stringify(data));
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
// 7. SEND SEATALK MESSAGE / IMAGE
// ==================================================
async function sendBotMessage(message, threadId = null) {
  const token = await getSeaTalkToken();
  const normalizedThreadId = threadId ? String(threadId).trim() : "";

  // Theo tài liệu SeaTalk:
  // thread_id phải nằm bên trong message, không nằm ở cấp ngoài.
  const payload = {
    group_id: SEATALK_GROUP_ID,
    message: {
      ...message,
      ...(normalizedThreadId
        ? { thread_id: normalizedThreadId }
        : {})
    }
  };

  console.log("========== SEATALK SEND ==========");
  console.log("SEND MODE:", normalizedThreadId ? "THREAD REPLY" : "GROUP MESSAGE");
  console.log("THREAD ID:", normalizedThreadId || "(gửi ngoài nhóm)");
  console.log("MESSAGE TAG:", message?.tag || "unknown");
  console.log("THREAD ID LOCATION:", normalizedThreadId
    ? "message.thread_id"
    : "none");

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

  const responseText = await response.text();
  let result;

  try {
    result = responseText ? JSON.parse(responseText) : {};
  } catch {
    result = { raw_response: responseText };
  }

  console.log("SEND HTTP STATUS:", response.status);
  console.log("SEND RESPONSE:", JSON.stringify(result));

  if (!response.ok || Number(result.code) !== 0) {
    throw new Error("Bot gửi tin thất bại: " + JSON.stringify(result));
  }

  // Kiểm tra tin nhắn vừa gửi trong Thread.
  if (normalizedThreadId && result.message_id) {
    try {
      const checkUrl =
        "https://openapi.seatalk.io/messaging/v2/group_chat/get_thread_by_thread_id" +
        `?group_id=${encodeURIComponent(SEATALK_GROUP_ID)}` +
        `&thread_id=${encodeURIComponent(normalizedThreadId)}`;

      const checkResponse = await fetch(checkUrl, {
        method: "GET",
        headers: {
          "Authorization": `Bearer ${token}`
        }
      });

      const checkText = await checkResponse.text();
      let checkResult;

      try {
        checkResult = checkText ? JSON.parse(checkText) : {};
      } catch {
        checkResult = { raw_response: checkText };
      }

      // SeaTalk trả danh sách trong thread_messages.
      const threadMessages = Array.isArray(checkResult.thread_messages)
        ? checkResult.thread_messages
        : Array.isArray(checkResult.messages)
          ? checkResult.messages
          : Array.isArray(checkResult.data?.thread_messages)
            ? checkResult.data.thread_messages
            : Array.isArray(checkResult.data?.messages)
              ? checkResult.data.messages
              : [];

      const foundInThread = threadMessages.some(
        item =>
          String(item?.message_id || "") === String(result.message_id)
      );

      console.log("========== THREAD CHECK ==========");
      console.log("CHECK HTTP STATUS:", checkResponse.status);
      console.log("CHECK API CODE:", checkResult.code);
      console.log("THREAD ID:", normalizedThreadId);
      console.log("SENT MESSAGE ID:", result.message_id);
      console.log("THREAD MESSAGE COUNT:", threadMessages.length);
      console.log(
        "MESSAGE FOUND IN THREAD:",
        foundInThread ? "YES" : "NO"
      );

      if (!checkResponse.ok || Number(checkResult.code) !== 0) {
        console.warn(
          "Không xác minh được Thread:",
          JSON.stringify(checkResult)
        );
      } else if (!foundInThread) {
        console.warn(
          "Chưa tìm thấy message_id trong danh sách Thread."
        );
      }
    } catch (checkError) {
      console.error("THREAD CHECK FAILED:", checkError.message);
    }
  }

  return result;
}

async function sendBotText(content, threadId = null, atAll = false) {
  const message = {
    tag: "text",
    text: {
      format: 2,
      content,
      ...(atAll ? { at_all: true } : {})
    }
  };

  return await sendBotMessage(message, threadId);
}

async function sendBotImage(buffer, threadId = null) {
  const message = {
    tag: "image",
    image: {
      content: buffer.toString("base64")
    }
  };

  return await sendBotMessage(message, threadId);
}

// ==================================================
// 8. CALLBACK COMMAND PARSER
// ==================================================

function extractCommand(message) {
  const text = String(message?.text?.plain_text || "").trim();
  const mentions = message?.text?.mentioned_list || [];

  let command = text;

  for (const mention of mentions) {
    const username = String(mention.username || "").trim();
    if (!username) continue;

    const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    command = command.replace(new RegExp(`@?${escaped}`, "i"), "");
  }

  command = command.replace(/^@?Prod\s+Picker\s*/i, "");
  return command.trim();
}
app.post("/callback", (req, res) => {
  const startedAt = Date.now();
  let body;

  try {
    body = parseRequestBody(req);
  } catch (error) {
    console.error("Callback parse error:", error.message);
    return res.status(400).json({ error: "Invalid request body" });
  }

  const eventType = body?.event_type;
  console.log("========== SEATALK CALLBACK ==========");
  console.log("Event:", eventType);
  // SeaTalk callback URL verification.
  if (eventType === "event_verification") {
    const challenge = body?.event?.seatalk_challenge;

    if (typeof challenge !== "string" || !challenge) {
      return res.status(400).json({ error: "Missing seatalk_challenge" });
    }

    return res.status(200).json({ seatalk_challenge: challenge });
  }

  if (eventType !== "new_mentioned_message_received_from_group_chat") {
    return res.status(200).json({ success: true, ignored: true });
  }

  const event = body?.event || {};
  const message = event.message || {};
  if (event.group_id !== SEATALK_GROUP_ID) {
    return res.status(200).json({ success: true, ignored: true });
  }

  const messageId = String(message.message_id || "");
  if (isDuplicateMessage(messageId)) {
    console.log("Bỏ qua callback trùng:", messageId);
    return res.status(200).json({ success: true, duplicate: true });
  }

  const command = extractCommand(message);

  // Trong callback của tin nhắn gốc, thread_id có thể rỗng: khi đó dùng
  // message_id của chính tin nhắn gốc để mở/reply vào Thread đó.
  // Nếu người dùng mention bot ngay trong một Thread có sẵn, ưu tiên thread_id.
  const replyThreadId = String(message.thread_id || message.message_id || "").trim() || null;

  console.log("MESSAGE ID:", message.message_id || "(không có)");
  console.log("MESSAGE THREAD ID:", message.thread_id || "(rỗng)");
  console.log("ROOT MESSAGE FALLBACK:", message.thread_id ? "không dùng" : (message.message_id || "(không có)"));
  console.log("SELECTED THREAD ID:", replyThreadId || "(không có)");

  res.status(200).json({ success: true, received: true });

  console.log("Callback response:", Date.now() - startedAt, "ms");

  if (!command) return;

  setImmediate(async () => {
    try {
      console.log("Bắt đầu tạo báo cáo:", command);
      await sendPickReport(command, replyThreadId);
      console.log("Đã gửi báo cáo thành công.");
    } catch (error) {
      console.error("PROD PICK BOT ERROR:", error);

      try {
        await sendBotText(
          "Không tạo được báo cáo PROD PICK.\nLỗi: " + error.message,
          replyThreadId
        );
      } catch (sendError) {
        console.error("Không gửi được thông báo lỗi:", sendError.message);
      }
    }
  });
});

// ==================================================
// 9. WMS FETCH
// ==================================================

async function getWmsDataByRange(fromTime, toTime) {
  const cookie = process.env.WMS_COOKIE;
  const csrf = process.env.WMS_CSRF_TOKEN;
  const userEmail = process.env.WMS_USER_EMAIL;

  if (!cookie || !csrf || !userEmail) {
    throw new Error("Thiếu WMS_COOKIE, WMS_CSRF_TOKEN hoặc WMS_USER_EMAIL trong Render.");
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

    console.log(`WMS PROD PICK: đang lấy trang ${page}`);

    const response = await fetch(WMS_API, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "accept": "application/json",
        "cookie": cookie,
        "x-csrftoken": csrf,
        "origin": "https://wms.ssc.shopee.vn",
        "referer": "https://wms.ssc.shopee.vn/mgmt/dashboard/wmsmgmtpc/outbound/productivity"
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      throw new Error(`WMS HTTP ${response.status}, trang ${page}.`);
    }

    const result = await response.json();

    if (Number(result?.retcode) !== 0) {
      throw new Error("WMS trả lỗi: " + (result?.message || JSON.stringify(result)));
    }

    const data = result?.data || {};
    const staffList = Array.isArray(data.list) ? data.list : [];
    total = toSafeNumber(data.total, total);

    for (const person of staffList) {
      const email = String(person?.staff_email || "").toLowerCase();
      if (email && seenEmails.has(email)) continue;
      if (email) seenEmails.add(email);
      allStaff.push(person);
    }

    console.log(`Trang ${page}: ${staffList.length} nhân viên; đã lấy ${allStaff.length}/${total}`);

    if (staffList.length === 0 || (total > 0 && allStaff.length >= total)) break;

    page++;
    if (page > 20) throw new Error("Số trang WMS vượt giới hạn an toàn.");
  }

  return { allStaff, total };
}

// ==================================================
// 10. BUILD MANUAL 6-HOUR REPORT
// ==================================================

async function getWmsProdPickData() {
  const timeRange = getVietnamSixHourRange();
  const { allStaff, total } = await getWmsDataByRange(
    timeRange.from_time,
    timeRange.to_time
  );

  const employees = allStaff.map(person => ({
    name: person.local_staff_name || person.staff_name || "Không rõ tên",
    email: person.staff_email || "",
    station: person.station_name || "",
    hourly: normalizeHourlyCounts(person.count_list, REPORT_HOURS),
    total: toSafeNumber(person.sum_count),
    productivity: toSafeNumber(person.productivity),
    manHour: toSafeNumber(person.man_hour)
  }));

  employees.sort((a, b) => b.productivity - a.productivity);

  const teamHourly = Array(REPORT_HOURS).fill(0);
  for (const person of employees) {
    for (let hour = 0; hour < REPORT_HOURS; hour++) {
      teamHourly[hour] += person.hourly[hour];
    }
  }

  const teamTotal = employees.reduce((sum, person) => sum + person.total, 0);
  const achieved = employees.filter(person => person.productivity >= WMS_TARGET).length;

  return {
    success: true,
    date: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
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
 // 11. BUILD PREVIOUS COMPLETED ONE-HOUR REPORT
 // ==================================================

async function getWmsProdPickOneHour(
  hourRange = getPreviousCompletedHourRange()
) {
  const { allStaff, total } = await getWmsDataByRange(
    hourRange.from_time,
    hourRange.to_time
  );

  const employees = allStaff.map(person => {
    // WMS đang được truy vấn đúng một giờ.
    // sum_count là tổng sản lượng trong khung giờ đó.
    const hourCount = toSafeNumber(person.sum_count);

    return {
      name: person.local_staff_name || person.staff_name || "Không rõ tên",
      email: person.staff_email || "",
      station: person.station_name || "",
      hourly: [hourCount],
      total: hourCount,
      productivity: hourCount,
      manHour: toSafeNumber(person.man_hour)
    };
  });

  // Sắp xếp sản lượng từ cao xuống thấp.
  employees.sort((a, b) => b.productivity - a.productivity);

  // Tính tổng sản lượng toàn đội.
  const teamHourly = [
    employees.reduce((sum, person) => sum + person.total, 0)
  ];

  const teamTotal = teamHourly[0];

  // Đếm số nhân viên đạt và chưa đạt KPI.
  const achieved = employees.filter(
    person => person.productivity >= WMS_TARGET
  ).length;

  const belowTarget = employees.length - achieved;

  return {
    success: true,

    date: new Date().toLocaleDateString("vi-VN", {
      timeZone: "Asia/Ho_Chi_Minh"
    }),

    task_type: 40,
    task_name: "PROD PICK",
    target: WMS_TARGET,

    period: "Giờ hoàn tất gần nhất",

    hour_labels: hourRange.hourLabels,

    from_time: hourRange.from_time,
    to_time: hourRange.to_time,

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
// 12. CREATE REPORT PNG
// ==================================================

// 12. CREATE REPORT PNG
// ==================================================
async function createPickReportImage(employees, report, title, individual = false) {
  const browser = await getBrowser();
  let page = null;

  try {
    const hourLabels = Array.isArray(report.hour_labels)
      ? report.hour_labels
      : [];

    const hourlyHeaders = hourLabels
      .map(hour => `<th class="hour-head">${escapeHtml(hour)}</th>`)
      .join("");

    const rows = employees.map((person, index) => {
      const lastActiveIndex = getLastActiveHourIndex(person.hourly || []);

      const hourlyCells = hourLabels.map((_, hourIndex) => {
        const value = toSafeNumber(person.hourly?.[hourIndex]);

        if (hourIndex > lastActiveIndex) {
          return `<td class="empty"></td>`;
        }

        const cellClass = value >= WMS_TARGET ? "pass" : "fail";
        const icon = value >= WMS_TARGET ? "✓" : "✕";

        return `
          <td class="hour-cell ${cellClass}">
            <span class="status-icon">${icon}</span>
            <span>${formatNumber(value)}</span>
          </td>
        `;
      }).join("");

      const prodClass = person.productivity >= WMS_TARGET
        ? "pass"
        : "fail";

      const prodIcon = person.productivity >= WMS_TARGET ? "✓" : "✕";

      return `
        <tr>
          <td class="number">${index + 1}</td>
          <td class="name" title="${escapeHtml(person.name)}">
            ${escapeHtml(person.name)}
          </td>
          <td class="total">${formatNumber(person.total)}</td>
          <td class="prod ${prodClass}">
            <span class="prod-number">${formatNumber(person.productivity)}</span>
            <span class="prod-unit">SP/giờ</span>
            <span class="prod-status">${prodIcon}</span>
          </td>
          ${hourlyCells}
        </tr>
      `;
    }).join("");

    const subtitle = individual
      ? `Nhân viên: ${employees[0]?.name || ""}`
      : `Tổng ${report.received_staff} nhân viên`;

    const period = report.period || "6 giờ gần nhất";

    const summaryTotal = individual
      ? employees[0]?.total
      : report.team_total;

    const achievedCount = individual
      ? (employees[0]?.productivity >= WMS_TARGET ? 1 : 0)
      : report.achieved_staff;

    const belowCount = individual
      ? (employees[0]?.productivity < WMS_TARGET ? 1 : 0)
      : report.below_target_staff;

    const columnCount = 4 + hourLabels.length;

    const html = `
      <!doctype html>
      <html lang="vi">
      <head>
        <meta charset="utf-8">

        <style>
          * {
            box-sizing: border-box;
          }

          body {
            margin: 0;
            padding: 26px;
            font-family: Arial, "Noto Sans", sans-serif;
            background: #fff3f8;
            color: #29234f;
          }

          .container {
            width: 100%;
            padding: 26px;
            background: #fffafd;
            border: 3px solid #ffc4df;
            border-radius: 28px;
            overflow: hidden;
          }

          .header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 18px;
            margin-bottom: 12px;
          }

          .title {
            flex: 1;
            padding: 18px 24px;
            border-radius: 24px;
            background: linear-gradient(135deg, #ff72b5, #ed2388);
            color: white;
            font-size: 34px;
            font-weight: 900;
            text-align: center;
            box-shadow: 0 5px 0 #f7b5d5;
          }

          .kpi-badge {
            padding: 18px 22px;
            border: 2px solid #f8acd0;
            border-radius: 22px;
            background: #fff0f7;
            color: #71305a;
            font-size: 21px;
            font-weight: 800;
            white-space: nowrap;
          }

          .period {
            display: inline-block;
            margin: 4px 0 16px;
            padding: 10px 24px;
            border-radius: 30px;
            background: #ffe0ef;
            color: #a51d68;
            font-size: 20px;
            font-weight: 800;
          }

          .subtitle {
            margin-bottom: 16px;
            color: #66536e;
            font-size: 16px;
            font-weight: 600;
          }

          .summary {
            display: flex;
            gap: 14px;
            margin: 18px 0 22px;
          }

          .summary-card {
            flex: 1;
            padding: 16px 18px;
            border: 2px solid #f7d4e5;
            border-radius: 20px;
            background: #fff1f7;
          }

          .summary-card.total-card {
            background: #fff0e8;
            border-color: #ffd4c0;
          }

          .summary-card.pass-card {
            background: #effcf2;
            border-color: #bcebc8;
          }

          .summary-card.fail-card {
            background: #fff0f5;
            border-color: #ffc2d9;
          }

          .summary-label {
            margin-bottom: 7px;
            color: #80647a;
            font-size: 15px;
            font-weight: 700;
          }

          .summary-value {
            font-size: 36px;
            font-weight: 900;
            color: #34244f;
          }

          .green {
            color: #168447;
          }

          .red {
            color: #e32968;
          }

          .legend {
            display: flex;
            justify-content: flex-end;
            gap: 12px;
            margin-bottom: 12px;
          }

          .legend-item {
            padding: 8px 16px;
            border-radius: 20px;
            font-size: 14px;
            font-weight: 800;
          }

          .legend-pass {
            color: #16783b;
            background: #e3f9e9;
          }

          .legend-fail {
            color: #c51e58;
            background: #ffe2ed;
          }

          table {
            width: 100%;
            border-collapse: separate;
            border-spacing: 0;
            table-layout: fixed;
            border: 2px solid #f5bad7;
            border-radius: 18px;
            overflow: hidden;
            font-size: 16px;
          }

          th, td {
            padding: 13px 5px;
            text-align: center;
            border-right: 1px solid #f3d5e3;
            border-bottom: 1px solid #f3d5e3;
            white-space: nowrap;
            overflow: hidden;
          }

          th {
            padding: 16px 5px;
            background: #f34c9c;
            color: white;
            font-size: 16px;
            font-weight: 900;
          }

          th:first-child,
          td.number {
            width: 45px;
          }

          th:nth-child(2),
          td.name {
            width: 145px;
          }

          th:nth-child(3),
          td.total {
            width: 100px;
          }

          th:nth-child(4),
          td.prod {
            width: 135px;
          }

          th.hour-head {
            min-width: 0;
          }

          td.number {
            color: #80647a;
            font-weight: 700;
            background: #fff8fc;
            font-size: 15px;
          }

          td.name {
            text-align: left;
            padding-left: 10px;
            padding-right: 6px;
            font-size: 14px;
            font-weight: 800;
            color: #34244f;
            background: #fffafd;
            text-overflow: ellipsis;
          }

          td.total {
            font-size: 21px;
            font-weight: 900;
            color: #514264;
            background: #fffafd;
          }

          td.prod {
            font-weight: 900;
          }

          .prod-number {
            display: block;
            font-size: 36px;
            line-height: 1.15;
            font-weight: 900;
          }

          .prod-unit {
            display: block;
            margin-top: 3px;
            font-size: 12px;
            font-weight: 700;
          }

          .prod-status {
            display: inline-block;
            margin-top: 4px;
            font-size: 16px;
            font-weight: 900;
          }

          td.hour-cell {
            font-size: 28px;
            font-weight: 900;
            padding: 15px 3px;
          }

          .status-icon {
            margin-right: 3px;
            font-size: 18px;
          }

          .pass {
            background: #e4fae9 !important;
            color: #14783b !important;
          }

          .fail {
            background: #ffe2ed !important;
            color: #d51e5b !important;
          }

          .empty {
            background: #fff8fc;
            color: transparent;
          }

          tbody tr:last-child td {
            border-bottom: none;
          }

          tr td:last-child,
          tr th:last-child {
            border-right: none;
          }

          .footer {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            margin-top: 20px;
            padding: 17px 22px;
            border: 2px solid #f7bad7;
            border-radius: 22px;
            background: linear-gradient(100deg, #fff0f7, #ffe0ef);
          }

          .footer-summary {
            font-size: 19px;
            font-weight: 800;
            color: #34244f;
          }

          .footer-summary strong {
            color: #e72e88;
            font-size: 34px;
          }

          .footer-note {
            color: #bc4383;
            font-size: 17px;
            font-weight: 800;
            white-space: nowrap;
          }

          .decoration {
            margin-top: 15px;
            text-align: right;
            color: #d94d98;
            font-size: 17px;
            font-weight: 800;
          }
        </style>
      </head>

      <body>
        <div class="container">

          <div class="header">
            <div class="title">
              💗 ${escapeHtml(title)}
            </div>

            <div class="kpi-badge">
              🎯 KPI: ${WMS_TARGET} SP/giờ
            </div>
          </div>

          <div class="period">
            ♡ ${escapeHtml(period)} ♡
          </div>

          <div class="subtitle">
            Ngày: ${escapeHtml(report.date)}
            &nbsp; | &nbsp;
            ${escapeHtml(subtitle)}
          </div>

          <div class="summary">

            <div class="summary-card total-card">
              <div class="summary-label">📦 Tổng sản lượng</div>
              <div class="summary-value">
                ${formatNumber(summaryTotal)}
              </div>
            </div>

            <div class="summary-card pass-card">
              <div class="summary-label">✓ Đạt KPI</div>
              <div class="summary-value green">
                ${formatNumber(achievedCount)}
              </div>
            </div>

            <div class="summary-card fail-card">
              <div class="summary-label">✕ Chưa đạt KPI</div>
              <div class="summary-value red">
                ${formatNumber(belowCount)}
              </div>
            </div>

          </div>

          <div class="legend">
            <div class="legend-item legend-pass">🟢 Đạt KPI</div>
            <div class="legend-item legend-fail">💗 Chưa đạt KPI</div>
          </div>

          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>PICKER</th>
                <th>TỔNG</th>
                <th>PROD</th>
                ${hourlyHeaders}
              </tr>
            </thead>

            <tbody>
              ${
                rows ||
                `<tr><td colspan="${columnCount}">Không có dữ liệu</td></tr>`
              }
            </tbody>
          </table>

          <div class="footer">
            <div class="footer-summary">
              🏆 Tổng kết:
              <strong>${formatNumber(achievedCount)} / ${formatNumber(
                individual ? 1 : report.received_staff
              )}</strong>
              nhân viên đạt KPI
            </div>

            <div class="footer-note">
              💗 Cố gắng nhé!
            </div>
          </div>

          <div class="decoration">
            🌸 PROD PICK | Chúc cả đội làm việc hiệu quả 🌸
          </div>

        </div>
      </body>
      </html>
    `;

    page = await browser.newPage({
      viewport: { width: 1900, height: 1400 },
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
      throw new Error("Ảnh báo cáo quá lớn để gửi qua SeaTalk.");
    }

    return image;

  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }
}


// ==================================================
// 13. MANUAL REPORT: TEAM OR INDIVIDUAL
// ==================================================

async function sendPickReport(command, threadId = null) {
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
        person => normalizeText(person.name).includes(keyword)
      );
    }

    if (employees.length === 0) {
      await sendBotText(
        `Không tìm thấy nhân viên "${command}".\nBạn kiểm tra lại tên và thử lại nhé.`,
        threadId
      );
      return;
    }

    if (employees.length > 1) {
      const names = employees.slice(0, 15)
        .map((person, index) => `${index + 1}. ${person.name}`)
        .join("\n");

      await sendBotText(
        `Có nhiều nhân viên trùng từ khóa "${command}".\nBạn nhập tên đầy đủ nhé:\n${names}`,
        threadId
      );
      return;
    }

    title = `BÁO CÁO PROD PICK - ${employees[0].name}`;
  }

  console.log(`Tạo ảnh ${isTeam ? "toàn đội" : "cá nhân"}: ${employees.length} nhân viên`);

  // Tạo ảnh báo cáo trước khi gửi.
  const image = await createPickReportImage(
    employees,
    report,
    title,
    !isTeam
  );

  // Gửi phần tóm tắt và ảnh báo cáo vào CÙNG một Thread.
  // Với yêu cầu từ tin nhắn gốc, threadId chính là message_id của tin nhắn gốc;
  // với yêu cầu nằm trong Thread có sẵn, dùng message.thread_id từ callback.
 
const summaryLines = [];

if (isTeam) {
  summaryLines.push(
    `📊 BÁO CÁO PROD PICK | ${report.period || "6 giờ gần nhất"}`,
    "",
    `🎯 KPI mục tiêu: ${WMS_TARGET} SP/giờ`,
    `📦 Tổng sản lượng: ${formatNumber(report.team_total)} sản phẩm`,
    "",
    "👥 NHÂN SỰ",
    `• Tổng nhân viên: ${report.received_staff}`,
    `• 🟢 Đạt KPI: ${report.achieved_staff}`,
    `• 🔴 Chưa đạt KPI: ${report.below_target_staff}`
  );
} else {
  const person = employees[0];

  summaryLines.push(
    `📊 BÁO CÁO PROD PICK - ${person.name}`,
    `⏰ Thời gian: ${report.period || "6 giờ gần nhất"}`,
    `🎯 KPI mục tiêu: ${WMS_TARGET} SP/giờ`,
    `📦 Tổng sản lượng: ${formatNumber(person.total)} sản phẩm`,
    `⚡ Prod: ${formatNumber(person.productivity)} SP/giờ`,
    person.productivity >= WMS_TARGET
      ? "🟢 ĐẠT KPI"
      : "🔴 CHƯA ĐẠT KPI"
  );
}

await sendBotText(summaryLines.join("\n"), threadId);
await sendBotImage(image, threadId);
}
// ==================================================
// 14. AUTOMATIC REPORT AT MINUTE 05
// ==================================================

async function sendScheduledHourlyReport() {
  if (!AUTO_REPORT_ENABLED) return;

  const now = new Date();
  const parts = getVietnamParts(now);

  // Báo cáo giờ trước được kích hoạt từ phút 05. Nếu Render khởi động lại
  // sau phút 05 trong cùng giờ, scheduler vẫn có thể chạy bù thay vì bỏ lỡ.
  if (parts.minute < 5) return;

  const hourRange = getPreviousCompletedHourRange(now);
  const reportKey = `${parts.year}-${parts.month}-${parts.day}-${parts.hour}`;

  const progress = scheduledReportProgress.get(reportKey) || {
    textSent: false,
    imageSent: false,
    complete: false,
    lastAttemptAt: 0,
    errorNoticeSent: false
  };

  if (progress.complete || scheduledReportInFlight) return;

  // Tránh gọi WMS liên tục khi có lỗi; thử lại sau 60 giây trong cùng giờ.
  if (Date.now() - progress.lastAttemptAt < 60000) return;

  progress.lastAttemptAt = Date.now();
  scheduledReportProgress.set(reportKey, progress);
  scheduledReportInFlight = true;

  try {
    console.log(`Bắt đầu báo cáo tự động PROD PICK: ${reportKey}`);

    const report = await getWmsProdPickOneHour(hourRange);
    const hourLabel = report.hour_labels[0];

    // Tạo ảnh trước khi gửi thông báo để tránh gửi @all nếu việc tạo ảnh lỗi.
    const image = await createPickReportImage(
      report.employees,
      report,
      `BÁO CÁO PROD PICK - ${hourLabel}`,
      false
    );

    if (!progress.textSent) {
      await sendBotText(
       `📊 BÁO CÁO PROD PICK | ${hourLabel}\n\n` +
`🎯 KPI mục tiêu: ${WMS_TARGET} SP/giờ\n` +
`📦 Tổng sản lượng: ${formatNumber(report.team_total)} sản phẩm\n\n` +
`👥 NHÂN SỰ\n` +
`• Tổng nhân viên: ${report.received_staff}\n` +
`• 🟢 Đạt KPI: ${report.achieved_staff}\n` +
`• 🔴 Chưa đạt KPI: ${report.below_target_staff}`,
        null,
        true
      );
      progress.textSent = true;
      scheduledReportProgress.set(reportKey, progress);
    }

    if (!progress.imageSent) {
      await sendBotImage(image);
      progress.imageSent = true;
      scheduledReportProgress.set(reportKey, progress);
    }

    progress.complete = true;
    lastScheduledReportKey = reportKey;
    scheduledReportProgress.set(reportKey, progress);

    // Giữ map gọn, chỉ cần trạng thái của vài giờ gần nhất.
    for (const key of scheduledReportProgress.keys()) {
      if (key !== reportKey) scheduledReportProgress.delete(key);
    }

    console.log(`Đã gửi đầy đủ báo cáo tự động giờ ${hourLabel}.`);
  } catch (error) {
    console.error("Lỗi báo cáo tự động PROD PICK:", error);

    if (!progress.errorNoticeSent) {
      try {
        await sendBotText(
          `Báo cáo PROD PICK tự động đang gặp lỗi, hệ thống sẽ thử lại.\nLỗi: ${error.message}`
        );
        progress.errorNoticeSent = true;
      } catch (sendError) {
        console.error("Không gửi được thông báo lỗi tự động:", sendError.message);
      }
    }

    scheduledReportProgress.set(reportKey, progress);
  } finally {
    scheduledReportInFlight = false;
  }
}

if (AUTO_REPORT_ENABLED) {
  setInterval(() => {
    sendScheduledHourlyReport().catch(error => {
      console.error("Scheduler error:", error);
    });
  }, AUTO_REPORT_CHECK_MS);

  console.log("Automatic hourly report: enabled (minute 05, Vietnam time; retry enabled)");
} else {
  console.log("Automatic hourly report: disabled");
}

// ==================================================
// 15. API: WMS PICK REPORT
// ==================================================

app.get("/wms-pick-report", async (req, res) => {
  try {
    if (RENDER_KEY && req.headers["x-render-key"] !== RENDER_KEY) {
      return res.status(401).json({
        success: false,
        error: "Unauthorized"
      });
    }

    const mode = String(req.query.mode || "manual").toLowerCase();

    let report;

    if (mode === "hourly" || mode === "auto") {
      report = await getWmsProdPickOneHour();
    } else {
      report = await getWmsProdPickData();
    }

    const result = {
      success: true,
      date: report.date,
      task_type: report.task_type,
      task_name: report.task_name,
      target: report.target,
      period: report.period,
      hour_labels: report.hour_labels,
      from_time: report.from_time,
      to_time: report.to_time,
      total_staff: report.total_staff,
      received_staff: report.received_staff,
      team_total: report.team_total,
      team_hourly: report.team_hourly,
      achieved_staff: report.achieved_staff,
      below_target_staff: report.below_target_staff,
      employees: report.employees
    };

    const selectedHour = Number(req.query.hour);

    if (
      Number.isInteger(selectedHour) &&
      selectedHour >= 0 &&
      selectedHour < report.hour_labels.length
    ) {
      result.selected_hour = selectedHour;
      result.selected_hour_label = report.hour_labels[selectedHour];

      result.hourly_rows = report.employees.map(person => ({
        name: person.name,
        email: person.email,
        hour: selectedHour,
        hour_label: report.hour_labels[selectedHour],
        hour_value: person.hourly[selectedHour] || 0,
        total: person.total,
        productivity: person.productivity,
        status: person.hourly[selectedHour] >= WMS_TARGET
          ? "PASS"
          : "BELOW_TARGET"
      })).sort((a, b) => b.hour_value - a.hour_value);
    }

    return res.status(200).json(result);
  } catch (error) {
    console.error("WMS PROD PICK ERROR:", error.message);

    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// ==================================================
// 16. API: RENDER PNG
// ==================================================

app.post("/render-pick-png", async (req, res) => {
  if (RENDER_KEY && req.headers["x-render-key"] !== RENDER_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  let page = null;

  try {
    const body = parseRequestBody(req);
    const date = String(body.date || "");
    const hour = toSafeNumber(body.hour);
    const targetProd = toSafeNumber(body.targetProd, WMS_TARGET);

    const rawRows = Array.isArray(body.rows) ? body.rows.slice(0, 300) : [];
    const sorted = [...rawRows].sort(
      (a, b) => toSafeNumber(b.hourValue) - toSafeNumber(a.hourValue)
    );

    const rows = sorted.map((row, index) => {
      const value = toSafeNumber(row.hourValue);
      const total = toSafeNumber(row.total);
      const cellClass = value >= targetProd ? "pass" : "fail";

      return `
        <tr>
          <td>${index + 1}</td>
          <td>${escapeHtml(row.name)}</td>
          <td>${formatNumber(total)}</td>
          <td class="${cellClass}">${formatNumber(value)}</td>
        </tr>
      `;
    }).join("");

    const html = `
      <!doctype html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          * { box-sizing: border-box; }
          body {
            margin: 0;
            padding: 24px;
            width: 820px;
            font-family: Arial, sans-serif;
            color: #111827;
          }
          h2 { font-size: 25px; }
          table {
            width: 100%;
            border-collapse: collapse;
            font-size: 15px;
          }
          th, td {
            border: 1px solid #cbd5e1;
            padding: 10px;
            text-align: center;
          }
          th {
            background: #1f2937;
            color: #fff;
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
              <th>NHÂN VIÊN</th>
              <th>TỔNG</th>
              <th>GIỜ ${escapeHtml(hour)}h</th>
            </tr>
          </thead>
          <tbody>
            ${rows || `<tr><td colspan="4">Không có dữ liệu</td></tr>`}
          </tbody>
        </table>
      </body>
      </html>
    `;

    const browser = await getBrowser();

    page = await browser.newPage({
      viewport: { width: 860, height: 1100 },
      deviceScaleFactor: 2
    });

    await page.setContent(html, { waitUntil: "domcontentloaded" });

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
    return res.status(500).json({ error: error.message });
  } finally {
    if (page) await page.close().catch(() => {});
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
  console.log("Manual report: 6 hours");
  console.log("Automatic report: minute 05, previous completed hour");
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
    const browser = await browserPromise.catch(() => null);
    if (browser) await browser.close().catch(() => {});
  }

  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
