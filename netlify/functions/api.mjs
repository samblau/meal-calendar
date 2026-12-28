// Meal calendar API for Netlify Functions + Netlify Blobs.
import { getStore } from "@netlify/blobs";

const ADMIN_KEY = process.env.ADMIN_KEY || "change-me";
const CONFIG = {
  title: "Meals for Becca, Sam, Zevi, and Talia",
  subtitle: "Thank you so much for your desire to nourish us as we settle into being a family of four! We are so appreciative of our amazing community. Tap an open day to claim it — no account, no fuss.",
  infoHtml:
    "<b>Drop-off:</b> 5:30–6:30pm. Text Sam when you're on your way and leave it at the front door — no need to come in.<br>" +
    "<b>Please note:</b> no peanuts, no crab. Everything else is welcome.<br>" +
        "We'll email you a reminder the evening before. Same-day signups close at noon.",
  start: "2026-12-19",
  end: "2027-01-31",
};

const store = () => getStore({ name: "meals", consistency: "strong" });

// Current date/hour in the family's timezone (Pacific), for the noon cutoff.
function pacificNow() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t).value;
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) % 24 };
}

async function readAll() {
  const s = store();
  const claims = (await s.get("claims", { type: "json" })) || {};
  const blocked = (await s.get("blocked", { type: "json" })) || [];
  return { claims, blocked };
}

function buildState({ claims, blocked }, { admin, token }) {
  const out = {};
  for (const [date, c] of Object.entries(claims)) {
    if (admin) out[date] = { name: c.name, email: c.email, meal: c.meal, note: c.note, mine: !!token && c.token === token };
    else if (token && c.token === token) out[date] = { name: c.name, email: c.email, meal: c.meal, note: c.note, mine: true };
    else out[date] = { taken: true };
  }
  return { config: { ...CONFIG, blocked }, claims: out };
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, "");
  const isAdmin = (k) => !!k && k === ADMIN_KEY;

  if (path === "/state" && req.method === "GET") {
    const data = await readAll();
    return json(buildState(data, {
      admin: isAdmin(url.searchParams.get("admin")),
      token: url.searchParams.get("token") || undefined,
    }));
  }

  if (req.method === "POST") {
    let body;
    try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
    const date = String(body.date || "");
    const admin = isAdmin(typeof body.admin === "string" ? body.admin : null);
    const token = typeof body.token === "string" ? body.token : undefined;
    const s = store();
    const data = await readAll();

    if (path === "/claim") {
      const name = String(body.name || "").trim().slice(0, 80);
      const email = String(body.email || "").trim().slice(0, 120);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < CONFIG.start || date > CONFIG.end)
        return json({ error: "That date isn't on the calendar." }, 400);
      if (!name) return json({ error: "Please add your name." }, 400);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
        return json({ error: "Please add a valid email so we can send the reminder." }, 400);
      const now = pacificNow();
      if (!admin && (date < now.date || (date === now.date && now.hour >= 12)))
        return json({ error: "That day's already closed — same-day signups close at noon. Pick another day?" }, 409);
      if (data.blocked.includes(date)) return json({ error: "That day isn't needed — pick another." }, 409);
      if (data.claims[date]) return json({ error: "Someone just took that day — pick another." }, 409);
      data.claims[date] = {
        name, email,
        meal: String(body.meal || "").trim().slice(0, 200),
        note: String(body.note || "").trim().slice(0, 500),
        token: token || "",
        createdAt: new Date().toISOString(),
      };
      await s.setJSON("claims", data.claims);
      return json(buildState(data, { admin, token }));
    }

    if (path === "/unclaim") {
      const existing = data.claims[date];
      if (!existing) return json(buildState(data, { admin, token }));
      if (!admin && existing.token !== token)
        return json({ error: "Only the person who signed up can remove this." }, 403);
      delete data.claims[date];
      await s.setJSON("claims", data.claims);
      return json(buildState(data, { admin, token }));
    }

    if (path === "/block") {
      if (!admin) return json({ error: "Admin only." }, 403);
      const blocked = new Set(data.blocked);
      if (body.blocked) blocked.add(date); else blocked.delete(date);
      data.blocked = [...blocked].sort();
      await s.setJSON("blocked", data.blocked);
      return json(buildState(data, { admin, token }));
    }
  }

  return json({ error: "Not found" }, 404);
};

export const config = { path: "/api/*" };
