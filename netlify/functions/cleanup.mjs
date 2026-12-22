// Runs every hour: removes feed posts whose 24-hour timer has run out.
import { getStore } from "@netlify/blobs";

const db = (n) => getStore({ name: n, consistency: "strong" });

export default async () => {
  const posts = db("posts"), comments = db("pcomments");
  const { blobs } = await posts.list();
  const now = Date.now();
  let removed = 0;
  for (const x of blobs) {
    const p = await posts.get(x.key, { type: "json" });
    if (!p || !p.exp || p.exp > now) continue;
    const cs = await comments.list({ prefix: x.key + "/" });
    await Promise.all(cs.blobs.map((c) => comments.delete(c.key)));
    const pm = db("pmedia");
    await pm.delete(x.key);
    for (const m of (await pm.list({ prefix: x.key + "/" })).blobs) await pm.delete(m.key);
    await db("userposts").delete(`${p.by}/${x.key}`);
    await posts.delete(x.key);
    removed += 1;
  }
  console.log(`cleanup: removed ${removed} expired post(s)`);
};

export const config = { schedule: "@hourly" };
