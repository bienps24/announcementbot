require("dotenv").config();

const express = require("express");
const { Telegraf } = require("telegraf");
const { Pool } = require("pg");

// ===============================
// ENV CONFIG
// ===============================
const BOT_TOKEN = process.env.BOT_TOKEN;
const ANNOUNCE_CHAT_ID = process.env.ANNOUNCE_CHAT_ID;
const ADMIN_IDS = (process.env.ADMIN_IDS || "")
  .split(",")
  .map((x) => x.trim())
  .filter(Boolean);

const DATABASE_URL = process.env.DATABASE_URL || "";

const PORT = process.env.PORT || 3000;

const MIN_INTERVAL_MINUTES = Number(process.env.MIN_INTERVAL_MINUTES || 10);
const MAX_INTERVAL_MINUTES = Number(process.env.MAX_INTERVAL_MINUTES || 60);

const DELETE_OLD_MESSAGE = String(process.env.DELETE_OLD_MESSAGE || "true") === "true";
const DEMO_MODE = String(process.env.DEMO_MODE || "true") === "true";
const PROTECT_CONTENT = String(process.env.PROTECT_CONTENT || "true") === "true";
const SILENT_MESSAGE = String(process.env.SILENT_MESSAGE || "true") === "true";

const CONTROL_SECRET = process.env.CONTROL_SECRET || "";

if (!BOT_TOKEN) {
  console.error("Missing BOT_TOKEN");
  process.exit(1);
}

if (!ANNOUNCE_CHAT_ID) {
  console.error("Missing ANNOUNCE_CHAT_ID");
  process.exit(1);
}

if (MIN_INTERVAL_MINUTES < 1 || MAX_INTERVAL_MINUTES < MIN_INTERVAL_MINUTES) {
  console.error("Invalid interval config.");
  process.exit(1);
}

// ===============================
// BOT + EXPRESS
// ===============================
const bot = new Telegraf(BOT_TOKEN);
const app = express();

app.use(express.json());

let pool = null;
let memorySettings = {};
let schedulerTimer = null;
let isPosting = false;

