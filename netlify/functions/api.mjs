import { getStore } from "@netlify/blobs";
import { scrypt, randomBytes, randomInt, createHash, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const sc = promisify(scrypt);
const db = (n) => getStore({ name: n, consistency: "strong" });
const MAX_FILE = 5_000_000;
const json = (d, s = 200, h = {}) =>
  new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store", ...h } });
const bad = (m, s = 400) => json({ error: m }, s);
const sha = (s) => createHash("sha256").update(s).digest("hex");
const rid = (n = 8) => randomBytes(n).toString("hex");
const cookie = (v, age) => `bat_s=${v}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${age}`;
const pub = (u) => ({ id: u.id, username: u.username, name: u.name || u.username, bio: u.bio || "", av: u.av || 0, cv: u.cv || 0, links: u.links || {}, at: u.at });
const isAdmin = (n) => (process.env.ADMIN_CODENAMES || "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean).includes(String(n).toLowerCase());
const newPin = () => String(randomInt(0, 10000)).padStart(4, "0");
const newKey = () => `${String(Date.now()).padStart(14, "0")}-${rid(3)}`;
const PID = /^\d{14}-[a-f0-9]{6}$/;
const alive = (p) => !!p && (!p.exp || p.exp > Date.now());
const DEFAULTS = { maintenance: false, maintenanceMsg: "", signup: "open", features: { feed: true, uploads: true, voice: true } };
let cached = { t: 0, v: null };
async function getSettings() {
  if (cached.v && Date.now() - cached.t < 10000) return cached.v;
  const s = (await db("settings").get("app", { type: "json" })) || {};
  cached = { t: Date.now(), v: { ...DEFAULTS, ...s, features: { ...DEFAULTS.features, ...(s.features || {}) } } };
  return cached.v;
}

async function hash(s, salt = rid(16)) {
  return `${salt}:${(await sc(s, salt, 64)).toString("hex")}`;
}
async function check(s, stored) {
  const [salt, hex] = stored.split(":");
  const a = Buffer.from(hex, "hex"), b = await sc(s, salt, 64);
  return a.length === b.length && timingSafeEqual(a, b);
}
async function startSession(u) {
  const t = rid(32);
  await db("sessions").setJSON(sha(t), { uid: u.id, exp: Date.now() + 30 * 864e5 });
  return cookie(t, 30 * 86400);
}
async function whoami(req) {
  const m = /bat_s=([a-f0-9]+)/.exec(req.headers.get("cookie") || "");
  if (!m) return null;
  const s = await db("sessions").get(sha(m[1]), { type: "json" });
  return s && s.exp > Date.now() ? db("users").get(s.uid, { type: "json" }) : null;
}
async function throttle(key, max, lockMs) {
  const st = db("tries");
  const t = (await st.get(key, { type: "json" })) || { n: 0, until: 0 };
  return {
    locked: t.until > Date.now(),
    fail: async () => { t.n += 1; if (t.n >= max) { t.n = 0; t.until = Date.now() + lockMs; } await st.setJSON(key, t); },
    ok: () => st.delete(key),
  };
}
async function byName(name) {
  const ref = await db("names").get(String(name || "").toLowerCase(), { type: "json" });
  return ref ? db("users").get(ref.id, { type: "json" }) : null;
}
async function dropChat(cid) {
  for (const s of ["msgs", "media"]) {
    const st = db(s);
    const { blobs } = await st.list({ prefix: cid + "/" });
    await Promise.all(blobs.map((x) => st.delete(x.key)));
  }
  const ch = await db("chats").get(cid, { type: "json" });
  if (ch) for (const u of ch.users) { await db("mychat").delete(`${u}/${cid}`); await db("reads").delete(`${u}/${cid}`); }
  await db("chats").delete(cid);
}
async function dropPost(id) {
  const p = await db("posts").get(id, { type: "json" });
  const cs = db("pcomments");
  const { blobs } = await cs.list({ prefix: id + "/" });
  await Promise.all(blobs.map((x) => cs.delete(x.key)));
  const pm = db("pmedia");
  await pm.delete(id);
  for (const x of (await pm.list({ prefix: id + "/" })).blobs) await pm.delete(x.key);
  await db("posts").delete(id);
  if (p) await db("userposts").delete(`${p.by}/${id}`);
}
async function dropUser(u) {
  const { blobs } = await db("mychat").list({ prefix: u.id + "/" });
  for (const x of blobs) await dropChat(x.key.split("/")[1]);
  for (const name of ["notes", "notices", "userposts"]) {
    const st = db(name);
    for (const x of (await st.list({ prefix: u.id + "/" })).blobs) {
      if (name === "userposts") await dropPost(x.key.split("/")[1]);
      else await st.delete(x.key);
    }
  }
  await db("avatars").delete(u.id);
  await db("covers").delete(u.id);
  await db("presence").delete(u.id);
  await db("names").delete(u.username.toLowerCase());
  await db("users").delete(u.id);
}

export default async (req) => {
  const url = new URL(req.url);
  const [a, b, c] = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const M = req.method;
  if (M !== "GET" && req.headers.get("x-bat") !== "1") return bad("Blocked.", 403);
  const upload = a === "chats" && c === "upload";
  const feedUp = a === "feed" && M === "POST" && !b;
  const feedImg = a === "feed" && M === "POST" && c === "image";
  const rawIn = upload || a === "avatar" || a === "cover" || feedUp || feedImg;
  const body = M === "POST" && !rawIn ? await req.json().catch(() => ({})) : {};

  try {
    const S = await getSettings();
    const maint = () => json({ error: S.maintenanceMsg || "BAT is being updated. Please try again soon.", maintenance: true }, 503);
    if (a === "config" && M === "GET") return json({ signup: S.signup, maintenance: S.maintenance, features: S.features });

    if (a === "signup" && M === "POST") {
      if (S.maintenance) return maint();
      const name = String(body.username || "").trim(), pw = String(body.password || "");
      if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) return bad("Username: 3 to 20 letters, numbers or _.");
      if (pw.length < 6) return bad("Password needs at least 6 characters.");
      if (await db("names").get(name.toLowerCase(), { type: "json" })) return bad("That username is taken.", 409);
      let inv = null;
      if (S.signup === "invite") {
        const code = String(body.invite || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
        inv = code ? await db("invites").get(code, { type: "json" }) : null;
        if (!inv || inv.used >= inv.max) return bad("You need a valid invite code to join.", 403);
      }
      const pin = newPin();
      const u = { id: rid(8), username: name, pw: await hash(pw), rec: await hash(pin), bio: "", name: String(body.name || "").trim().slice(0, 30) || name, at: Date.now() };
      await db("users").setJSON(u.id, u);
      await db("names").setJSON(name.toLowerCase(), { id: u.id });
      if (inv) { inv.used += 1; inv.usedBy = [...(inv.usedBy || []), name].slice(-50); await db("invites").setJSON(inv.code, inv); }
      return json({ username: name, recovery: pin }, 200, { "set-cookie": await startSession(u) });
    }

    if (a === "login" && M === "POST") {
      const key = String(body.username || "").toLowerCase();
      const th = await throttle("login/" + key, 5, 15 * 60000);
      if (th.locked) return bad("Too many tries. Wait 15 minutes.", 429);
      const u = await byName(key);
      if (!u || !(await check(String(body.password || ""), u.pw))) { await th.fail(); return bad("Username or password is wrong.", 401); }
      await th.ok();
      if (u.suspended) return bad("This account is suspended." + (u.suspendReason ? " Reason: " + u.suspendReason : ""), 403);
      return json({ username: u.username }, 200, { "set-cookie": await startSession(u) });
    }

    if (a === "reset" && M === "POST") {
      const key = String(body.username || "").toLowerCase();
      const th = await throttle("reset/" + key, 5, 60 * 60000);
      if (th.locked) return bad("Too many wrong codes. Try again in an hour.", 429);
      const u = await byName(key);
      const code = String(body.code || "");
      if (!u || !/^\d{4}$/.test(code) || !(await check(code, u.rec))) { await th.fail(); return bad("Username or code is wrong.", 401); }
      if (u.suspended) return bad("This account is suspended.", 403);
      const pw = String(body.password || "");
      if (pw.length < 6) return bad("Password needs at least 6 characters.");
      const pin = newPin();
      u.pw = await hash(pw); u.rec = await hash(pin);
      await db("users").setJSON(u.id, u);
      await th.ok();
      return json({ username: u.username, recovery: pin }, 200, { "set-cookie": await startSession(u) });
    }

    if (a === "logout" && M === "POST") {
      const m = /bat_s=([a-f0-9]+)/.exec(req.headers.get("cookie") || "");
      if (m) await db("sessions").delete(sha(m[1]));
      return json({ ok: true }, 200, { "set-cookie": cookie("", 0) });
    }

    const me = await whoami(req);
    if (!me) return bad("Sign in first.", 401);
    if (me.suspended) return json({ error: "Your account is suspended." + (me.suspendReason ? " Reason: " + me.suspendReason : ""), suspended: true }, 403);
    if (S.maintenance && !isAdmin(me.username)) return maint();

    if (a === "me" && M === "GET") return json({ id: me.id, username: me.username, name: me.name || me.username, bio: me.bio || "", av: me.av || 0, cv: me.cv || 0, hideActive: !!me.hideActive, unameAt: me.unameAt || 0, links: me.links || {}, hasLockPin: !!me.lockPin, admin: isAdmin(me.username) });
    if (a === "profile" && M === "POST") {
      if (typeof body.bio === "string") me.bio = body.bio.slice(0, 80);
      if (typeof body.name === "string") me.name = body.name.trim().slice(0, 30) || me.username;
      if (typeof body.hideActive === "boolean") me.hideActive = body.hideActive;
      if (body.links && typeof body.links === "object") {
        const clean = {};
        for (const k of ["instagram", "github", "x", "youtube", "linkedin"]) {
          let v = String(body.links[k] || "").trim().replace(/^https?:\/\/[^/]+\/?/i, "").replace(/^@/, "");
          if (k === "linkedin") v = v.replace(/^in\//i, "");
          v = v.split(/[/?#]/)[0].replace(/^@/, "");
          if (/^[A-Za-z0-9._-]{1,40}$/.test(v)) clean[k] = v;
        }
        me.links = clean;
      }
      await db("users").setJSON(me.id, me);
      return json({ ok: true });
    }
    if (["password", "recovery", "delete"].includes(a) && M === "POST") {
      if (!(await check(String(body.password || body.old || ""), me.pw))) return bad("Password is wrong.", 401);
      if (a === "delete" && isAdmin(me.username)) return bad("Admin accounts can't be deleted here.");
      if (a === "password") {
        if (String(body.new || "").length < 6) return bad("Password needs at least 6 characters.");
        me.pw = await hash(String(body.new));
        await db("users").setJSON(me.id, me);
        return json({ ok: true });
      }
      if (a === "recovery") {
        const pin = newPin();
        me.rec = await hash(pin);
        await db("users").setJSON(me.id, me);
        return json({ recovery: pin });
      }
      await dropUser(me);
      return json({ ok: true }, 200, { "set-cookie": cookie("", 0) });
    }

    if (a === "ping" && M === "POST") {
      if (!me.hideActive) await db("presence").setJSON(me.id, { t: Date.now() });
      return json({ ok: true });
    }
    if (a === "username" && M === "POST") {
      if (isAdmin(me.username)) return bad("Admins can't change their ID.");
      const name = String(body.username || "").trim().replace(/^@/, "");
      if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) return bad("ID: 3 to 20 letters, numbers or _.");
      if (name === me.username) return bad("That is already your ID.");
      const wait = (me.unameAt || 0) + 17 * 864e5 - Date.now();
      if (wait > 0) return bad(`You can change your ID again in ${Math.ceil(wait / 864e5)} day(s).`, 429);
      const key = name.toLowerCase(), cur = me.username.toLowerCase();
      const taken = await db("names").get(key, { type: "json" });
      if (taken && taken.id !== me.id) return bad("That ID is taken.", 409);
      if (key !== cur) { await db("names").setJSON(key, { id: me.id }); await db("names").delete(cur); }
      me.username = name; me.unameAt = Date.now();
      await db("users").setJSON(me.id, me);
      return json({ username: name });
    }
    if (a === "feedback") {
      const st = db("feedback");
      if (!b && M === "POST") {
        const t = String(body.text || "").trim().slice(0, 1000);
        if (t.length < 3) return bad("Write a few words first.");
        await st.setJSON(`${String(Date.now()).padStart(14, "0")}-${rid(3)}`, { from: me.username, uid: me.id, text: t, at: Date.now() });
        return json({ ok: true });
      }
      if (!b && M === "GET") {
        if (!isAdmin(me.username)) return bad("Not found.", 404);
        const { blobs } = await st.list();
        const rows = await Promise.all(blobs.map(async (x) => ({ id: x.key, ...(await st.get(x.key, { type: "json" })) })));
        return json({ items: rows.sort((p, q) => q.at - p.at).slice(0, 50) });
      }
    }
    if (a === "lockpin") {
      if (b === "verify" && M === "POST") {
        const th = await throttle("lock/" + me.id, 5, 15 * 60000);
        if (th.locked) return bad("Too many tries. Wait 15 minutes.", 429);
        if (!me.lockPin || !(await check(String(body.pin || ""), me.lockPin))) { await th.fail(); return bad("Wrong PIN.", 401); }
        await th.ok();
        return json({ ok: true });
      }
      if (!b && M === "POST") {
        const pin = String(body.pin || "");
        if (!/^\d{4,8}$/.test(pin)) return bad("The PIN must be 4 to 8 digits.");
        if (me.lockPin && !(await check(String(body.old || ""), me.lockPin))) return bad("Your current PIN is wrong.", 401);
        me.lockPin = await hash(pin);
        await db("users").setJSON(me.id, me);
        return json({ ok: true });
      }
    }
    if (a === "library" && M === "GET") {
      const mine = db("mychat"), st = db("msgs");
      const { blobs } = await mine.list({ prefix: me.id + "/" });
      const chats = (await Promise.all(blobs.map((x) => mine.get(x.key, { type: "json" })))).filter((c) => c && !c.locked);
      const items = [];
      for (const c of chats) {
        const u = await db("users").get(c.with.id, { type: "json" });
        const keys = (await st.list({ prefix: c.cid + "/" })).blobs.map((x) => x.key).sort().slice(-200);
        const docs = await Promise.all(keys.map((k) => st.get(k, { type: "json" })));
        docs.forEach((m, i) => {
          if (m && ["photo", "file", "voice"].includes(m.kind)) items.push({ cid: c.cid, id: keys[i].slice(c.cid.length + 1), kind: m.kind, name: m.name, size: m.size || 0, at: m.at, mine: m.from === me.id, with: u ? u.name || u.username : "Deleted account" });
        });
      }
      items.sort((p, q) => q.at - p.at);
      return json({ items: items.slice(0, 300), count: items.length, total: items.reduce((s, x) => s + x.size, 0) });
    }
    if (a === "user" && M === "GET") {
      const u = await db("users").get(String(b || ""), { type: "json" });
      return u ? json(pub(u)) : bad("User not found.", 404);
    }
    if (a === "avatar" && M === "POST") {
      if (b === "remove") { await db("avatars").delete(me.id); me.av = 0; await db("users").setJSON(me.id, me); return json({ av: 0 }); }
      const type = (req.headers.get("content-type") || "").split(";")[0];
      if (!/^image\/(jpeg|png|webp)$/.test(type)) return bad("Use a JPEG, PNG or WebP image.");
      const buf = await req.arrayBuffer();
      if (!buf.byteLength || buf.byteLength > 600000) return bad("That photo is too large.", 413);
      await db("avatars").set(me.id, buf, { metadata: { type } });
      me.av = Date.now();
      await db("users").setJSON(me.id, me);
      return json({ av: me.av });
    }
    if (a === "avatar" && M === "GET") {
      const r = await db("avatars").getWithMetadata(String(b || ""), { type: "arrayBuffer" });
      if (!r) return bad("Not found.", 404);
      return new Response(r.data, { headers: { "content-type": r.metadata.type, "cache-control": "private, max-age=86400", "content-security-policy": "sandbox", "x-content-type-options": "nosniff" } });
    }
    if (a === "cover" && M === "POST") {
      if (b === "remove") { await db("covers").delete(me.id); me.cv = 0; await db("users").setJSON(me.id, me); return json({ cv: 0 }); }
      const type = (req.headers.get("content-type") || "").split(";")[0];
      if (!/^image\/(jpeg|png|webp)$/.test(type)) return bad("Use a JPEG, PNG or WebP image.");
      const buf = await req.arrayBuffer();
      if (!buf.byteLength || buf.byteLength > 900000) return bad("That photo is too large.", 413);
      await db("covers").set(me.id, buf, { metadata: { type } });
      me.cv = Date.now();
      await db("users").setJSON(me.id, me);
      return json({ cv: me.cv });
    }
    if (a === "cover" && M === "GET") {
      const r = await db("covers").getWithMetadata(String(b || ""), { type: "arrayBuffer" });
      if (!r) return bad("Not found.", 404);
      return new Response(r.data, { headers: { "content-type": r.metadata.type, "cache-control": "private, max-age=86400", "content-security-policy": "sandbox", "x-content-type-options": "nosniff" } });
    }
    if (a === "notes") {
      const st = db("notes"), okId = (x) => /^[a-f0-9]{12}$/.test(x);
      if (!b && M === "GET") {
        const { blobs } = await st.list({ prefix: me.id + "/" });
        const rows = (await Promise.all(blobs.map((x) => st.get(x.key, { type: "json" })))).filter(Boolean);
        return json({ notes: rows.sort((p, q) => q.updated - p.updated) });
      }
      if (!b && M === "POST") {
        const text = String(body.text || "").slice(0, 4000);
        let id = String(body.id || "");
        if (id && !okId(id)) return bad("Bad note.");
        if (!id) {
          if (!text.trim()) return bad("Write something first.");
          if ((await st.list({ prefix: me.id + "/" })).blobs.length >= 100) return bad("You can keep up to 100 notes.");
          id = rid(6);
        }
        const old = await st.get(`${me.id}/${id}`, { type: "json" });
        const note = { id, text, created: old ? old.created : Date.now(), updated: Date.now() };
        await st.setJSON(`${me.id}/${id}`, note);
        return json({ note });
      }
      if (b === "delete" && M === "POST") {
        if (okId(String(body.id || ""))) await st.delete(`${me.id}/${body.id}`);
        return json({ ok: true });
      }
    }

    if (a === "search" && M === "GET") {
      const q = (url.searchParams.get("q") || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
      if (q.length < 2) return json({ users: [] });
      const { blobs } = await db("names").list({ prefix: q });
      const rows = await Promise.all(blobs.slice(0, 15).map(async (x) => {
        const r = await db("names").get(x.key, { type: "json" });
        return r ? db("users").get(r.id, { type: "json" }) : null;
      }));
      return json({ users: rows.filter((u) => u && u.id !== me.id && !u.suspended).map(pub) });
    }

    if (a === "media" && M === "GET") {
      const ch = await db("chats").get(b, { type: "json" });
      if (!ch || !ch.users.includes(me.id)) return bad("Not found.", 404);
      const m = await db("msgs").get(`${b}/${c}`, { type: "json" });
      const r = m ? await db("media").getWithMetadata(`${b}/${c}`, { type: "arrayBuffer" }) : null;
      if (!r) return bad("Not found.", 404);
      const inline = m.kind !== "file";
      return new Response(r.data, { headers: {
        "content-type": inline ? m.type : "application/octet-stream",
        "content-disposition": `${inline ? "inline" : "attachment"}; filename="${m.name || "file"}"`,
        "cache-control": "private, max-age=86400", "content-security-policy": "sandbox", "x-content-type-options": "nosniff",
      } });
    }

    // ---------- announcements and direct notices ----------
    if (a === "inbox") {
      const an = db("announcements"), nt = db("notices");
      if (!b && M === "GET") {
        const ak = (await an.list()).blobs.map((x) => x.key).sort().slice(-30);
        const nk = (await nt.list({ prefix: me.id + "/" })).blobs.map((x) => x.key).sort().slice(-30);
        const items = [
          ...(await Promise.all(ak.map(async (k) => ({ id: k, type: "news", ...(await an.get(k, { type: "json" })) })))),
          ...(await Promise.all(nk.map(async (k) => ({ id: k, type: "direct", ...(await nt.get(k, { type: "json" })) })))),
        ].filter((x) => x.text).sort((p, q) => q.at - p.at);
        return json({ items, seen: me.annSeen || 0 });
      }
      if (b === "seen" && M === "POST") {
        me.annSeen = Date.now();
        await db("users").setJSON(me.id, me);
        return json({ ok: true });
      }
    }

    // ---------- admin tools ----------
    if (a === "admin") {
      if (!isAdmin(me.username)) return bad("Not found.", 404);
      const target = async () => byName(String(body.username || "").trim().replace(/^@/, ""));
      const guard = (u) => (!u ? bad("User not found.", 404) : isAdmin(u.username) ? bad("That is an admin account.", 403) : null);

      if (b === "stats" && M === "GET") {
        const count = async (n) => (await db(n).list()).blobs.length;
        const ul = (await db("users").list()).blobs.slice(0, 500);
        const urows = await Promise.all(ul.map((x) => db("users").get(x.key, { type: "json" })));
        const pl = (await db("presence").list()).blobs.slice(0, 500);
        const prows = await Promise.all(pl.map((x) => db("presence").get(x.key, { type: "json" })));
        return json({
          users: ul.length, suspended: urows.filter((u) => u && u.suspended).length,
          active: prows.filter((p) => p && Date.now() - p.t < 120000).length,
          chats: await count("chats"), messages: await count("msgs"), posts: await count("posts"), reports: await count("reports"),
        });
      }
      if (b === "users" && M === "GET") {
        const q = (url.searchParams.get("q") || "").toLowerCase().replace(/^@/, "");
        const ul = (await db("users").list()).blobs.slice(0, 300);
        const rows = (await Promise.all(ul.map((x) => db("users").get(x.key, { type: "json" })))).filter(Boolean);
        const list = rows
          .filter((u) => !q || u.username.toLowerCase().includes(q) || (u.name || "").toLowerCase().includes(q))
          .sort((p, r) => r.at - p.at).slice(0, 60);
        const pres = await Promise.all(list.map((u) => db("presence").get(u.id, { type: "json" })));
        return json({ users: list.map((u, i) => ({ id: u.id, username: u.username, name: u.name || u.username, av: u.av || 0, at: u.at, suspended: !!u.suspended, reason: u.suspendReason || "", admin: isAdmin(u.username), last: pres[i] ? pres[i].t : 0 })) });
      }
      if (b === "suspend" && M === "POST") {
        const u = await target(), g = guard(u); if (g) return g;
        u.suspended = !!body.suspended;
        u.suspendReason = u.suspended ? String(body.reason || "").trim().slice(0, 100) : "";
        await db("users").setJSON(u.id, u);
        return json({ ok: true });
      }
      if (b === "dm" && M === "POST") {
        const u = await target(); if (!u) return bad("User not found.", 404);
        const t = String(body.text || "").trim().slice(0, 1000);
        if (!t) return bad("Write a message first.");
        await db("notices").setJSON(`${u.id}/${newKey()}`, { text: t, at: Date.now(), by: me.username });
        return json({ ok: true });
      }
      if (b === "resetrec" && M === "POST") {
        const u = await target(), g = guard(u); if (g) return g;
        const pin = newPin();
        u.rec = await hash(pin);
        await db("users").setJSON(u.id, u);
        await db("tries").delete("reset/" + u.username.toLowerCase());
        return json({ recovery: pin });
      }
      if (b === "remove" && M === "POST") {
        const u = await target(), g = guard(u); if (g) return g;
        await dropUser(u);
        return json({ ok: true });
      }
      if (b === "announce" && !c && M === "POST") {
        const t = String(body.text || "").trim().slice(0, 500);
        if (!t) return bad("Write an announcement first.");
        await db("announcements").setJSON(newKey(), { text: t, at: Date.now(), by: me.username });
        return json({ ok: true });
      }
      if (b === "announce" && c === "delete" && M === "POST") {
        if (/^\d{14}-[a-f0-9]{6}$/.test(String(body.id || ""))) await db("announcements").delete(body.id);
        return json({ ok: true });
      }
      if (b === "invites" && !c && M === "GET") {
        const st = db("invites");
        const rows = (await Promise.all((await st.list()).blobs.map((x) => st.get(x.key, { type: "json" })))).filter(Boolean);
        return json({ items: rows.sort((p, q) => q.at - p.at) });
      }
      if (b === "invites" && c === "create" && M === "POST") {
        const max = Math.min(1000, Math.max(1, parseInt(body.max, 10) || 1));
        const code = rid(4).toUpperCase();
        const row = { code, max, used: 0, usedBy: [], note: String(body.note || "").trim().slice(0, 40), at: Date.now(), by: me.username };
        await db("invites").setJSON(code, row);
        return json(row);
      }
      if (b === "invites" && c === "delete" && M === "POST") {
        const code = String(body.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
        if (code) await db("invites").delete(code);
        return json({ ok: true });
      }
      if (b === "reports" && !c && M === "GET") {
        const st = db("reports");
        const keys = (await st.list()).blobs.map((x) => x.key);
        const rows = (await Promise.all(keys.map(async (k) => ({ key: k, ...(await st.get(k, { type: "json" })) })))).filter((r) => r.post);
        const groups = new Map();
        rows.forEach((r) => groups.set(r.post, [...(groups.get(r.post) || []), r]));
        const items = [];
        for (const [pid, g] of groups) {
          const p = await db("posts").get(pid, { type: "json" });
          if (!alive(p)) { await Promise.all(g.map((r) => st.delete(r.key))); continue; }
          const au = await db("users").get(p.by, { type: "json" });
          items.push({ post: pid, cap: p.cap || "", author: au ? au.username : "deleted", at: Math.max(...g.map((r) => r.at)), reports: g.map((r) => ({ by: r.byName, reason: r.reason, at: r.at })) });
        }
        return json({ items: items.sort((p, q) => q.at - p.at) });
      }
      if (b === "reports" && c === "resolve" && M === "POST") {
        const pid = String(body.post || "");
        if (!PID.test(pid)) return bad("Bad post.");
        if (body.action === "delete") await dropPost(pid);
        const st = db("reports");
        await Promise.all((await st.list({ prefix: pid + "/" })).blobs.map((x) => st.delete(x.key)));
        return json({ ok: true });
      }
      if (b === "settings" && M === "GET") return json(S);
      if (b === "settings" && M === "POST") {
        const f = body.features || {};
        const next = {
          maintenance: !!body.maintenance, maintenanceMsg: String(body.maintenanceMsg || "").trim().slice(0, 200),
          signup: body.signup === "invite" ? "invite" : "open",
          features: { feed: f.feed !== false, uploads: f.uploads !== false, voice: f.voice !== false },
        };
        await db("settings").setJSON("app", next);
        cached = { t: 0, v: null };
        return json(next);
      }
    }

    // ---------- feed ----------
    if ((a === "feed" || a === "pmedia") && !S.features.feed && !isAdmin(me.username)) return bad("The feed is turned off right now.", 403);
    const outPost = async (p, cache) => {
      if (!cache.has(p.by)) cache.set(p.by, (await db("users").get(p.by, { type: "json" })) || null);
      const u = cache.get(p.by), likes = p.likes || [];
      return { id: p.id, by: u ? pub(u) : { id: p.by, username: "deleted", name: "Deleted account", av: 0 }, cap: p.cap || "", at: p.at, exp: p.exp || 0, w: p.w || 0, h: p.h || 0, n: p.n || 1, ds: p.ds || (p.w ? [[p.w, p.h]] : []), likes: likes.length, liked: likes.includes(me.id), cc: p.cc || 0, mine: p.by === me.id };
    };
    if (a === "pmedia" && M === "GET") {
      const pp = PID.test(b || "") ? await db("posts").get(b, { type: "json" }) : null;
      const i = c === undefined ? 0 : parseInt(c, 10);
      if (!alive(pp) || !(i >= 0 && i < (pp.n || 1))) return bad("Not found.", 404);
      const r = await db("pmedia").getWithMetadata(i ? `${b}/${i}` : b, { type: "arrayBuffer" });
      if (!r) return bad("Not found.", 404);
      return new Response(r.data, { headers: { "content-type": r.metadata.type, "cache-control": "private, max-age=3600", "content-security-policy": "sandbox", "x-content-type-options": "nosniff" } });
    }
    if (a === "feed" && !b && M === "GET") {
      const before = url.searchParams.get("before") || "~", only = url.searchParams.get("by") || "";
      const st = db("posts");
      const keys = (await st.list()).blobs.map((x) => x.key).filter((k) => PID.test(k) && k < before).sort().reverse();
      const out = [], dead = [], cache = new Map();
      let last = null, idx = 0;
      outer: while (idx < keys.length && idx < 100) {
        const batch = keys.slice(idx, idx + 10); idx += batch.length;
        const ps = await Promise.all(batch.map((k) => st.get(k, { type: "json" })));
        for (let j = 0; j < batch.length; j++) {
          last = batch[j];
          if (ps[j] && !alive(ps[j])) dead.push(batch[j]);
          else if (ps[j] && (!only || ps[j].by === only)) out.push(ps[j]);
          if (out.length >= 20) break outer;
        }
      }
      await Promise.all(dead.slice(0, 10).map(dropPost));
      const posts = [];
      for (const p of out) posts.push(await outPost(p, cache));
      return json({ posts, next: last && keys.indexOf(last) < keys.length - 1 ? last : null });
    }
    if (feedUp) {
      const type = (req.headers.get("content-type") || "").split(";")[0];
      if (!/^image\/(jpeg|png|webp)$/.test(type)) return bad("Photos must be JPEG, PNG or WebP.");
      const buf = await req.arrayBuffer();
      if (!buf.byteLength) return bad("Empty photo.");
      if (buf.byteLength > 2_000_000) return bad("That photo is too large.", 413);
      const day = String(Date.now() - 864e5).padStart(14, "0");
      const recent = (await db("userposts").list({ prefix: me.id + "/" })).blobs.filter((x) => x.key.split("/")[1].slice(0, 14) > day).length;
      if (recent >= 20) return bad("You can post up to 20 times a day.", 429);
      const dim = (n) => { const v = parseInt(url.searchParams.get(n), 10); return v > 0 && v <= 10000 ? v : 0; };
      const id = newKey(), now = Date.now();
      await db("pmedia").set(id, buf, { metadata: { type } });
      await db("posts").setJSON(id, { id, by: me.id, cap: (url.searchParams.get("cap") || "").trim().slice(0, 200), at: now, exp: url.searchParams.get("life") === "24h" ? now + 864e5 : 0, w: dim("w"), h: dim("h"), n: 1, ds: [[dim("w"), dim("h")]], likes: [], cc: 0 });
      await db("userposts").setJSON(`${me.id}/${id}`, { t: now });
      return json({ id });
    }
    if (a === "feed" && PID.test(b || "")) {
      const p = await db("posts").get(b, { type: "json" });
      if (!alive(p)) return bad("That post is gone.", 404);
      const admin = isAdmin(me.username);
      if (!c && M === "GET") {
        const cs = db("pcomments"), cache = new Map();
        const keys = (await cs.list({ prefix: b + "/" })).blobs.map((x) => x.key).sort().slice(-100);
        const comments = await Promise.all(keys.map(async (k) => {
          const m = await cs.get(k, { type: "json" });
          if (!m) return null;
          if (!cache.has(m.by)) cache.set(m.by, (await db("users").get(m.by, { type: "json" })) || null);
          const u = cache.get(m.by);
          return { id: k.slice(b.length + 1), by: u ? pub(u) : { id: m.by, username: "deleted", name: "Deleted account", av: 0 }, text: m.text, at: m.at, canDelete: m.by === me.id || p.by === me.id || admin };
        }));
        return json({ post: await outPost(p, cache), comments: comments.filter(Boolean) });
      }
      if (c === "image" && M === "POST") {
        if (p.by !== me.id) return bad("That isn't your post.", 403);
        const n = p.n || 1;
        if (n >= 5) return bad("A post can have up to 5 photos.");
        const type = (req.headers.get("content-type") || "").split(";")[0];
        if (!/^image\/(jpeg|png|webp)$/.test(type)) return bad("Photos must be JPEG, PNG or WebP.");
        const buf = await req.arrayBuffer();
        if (!buf.byteLength) return bad("Empty photo.");
        if (buf.byteLength > 2_000_000) return bad("That photo is too large.", 413);
        const dim = (k) => { const v = parseInt(url.searchParams.get(k), 10); return v > 0 && v <= 10000 ? v : 0; };
        await db("pmedia").set(`${b}/${n}`, buf, { metadata: { type } });
        p.n = n + 1; p.ds = [...(p.ds || [[p.w || 0, p.h || 0]]), [dim("w"), dim("h")]];
        await db("posts").setJSON(b, p);
        return json({ n: p.n });
      }
      if (c === "like" && M === "POST") {
        const set = new Set(p.likes || []), liked = !set.has(me.id);
        if (liked) set.add(me.id); else set.delete(me.id);
        p.likes = [...set];
        await db("posts").setJSON(b, p);
        return json({ liked, likes: p.likes.length });
      }
      if (c === "comment" && M === "POST") {
        const t = String(body.text || "").trim().slice(0, 500);
        if (!t) return bad("Write a comment first.");
        await db("pcomments").setJSON(`${b}/${newKey()}`, { by: me.id, text: t, at: Date.now() });
        p.cc = (p.cc || 0) + 1;
        await db("posts").setJSON(b, p);
        return json({ ok: true, cc: p.cc });
      }
      if (c === "uncomment" && M === "POST") {
        const cid = String(body.cid || ""), st = db("pcomments");
        const m = PID.test(cid) ? await st.get(`${b}/${cid}`, { type: "json" }) : null;
        if (!m) return bad("Comment not found.", 404);
        if (!(m.by === me.id || p.by === me.id || admin)) return bad("You can't delete that comment.", 403);
        await st.delete(`${b}/${cid}`);
        p.cc = Math.max(0, (p.cc || 0) - 1);
        await db("posts").setJSON(b, p);
        return json({ ok: true, cc: p.cc });
      }
      if (c === "delete" && M === "POST") {
        if (p.by !== me.id && !admin) return bad("You can only delete your own posts.", 403);
        await dropPost(b);
        return json({ ok: true });
      }
      if (c === "report" && M === "POST") {
        if (p.by === me.id) return bad("That is your own post.");
        await db("reports").setJSON(`${b}/${me.id}`, { post: b, by: me.id, byName: me.username, reason: String(body.reason || "").trim().slice(0, 200), at: Date.now() });
        return json({ ok: true });
      }
    }

    if (a === "chats") {
      const mine = db("mychat");
      if (!b && M === "GET") {
        const { blobs } = await mine.list({ prefix: me.id + "/" });
        const rows = (await Promise.all(blobs.map((x) => mine.get(x.key, { type: "json" })))).filter(Boolean);
        const full = await Promise.all(rows.map(async (r) => {
          const u = await db("users").get(r.with.id, { type: "json" });
          return { ...r, preview: r.locked ? "Locked chat" : r.preview, with: u ? pub(u) : r.with };
        }));
        const seen = String(me.annSeen || 0).padStart(14, "0");
        const [anl, ntl] = await Promise.all([db("announcements").list(), db("notices").list({ prefix: me.id + "/" })]);
        const unread = anl.blobs.filter((x) => x.key.slice(0, 14) > seen).length + ntl.blobs.filter((x) => x.key.split("/")[1].slice(0, 14) > seen).length;
        return json({ chats: full.sort((p, q) => (q.pinned ? 1 : 0) - (p.pinned ? 1 : 0) || (q.at || 0) - (p.at || 0)), unread, cfg: { features: S.features } });
      }
      if (!b && M === "POST") {
        const o = await db("users").get(String(body.userId || ""), { type: "json" });
        if (!o || o.id === me.id) return bad("User not found.", 404);
        const cid = [me.id, o.id].sort().join("");
        if (!(await db("chats").get(cid, { type: "json" }))) await db("chats").setJSON(cid, { id: cid, users: [me.id, o.id] });
        const k = `${me.id}/${cid}`;
        if (!(await mine.get(k, { type: "json" }))) await mine.setJSON(k, { cid, with: { id: o.id, username: o.username }, at: Date.now(), preview: "", unread: 0 });
        return json({ cid });
      }
      const ch = await db("chats").get(b, { type: "json" });
      if (!ch || !ch.users.includes(me.id)) return bad("No such chat.", 404);
      const otherId = ch.users.find((u) => u !== me.id);
      const blockedMsg = () => (ch.blockedBy === me.id ? "You blocked this person. Unblock to send messages." : "You can't send messages to this person.");
      const newId = () => `${String(Date.now()).padStart(14, "0")}-${rid(3)}`;

      const push = async (msg, preview, id = newId()) => {
        await db("msgs").setJSON(`${b}/${id}`, { from: me.id, at: Date.now(), ...msg });
        const other = await db("users").get(otherId, { type: "json" });
        const mk = `${me.id}/${b}`, ok = `${otherId}/${b}`;
        const em = (await mine.get(mk, { type: "json" })) || { cid: b, with: { id: otherId, username: other ? other.username : "Deleted" } };
        await mine.setJSON(mk, { ...em, at: Date.now(), preview, unread: 0 });
        const eo = (await mine.get(ok, { type: "json" })) || { cid: b, with: { id: me.id, username: me.username }, unread: 0 };
        await mine.setJSON(ok, { ...eo, at: Date.now(), preview, unread: (eo.unread || 0) + 1, archived: false });
      };

      if (c === "messages" && M === "GET") {
        const after = url.searchParams.get("after") || "";
        const st = db("msgs");
        const { blobs } = await st.list({ prefix: b + "/" });
        const all = blobs.map((x) => x.key).sort();
        const keys = all.filter((k) => k.slice(b.length + 1) > after).slice(-100);
        const messages = await Promise.all(keys.map(async (k) => ({ id: k.slice(b.length + 1), ...(await st.get(k, { type: "json" })) })));
        const other = await db("users").get(otherId, { type: "json" });
        const or = await db("reads").get(`${otherId}/${b}`, { type: "json" });
        await db("reads").setJSON(`${me.id}/${b}`, { t: Date.now() });
        const mk = `${me.id}/${b}`, e = await mine.get(mk, { type: "json" });
        if (e && e.unread) await mine.setJSON(mk, { ...e, unread: 0 });
        let status = null;
        if (other && !me.hideActive && !other.hideActive) {
          const pr = await db("presence").get(otherId, { type: "json" });
          const ty = await db("typing").get(`${b}/${otherId}`, { type: "json" });
          status = { last: pr ? pr.t : 0, typing: !!ty && Date.now() - ty.t < 5000 };
        }
        let pinned = null;
        if (ch.pinnedMsg) {
          const pm = await db("msgs").get(`${b}/${ch.pinnedMsg}`, { type: "json" });
          if (pm) pinned = { id: ch.pinnedMsg, kind: pm.kind, text: (pm.text || pm.name || "").slice(0, 80) };
        }
        return json({ status, pinned, flags: { pinned: !!(e && e.pinned), archived: !!(e && e.archived), locked: !!(e && e.locked) },
          blocked: ch.blockedBy ? (ch.blockedBy === me.id ? "me" : "them") : null, edits: ch.edits || {},
          with: other ? other.name || other.username : "Deleted account", peer: other ? pub(other) : null, otherRead: or ? or.t : 0, ids: all.slice(-100).map((k) => k.slice(b.length + 1)), messages });
      }
      if (c === "edit" && M === "POST") {
        const id = String(body.id || ""), t = String(body.text || "").trim().slice(0, 4000);
        const m = await db("msgs").get(`${b}/${id}`, { type: "json" });
        if (!m || m.from !== me.id || m.kind !== "text") return bad("You can only edit your own text messages.", 403);
        if (!t) return bad("A message cannot be empty.");
        await db("msgs").setJSON(`${b}/${id}`, { ...m, text: t, edited: true });
        const keep = Object.entries({ ...(ch.edits || {}), [id]: { text: t, t: Date.now() } }).sort((p, q) => q[1].t - p[1].t).slice(0, 20);
        await db("chats").setJSON(b, { ...ch, edits: Object.fromEntries(keep) });
        const { blobs } = await db("msgs").list({ prefix: b + "/" });
        const lastKey = blobs.map((x) => x.key).sort().pop();
        if (lastKey && lastKey.slice(b.length + 1) === id) {
          for (const u of ch.users) { const k = `${u}/${b}`, e = await mine.get(k, { type: "json" }); if (e) await mine.setJSON(k, { ...e, preview: t.slice(0, 60) }); }
        }
        return json({ ok: true });
      }
      if (c === "info" && M === "GET") {
        const e = await mine.get(`${me.id}/${b}`, { type: "json" });
        return json({ locked: !!(e && e.locked) });
      }
      if (c === "pin" && M === "POST") {
        const id = body.id ? String(body.id) : null;
        if (id && !(await db("msgs").get(`${b}/${id}`, { type: "json" }))) return bad("Message not found.", 404);
        await db("chats").setJSON(b, { ...ch, pinnedMsg: id });
        return json({ ok: true });
      }
      if (c === "typing" && M === "POST") {
        if (!me.hideActive) await db("typing").setJSON(`${b}/${me.id}`, { t: Date.now() });
        return json({ ok: true });
      }
      if (c === "flags" && M === "POST") {
        const k = `${me.id}/${b}`, e = await mine.get(k, { type: "json" });
        if (!e) return bad("No such chat.", 404);
        const n = { ...e };
        if (body.locked === true && !me.lockPin) return bad("Set a lock PIN first.");
        for (const f of ["pinned", "archived", "locked"]) if (typeof body[f] === "boolean") n[f] = body[f];
        await mine.setJSON(k, n);
        return json({ ok: true });
      }
      if (c === "block" && M === "POST") {
        if (body.blocked) await db("chats").setJSON(b, { ...ch, blockedBy: ch.blockedBy || me.id });
        else if (ch.blockedBy === me.id) await db("chats").setJSON(b, { ...ch, blockedBy: null });
        return json({ ok: true });
      }
      if (c === "delete" && M === "POST") {
        const id = String(body.id || "");
        const m = await db("msgs").get(`${b}/${id}`, { type: "json" });
        if (!m || m.from !== me.id) return bad("You can only delete your own messages.", 403);
        await db("msgs").delete(`${b}/${id}`);
        await db("media").delete(`${b}/${id}`);
        if (ch.pinnedMsg === id) await db("chats").setJSON(b, { ...ch, pinnedMsg: null });
        const { blobs } = await db("msgs").list({ prefix: b + "/" });
        const lastKey = blobs.map((x) => x.key).sort().pop();
        if (!lastKey || lastKey.slice(b.length + 1) < id) {
          for (const u of ch.users) {
            const k = `${u}/${b}`, e = await mine.get(k, { type: "json" });
            if (e) await mine.setJSON(k, { ...e, preview: "Message deleted" });
          }
        }
        return json({ ok: true });
      }
      if (c === "sharepost" && M === "POST") {
        if (ch.blockedBy) return bad(blockedMsg(), 403);
        const pid = String(body.postId || "");
        if (!PID.test(pid) || !alive(await db("posts").get(pid, { type: "json" }))) return bad("That post is gone.", 404);
        await push({ kind: "post", postId: pid }, "Shared a post");
        return json({ ok: true });
      }
      if (c === "send" && M === "POST") {
        if (ch.blockedBy) return bad(blockedMsg(), 403);
        const t = String(body.text || "").trim().slice(0, 4000);
        if (!t) return bad("Empty message.");
        await push({ kind: "text", text: t }, t.slice(0, 60));
        return json({ ok: true });
      }
      if (upload && M === "POST") {
        if (ch.blockedBy) return bad(blockedMsg(), 403);
        const kind = url.searchParams.get("kind");
        const name = (url.searchParams.get("name") || "file").replace(/[^\w.\- ]/g, "_").slice(0, 80);
        const type = (req.headers.get("content-type") || "").split(";")[0];
        if (!["photo", "file", "voice"].includes(kind)) return bad("Unknown type.");
        if (kind === "voice" && !S.features.voice) return bad("Voice messages are turned off right now.", 403);
        if (kind !== "voice" && !S.features.uploads) return bad("Photo and file sharing is turned off right now.", 403);
        if (kind === "photo" && !/^image\/(jpeg|png|webp|gif)$/.test(type)) return bad("Photos must be JPEG, PNG, WebP or GIF.");
        if (kind === "voice" && !/^audio\/(webm|ogg|mp4|mpeg|wav)$/.test(type)) return bad("That audio format is not supported.");
        const buf = await req.arrayBuffer();
        if (!buf.byteLength) return bad("Empty file.");
        if (buf.byteLength > MAX_FILE) return bad("Files can be up to 5 MB.", 413);
        const id = newId();
        await db("media").set(`${b}/${id}`, buf, { metadata: { type, name } });
        await push({ kind, name, size: buf.byteLength, type }, kind === "photo" ? "Photo" : kind === "voice" ? "Voice message" : name, id);
        return json({ ok: true });
      }
    }
    return bad("Not found.", 404);
  } catch (err) {
    console.error(err);
    return bad("Something went wrong. Try again.", 500);
  }
};

export const config = { path: "/api/*" };
