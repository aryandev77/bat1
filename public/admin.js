// Admin tools and the announcements page. Built with the helpers app.js passes in.
export function makeAdmin(k) {
  const { h, api, icon, view, bar, main, back, nav, pic, stamp, popup, sheet, field, menuItem } = k;
  const label = (t) => h("div", { class: "sgroup" }, t);
  const seen = (t) => (!t ? "never active" : Date.now() - t < 120000 ? "active now" : "active " + stamp(t));

  // ---- for everyone: announcements and messages from the BAT team ----
  async function newsView() {
    const d = await api("inbox");
    const rows = d.items.length
      ? d.items.map((x) => h("div", { class: "panelrow" + (x.at > d.seen ? " fresh" : "") },
        h("small", {}, (x.type === "direct" ? "Message from the BAT team" : "Announcement") + " · " + stamp(x.at)), h("p", {}, x.text)))
      : [h("p", { class: "empty" }, "Nothing here yet. Announcements from the BAT team will show up here.")];
    view(bar(back("#/"), h("b", {}, "Announcements"), h("span")), main(...rows), nav("#/"));
    api("inbox/seen", "POST", {}).catch(() => {});
  }

  // ---- admin home with live numbers ----
  async function adminHome() {
    const st = await api("admin/stats");
    const cell = (n, l) => h("div", { class: "stat" }, h("b", {}, String(n)), h("span", {}, l));
    view(bar(back("#/settings"), h("b", {}, "Admin"), h("span")), main(
      h("div", { class: "stats" }, cell(st.users, "Users"), cell(st.active, "Active now"), cell(st.suspended, "Suspended"),
        cell(st.chats, "Chats"), cell(st.messages, "Messages"), cell(st.posts, "Posts")),
      label("Tools"),
      menuItem("bell", "Announcements", "Write to everyone", "#/admin/announce"),
      menuItem("users", "Users", "Message, suspend, reset code, remove", "#/admin/users"),
      menuItem("ticket", "Invite codes", "Create and manage codes", "#/admin/invites"),
      menuItem("flag", "Reports", st.reports ? st.reports + " waiting" : "Nothing waiting", "#/admin/reports"),
      menuItem("gear", "App settings", "Maintenance, signup, feature switches", "#/admin/settings"),
      menuItem("note", "Read feedback", "Messages from users", "#/inbox")), nav("#/settings"));
  }

  async function announceView() {
    const ta = h("textarea", { class: "editta", placeholder: "Write an announcement for everyone", maxlength: "500", "aria-label": "Announcement" });
    const msg = h("p", { class: "note" }), list = h("div");
    const load = async () => {
      const news = (await api("inbox")).items.filter((x) => x.type === "news");
      list.replaceChildren(...(news.length ? news.map((x) => h("div", { class: "panelrow" }, h("small", {}, stamp(x.at) + " · @" + x.by), h("p", {}, x.text),
        h("button", { class: "link", onclick: async () => {
          if (!confirm("Delete this announcement?")) return;
          try { await api("admin/announce/delete", "POST", { id: x.id }); await load(); } catch (e) { msg.textContent = e.message; }
        } }, "Delete"))) : [h("p", { class: "empty" }, "No announcements yet.")]));
    };
    const send = h("button", { class: "btn", onclick: async () => {
      const t = ta.value.trim(); if (!t) return;
      try { await api("admin/announce", "POST", { text: t }); ta.value = ""; msg.textContent = "Sent to everyone."; await load(); } catch (e) { msg.textContent = e.message; }
    } }, "Send to everyone");
    view(bar(back("#/admin"), h("b", {}, "Announcements"), h("span")), main(h("div", { class: "pad" }, ta, msg, send), label("Sent"), list));
    await load();
  }

  // ---- users ----
  function dmPopup(u) {
    const ta = h("textarea", { class: "editta", maxlength: "1000", "aria-label": "Message" }), err = h("p", { class: "err" });
    const bk = popup(h("p", { class: "mute" }, "Message for @" + u.username), ta, err, h("div", { class: "row2" },
      h("button", { class: "sbtn", onclick: () => bk.remove() }, "Cancel"),
      h("button", { class: "sbtn primary", onclick: async () => {
        try { await api("admin/dm", "POST", { username: u.username, text: ta.value }); bk.remove(); } catch (e) { err.textContent = e.message; }
      } }, "Send")));
    ta.focus();
  }
  function userSheet(u, reload) {
    const rows = [["View profile", () => { location.hash = "#/u/" + u.id; }], ["Send message", () => dmPopup(u)]];
    if (!u.admin) rows.push(
      [u.suspended ? "Unsuspend" : "Suspend", async () => {
        let reason = "";
        if (!u.suspended) { reason = prompt("Reason (optional, the user will see it)"); if (reason === null) return; }
        await api("admin/suspend", "POST", { username: u.username, suspended: !u.suspended, reason }); await reload();
      }],
      ["Reset recovery code", async () => {
        if (!confirm("Make a new recovery code for @" + u.username + "?")) return;
        const r = await api("admin/resetrec", "POST", { username: u.username });
        const bk = popup(h("p", { class: "mute" }, "New recovery code for @" + u.username), h("div", { class: "pin" }, r.recovery),
          h("p", { class: "note" }, "Give this code to them. It is shown only once."),
          h("button", { class: "sbtn primary", onclick: () => bk.remove() }, "Done"));
      }],
      ["Remove account", async () => {
        if (!confirm("Permanently remove @" + u.username + ", all their chats and posts? This cannot be undone.")) return;
        await api("admin/remove", "POST", { username: u.username }); await reload();
      }, "danger"]);
    sheet(rows);
  }
  async function usersView() {
    const q = field("search", "Search users"); q.w.style.margin = ".8rem 1rem";
    const out = h("div");
    const row = (u) => h("button", { class: "row", onclick: () => userSheet(u, load) }, pic(u),
      h("div", { class: "mid" }, h("b", { "data-u": "" }, u.name + (u.admin ? " · admin" : "") + (u.suspended ? " · suspended" : "")),
        h("span", { "data-u": "" }, "@" + u.username + " · joined " + stamp(u.at) + " · " + seen(u.last))));
    const load = async () => {
      try {
        const d = await api("admin/users?q=" + encodeURIComponent(q.i.value.trim()));
        out.replaceChildren(...(d.users.length ? d.users.map(row) : [h("p", { class: "empty" }, "No users found.")]));
      } catch (e) { out.replaceChildren(h("p", { class: "empty" }, e.message)); }
    };
    let t; q.i.oninput = () => { clearTimeout(t); t = setTimeout(load, 250); };
    view(bar(back("#/admin"), h("b", {}, "Users"), h("span")), main(q.w, out));
    await load();
  }

  // ---- invite codes ----
  async function invitesView() {
    const max = field("users", "Number of people who can use it (1)"); max.i.inputMode = "numeric";
    const note = field("note", "Note, for example who it is for"); note.i.maxLength = 40;
    const list = h("div"), msg = h("p", { class: "note" });
    const load = async () => {
      const d = await api("admin/invites");
      list.replaceChildren(...(d.items.length ? d.items.map((x) => h("button", { class: "row", onclick: () => sheet([
        ["Copy code", () => navigator.clipboard.writeText(x.code)],
        ["Delete code", async () => { await api("admin/invites/delete", "POST", { code: x.code }); await load(); }, "danger"]]) },
      icon("ticket"), h("div", { class: "mid" }, h("b", { class: "mono" }, x.code),
        h("span", {}, `${x.used}/${x.max} used` + (x.note ? " · " + x.note : "") + (x.usedBy && x.usedBy.length ? " · " + x.usedBy.join(", ") : ""))))) : [h("p", { class: "empty" }, "No invite codes yet.")]));
    };
    const make = h("button", { class: "btn", onclick: async () => {
      try { const r = await api("admin/invites/create", "POST", { max: max.i.value, note: note.i.value }); msg.textContent = "New code: " + r.code; max.i.value = note.i.value = ""; await load(); }
      catch (e) { msg.textContent = e.message; }
    } }, "Create invite code");
    view(bar(back("#/admin"), h("b", {}, "Invite codes"), h("span")), main(h("div", { class: "pad" }, max.w, note.w, msg, make,
      h("p", { class: "note" }, "Codes only matter when signup is set to \"Invite code only\" in App settings.")), label("Codes"), list));
    await load();
  }

  // ---- reports ----
  async function reportsView() {
    const list = h("div");
    const resolve = async (x, action) => {
      if (action === "delete" && !confirm("Delete this post?")) return;
      try { await api("admin/reports/resolve", "POST", { post: x.post, action }); await load(); } catch (e) { alert(e.message); }
    };
    const load = async () => {
      const d = await api("admin/reports");
      list.replaceChildren(...(d.items.length ? d.items.map((x) => h("div", { class: "panelrow" },
        h("img", { class: "rimg", src: `/api/pmedia/${x.post}`, alt: "Reported post" }),
        h("small", {}, `Post by @${x.author} · ${x.reports.length} report${x.reports.length === 1 ? "" : "s"}`),
        ...(x.cap ? [h("p", {}, x.cap)] : []),
        ...x.reports.slice(0, 3).map((r) => h("p", {}, `@${r.by}: ${r.reason || "(no reason given)"}`)),
        h("div", { class: "row2" }, h("button", { class: "sbtn", onclick: () => resolve(x, "dismiss") }, "Dismiss"),
          h("button", { class: "sbtn danger", onclick: () => resolve(x, "delete") }, "Delete post")))) : [h("p", { class: "empty" }, "No reports. All clear.")]));
    };
    view(bar(back("#/admin"), h("b", {}, "Reports"), h("span")), main(list));
    await load();
  }

  // ---- app settings: maintenance, signup mode, feature switches ----
  async function settingsAdmin() {
    const s = await api("admin/settings");
    const chk = (t, sub, on) => { const box = h("input", { type: "checkbox" }); box.checked = on; return [h("label", { class: "chk" }, box, h("div", { class: "mid" }, h("b", {}, t), sub ? h("span", {}, sub) : null)), box]; };
    const [mRow, mBox] = chk("Maintenance mode", "Everyone except admins sees a \"back soon\" screen", s.maintenance);
    const mm = h("textarea", { class: "editta", placeholder: "Message shown to users (optional)", maxlength: "200", "aria-label": "Maintenance message" }); mm.value = s.maintenanceMsg || "";
    let signup = s.signup;
    const seg = h("div", { class: "seg" });
    const paintSeg = () => seg.replaceChildren(...[["open", "Open signup"], ["invite", "Invite code only"]].map(([v, t]) =>
      h("button", { class: signup === v ? "on" : "", onclick: () => { signup = v; paintSeg(); } }, t)));
    paintSeg();
    const [fRow, fBox] = chk("Feed", "Photo posts, likes and comments", s.features.feed);
    const [uRow, uBox] = chk("Photo and file sharing in chats", "", s.features.uploads);
    const [vRow, vBox] = chk("Voice messages", "", s.features.voice);
    const msg = h("p", { class: "note" });
    const save = h("button", { class: "btn", onclick: async () => {
      try {
        await api("admin/settings", "POST", { maintenance: mBox.checked, maintenanceMsg: mm.value, signup, features: { feed: fBox.checked, uploads: uBox.checked, voice: vBox.checked } });
        msg.textContent = "Saved. Changes reach everyone within about 10 seconds.";
      } catch (e) { msg.textContent = e.message; }
    } }, "Save settings");
    view(bar(back("#/admin"), h("b", {}, "App settings"), h("span")), main(label("Maintenance"), mRow, h("div", { class: "pad" }, mm),
      label("Signup"), seg, label("Feature switches"), fRow, uRow, vRow, h("div", { class: "pad" }, msg, save)));
  }

  const route = (loc) => {
    if (loc === "#/admin/announce") return announceView();
    if (loc === "#/admin/users") return usersView();
    if (loc === "#/admin/invites") return invitesView();
    if (loc === "#/admin/reports") return reportsView();
    if (loc === "#/admin/settings") return settingsAdmin();
    return adminHome();
  };
  return { newsView, route };
}
