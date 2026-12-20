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
    const card = (p) => h("div", { class: "pcard2" }, h("a", { href: "#/post/" + p.id }, photo(p)),
      h("div", { class: "pbody2" }, author(p.by), p.cap ? h("p", { class: "pcap", "data-u": "" }, p.cap) : null, p.exp ? h("small", { class: "pexp" }, left(p.exp)) : null, actions(p)));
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
      main(h("div", { class: "ppost" }, photo(p),
        h("div", { class: "pbody2" }, author(p.by), p.cap ? h("p", { class: "pcap", "data-u": "" }, p.cap) : null,
          p.exp ? h("small", { class: "pexp" }, "This post disappears · " + left(p.exp)) : null, actions(p))), list),
      h("div", { class: "composer" }, h("div", { class: "in" }, ta, h("button", { class: "ibtn", "aria-label": "Send comment", onclick: send }, icon("send")))));
  }

  function newPostView() {
    const feedOff = k.cfg().features.feed === false;
    const file = h("input", { type: "file", accept: "image/*", hidden: "" });
    const prev = h("div", { class: "pprev" }), err = h("p", { class: "err" });
    const cap = h("textarea", { class: "editta", placeholder: "Add a caption (optional)", maxlength: "200", "aria-label": "Caption" });
    let life = "forever", blob = null, dims = [0, 0];
    const seg = h("div", { class: "seg" });
    const paintSeg = () => seg.replaceChildren(...[["forever", "Keep it"], ["24h", "Disappear in 24 hours"]].map(([v, t]) =>
      h("button", { class: life === v ? "on" : "", onclick: () => { life = v; paintSeg(); } }, t)));
    paintSeg();
    const pick = h("button", { class: "btn ghost", onclick: () => file.click() }, "Choose photo");
    file.onchange = async () => {
      const f = file.files[0]; file.value = ""; if (!f) return;
      if (!f.type.startsWith("image/")) { err.textContent = "Photos only."; return; }
      try {
        blob = await shrink(f, 1200);
        const bm = await createImageBitmap(blob); dims = [bm.width, bm.height];
        prev.replaceChildren(h("img", { src: URL.createObjectURL(blob), alt: "Preview" }));
        pick.textContent = "Change photo"; err.textContent = "";
      } catch { err.textContent = "That image can't be opened."; }
    };
    const post = h("button", { class: "btn pillw" }, "Post");
    post.onclick = async () => {
      if (!blob) { err.textContent = "Choose a photo first."; return; }
      post.disabled = true; err.textContent = "";
      try {
        const q = `cap=${encodeURIComponent(cap.value.trim())}&life=${life}&w=${dims[0]}&h=${dims[1]}`;
        const r = await fetch("/api/feed?" + q, { method: "POST", headers: { "x-bat": "1", "content-type": "image/jpeg" }, body: blob });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "Upload failed.");
        location.hash = "#/feed";
      } catch (e) { err.textContent = e.message; post.disabled = false; }
    };
    view(bar(back("#/feed"), h("b", {}, "New post"), h("span")), main(feedOff
      ? h("p", { class: "empty" }, "The feed is turned off right now.")
      : h("div", { class: "pad" }, prev, pick, file, cap, h("span", { class: "cap" }, "How long should it stay?"), seg, err, post)));
  }

  return { feedView, postView, newPostView, postCard };
}