// ===============================
// DATABASE
// ===============================
async function initDb() {
  if (!DATABASE_URL) {
    console.log("DATABASE_URL not found. Using memory mode.");
    return;
  }

  pool = new Pool({
    connectionString: DATABASE_URL
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS message_logs (
      id SERIAL PRIMARY KEY,
      message_id BIGINT,
      alias_name TEXT,
      message_text TEXT,
      trigger_type TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  console.log("Database connected.");
}

async function getSetting(key, fallback = "") {
  if (!pool) return memorySettings[key] || fallback;

  const result = await pool.query(
    "SELECT setting_value FROM settings WHERE setting_key = $1",
    [key]
  );

  if (!result.rows.length) return fallback;
  return result.rows[0].setting_value;
}

async function setSetting(key, value) {
  if (!pool) {
    memorySettings[key] = String(value);
    return;
  }

  await pool.query(
    `
    INSERT INTO settings (setting_key, setting_value)
    VALUES ($1, $2)
    ON CONFLICT (setting_key)
    DO UPDATE SET setting_value = EXCLUDED.setting_value
    `,
    [key, String(value)]
  );
}

async function insertLog({ messageId, aliasName, messageText, triggerType }) {
  if (!pool) return;

  await pool.query(
    `
    INSERT INTO message_logs (message_id, alias_name, message_text, trigger_type)
    VALUES ($1, $2, $3, $4)
    `,
    [messageId, aliasName, messageText, triggerType]
  );
}

// ===============================
// HELPERS
// ===============================
function isAdmin(userId) {
  if (!ADMIN_IDS.length) return false;
  return ADMIN_IDS.includes(String(userId));
}

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function makeAlias() {
  const names = [
    "Aki", "Mika", "Luna", "Kai", "Niko",
    "Yuri", "Rin", "Sora", "Mio", "Kira",
    "Jai", "Ryo", "Nia", "Zia", "Rei",
    "Tala", "Kiyo", "Aya", "Noa", "Maki",
    "Yuna", "Suki", "Haru", "Lio", "Rika"
  ];

  const name = names[randomInt(0, names.length - 1)];
  const number = randomInt(100, 999);

  return `${name} #${number}`;
}

function makeAnnouncementText(alias) {
  const safeAlias = escapeHtml(alias);

  const templates = [
    `✅ <b>${safeAlias}</b> has successfully shared 3 times and unlocked group access valid for <b>30 days</b>.`,
    `🎉 <b>${safeAlias}</b> completed the 3-share goal and unlocked access for <b>30 days</b>.`,
    `🔓 <b>${safeAlias}</b> has unlocked group access after completing 3 successful shares. Valid for <b>30 days</b>.`,
    `✨ <b>${safeAlias}</b> successfully completed the sharing task and received <b>30 days</b> group access.`
  ];

  let text = templates[randomInt(0, templates.length - 1)];

  if (DEMO_MODE) {
    text = `🧪 <b>Demo Preview</b>\n\n${text}`;
  }

  return text;
}

function getRandomDelayMs() {
  const minMs = MIN_INTERVAL_MINUTES * 60 * 1000;
  const maxMs = MAX_INTERVAL_MINUTES * 60 * 1000;
  return randomInt(minMs, maxMs);
}

function formatDate(msOrDate) {
  const date = msOrDate instanceof Date ? msOrDate : new Date(Number(msOrDate));
  return date.toISOString();
}

// ===============================
// POSTING LOGIC
// ===============================
async function deleteOldMessage() {
  if (!DELETE_OLD_MESSAGE) return;

  const lastMessageId = await getSetting("last_message_id", "");

  if (!lastMessageId) return;

  try {
    await bot.telegram.deleteMessage(ANNOUNCE_CHAT_ID, Number(lastMessageId));
    console.log("Deleted old message:", lastMessageId);
  } catch (err) {
    console.log("Could not delete old message:", err?.description || err?.message);
  }
}

async function postAnnouncement(triggerType = "scheduled") {
  if (isPosting) {
    console.log("Already posting. Skipped.");
    return;
  }

  isPosting = true;

  try {
    await deleteOldMessage();

    const alias = makeAlias();
    const messageText = makeAnnouncementText(alias);

    const sent = await bot.telegram.sendMessage(ANNOUNCE_CHAT_ID, messageText, {
      parse_mode: "HTML",
      disable_notification: SILENT_MESSAGE,
      protect_content: PROTECT_CONTENT
    });

    await setSetting("last_message_id", sent.message_id);
    await setSetting("last_alias", alias);
    await setSetting("last_post_at", Date.now());

    await insertLog({
      messageId: sent.message_id,
      aliasName: alias,
      messageText,
      triggerType
    });

    console.log("Posted new message:", sent.message_id);
  } catch (err) {
    console.error("Post failed:", err?.description || err?.message || err);
  } finally {
    isPosting = false;
  }
}

async function scheduleNextRun() {
  if (schedulerTimer) clearTimeout(schedulerTimer);

  const delay = getRandomDelayMs();
  const nextRunAt = Date.now() + delay;

  await setSetting("next_run_at", nextRunAt);

  console.log(`Next run scheduled at ${formatDate(nextRunAt)}`);

  schedulerTimer = setTimeout(async () => {
    await postAnnouncement("scheduled");
    await scheduleNextRun();
  }, delay);
}

async function startScheduler() {
  const savedNextRunAt = Number(await getSetting("next_run_at", "0"));
  const now = Date.now();

  if (savedNextRunAt && savedNextRunAt > now) {
    const delay = savedNextRunAt - now;

    console.log(`Resuming schedule. Next run at ${formatDate(savedNextRunAt)}`);

    schedulerTimer = setTimeout(async () => {
      await postAnnouncement("scheduled");
      await scheduleNextRun();
    }, delay);

    return;
  }

  await scheduleNextRun();
}

// ===============================
// BOT COMMANDS
// ===============================
bot.start(async (ctx) => {
  await ctx.reply(
    "✅ Bot is active.\n\nPrivacy-safe anonymous announcement system is running."
  );
});

bot.command("id", async (ctx) => {
  await ctx.reply(`Chat ID:\n<code>${ctx.chat.id}</code>`, {
    parse_mode: "HTML"
  });
});

bot.command("status", async (ctx) => {
  if (!isAdmin(ctx.from.id)) {
    return ctx.reply("Not allowed.");
  }

  const lastMessageId = await getSetting("last_message_id", "none");
  const lastAlias = await getSetting("last_alias", "none");
  const nextRunAt = await getSetting("next_run_at", "0");

  await ctx.reply(
    [
      "📊 Bot Status",
      "",
      `Demo mode: ${DEMO_MODE}`,
      `Delete old message: ${DELETE_OLD_MESSAGE}`,
      `Last message ID: ${lastMessageId}`,
      `Last alias: ${lastAlias}`,
      `Next run: ${nextRunAt !== "0" ? formatDate(Number(nextRunAt)) : "not scheduled"}`,
      `Interval: ${MIN_INTERVAL_MINUTES}-${MAX_INTERVAL_MINUTES} minutes`
    ].join("\n")
  );
});

bot.command("postnow", async (ctx) => {
  if (!isAdmin(ctx.from.id)) {
    return ctx.reply("Not allowed.");
  }

  await ctx.reply("Posting now...");
  await postAnnouncement("manual_command");
  await scheduleNextRun();
  await ctx.reply("✅ Posted and schedule refreshed.");
});

bot.catch((err) => {
  console.error("Bot error:", err?.description || err?.message || err);
});

// ===============================
// WEB ROUTES
// ===============================
app.get("/", (req, res) => {
  res.send("TG Anonymous Announcer is running.");
});

app.get("/health", (req, res) => {
  res.json({
    ok: true,
    demoMode: DEMO_MODE,
    deleteOldMessage: DELETE_OLD_MESSAGE,
    minIntervalMinutes: MIN_INTERVAL_MINUTES,
    maxIntervalMinutes: MAX_INTERVAL_MINUTES
  });
});

app.get("/admin/post-now", async (req, res) => {
  if (!CONTROL_SECRET || req.query.secret !== CONTROL_SECRET) {
    return res.status(403).json({ ok: false, error: "Forbidden" });
  }

  await postAnnouncement("manual_web");
  await scheduleNextRun();

  res.json({ ok: true, message: "Posted." });
});

app.get("/admin/status", async (req, res) => {
  if (!CONTROL_SECRET || req.query.secret !== CONTROL_SECRET) {
    return res.status(403).json({ ok: false, error: "Forbidden" });
  }

  const lastMessageId = await getSetting("last_message_id", "none");
  const lastAlias = await getSetting("last_alias", "none");
  const nextRunAt = await getSetting("next_run_at", "0");

  res.json({
    ok: true,
    demoMode: DEMO_MODE,
    lastMessageId,
    lastAlias,
    nextRunAt: nextRunAt !== "0" ? formatDate(Number(nextRunAt)) : null
  });
});

// ===============================
// START APP
// ===============================
async function main() {
  await initDb();

  app.listen(PORT, () => {
    console.log(`Web server running on port ${PORT}`);
  });

  await bot.telegram.deleteWebhook({ drop_pending_updates: true });
  await bot.launch();

  console.log("Telegram bot launched.");

  await startScheduler();
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});

process.once("SIGINT", () => {
  bot.stop("SIGINT");
  process.exit(0);
});

process.once("SIGTERM", () => {
  bot.stop("SIGTERM");
  process.exit(0);
});
