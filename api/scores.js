import { Redis } from "@upstash/redis";

// Public arcade leaderboard for Boston Tea Party.
// CORS is intentionally open: this is an unauthenticated, credential-less
// endpoint also called from the packaged Android (Capacitor) build, whose
// origin is not a fixed web origin. No cookies/auth ride on these requests.

const RATE_LIMIT = { max: 20, windowSec: 600 }; // POSTs per IP

// Scoring model of the game (boston-tea-party/index.html). Keep in sync if the
// level timer, chest points, musket reload, boss HP or bonuses change there.
// Every way to score: thrown chest 100/300/600, redcoat kill 50, timed level
// cleared n*200, General hit 100 (+7000 on kill), Queen hit 150 (+12200 on kill).
const LEVEL_COUNT = 11;
const TIMED_LEVEL_SEC = 60; // levels 1-9
// Levels 10-11 (bosses) have no timer, so chests can be farmed for as long as
// the player survives. Allow this long per boss fight at the theoretical max
// chest rate, which is far beyond real play.
const BOSS_LEVEL_SEC = 300;
const CHEST_INTERVAL_SEC = [3.5, 3.2, 3.0, 2.8, 2.5, 2.3, 2.0, 1.8, 1.5, 2.0, 2.0]; // LEVELS[n].chestInt
const INITIAL_CHESTS = 3;
const FIRST_CHEST_SPAWN_SEC = 1;
const MAX_CHEST_PTS = 600;
const KILL_PTS = 50;
const MUSKET_RELOAD_SEC = 2.0;
const BOSSES = {
  10: { hp: 50, hitPts: 100, killBonus: 10 * 200 + 5000 },
  11: { hp: 70, hitPts: 150, killBonus: 11 * 200 + 10000 },
};
const SCORE_STEP = 50; // every award above is a multiple of 50

// Most points one level can yield: every chest that can spawn is a Large one,
// every musket shot kills, and the level/boss is cleared.
function maxLevelPoints(level) {
  const boss = BOSSES[level];
  const sec = boss ? BOSS_LEVEL_SEC : TIMED_LEVEL_SEC;
  const chests = INITIAL_CHESTS + 1 + Math.floor((sec - FIRST_CHEST_SPAWN_SEC) / CHEST_INTERVAL_SEC[level - 1]);
  const chestPts = chests * MAX_CHEST_PTS;
  if (boss) return chestPts + boss.hp * boss.hitPts + boss.killBonus;
  const shots = 1 + Math.floor(sec / MUSKET_RELOAD_SEC);
  return chestPts + shots * KILL_PTS + level * 200;
}

// Points guaranteed by leaving a level: its clear bonus, or for the General
// every hit plus the kill bonus. Scores never go down, so a run that reached
// level n holds at least the sum for levels 1..n-1.
function minLevelPoints(level) {
  const boss = BOSSES[level];
  return boss ? boss.hp * boss.hitPts + boss.killBonus : level * 200;
}

// SCORE_BOUNDS[n] = [min, max] score for a run that ended on level n.
const SCORE_BOUNDS = [null];
for (let n = 1, lo = 0, hi = 0; n <= LEVEL_COUNT; n++) {
  hi += maxLevelPoints(n);
  SCORE_BOUNDS[n] = [lo, hi];
  lo += minLevelPoints(n);
}

// Connects to whatever Redis/KV store is bound to the project. Vercel's
// Marketplace integrations inject env vars under either KV_* or UPSTASH_*
// names depending on how the store was added, so accept both.
function getRedis() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return new Redis({ url, token });
}

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  return (typeof fwd === "string" && fwd.split(",")[0].trim()) || req.socket?.remoteAddress || "unknown";
}

// Fixed-window counter in the same store as the board.
async function rateLimited(redis, ip) {
  const key = `rl:scores:${ip}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, RATE_LIMIT.windowSec);
  return count > RATE_LIMIT.max;
}

// Returns the cleaned entry, or null if any field is malformed or the score
// can't be reached on the reported level.
function parseSubmission(body) {
  const { name, pin, score, level } = body ?? {};
  if (typeof name !== "string") return null;
  const cleanName = name.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,3}$/.test(cleanName)) return null;
  const cleanPin = String(pin ?? "");
  if (!/^\d{4}$/.test(cleanPin)) return null;

  const numLevel = Number(level);
  const numScore = Number(score);
  if (!Number.isInteger(numLevel) || numLevel < 1 || numLevel > LEVEL_COUNT) return null;
  if (!Number.isInteger(numScore) || numScore % SCORE_STEP !== 0) return null;
  const [min, max] = SCORE_BOUNDS[numLevel];
  if (numScore < min || numScore > max) return null;

  return { name: cleanName, pin: cleanPin, score: numScore, level: numLevel };
}

// Never expose the PIN — it is a write-only secret used only to protect a name
// from being overwritten by someone else. Strip it from everything we return.
function publicView(scores, limit) {
  return scores.slice(0, limit).map(({ name, score, level, date }) => ({
    name,
    score,
    level,
    date,
  }));
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();

  const redis = getRedis();
  if (!redis) {
    return res.status(503).json({ error: "Leaderboard storage not configured" });
  }

  try {
    if (req.method === "GET") {
      const scores = (await redis.get("btp_leaderboard")) || [];
      return res.status(200).json(publicView(scores, 10));
    }

    if (req.method === "POST") {
      const ip = clientIp(req);
      if (await rateLimited(redis, ip)) {
        return res.status(429).json({ error: "Too many submissions, try again later" });
      }

      // Validate server-side — never trust the client's score or level.
      const entry = parseSubmission(req.body);
      if (!entry) {
        console.warn("scores: rejected submission from", ip, {
          level: String(req.body?.level).slice(0, 20),
          score: String(req.body?.score).slice(0, 20),
        });
        return res.status(400).json({ error: "Score not accepted" });
      }

      let scores = (await redis.get("btp_leaderboard")) || [];

      // PIN-protect a name: if this name already exists on the board, the
      // submitter must present the same PIN it was first registered with.
      // This stops anyone from posting scores under someone else's name.
      const owner = scores.find((s) => s.name === entry.name);
      if (owner && owner.pin && owner.pin !== entry.pin) {
        return res.status(403).json({ error: "This name is protected by a different PIN" });
      }

      scores.push({ ...entry, date: new Date().toISOString() });
      scores.sort((a, b) => b.score - a.score);
      scores = scores.slice(0, 100); // store top 100, serve top 10
      await redis.set("btp_leaderboard", scores);
      return res.status(200).json(publicView(scores, 10));
    }

    res.status(405).end();
  } catch (err) {
    console.error("scores handler error:", err);
    return res.status(500).json({ error: "Internal error" });
  }
}
