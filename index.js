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

const MIN_INTERVAL_MINUTES = Number(process.env.MIN_INTERVAL_MINUTES || 15);
const MAX_INTERVAL_MINUTES = Number(process.env.MAX_INTERVAL_MINUTES || 45);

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

  pool = new Pool({ connectionString: DATABASE_URL });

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
    `INSERT INTO settings (setting_key, setting_value)
     VALUES ($1, $2)
     ON CONFLICT (setting_key)
     DO UPDATE SET setting_value = EXCLUDED.setting_value`,
    [key, String(value)]
  );
}

async function insertLog({ messageId, aliasName, messageText, triggerType }) {
  if (!pool) return;
  await pool.query(
    `INSERT INTO message_logs (message_id, alias_name, message_text, trigger_type)
     VALUES ($1, $2, $3, $4)`,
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

function pickRandom(arr) {
  return arr[randomInt(0, arr.length - 1)];
}

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// Name pools — grouped by style for weighted picking
const NAME_POOLS = {
  // ~40% chance — feels like real Telegram users
  filipino: [
    "Juan P.", "Maria S.", "Mark V.", "Jenny R.", "Carlo M.",
    "Nicole C.", "Paolo A.", "Angel F.", "Josh C.", "Rica N.",
    "Daniel B.", "Princess R.", "Kevin F.", "Mika G.", "Jay L.",
    "Shaira M.", "Bryan D.", "Alyssa C.", "Jasper T.", "Kim R.",
    "Raffy N.", "Kristine V.", "Aldrin M.", "Janine C.", "Lance B.",
    "Trisha M.", "Gian P.", "Lovely A.", "Erwin S.", "Abby T.",
    "Jomar L.", "Rizza F.", "Nico V.", "Czarina B.", "Bong M.",
    "Precious G.", "Alvin R.", "Vanessa C.", "Ronnie T.", "Hazel D.",
    "JM Santos", "Cj Reyes", "Rhea G.", "Arvin N.", "Mariz F."
  ],

  // ~20% chance — international flavor
  international: [
    "John S.", "Emily J.", "Hiro T.", "Yuki S.", "Min Kim",
    "Ji Park", "Wei Z.", "Priya S.", "Ahmed H.", "Carlos R.",
    "Sofia M.", "Liam B.", "Noah K.", "Emma W.", "Mia L.",
    "Ethan C.", "Olivia R.", "Lucas T.", "Ava M.", "Mason K.",
    "Chloe P.", "Aiden W.", "Lily H.", "Jayden S.", "Zoe G.",
    "Ryan T.", "Hannah L.", "Tyler B.", "Grace N.", "Nathan F."
  ],

  // ~20% chance — gamer handles, believable in gaming groups
  gamer: [
    "ShadowX", "DarkViper", "GhostMode", "NightWolf", "ToxicAce",
    "SilentAim", "NovaStrike", "CyberNinja", "VortexPlayz", "BlazeHunter",
    "ZeroLag", "SkullRush", "PhantomGG", "AimKing", "ClutchLord",
    "PixelWarrior", "RogueSniper", "VenomRush", "TurboKnight", "EpicSlayer",
    "StormBreaker", "NoScopeKing", "FrostByte", "RapidFire", "DarkLegend",
    "TambayGaming", "LodiPlayer", "BossAim", "AstigShot", "PinasGamer",
    "TropaMode", "RakistaGG", "KantoLegend", "SigaPlayz", "MakulitYT",
    "ChillLang", "SolidAim", "WalangLag", "BidaGaming", "HariNgClutch",
    "BeastMode_PH", "SwagSniper", "LagFreeKa", "PistoloPH", "EspingGG"
  ],

  // ~20% chance — anonymous, common in Telegram
  anonymous: [
    "Anonymous User", "Hidden Member", "Private Guest", "Secret Viewer",
    "Mystery Player", "Unknown Visitor", "Incognito User", "Ghost Member",
    "Masked Viewer", "Silent Guest", "Hidden Player", "Private Member",
    "Mystery Guest", "Anon Viewer",
    "User_1024", "User_2048", "User_3301", "User_4096", "User_5120",
    "Member_777", "Member_404", "Member_512", "Member_256",
    "Guest_888", "Guest_007", "Guest_101", "Guest_303",
    "Player_999", "Player_042", "Player_777"
  ]
};

// Weighted pool selector
function weightedPool() {
  const roll = randomInt(1, 100);
  if (roll <= 40) return NAME_POOLS.filipino;
  if (roll <= 60) return NAME_POOLS.international;
  if (roll <= 80) return NAME_POOLS.gamer;
  return NAME_POOLS.anonymous;
}

function makeAlias() {
  const pool = weightedPool();
  return pickRandom(pool);
}

function makeAnnouncementText(alias) {
  const safe = escapeHtml(alias);

  // Different activity types for variety
  const activities = [
    // Sharing / referral unlocks
    {
      emoji: "✅",
      lines: [
        `<b>${safe}</b> has completed <b>3 successful shares</b> and unlocked group access for <b>30 days</b>.`,
        `<b>${safe}</b> reached the sharing goal and earned <b>30 days</b> of full group access.`,
        `<b>${safe}</b> completed the required shares. Group access has been granted for <b>30 days</b>.`
      ]
    },
    // New member join unlocks
    {
      emoji: "🔓",
      lines: [
        `<b>${safe}</b> has successfully verified membership and is now granted access for <b>30 days</b>.`,
        `<b>${safe}</b> passed verification. Full access unlocked for <b>30 days</b>.`,
        `<b>${safe}</b>'s membership has been confirmed. Access valid for the next <b>30 days</b>.`
      ]
    },
    // Reward / achievement style
    {
      emoji: "🏆",
      lines: [
        `<b>${safe}</b> earned the <b>Verified Member</b> badge and 30-day group access.`,
        `<b>${safe}</b> completed the task requirements and has been rewarded with <b>30-day access</b>.`,
        `<b>${safe}</b> achieved full member status. Access granted for <b>30 days</b>.`
      ]
    },
    // Renewal style
    {
      emoji: "🔄",
      lines: [
        `<b>${safe}</b> has renewed group access for another <b>30 days</b> by completing the task.`,
        `<b>${safe}</b> completed the renewal requirements. Access extended by <b>30 days</b>.`,
        `<b>${safe}</b>'s group access has been refreshed for <b>30 days</b>.`
      ]
    },
    // Notification style
    {
      emoji: "📢",
      lines: [
        `Access update: <b>${safe}</b> has been verified and granted <b>30-day group membership</b>.`,
        `Member alert: <b>${safe}</b> has successfully unlocked <b>30 days</b> of group access.`,
        `Notice: <b>${safe}</b> completed all requirements and is now an active member for <b>30 days</b>.`
      ]
    }
  ];

  const activity = pickRandom(activities);
  const line = pickRandom(activity.lines);

  let text = `${activity.emoji} ${line}`;

  if (DEMO_MODE) {
    text = `🧪 <i>Demo Preview</i>\n\n${text}`;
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

    console.log(`Posted [${triggerType}] message ID:`, sent.message_id, "alias:", alias);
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
    "✅ Bot is active.\n\nAnonymous announcement system is running."
  );
});

bot.command("id", async (ctx) => {
  await ctx.reply(`Chat ID:\n<code>${ctx.chat.id}</code>`, {
    parse_mode: "HTML"
  });
});

bot.command("status", async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply("Not allowed.");

  const lastMessageId = await getSetting("last_message_id", "none");
  const lastAlias = await getSetting("last_alias", "none");
  const lastPostAt = await getSetting("last_post_at", "0");
  const nextRunAt = await getSetting("next_run_at", "0");

  await ctx.reply(
    [
      "📊 <b>Bot Status</b>",
      "",
      `Demo mode: <code>${DEMO_MODE}</code>`,
      `Delete old message: <code>${DELETE_OLD_MESSAGE}</code>`,
      `Interval: <code>${MIN_INTERVAL_MINUTES}–${MAX_INTERVAL_MINUTES} minutes</code>`,
      "",
      `Last message ID: <code>${lastMessageId}</code>`,
      `Last alias: <code>${escapeHtml(lastAlias)}</code>`,
      `Last posted: <code>${lastPostAt !== "0" ? formatDate(Number(lastPostAt)) : "never"}</code>`,
      `Next run: <code>${nextRunAt !== "0" ? formatDate(Number(nextRunAt)) : "not scheduled"}</code>`
    ].join("\n"),
    { parse_mode: "HTML" }
  );
});

bot.command("postnow", async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply("Not allowed.");

  await ctx.reply("Posting now...");
  await postAnnouncement("manual_command");
  await scheduleNextRun();
  await ctx.reply("✅ Posted. Schedule refreshed.");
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
  const lastPostAt = await getSetting("last_post_at", "0");
  const nextRunAt = await getSetting("next_run_at", "0");

  res.json({
    ok: true,
    demoMode: DEMO_MODE,
    lastMessageId,
    lastAlias,
    lastPostAt: lastPostAt !== "0" ? formatDate(Number(lastPostAt)) : null,
    nextRunAt: nextRunAt !== "0" ? formatDate(Number(nextRunAt)) : null
  });
});

// ===============================
// START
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

process.once("SIGINT", () => { bot.stop("SIGINT"); process.exit(0); });
process.once("SIGTERM", () => { bot.stop("SIGTERM"); process.exit(0); });
