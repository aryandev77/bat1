// Feed: photo posts, likes, comments, sharing. Built with the helpers app.js passes in.
export function makeFeed(k) {
  const { h, api, icon, view, bar, main, back, nav, pic, popup, sheet, shrink } = k;

  const left = (exp) => {
    if (!exp) return "";
    const m = Math.ceil((exp - Date.now()) / 60000);
    return m <= 0 ? "expired" : m < 60 ? `${m}m left` : `${Math.ceil(m / 60)}h left`;
  };
  const photo = (p) => {
    const i = h("img", { src: `/api/pmedia/${p.id}`, alt: p.cap || "Post", loading: "lazy" });
    if (p.w && p.h) i.style.aspectRatio = `${p.w} / ${p.h}`;
    return i;
  };
  // Post screen: one photo, or a swipeable row of photos with dots.
  const gallery = (p) => {
    const wrap = h("div", { class: "pwrapimg" }), n = p.n || 1;
    if (n < 2) { wrap.append(photo(p)); return wrap; }
    const d0 = (p.ds && p.ds[0]) || [p.w, p.h], ratio = Math.min(1.4, Math.max(0.8, d0[0] && d0[1] ? d0[0] / d0[1] : 1));
    const track = h("div", { class: "ptrack" }); track.style.aspectRatio = String(ratio);
    const dots = h("div", { class: "pdots" });
    for (let i = 0; i < n; i++) {
      track.append(h("img", { src: `/api/pmedia/${p.id}${i ? "/" + i : ""}`, alt: `${p.cap || "Photo"} ${i + 1} of ${n}`, loading: i ? "lazy" : "eager" }));
      dots.append(h("i", { class: i ? "" : "on" }));
    }
    track.addEventListener("scroll", () => {
      const at = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
      [...dots.children].forEach((d, j) => d.classList.toggle("on", j === at));
    }, { passive: true });
    wrap.append(track, dots);
    return wrap;
  };
  // Colour the fade at the bottom of a card from the photo itself.
  const tint = (img, host) => {
    try {
      const c = document.createElement("canvas"); c.width = c.height = 6;
      const x = c.getContext("2d", { willReadFrequently: true }), sh = img.naturalHeight * 0.4;
      x.drawImage(img, 0, img.naturalHeight - sh, img.naturalWidth, sh, 0, 0, 6, 6);
      const d = x.getImageData(0, 0, 6, 6).data; let r = 0, g = 0, b = 0;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      const n = d.length / 4, k = 0.4;
      host.style.setProperty("--tint", `${Math.round(r / n * k)},${Math.round(g / n * k)},${Math.round(b / n * k)}`);
    } catch { /* keep the default dark fade */ }
  };
  const link = (p) => `${location.origin}/#/post/${p.id}`;

  // The small card shown inside a chat when someone shares a post.
  const postCard = (m) => {
    const a = h("a", { class: "pshare", href: "#/post/" + m.postId });
    const i = h("img", { src: `/api/pmedia/${m.postId}`, alt: "Shared post", loading: "lazy" });
    i.addEventListener("error", () => a.replaceChildren(h("span", { class: "pshare-t" }, "Post unavailable. It expired or was removed.")));
    a.append(i, h("span", { class: "pshare-t" }, "Shared a post"));
    return a;
  };

  async function pickChats(p) {
    const { chats } = await api("chats"), sel = new Set(), err = h("p", { class: "err" });
    const rows = chats.map((c) => {
      const box = h("input", { type: "checkbox" });
      box.onchange = () => (box.checked ? sel.add(c.cid) : sel.delete(c.cid));
      return h("label", { class: "chk" }, box, pic(c.with), h("div", { class: "mid" }, h("b", { "data-u": "" }, c.with.name || c.with.username)));
    });
    const bk = popup(h("p", { class: "mute" }, "Send to"),
      h("div", { class: "pickl" }, ...(rows.length ? rows : [h("p", { class: "empty" }, "No chats yet. Start a chat first.")])), err,
      h("div", { class: "row2" }, h("button", { class: "sbtn", onclick: () => bk.remove() }, "Cancel"),
        h("button", { class: "sbtn primary", onclick: async () => {
          if (!sel.size) { err.textContent = "Pick at least one chat."; return; }
          const res = await Promise.allSettled([...sel].map((cid) => api(`chats/${cid}/sharepost`, "POST", { postId: p.id })));
          const bad = res.filter((x) => x.status === "rejected");
          if (!bad.length) bk.remove(); else err.textContent = `Could not send to ${bad.length} chat(s): ${bad[0].reason.message}`;
        } }, "Send")));
  }
  const sharePost = (p) => {
    const rows = [["Send to people", () => pickChats(p)], ["Copy link", () => navigator.clipboard.writeText(link(p))]];
    if (navigator.share) rows.splice(1, 0, ["Share via…", () => navigator.share({ title: "BAT post", url: link(p) }).catch(() => {})]);
    sheet(rows);
  };
  const actions = (p) => {
    const paint = () => { like.className = "pact2" + (p.liked ? " on" : ""); like.lastChild.textContent = String(p.likes); };
    const like = h("button", { class: "pact2", "aria-label": "Like" }, icon("heart"), h("span", {}, String(p.likes)));
    like.onclick = async () => {
      try { const r = await api(`feed/${p.id}/like`, "POST", {}); p.liked = r.liked; p.likes = r.likes; paint(); } catch (e) { alert(e.message); }
    };
    paint();
    return h("div", { class: "pacts" }, like,
      h("button", { class: "pact2", "aria-label": "Comments", onclick: () => { location.hash = "#/post/" + p.id; } }, icon("comment"), h("span", {}, String(p.cc))),
      h("button", { class: "pact2", "aria-label": "Share", onclick: () => sharePost(p) }, icon("share")));
  };
  const author = (u) => h("a", { class: "pby", href: "#/u/" + u.id }, pic(u, "sm"), h("b", { "data-u": "" }, "@" + u.username));

  async function feedView() {
    const grid = h("div", { class: "masonry" }), msg = h("p", { class: "empty", hidden: "" }), more = h("div", { class: "center pad" });
    let next = null, busy = false;
    const card = (p) => {
      const im = photo(p), c = h("div", { class: "pcard2" });
      if (im.complete && im.naturalWidth) tint(im, c); else im.addEventListener("load", () => tint(im, c));
      c.append(h("a", { href: "#/post/" + p.id }, im), p.exp ? h("small", { class: "pexp" }, left(p.exp)) : null,
        p.n > 1 ? h("i", { class: "pstack" }, icon("layers"), String(p.n)) : null,
        h("div", { class: "pfade" }, author(p.by), p.cap ? h("p", { class: "pcap", "data-u": "" }, p.cap) : null, actions(p)));
      return c;
    };
    const load = async (reset) => {
      if (busy) return; busy = true;
      try {
        const d = await api("feed" + (reset || !next ? "" : "?before=" + encodeURIComponent(next)));
        if (reset) grid.replaceChildren();
        d.posts.forEach((p) => grid.append(card(p)));
        next = d.next;
        msg.textContent = grid.childNodes.length ? "" : "No posts yet. Be the first to share a photo.";
        msg.hidden = !msg.textContent;
        more.replaceChildren(...(next ? [h("button", { class: "btn ghost", onclick: () => load(false) }, "Load more")] : []));
      } catch (e) { msg.textContent = e.message; msg.hidden = false; } finally { busy = false; }
    };
    view(bar(h("button", { class: "ibtn", "aria-label": "Refresh", onclick: () => load(true) }, icon("refresh")), h("b", {}, "Feed"),
      h("a", { class: "ibtn", href: "#/newpost", "aria-label": "New post" }, icon("plus"))), main(msg, grid, more), nav("#/feed"));
    await load(true);
  }

  async function postView(id) {
    let d;
    try { d = await api("feed/" + id); }
    catch (e) { view(bar(back("#/feed"), h("b", {}, "Post"), h("span")), main(h("p", { class: "empty" }, "This post is gone. It may have expired or been removed."))); return; }
    const p = d.post, list = h("div"), me = k.me();
    const paintComments = (cs) => list.replaceChildren(...(cs.length ? cs.map((c) => h("div", { class: "crow" }, pic(c.by, "sm"),
      h("div", { class: "mid" }, h("b", { "data-u": "" }, "@" + c.by.username), h("p", { class: "ctext", "data-u": "" }, c.text)),
      c.canDelete ? h("button", { class: "link", "aria-label": "Delete comment", onclick: async () => {
        if (!confirm("Delete this comment?")) return;
        try { await api(`feed/${id}/uncomment`, "POST", { cid: c.id }); await refresh(); } catch (e) { alert(e.message); }
      } }, "Delete") : null)) : [h("p", { class: "empty" }, "No comments yet.")]));
    const refresh = async () => { const r = await api("feed/" + id); paintComments(r.comments); };
    paintComments(d.comments);
    const ta = h("textarea", { rows: "1", placeholder: "Add a comment", "aria-label": "Comment", maxlength: "500" });
    const send = async () => {
      const t = ta.value.trim(); if (!t) return;
      ta.value = "";
      try { await api(`feed/${id}/comment`, "POST", { text: t }); await refresh(); } catch (e) { ta.value = t; alert(e.message); }
    };
    ta.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } };
    const menu = () => sheet([
      ["Share", () => sharePost(p)],
      ...(p.mine || (me && me.admin) ? [["Delete post", async () => {
        if (!confirm("Delete this post?")) return;
        await api(`feed/${id}/delete`, "POST", {}); location.hash = "#/feed";
      }, "danger"]] : []),
      ...(p.mine ? [] : [["Report post", async () => {
        const why = prompt("Why are you reporting this post?");
        if (why === null) return;
        await api(`feed/${id}/report`, "POST", { reason: why }); alert("Thanks. The admin will take a look.");
      }, "danger"]]),
    ]);
    view(bar(back("#/feed"), h("b", {}, "Post"), h("button", { class: "ibtn", "aria-label": "More", onclick: menu }, icon("more"))),
      main(h("div", { class: "ppost" }, gallery(p),
        h("div", { class: "pbody2" }, author(p.by), p.cap ? h("p", { class: "pcap", "data-u": "" }, p.cap) : null,
          p.exp ? h("small", { class: "pexp2" }, "Disappears · " + left(p.exp)) : null, actions(p))), list),
      h("div", { class: "composer" }, h("div", { class: "in" }, ta, h("button", { class: "ibtn", "aria-label": "Send comment", onclick: send }, icon("send")))));
  }

  function newPostView() {
    const feedOff = k.cfg().features.feed === false;
    const file = h("input", { type: "file", accept: "image/*", multiple: "", hidden: "" });
    const strip = h("div", { class: "pstrip" }), err = h("p", { class: "err" });
    const cap = h("textarea", { class: "editta", placeholder: "Add a caption (optional)", maxlength: "200", "aria-label": "Caption" });
    let life = "forever"; const items = [];
    const seg = h("div", { class: "seg" });
    const paintSeg = () => seg.replaceChildren(...[["forever", "Keep it"], ["24h", "Disappear in 24 hours"]].map(([v, t]) =>
      h("button", { class: life === v ? "on" : "", onclick: () => { life = v; paintSeg(); } }, t)));
    paintSeg();
    const pick = h("button", { class: "btn ghost", onclick: () => file.click() }, "Choose photos");
    const paintStrip = () => {
      strip.replaceChildren(...items.map((it, i) => h("div", { class: "pthumb" }, h("img", { src: it.url, alt: "Photo " + (i + 1) }),
        h("button", { class: "pthumb-x", "aria-label": "Remove photo", onclick: () => { URL.revokeObjectURL(it.url); items.splice(i, 1); paintStrip(); } }, "×"))));
      pick.textContent = !items.length ? "Choose photos" : items.length < 5 ? `Add more photos (${items.length}/5)` : "5 of 5 photos added";
      pick.disabled = items.length >= 5;
    };
    file.onchange = async () => {
      const fs = [...file.files].slice(0, 5 - items.length); file.value = "";
      err.textContent = "";
      for (const f of fs) {
        if (!f.type.startsWith("image/")) continue;
        try { const blob = await shrink(f, 1200), bm = await createImageBitmap(blob); items.push({ blob, w: bm.width, h: bm.height, url: URL.createObjectURL(blob) }); }
        catch { err.textContent = "One of those images can't be opened."; }
      }
      paintStrip();
    };
    const post = h("button", { class: "btn pillw" }, "Post");
    const put = (path, it) => fetch(path, { method: "POST", headers: { "x-bat": "1", "content-type": "image/jpeg" }, body: it.blob });
    post.onclick = async () => {
      if (!items.length) { err.textContent = "Choose a photo first."; return; }
      post.disabled = true; err.textContent = "";
      try {
        const q = `cap=${encodeURIComponent(cap.value.trim())}&life=${life}&w=${items[0].w}&h=${items[0].h}`;
        const r = await put("/api/feed?" + q, items[0]);
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "Upload failed.");
        let failed = 0;
        for (let i = 1; i < items.length; i++) {
          post.textContent = `Uploading ${i + 1} of ${items.length}…`;
          const r2 = await put(`/api/feed/${d.id}/image?w=${items[i].w}&h=${items[i].h}`, items[i]).catch(() => null);
          if (!r2 || !r2.ok) failed += 1;
        }
        if (failed) alert(`${failed} photo${failed === 1 ? "" : "s"} could not be uploaded. The rest of your post is live.`);
        location.hash = "#/feed";
      } catch (e) { err.textContent = e.message; post.disabled = false; post.textContent = "Post"; }
    };
    view(bar(back("#/feed"), h("b", {}, "New post"), h("span")), main(feedOff
      ? h("p", { class: "empty" }, "The feed is turned off right now.")
      : h("div", { class: "pad" }, strip, pick, file, cap, h("span", { class: "cap" }, "How long should it stay?"), seg, err, post)));
  }

  return { feedView, postView, newPostView, postCard };
}
