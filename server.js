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
            <td style="background:${bg};color:${color};
