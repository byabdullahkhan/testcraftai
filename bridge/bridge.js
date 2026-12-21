/* =====================================================================
   TestCraft AI — real-backend bridge.
   The duplicate site above is kept exactly as designed (layout, pages,
   colours, wording except where it claimed "browser only"). This
   bridge, inserted after every duplicate wrapper and before its init
   calls, connects that front-end to the real backend:
     - Firebase Auth (email/password, Google, password reset)
     - GET/POST/PUT/DELETE /api/tests, submissions, profile sync
     - public student link ?test=slug -> GET /take -> POST /submit
     - backend AI chat for Builder/Assistant when signed in
   Local numeric test ids stay numeric (the duplicate's UI keys on
   them); the server id/slug ride along as t.serverId / t.slug.
   ===================================================================== */
var TC_API = "https://testcraftai-backend-gjnn.onrender.com";
var TC_FIREBASE_CONFIG = __TC_FIREBASE_CONFIG__;
var tcAuth = null;          /* firebase.auth() once initialised */
var tcFbUser = null;        /* signed-in Firebase user, if any */
var tcProfile = null;       /* {username, displayName, email, photoURL} */
var tcHydratedFor = null;   /* uid whose tests are currently loaded */
var tcLocalSeq = 0;
var tcChatHistory = [];     /* backend AI chat turns [{role,text}] */
var tcDeleteTimers = {};    /* localId -> timeout id (undo window) */
var tcOptionTimers = {};    /* localId -> timeout id (debounced PUT) */
var tcPendingPublishes = {};/* localId -> true while POST/PUT in flight */
var tcIsAdmin = false;     /* server says this account is the admin */
var tcStudentLinkTests = []; /* tests opened from a student link; never
                                part of the teacher's own list */
var tcAdminData = null;    /* /api/admin/overview payload */
var tcAdminLoading = false;
var tcAuthFirstCallback = true; /* first onAuthStateChanged = page load */
var tcAuthClicked = false;      /* visitor pressed Sign in themselves */
var tcPendingAppView = null;    /* app page asked for before auth resolved */

/* Abdullah's selected duplicate avatars (ten girl + ten boy cartoon
   faces in bridge/avatars.js), matched from the student's name.
   This replaces the duplicate's later generic inline-SVG faces. */
avatarImg = function (name, saved) {
  var a = parseSavedAvatar(saved, name);
  if (!a || !TC_AVATARS[a.gender] || !TC_AVATARS[a.gender][a.index])
    a = parseSavedAvatar(null, name);
  var src = TC_AVATARS[a.gender][a.index];
  return '<img class="avatar-img" src="' + src + '" alt="" loading="lazy" decoding="async">';
};
(function tcRerenderHeroAvatars() {
  var box = $("avatars");
  if (!box) return;
  var labels = ["Ahmed Raza", "Fatima Noor", "Ali Hamza", "Ayesha Khan", "Maryam Aslam", "Bilal Ahmed"];
  box.innerHTML = labels.map(function (n) {
    return '<span class="av" role="img" aria-label="' + esc(n) + '">' + avatarImg(n) + '</span>';
  }).join("") + '<span class="av more" role="img" aria-label="and more students">+30</span>';
})();

/* Student-link tests live outside `tests` so they never appear in a
   teacher's dashboard/students/results; findTest still resolves them
   for the student flow and server marking. */
var tcFindTest = findTest;
findTest = function (slug) {
  return tcFindTest(slug) ||
    tcStudentLinkTests.filter(function (t) { return t.slug === slug; })[0] || null;
};

/* Sign-in state has ONE source of truth: the Firebase user.
   The duplicate's nav keys off its `user` variable, which its old
   browser-profile flow could set without a real account — that is
   how "Sign out" could show to someone who never signed in.
   Force the signed-out nav whenever Firebase has no user, and hide
   the static Settings "Sign out" button too. */
var tcSyncNav = syncNav;
syncNav = function () {
  if (!tcFbUser) user = null;
  tcSyncNav();
  var settingsOut = document.querySelectorAll(
    '#view-settings [data-act="signOut"]');
  settingsOut.forEach(function (b) {
    b.style.display = tcFbUser ? "" : "none";
  });
  tcRenderAccountNav();
};


/* ---------- account chip (photo + name) and admin panel ---------- */
(function tcAccountCss() {
  var st = document.createElement("style");
  st.textContent =
    ".tc-profile-chip{display:inline-flex;align-items:center;gap:9px;padding:5px 13px 5px 5px;" +
    "border:1px solid var(--line2);border-radius:999px;background:#fff;color:var(--ink);" +
    "font-weight:800;font-size:14px;min-height:44px;max-width:230px}" +
    ".tc-profile-chip:hover{background:var(--tint)}" +
    ".tc-profile-photo{width:34px;height:34px;border-radius:50%;object-fit:cover;flex:none;" +
    "display:grid;place-items:center;background:var(--indigo);color:#fff;font-size:13px;font-weight:800}" +
    ".tc-profile-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
    ".tc-mobile-profile{display:flex;align-items:center;gap:11px;padding:12px 14px;font-weight:800;color:var(--ink)}" +
    ".tc-mobile-profile small{display:block;color:var(--muted);font-weight:700;font-size:12.5px}" +
    ".tc-admin-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin:18px 0 26px}" +
    ".tc-admin-list{display:flex;flex-direction:column;gap:10px;margin:14px 0 30px}" +
    ".tc-admin-row{display:flex;align-items:center;gap:13px;border:1px solid var(--line);" +
    "background:#fff;border-radius:16px;padding:14px 16px}" +
    ".tc-admin-row .sav{width:44px;height:44px;flex:none;border-radius:50%;overflow:hidden}" +
    ".tc-admin-row b{color:var(--ink);display:block;overflow-wrap:anywhere}" +
    ".tc-admin-row small{color:var(--muted);font-weight:700;display:block;overflow-wrap:anywhere}" +
    ".tc-admin-row .tc-admin-meta{margin-left:auto;text-align:right;flex:none;color:var(--muted);font-weight:800;font-size:13px}" +
    ".tc-admin-badge{display:inline-block;background:var(--ink);color:#fff;border-radius:999px;" +
    "padding:2px 9px;font-size:11px;font-weight:800;letter-spacing:.06em;margin-left:7px;vertical-align:2px}" +
    ".qt,.take-q,.opts,.model,.feedback{white-space:pre-wrap;overflow-wrap:anywhere}" +
    ".tc-avatar-wrap{position:relative;flex:none}" +
    ".tc-avatar-btn{display:grid;place-items:center;width:44px;height:44px;padding:0;" +
    "border:2px solid var(--line2);border-radius:50%;background:#fff;cursor:pointer}" +
    ".tc-avatar-btn:hover{border-color:var(--indigo)}" +
    ".tc-avatar-btn .tc-profile-photo{width:38px;height:38px}" +
    ".tc-avatar-menu{position:absolute;right:0;top:calc(100% + 10px);width:264px;z-index:120;" +
    "background:#fff;border:1px solid var(--line);border-radius:18px;box-shadow:var(--shadow-lg);" +
    "padding:8px;display:none}" +
    ".tc-avatar-menu.open{display:block}" +
    ".tc-avatar-head{display:flex;align-items:center;gap:11px;padding:10px 12px 12px;" +
    "border-bottom:1px solid var(--line);margin-bottom:6px}" +
    ".tc-avatar-head .tc-profile-photo{width:42px;height:42px}" +
    ".tc-avatar-head b{display:block;color:var(--ink);overflow-wrap:anywhere}" +
    ".tc-avatar-head small{display:block;color:var(--muted);font-weight:700;overflow-wrap:anywhere}" +
    ".tc-avatar-item{display:flex;align-items:center;width:100%;text-align:left;background:none;" +
    "border:0;border-radius:12px;padding:12px;font-weight:800;font-size:14.5px;color:var(--ink);cursor:pointer}" +
    ".tc-avatar-item:hover{background:var(--tint)}" +
    ".tc-avatar-sep{border-top:1px solid var(--line);margin:6px 0}" +
    ".tc-avatar-item.danger{color:#b42318}" +
    "@media(max-width:1180px){.tc-profile-name{display:none}.tc-profile-chip{padding:5px}}" +
    "@media(max-width:700px){.tc-admin-btn{display:none}.tc-admin-grid{grid-template-columns:1fr}" +
    ".tc-admin-row{align-items:flex-start}.tc-admin-row .tc-admin-meta{margin-left:0;text-align:left}}";
  document.head.appendChild(st);
})();
function tcInitials(name) {
  return String(name || "T").trim().split(/\s+/).slice(0, 2)
    .map(function (w) { return w.charAt(0).toUpperCase(); }).join("") || "T";
}
function tcProfilePhotoEl(size) {
  var name = (tcProfile && tcProfile.displayName) || (user && user.name) || "Teacher";
  var photo = (tcProfile && tcProfile.photoURL) || (tcFbUser && tcFbUser.photoURL) || "";
  if (photo) {
    var img = document.createElement("img");
    img.className = "tc-profile-photo";
    img.src = photo;
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.onerror = function () {
      var span = document.createElement("span");
      span.className = "tc-profile-photo";
      span.textContent = tcInitials(name);
      if (img.parentNode) img.parentNode.replaceChild(span, img);
    };
    return img;
  }
  var span = document.createElement("span");
  span.className = "tc-profile-photo";
  span.textContent = tcInitials(name);
  return span;
}
/* After Google/email login the top bar must clearly show who is
   signed in: profile photo + name. The Admin panel option appears
   only on the admin's own account. */
function tcRenderAccountNav() {
  var menu = $("mobileMenu");
  var oldRow = $("tcMobileProfile");
  var oldAdmin = $("tcMobileAdminBtn");
  if (!tcFbUser || !user) {
    if (oldRow) oldRow.remove();
    if (oldAdmin) oldAdmin.remove();
    return;
  }
  var name = (tcProfile && tcProfile.displayName) || user.name || "Teacher";
  var email = (tcProfile && tcProfile.email) || user.email || "";
  var cta = $("navCta");
  if (cta) {
    /* Top-right corner, common sense: "+ New test" with the round
       Google profile photo beside it — never New test alone.
       Dashboard/Settings/Sign out leave the bar; they live in the
       profile menu. */
    cta.querySelectorAll(".nav-extra").forEach(function (b) { b.remove(); });
    var oldChip = cta.querySelector(".tc-profile-chip");
    if (oldChip) oldChip.remove();
    var oldAdminBtn = cta.querySelector(".tc-admin-btn");
    if (oldAdminBtn) oldAdminBtn.remove();
    var oldWrap = cta.querySelector(".tc-avatar-wrap");
    if (oldWrap) oldWrap.remove(); /* rebuild: admin role arrives
       after first render; a cached menu hid Admin panel forever */
    {
      var wrap = document.createElement("div");
      wrap.className = "tc-avatar-wrap";
      var avatarBtn = document.createElement("button");
      avatarBtn.type = "button";
      avatarBtn.className = "tc-avatar-btn";
      avatarBtn.title = email ? name + " (" + email + ")" : name;
      avatarBtn.setAttribute("aria-label",
        "Signed in as " + name + ". Open profile menu.");
      avatarBtn.setAttribute("aria-haspopup", "menu");
      avatarBtn.setAttribute("aria-expanded", "false");
      avatarBtn.appendChild(tcProfilePhotoEl());
      var menuEl = document.createElement("div");
      menuEl.className = "tc-avatar-menu";
      menuEl.setAttribute("role", "menu");
      var head = document.createElement("div");
      head.className = "tc-avatar-head";
      head.appendChild(tcProfilePhotoEl());
      var headTxt = document.createElement("span");
      var headName = document.createElement("b");
      headName.textContent = name;
      var headEmail = document.createElement("small");
      headEmail.textContent = email || "Signed in";
      headTxt.appendChild(headName);
      headTxt.appendChild(headEmail);
      head.appendChild(headTxt);
      menuEl.appendChild(head);
      var closeMenuEl = function () {
        menuEl.classList.remove("open");
        avatarBtn.setAttribute("aria-expanded", "false");
      };
      var addItem = function (label, fn, danger) {
        var item = document.createElement("button");
        item.type = "button";
        item.className = "tc-avatar-item" + (danger ? " danger" : "");
        item.setAttribute("role", "menuitem");
        item.textContent = label;
        item.addEventListener("click", function () { closeMenuEl(); fn(); });
        menuEl.appendChild(item);
        return item;
      };
      addItem("Settings", function () { go("settings"); });
      if (tcIsAdmin)
        addItem("Admin panel", function () { tcOpenAdminPanel(); });
      var sep = document.createElement("div");
      sep.className = "tc-avatar-sep";
      menuEl.appendChild(sep);
      addItem("Sign out", function () { signOut(); }, true);
      avatarBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        var open = menuEl.classList.toggle("open");
        avatarBtn.setAttribute("aria-expanded", open ? "true" : "false");
      });
      if (!window.__tcAvatarMenuListeners) {
        window.__tcAvatarMenuListeners = true;
        document.addEventListener("click", function (e) {
          var w = document.querySelector(".tc-avatar-wrap");
          if (w && !w.contains(e.target)) {
            var m = w.querySelector(".tc-avatar-menu");
            var b = w.querySelector(".tc-avatar-btn");
            if (m) m.classList.remove("open");
            if (b) b.setAttribute("aria-expanded", "false");
          }
        });
        document.addEventListener("keydown", function (e) {
          if (e.key !== "Escape") return;
          var m = document.querySelector(".tc-avatar-menu.open");
          if (m) m.classList.remove("open");
        });
      }
      wrap.appendChild(avatarBtn);
      wrap.appendChild(menuEl);
      cta.appendChild(wrap);
    }
  }
  if (menu) {
    if (!oldRow) {
      oldRow = document.createElement("div");
      oldRow.id = "tcMobileProfile";
      oldRow.className = "tc-mobile-profile";
      menu.insertBefore(oldRow, menu.firstChild);
    }
    oldRow.innerHTML = "";
    oldRow.appendChild(tcProfilePhotoEl());
    var txt = document.createElement("span");
    txt.textContent = name;
    var small = document.createElement("small");
    small.textContent = email || "Signed in";
    txt.appendChild(small);
    oldRow.appendChild(txt);
    if (tcIsAdmin && !oldAdmin) {
      oldAdmin = document.createElement("button");
      oldAdmin.id = "tcMobileAdminBtn";
      oldAdmin.type = "button";
      oldAdmin.textContent = "Admin panel";
      oldAdmin.addEventListener("click", function () { closeMenu(); tcOpenAdminPanel(); });
      var dash = $("mDashBtn");
      if (dash && dash.parentNode === menu) menu.insertBefore(oldAdmin, dash);
      else menu.appendChild(oldAdmin);
    }
    if (!tcIsAdmin && oldAdmin) oldAdmin.remove();
  }
}
function tcEnsureAdminView() {
  var view = $("view-admin");
  if (view) return view;
  view = document.createElement("div");
  view.className = "view";
  view.id = "view-admin";
  view.innerHTML =
    '<div class="app"><div class="app-head"><div>' +
    "<h2>Admin panel</h2>" +
    "<p>Every teacher, every test and every student on TestCraft AI. " +
    "Your own teacher dashboard still shows only your tests.</p></div>" +
    '<button class="btn" data-act="refreshAdminPanel">Refresh</button></div>' +
    '<div id="tcAdminBody"><p class="hint">Loading…</p></div></div>';
  var help = $("view-help");
  if (help && help.parentNode) help.parentNode.insertBefore(view, help);
  else document.querySelector(".wrap").appendChild(view);
  return view;
}
function tcAdminRow(avatarHtml, title, sub, meta) {
  return '<div class="tc-admin-row">' + avatarHtml +
    "<div><b>" + title + "</b><small>" + sub + "</small></div>" +
    '<div class="tc-admin-meta">' + meta + "</div></div>";
}
function tcRenderAdminPanel() {
  var body = $("tcAdminBody");
  if (!body) return;
  if (tcAdminLoading && !tcAdminData) {
    body.innerHTML = '<p class="hint">Loading every teacher, test and student…</p>';
    return;
  }
  if (!tcAdminData) {
    body.innerHTML = '<p class="hint">Could not load the admin panel. Press Refresh to try again.</p>';
    return;
  }
  var d = tcAdminData;
  var html = '<div class="tc-admin-grid">' +
    stat(d.counts.teachers, "Teachers") +
    stat(d.counts.tests, "Tests") +
    stat(d.counts.students, "Student submissions") + "</div>";
  var tcPlural = function (n, word) {
    return n + " " + word + (n === 1 ? "" : "s");
  };
  /* Test/debug sign-ups stay in the data untouched; they are only
     hidden from this list so the panel reads professionally. */
  var tcDebugTeacher = function (t) {
    if (t.isAdmin) return false;
    var who = ((t.displayName || "") + " " + (t.email || "")).toLowerCase();
    return /(^|[^a-z])(e2e|debug|verify|test)([^a-z]|$)/.test(who) ||
      who.indexOf("verify_") > -1;
  };
  var shownTeachers = d.teachers.filter(function (t) {
    return !tcDebugTeacher(t);
  });
  var hiddenTeachers = d.teachers.length - shownTeachers.length;
  html += "<h3>Teachers</h3><div class=\"tc-admin-list\">";
  html += shownTeachers.length ? shownTeachers.map(function (t) {
    var initials = esc(String(t.displayName || "T").trim().charAt(0).toUpperCase());
    var avatar = t.photoURL
      ? '<span class="sav" style="display:grid;place-items:center;background:var(--tint);font-weight:800;color:var(--indigo)">' +
        initials +
        '<img class="avatar-img" src="' + esc(t.photoURL) +
        '" alt="" referrerpolicy="no-referrer" loading="lazy" ' +
        'style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover" ' +
        'onerror="this.remove()"></span>'
      : studentAvatarSpan(t.displayName, null);
    return tcAdminRow(avatar,
      esc(t.displayName) + (t.isAdmin ? '<span class="tc-admin-badge">ADMIN · YOU</span>' : ""),
      esc(t.email || ("@" + (t.username || ""))),
      tcPlural(t.testsCount, "test") + "<br>" +
        tcPlural(t.submissionsCount, "submission"));
  }).join("") : '<p class="hint">No teachers yet.</p>';
  if (hiddenTeachers)
    html += '<p class="hint">' + hiddenTeachers +
      " test/debug account" + (hiddenTeachers === 1 ? "" : "s") +
      " hidden from this list. Their data is untouched.</p>";
  html += "</div><h3>All tests</h3><div class=\"tc-admin-list\">";
  html += d.tests.length ? d.tests.map(function (t) {
    return tcAdminRow(studentAvatarSpan(t.teacherName || t.title, null),
      esc(tcTitleCase(t.title)),
      esc((t.subject ? t.subject + " · " : "") + (t.teacherName || "Teacher") +
        (t.teacherEmail ? " · " + t.teacherEmail : "")),
      tcPlural(t.questionCount, "question") + "<br>" +
        tcPlural(t.submissionCount, "submission"));
  }).join("") : '<p class="hint">No tests yet.</p>';
  html += "</div><h3>All students</h3><div class=\"tc-admin-list\">";
  html += d.students.length ? d.students.map(function (st) {
    return tcAdminRow(studentAvatarSpan(st.name, null),
      esc(st.name) + (st.identifier ? " · " + esc(st.identifier) : ""),
      esc(tcTitleCase(st.testTitle) + " · " + (st.teacherName || "Teacher")),
      (st.percentage == null ? "" : st.percentage + "%<br>") +
        esc(st.submittedAt ? tcPkDate(st.submittedAt) : ""));
  }).join("") : '<p class="hint">No student submissions yet.</p>';
  html += "</div>";
  body.innerHTML = html;
}
function tcLoadAdminPanel() {
  if (!tcIsAdmin || tcAdminLoading) return Promise.resolve();
  tcAdminLoading = true;
  tcRenderAdminPanel();
  return tcFetch("/api/admin/overview").then(function (r) {
    tcAdminLoading = false;
    if (r.ok && r.data && r.data.counts) tcAdminData = r.data;
    else toast("Could not load the admin panel — " + tcErrText(r, "please try again"));
    tcRenderAdminPanel();
  }).catch(function () {
    tcAdminLoading = false;
    toast("Could not load the admin panel — check your connection");
    tcRenderAdminPanel();
  });
}
function tcOpenAdminPanel() {
  if (!tcFbUser) { openAuth(false); return; }
  if (!tcIsAdmin) { toast("The admin panel is only for the admin account"); return; }
  tcEnsureAdminView();
  go("admin");
  tcRenderAdminPanel();
  tcLoadAdminPanel();
}
ACTIONS.openAdminPanel = function () { tcOpenAdminPanel(); };
ACTIONS.refreshAdminPanel = function () { tcAdminData = null; tcLoadAdminPanel(); };

function tcNextLocalId() {
  tcLocalSeq += 1;
  return Date.now() * 10 + (tcLocalSeq % 10);
}
function tcCleanUsername(raw) {
  var c = String(raw || "").toLowerCase().trim().replace(/^@+/, "")
    .replace(/[^a-z0-9_]/g, "").replace(/_+/g, "_");
  if (c.length < 3) c = (c + "_" + Math.random().toString(36).slice(2, 6)).slice(0, 20);
  return c.slice(0, 24);
}
function tcIdToken() {
  if (!tcFbUser) return Promise.resolve(null);
  return tcFbUser.getIdToken().catch(function () { return null; });
}
/* fetch wrapper: resolves {status, data}; never throws on HTTP errors */
function tcFetch(path, opts) {
  opts = opts || {};
  return tcIdToken().then(function (token) {
    var headers = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = "Bearer " + token;
    var controller = typeof AbortController !== "undefined"
      ? new AbortController() : null;
    var timer = controller
      ? setTimeout(function () { controller.abort(); }, 45000) : null;
    return fetch(TC_API + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      if (timer) clearTimeout(timer);
      return res;
    }, function (err) {
      if (timer) clearTimeout(timer);
      throw err;
    });
  }).then(function (res) {
    return res.json().catch(function () { return null; })
      .then(function (data) { return { status: res.status, ok: res.ok, data: data }; });
  });
}
/* Friendly errors (Abdullah, 21 Dec 2026): quota/server ki raw
   technical likhai toast ya chat mein kabhi na aaye. Sirf saaf,
   chhoti, insaani wajah dikhe; baqi sab aam friendly jumla. */
function tcFriendlyErrorText(raw, status) {
  var text = String(raw || "");
  if (status === 429 || /quota|resource_exhausted|rate.?limit|daily limit|limit (is )?finished|too many requests/i.test(text))
    return "The server is busy just now — please try again in a moment.";
  if (status === 401 || status === 403 ||
      /unauthor|forbidden|permission denied|invalid.*token|auth\//i.test(text))
    return "Please sign in again, then try once more.";
  if (status === 404 || /not found/i.test(text))
    return "That could not be found — check the link and try again.";
  if (status === 409) return "That has already been submitted.";
  if (status === 410) return "This test link has closed — ask your teacher for a new link.";
  if ((status && status >= 500) ||
      /firestore|firebase|internal|server error|failed to fetch|network|timeout|timed out|econn|socket|json|undefined|null|typeerror|referenceerror|syntaxerror|stack|api key|gemini|generativelanguage/i.test(text))
    return "The server is busy just now — please try again in a moment.";
  /* Server ki saaf chhoti wajah (validation waghera) chalegi. */
  if (text && text.length <= 140 && !/[{}<>]|https?:|\b\d{3}\b/.test(text))
    return text;
  return null;
}
function tcErrText(r, fallback) {
  var serverError = r && r.data && r.data.error;
  if (serverError && typeof serverError !== "string")
    serverError = serverError.message || null;
  return tcFriendlyErrorText(serverError, r && r.status) ||
    fallback || "Something went wrong — please try again.";
}

/* ---------- shape mapping: server Test -> duplicate test ---------- */
function tcQuestionFromServer(q, subject) {
  var type = qType(q);
  var out = {
    type: type,
    q: String(q.questionText || ""),
    opts: [],
    key: -1, keys: [],
    marks: +q.marks || 2,
    topic: subject || "General",
    serverQid: q.id || null,
    serverOptionIds: []
  };
  if (type === "mcq") {
    var options = Array.isArray(q.options) ? q.options : [];
    out.opts = options.map(function (o) { return String((o && o.text) || ""); });
    out.serverOptionIds = options.map(function (o) { return o && o.id; });
    var correct = Array.isArray(q.correctOptionIds) ? q.correctOptionIds : [];
    var keys = [];
    options.forEach(function (o, j) {
      if (o && correct.indexOf(o.id) > -1) keys.push(j);
    });
    setCorrectKeys(out, keys);
    out.partialRule = ["zero","proportional"].indexOf(q.partialMarkingRule) > -1 ? q.partialMarkingRule : "half";
    if (typeof q.correctCount === "number") out.correctCount = q.correctCount;
  } else if (type === "true_false") {
    out.opts = ["True", "False"];
    if (typeof q.correctBoolean === "boolean")
      setCorrectKeys(out, [q.correctBoolean ? 0 : 1]);
  } else {
    out.modelAnswer = String(q.modelAnswer || "");
    if (q.markingProfile) out.profile = q.markingProfile;
  }
  return out;
}
var tcOptOf = optOf;
optOf = function (t) {
  var o = tcOptOf(t);
  if (o.shuffleQuestions === undefined) o.shuffleQuestions = false;
  if (o.rollRequired === undefined) o.rollRequired = false;
  if (o.showAnswerKey === undefined) o.showAnswerKey = true;
  if (o.showCreator === undefined) o.showCreator = true;
  o.negativeMark = Math.max(0, Math.min(5, +o.negativeMark || 0));
  o.passMark = o.passMark === undefined ? 40
    : Math.max(0, Math.min(100, +o.passMark || 0));
  if (["proportional", "half", "zero"].indexOf(o.partialRule) === -1)
    o.partialRule = "proportional";
  return o;
};
function tcOptionsFromServer(st) {
  var o = defaultTestOptions();
  o.competitive = !!st.enableCompetitiveScoring;
  o.showCreator = st.showCreatorName !== false;
  o.timed = st.timeLimitMinutes != null;
  if (!st.options) o.oneAttempt = true; /* historic server default */
  if (st.options && typeof st.options === "object") {
    ["secure", "instantResult", "oneAttempt", "shuffleQuestions",
     "rollRequired", "showAnswerKey", "negativeMark", "passMark",
     "partialRule", "lengthType", "workspaceName"].forEach(function (k) {
      if (st.options[k] !== undefined) o[k] = st.options[k];
    });
    if (st.options.availability) o.availability = st.options.availability;
    if (st.options.closesAt) {
      var d = new Date(st.options.closesAt);
      if (!isNaN(d)) o.closesAt = localDateTimeValue(d);
    }
  }
  if (st.expiresAt) {
    o.availability = "scheduled";
    o.closesAt = localDateTimeValue(new Date(st.expiresAt));
  }
  return o;
}
function tcTestFromServer(st, localId) {
  var questions = (st.questions || []).map(function (q) {
    return tcQuestionFromServer(q, st.subject);
  });
  var marksPer = 2;
  var objective = questions.filter(function (q) { return qType(q) !== "theory"; });
  if (objective.length) marksPer = objective[0].marks || 2;
  var t = {
    id: localId || tcNextLocalId(),
    serverId: st.id,
    title: st.title || "Untitled test",
    subject: st.subject || "General",
    instructions: st.instructions || "",
    creator: st.creatorName || "",
    qs: questions.length,
    marks: st.totalMarks || totalMarksOf(questions, marksPer),
    marksPer: marksPer,
    time: st.timeLimitMinutes != null ? +st.timeLimitMinutes : 60,
    attempts: +st.submissionCount || 0,
    avg: null,
    slug: st.slug || st.id,
    live: true,
    portable: true,
    options: tcOptionsFromServer(st),
    questions: questions,
    attemptLog: [],
    createdAt: st.createdAt || null
  };
  optOf(t);
  return t;
}

/* ---------- shape mapping: duplicate test -> server payload ---------- */
function tcQuestionToServer(q, index) {
  var type = qType(q);
  var qid = q.serverQid || ("q_" + (index + 1) + "_" + Date.now());
  var out = { id: qid, type: type, questionText: String(q.q || ""), marks: qMarks(q, 2) };
  if (type === "mcq") {
    var opts = (q.opts || []).slice(0, 6);
    out.options = opts.map(function (text, j) {
      return {
        id: (q.serverOptionIds && q.serverOptionIds[j]) || (qid + "-opt-" + j),
        text: String(text || "")
      };
    });
    out.correctOptionIds = correctKeys(q).map(function (k) {
      return out.options[k] ? out.options[k].id : null;
    }).filter(Boolean);
    out.partialMarkingRule = ["zero","proportional"].indexOf(q.partialRule) > -1 ? q.partialRule : "half";
  } else if (type === "true_false") {
    out.correctBoolean = correctKeys(q)[0] !== 1;
  } else {
    out.modelAnswer = String(q.modelAnswer || "");
  }
  return out;
}
function tcLinkDurationMinutes(t) {
  /* The server stores expiry as linkDurationMinutes from createdAt.
     Translate the duplicate's availability into that, as closely as
     the server model allows. */
  var o = optOf(t);
  if (o.availability === "always") return null;
  var created = t.createdAt ? Date.parse(t.createdAt) : Date.now();
  if (isNaN(created)) created = Date.now();
  if (o.availability === "closed") {
    /* 1 minute from creation: already past for any older test. */
    return 1;
  }
  if (o.closesAt) {
    var mins = Math.round((Date.parse(o.closesAt) - created) / 60000);
    return Math.min(43200, Math.max(1, mins || 1));
  }
  return null;
}
function tcTestToServer(t) {
  ensureQuestions(t);
  var o = optOf(t);
  return {
    slug: t.slug,
    title: t.title,
    subject: t.subject || "General",
    instructions: t.instructions || "",
    timeLimitMinutes: o.timed ? Math.min(300, Math.max(1, +t.time || 60)) : null,
    linkDurationMinutes: tcLinkDurationMinutes(t),
    enableCompetitiveScoring: !!o.competitive,
    showCreatorName: o.showCreator !== false,
    options: {
      secure: o.secure !== false,
      instantResult: o.instantResult !== false,
      oneAttempt: !!o.oneAttempt,
      shuffleQuestions: !!o.shuffleQuestions,
      rollRequired: !!o.rollRequired,
      showAnswerKey: o.showAnswerKey !== false,
      negativeMark: +o.negativeMark || 0,
      passMark: o.passMark === undefined ? 40 : +o.passMark,
      partialRule: o.partialRule || "proportional",
      lengthType: o.lengthType || "quick",
      workspaceName: (typeof workspaceName !== "undefined" && workspaceName) ||
        o.workspaceName || "",
      availability: o.availability || "always",
      closesAt: o.availability === "scheduled" && o.closesAt
        ? new Date(o.closesAt).toISOString() : ""
    },
    creatorName: (user && user.name) || t.creator || "Teacher",
    creatorUsername: tcProfile ? tcProfile.username : undefined,
    questions: t.questions.map(tcQuestionToServer)
  };
}
/* Write the server's canonical copy back into the local test object,
   keeping the numeric local id and the loaded attempt log. */
function tcApplyServerTest(t, st) {
  var fresh = tcTestFromServer(st, t.id);
  /* Server ab saare options store karta hai — server ki copy hi sach
     hai, warna dusre device ki tabdeeli kabhi nazar nahi aati thi. */
  var log = t.attemptLog || [];
  Object.keys(fresh).forEach(function (k) { t[k] = fresh[k]; });
  t.attemptLog = log;
  /* Wahi hisaab jo Results ka hai: attempts = asal submissions. */
  t.attempts = log.length ? log.length : (fresh.attempts || 0);
  t.avg = log.length
    ? Math.round(log.reduce(function (a, x) { return a + x.pct; }, 0) / log.length)
    : null;
  return t;
}

/* ---------- submissions -> duplicate attemptLog entries ---------- */
function tcParseOptionLetters(display) {
  /* Server evaluations render answers as "Option B — text, Option D — text". */
  var out = [], re = /Option ([A-F])\b/g, m;
  while ((m = re.exec(String(display || ""))) !== null)
    out.push(m[1].charCodeAt(0) - 65);
  return out;
}
function tcAttemptFromSubmission(t, sub) {
  var evals = Array.isArray(sub.evaluations) ? sub.evaluations : [];
  var byQid = {};
  evals.forEach(function (ev) { if (ev && ev.questionId) byQid[ev.questionId] = ev; });
  var questions = [], answers = {}, correct = 0;
  (t.questions || []).forEach(function (q, i) {
    var copy = JSON.parse(JSON.stringify(q));
    var ev = q.serverQid ? byQid[q.serverQid] : evals[i];
    if (ev) {
      if (ev.status === "correct") correct++;
      if (qType(copy) === "theory") {
        copy.modelAnswer = String(ev.correctAnswerDisplay || copy.modelAnswer || "");
        var fb = ev.theoryFeedback || {};
        copy.tcUnderReview = ev.status === "under_review" ||
          fb.reviewStatus === "under_review";
        copy.tcSuggestedMarks = typeof fb.suggestedMarks === "number"
          ? fb.suggestedMarks : null;
        if (fb.reviewStatus === "teacher_reviewed") {
          copy.teacherMarks = typeof fb.teacherMarks === "number"
            ? fb.teacherMarks : (+ev.marksAwarded || 0);
          delete copy.tcServerMarks;
        } else {
          /* Server ke final marks hi sach hain; teacherMarks lagane
             se har theory "teacher reviewed" ban jati thi aur
             provisional/under-review chhup jata tha. */
          delete copy.teacherMarks;
          copy.tcServerMarks = +ev.marksAwarded || 0;
        }
        if (fb.teacherExplanation)
          copy.teacherNote = fb.teacherExplanation;
        answers[i] = String(ev.studentAnswerDisplay || "")
          .replace(/^\(Blank response\)$/, "");
      } else if (qType(copy) === "true_false") {
        var corr = String(ev.correctAnswerDisplay || "").toLowerCase();
        if (corr === "true" || corr === "false")
          setCorrectKeys(copy, [corr === "true" ? 0 : 1]);
        var mine = String(ev.studentAnswerDisplay || "").toLowerCase();
        if (mine === "true") answers[i] = 0;
        else if (mine === "false") answers[i] = 1;
      } else {
        var keys = tcParseOptionLetters(ev.correctAnswerDisplay);
        if (keys.length) setCorrectKeys(copy, keys);
        var sel = tcParseOptionLetters(ev.studentAnswerDisplay);
        if (sel.length) answers[i] = sel.length === 1 ? sel[0] : sel;
      }
      copy.marks = +ev.maxMarks || copy.marks;
    }
    questions.push(copy);
  });
  var at = sub.submittedAt ? Date.parse(sub.submittedAt) : Date.now();
  if (isNaN(at)) at = Date.now();
  var pct = typeof sub.percentage === "number" ? Math.round(sub.percentage)
    : (sub.maxScore ? Math.round((sub.totalScore || 0) / sub.maxScore * 100) : 0);
  return {
    id: sub.id || ("sub-" + at),
    name: sub.studentName || "Student",
    roll: sub.studentIdentifier || "",
    pct: pct,
    correct: correct,
    total: questions.length,
    earned: +sub.totalScore || 0,
    totalMarks: +sub.maxScore || t.marks || 0,
    avatar: null,
    when: new Date(at).toLocaleString([], {
      day: "numeric", month: "short", hour: "numeric", minute: "2-digit"
    }),
    at: at,
    tabSwitches: +sub.tabSwitchCount || 0,
    timeSpentSeconds: +sub.timeSpentSeconds || 0,
    grade: sub.grade || "",
    passed: !!sub.passed,
    provisional: sub.reviewStatus === "provisional" ||
      evals.some(function (ev) {
        return ev && (ev.status === "under_review" ||
          (ev.theoryFeedback &&
            ev.theoryFeedback.reviewStatus === "under_review"));
      }),
    pendingReviewCount: typeof sub.pendingReviewCount === "number"
      ? sub.pendingReviewCount
      : evals.filter(function (ev) {
          return ev && ev.status === "under_review";
        }).length,
    serverSubmissionId: sub.id || null,
    paper: {
      title: t.title, subject: t.subject, marksPer: marksPerOf(t),
      questions: questions, answers: answers
    }
  };
}
function tcRebuildActivity() {
  var rows = [];
  tests.forEach(function (t) {
    (t.attemptLog || []).forEach(function (a) {
      rows.push({
        id: a.id, avatar: a.avatar, who: a.name, roll: a.roll,
        what: "submitted " + t.title, when: a.when, at: a.at,
        tag: a.pct + "%", pct: a.pct, good: a.pct >= 60, slug: t.slug
      });
    });
  });
  rows.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
  activity = rows;
}
function tcRefreshViews() {
  syncNav();
  if ($("view-dashboard").classList.contains("on")) renderDash();
  if ($("view-analytics").classList.contains("on")) renderAnalytics();
  if ($("view-students").classList.contains("on")) renderStudents();
  if ($("view-settings").classList.contains("on")) renderSettings();
  if ($("view-testdetail").classList.contains("on") && currentDetailSlug &&
      findTest(currentDetailSlug))
    openAudience(currentDetailSlug, true);
}
/* Dashboard numbers must never flash 0/0 while the server answers.
   The last real numbers for this account are kept on this device and
   shown the moment the dashboard opens (login or refresh); the server
   numbers replace them as soon as they arrive. With no cache yet,
   a loading placeholder shows instead of a wrong zero. */
function tcDashStatsKey(uid) { return "testcraft-dash-stats-" + uid; }
var tcSubmissionsLoadedFor = null; /* uid jinki submissions aa chuki */
var tcSubmissionsFailedFor = null;
function tcComputeDashStats() {
  /* Ek hi hisaab har jagah (Abdullah, 21 Dec 2026): wahi deduped
     submissions jo Results/Students dikhate hain. Attempts =
     submissions ki tadaad, average = har attempt ke pct ka mean,
     avg na ho to null (screen par "—", kabhi "null%"). */
  var rows = (typeof allAttempts === "function") ? allAttempts() : [];
  var pcts = rows.map(function (x) { return x.attempt.pct; })
    .filter(function (v) { return typeof v === "number" && isFinite(v); });
  var avg = pcts.length
    ? Math.round(pcts.reduce(function (a, x) { return a + x; }, 0) / pcts.length)
    : null;
  return {
    tests: tests.length, attempts: rows.length, avg: avg,
    students: (typeof derivedStudents === "function")
      ? derivedStudents().length : 0,
    open: tests.filter(isTestOpen).length
  };
}
function tcSaveDashStats() {
  /* Submissions aane se pehle cache overwrite na ho — warna purane
     sahi number 0 se badal jate hain. */
  if (!tcFbUser || tcHydratedFor !== tcFbUser.uid ||
      tcSubmissionsLoadedFor !== tcFbUser.uid) return;
  try {
    window.localStorage.setItem(tcDashStatsKey(tcFbUser.uid),
      JSON.stringify(tcComputeDashStats()));
  } catch (e) {}
}
function tcLoadDashStats(uid) {
  try {
    var raw = window.localStorage.getItem(tcDashStatsKey(uid));
    var d = raw ? JSON.parse(raw) : null;
    return (d && typeof d.tests === "number") ? d : null;
  } catch (e) { return null; }
}
var tcRenderDashBase = renderDash;
renderDash = function () {
  tcRenderDashBase();
  if (!tcFbUser) return;
  if (tcHydratedFor === tcFbUser.uid) { tcSaveDashStats(); return; }
  /* Server data for this account has not landed yet: never show the
     empty-list zeros. Cached real numbers first, else loading. */
  var cached = tcLoadDashStats(tcFbUser.uid);
  var box = $("dashStats");
  if (box) {
    box.innerHTML = cached
      ? stat(cached.tests, "Tests built") +
        stat(cached.attempts, "Student attempts") +
        stat(cached.avg != null ? cached.avg + "%" : "—", "Average score") +
        stat(cached.open, "Open right now")
      : stat("…", "Tests built") + stat("…", "Student attempts") +
        stat("…", "Average score") + stat("…", "Open right now");
  }
  if (!tests.length) {
    var cards = $("dashCards");
    if (cards) cards.innerHTML = tcHydrateFailedFor === tcFbUser.uid
      ? '<div class="empty" style="grid-column:1/-1"><b>Your tests could not be loaded.</b>' +
        '<br>Check your connection and try again. Your tests are safe on the server.' +
        '<br><button class="btn grad" style="margin-top:14px" data-act="tcRetryHydrate">Try again</button></div>'
      : '<div class="empty" style="grid-column:1/-1"><b>Loading your tests…</b></div>';
    var act = $("dashActivity");
    if (act) act.innerHTML = '<div class="empty">Loading…</div>';
  }
};

/* Load the signed-in teacher's real tests + submissions. Sample tests
   from the duplicate are dropped: the dashboard shows only real data. */
var tcHydrateFailedFor = null;
function tcHydrate() {
  if (!tcFbUser) return Promise.resolve();
  var uid = tcFbUser.uid;
  tcHydrateFailedFor = null;
  return tcFetch("/api/tests").then(function (r) {
    if (!tcFbUser || tcFbUser.uid !== uid) return;
    if (!r.ok || !r.data || !Array.isArray(r.data.tests))
      throw new Error(tcErrText(r, "Could not load your tests"));
    var serverTests = r.data.tests;
    /* Only this account's own tests: the server already filters by
       creator, and student-link tests never join the teacher list. */
    tests = serverTests.map(function (st) { return tcTestFromServer(st); });
    tests.sort(function (a, b) {
      return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
    });
    tcHydratedFor = uid;
    tcRebuildActivity();
    tcRefreshViews();
    /* Submissions per test, in parallel. Ek bhi fail ho to purane
       cached number hi dikhen — aadhe hisaab se number na badle. */
    var subFailures = 0;
    return Promise.all(tests.filter(function (t) { return t.serverId; })
      .map(function (t) {
        return tcFetch("/api/tests/" + encodeURIComponent(t.serverId) + "/submissions")
          .then(function (sr) {
            if (sr.ok && sr.data && Array.isArray(sr.data.submissions)) {
              var seen = {};
              t.attemptLog = sr.data.submissions.map(function (sub) {
                return tcAttemptFromSubmission(t, sub);
              }).filter(function (a) {
                var key = a.serverSubmissionId || a.id;
                if (key && seen[key]) return false;
                if (key) seen[key] = 1;
                return true;
              }).sort(function (a, b) { return b.at - a.at; });
              t.attempts = t.attemptLog.length;
              t.avg = t.attemptLog.length
                ? Math.round(t.attemptLog.reduce(function (a, x) { return a + x.pct; }, 0) /
                    t.attemptLog.length)
                : null;
            } else subFailures++;
          }).catch(function () { subFailures++; });
      })).then(function () {
        if (tcHydratedFor !== uid) return;
        if (subFailures) {
          tcSubmissionsFailedFor = uid;
          toast("Some results could not be loaded — showing the last saved numbers. Try again in a moment.");
        } else {
          tcSubmissionsLoadedFor = uid;
          tcSubmissionsFailedFor = null;
        }
        tcRebuildActivity();
        tcRefreshViews();
        tcSaveDashStats();
      });
  }).catch(function (err) {
    if (!tcFbUser || tcFbUser.uid !== uid) return;
    tcHydrateFailedFor = uid;
    tcRefreshViews();
    /* Cached number screen par rehte hain; raw error kabhi nahi. */
    toast("Could not load your tests — check your connection and try again. Your tests are safe on the server.");
  });
}

/* ---------- auth: real Firebase account ---------- */
var tcSyncAuthMode = syncAuthMode;
syncAuthMode = function () {
  tcSyncAuthMode();
  $("authTitle").textContent = signup ? "Create your account" : "Welcome back";
  $("authSub").textContent = signup
    ? "Free for your own classes. No card required. Your tests and results are saved to your account."
    : "Sign in to your dashboard, your tests and your results.";
  $("authBtn").textContent = signup ? "Create account" : "Sign in";
  $("authSwitch").innerHTML = signup
    ? 'Already have an account? <button type="button" data-act="toggleAuth">Sign in</button>'
    : 'New to TestCraft AI? <button type="button" data-act="toggleAuth">Create an account</button>';
  $("authPassHint").textContent = signup
    ? "Use at least 8 characters. A longer passphrase is stronger." : "";
};
function tcAuthErrorText(err) {
  var code = err && err.code || "";
  if (code === "auth/invalid-credential" || code === "auth/wrong-password" ||
      code === "auth/user-not-found")
    return "That email and password do not match an account. Check both, or create an account.";
  if (code === "auth/email-already-in-use")
    return "An account with this email already exists — sign in instead.";
  if (code === "auth/weak-password")
    return "Your password needs at least 8 characters.";
  if (code === "auth/invalid-email") return "Enter a valid email address.";
  if (code === "auth/too-many-requests")
    return "Too many tries — wait a few minutes, then try again.";
  if (code === "auth/network-request-failed")
    return "No connection — check your internet and try again.";
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request")
    return "Google sign-in was closed before it finished.";
  if (code === "auth/popup-blocked")
    return "Your browser blocked the Google sign-in popup — allow popups for this site and try again.";
  if (code === "auth/unauthorized-domain")
    return "Google sign-in is not enabled for this domain yet — use email and password.";
  return "Sign-in failed — check your connection and try again.";
}
function tcSetAuthBusy(busy, label) {
  var btn = $("authBtn");
  if (btn) { btn.disabled = busy; if (label) btn.textContent = label; }
}
signIn = function (via) {
  if (!tcAuth) {
    authFail("Sign-in is still loading — wait a moment and try again.");
    return false;
  }
  if (via === "google") {
    var googleBtn = document.querySelector('[data-act="signIn"][data-arg="google"]');
    var googleBtnHtml = googleBtn ? googleBtn.innerHTML : "";
    if (googleBtn) { googleBtn.disabled = true; googleBtn.textContent = "Opening Google…"; }
    var provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    tcAuth.signInWithPopup(provider).then(function () {
      if (googleBtn) { googleBtn.disabled = false; googleBtn.innerHTML = googleBtnHtml; }
      syncAuthMode();
    }).catch(function (err) {
      if (googleBtn) { googleBtn.disabled = false; googleBtn.innerHTML = googleBtnHtml; }
      syncAuthMode();
      authFail(tcAuthErrorText(err));
    });
    return false;
  }
  var email = $("authEmail").value.trim().toLowerCase();
  var pass = $("authPass").value;
  var name = $("authName").value.trim();
  if (signup && name.length < 2) {
    authFail("Write your full name — it appears on your dashboard and tests.", "authName");
    return false;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    authFail("Enter a valid email address, for example you@school.edu.", "authEmail");
    return false;
  }
  if (signup && pass.length < 8) {
    authFail("Your password needs at least 8 characters.", "authPass");
    return false;
  }
  if (!signup && !pass) {
    authFail("Enter your password to sign in.", "authPass");
    return false;
  }
  $("authError").hidden = true;
  tcSetAuthBusy(true, signup ? "Creating account…" : "Signing in…");
  var done = function () { tcSetAuthBusy(false); syncAuthMode(); };
  if (signup) {
    tcAuth.createUserWithEmailAndPassword(email, pass).then(function (cred) {
      return cred.user.updateProfile({ displayName: name }).catch(function () {})
        .then(function () {
          if (tcProfile) tcProfile.displayName = name;
          if (user) { user.name = name; syncNav(); }
          return tcFetch("/api/auth/profile", {
            method: "PUT",
            body: { username: tcCleanUsername(email.split("@")[0]), displayName: name }
          }).catch(function () {});
        });
    }).then(function () {
      done();
      toast("Account created — welcome to TestCraft AI");
    }).catch(function (err) { done(); authFail(tcAuthErrorText(err)); });
  } else {
    tcAuth.signInWithEmailAndPassword(email, pass).then(function () {
      done();
      toast("Signed in successfully");
    }).catch(function (err) { done(); authFail(tcAuthErrorText(err)); });
  }
  return false;
};
forgotPassword = function () {
  var email = $("authEmail").value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    authFail("Write your account email above first — the reset link goes to that inbox.",
      "authEmail");
    return;
  }
  if (!tcAuth) { authFail("Sign-in is still loading — wait a moment and try again."); return; }
  tcAuth.sendPasswordResetEmail(email).then(function () {
    var box = $("authError");
    box.className = "api-error ok";
    box.innerHTML = "Reset link sent to <b>" + esc(email) + "</b>. Check your inbox " +
      "and spam folder. Nothing arrived? Tap <b>Forgot your password?</b> again to resend, " +
      'or email <a href="mailto:support@testcraftai.online">support@testcraftai.online</a>.';
    box.hidden = false;
    toast("Password reset link sent to " + email);
  }).catch(function (err) { authFail(tcAuthErrorText(err)); });
};
signOut = function () {
  if (tcFbUser) {
    try { window.localStorage.removeItem(tcDashStatsKey(tcFbUser.uid)); }
    catch (e) {}
  }
  var finish = function () {
    tcFbUser = null; tcProfile = null; tcHydratedFor = null;
    tcIsAdmin = false; tcAdminData = null;
    tcServerHasGeminiKey = null; tcServerGeminiKeyMasked = "";
    tcKeyPromptCheckedFor = null;
    tcChatHistory = [];
    user = null; signup = false;
    tests = [];
    activity = [];
    draft = []; editingTestId = null;
    pendingTest = null; pendingTests = {};
    currentDetailSlug = null;
    if ($("chatMsgs")) $("chatMsgs").innerHTML = "";
    chatStarted = false;
    workspaceName = "";
    $("authPass").value = "";
    pendingAiRetry = null;
    closeApiKeyModal();
    syncAuthMode(); renderAiStatus(); syncNav();
    toast("Signed out");
    go("home");
  };
  if (tcAuth) tcAuth.signOut().then(finish).catch(finish);
  else finish();
};

/* ---------- page shift: common-sense landing ----------
   Refresh / first open: clean homepage first. Sign in click opens
   the sign-in page. The moment sign-in succeeds the dashboard
   opens — it must not wait for the server sync/hydrate, and the
   sign-in page must not stay open. A saved login refreshed on the
   homepage or sign-in page goes straight to the dashboard.
   Student links (?test=slug) and explicit pages (help, legal)
   are never hijacked. */
function tcHasStudentLink() {
  var h = (window.location.hash || "") + " " + (window.location.search || "");
  return /[?&#](test|d)=/.test(h);
}
function tcCurrentView() {
  var el = document.querySelector(".view.on");
  return el ? el.id.replace(/^view-/, "") : "home";
}
var tcOpenAuth = openAuth;
openAuth = function (asSignup) {
  tcAuthClicked = true;
  if (tcFbUser || user) { go("dashboard"); return; }
  tcOpenAuth(asSignup);
};
function tcEnterAppAfterAuth() {
  if (tcHasStudentLink()) return;
  var v = tcCurrentView();
  if (v === "signin" || v === "home") {
    var target = tcPendingAppView || "dashboard";
    tcPendingAppView = null;
    go(target);
  }
}
/* Before Firebase answers, an app route (#/dashboard on refresh)
   must not bounce to the sign-in page with a toast: show the clean
   homepage, remember the page, and let the auth answer decide —
   saved login opens that page/dashboard, no login stays home. */
var tcGo = go;
go = function (v) {
  var appViews = ["dashboard", "builder", "assistant", "analytics",
    "students", "settings", "testdetail", "paper"];
  if (tcAuthFirstCallback && !user && appViews.indexOf(v) > -1 &&
      !tcHasStudentLink()) {
    tcPendingAppView = v;
    return tcGo("home");
  }
  return tcGo(v);
};
function tcOnAuthUser(fbUser) {
  tcFbUser = fbUser;
  var firstCallback = tcAuthFirstCallback;
  tcAuthFirstCallback = false;
  if (!fbUser) {
    user = null; tcProfile = null; tcIsAdmin = false; tcAdminData = null;
    syncNav(); renderAiStatus();
    /* Logged-out refresh lands on the clean homepage, not on a
       sign-in/app page the router guessed at before auth resolved.
       An explicit #/sign-in link or a Sign in click stays put. */
    tcPendingAppView = null;
    if (firstCallback && !tcAuthClicked && !tcHasStudentLink() &&
        (window.location.hash || "").indexOf("sign-in") === -1) {
      var v = tcCurrentView();
      if (v !== "home" && v !== "help" && v !== "legal" &&
          v !== "take" && v !== "results") go("home");
    }
    return;
  }
  var email = fbUser.email || "";
  /* Admin option must not wait on /api/users/sync: if that call is
     slow or fails, the owner saw no Admin panel at all. The signed-in
     Firebase account itself identifies the owner (verified Gmail or
     Google provider); the server still guards every admin endpoint,
     so this only reveals the menu item to that one account. */
  var tcProviders = (fbUser.providerData || []).map(function (pr) {
    return pr && pr.providerId;
  });
  tcIsAdmin = email.trim().toLowerCase() === "byabdullahkhan@gmail.com" &&
    (fbUser.emailVerified === true ||
     tcProviders.indexOf("google.com") > -1);
  var displayName = fbUser.displayName ||
    (email ? email.split("@")[0].replace(/[._-]+/g, " ") : "Teacher");
  displayName = displayName.charAt(0).toUpperCase() + displayName.slice(1);
  tcProfile = {
    username: tcCleanUsername(email ? email.split("@")[0] : displayName),
    displayName: displayName,
    email: email,
    photoURL: fbUser.photoURL || ""
  };
  user = { name: displayName, email: email };
  syncNav(); renderAiStatus();
  /* Dashboard NOW, before any server round-trip. Cached numbers show
     instantly; sync and hydrate run side by side (hydrate must not
     wait behind sync) so the real numbers land as fast as possible. */
  tcEnterAppAfterAuth();
  tcMaybePromptGeminiKey(fbUser);
  var tcHydratePromise = tcProcessPendingDeletes().then(function () {
    return tcHydrate();
  });
  tcFetch("/api/users/sync", {
    method: "POST",
    body: {
      username: tcProfile.username,
      displayName: tcProfile.displayName,
      email: tcProfile.email,
      photoURL: tcProfile.photoURL
    }
  }).then(function (r) {
    if (r.ok && r.data && r.data.user) {
      tcProfile.username = r.data.user.username || tcProfile.username;
      tcProfile.displayName = r.data.user.displayName || tcProfile.displayName;
      if (r.data.user.photoURL) tcProfile.photoURL = r.data.user.photoURL;
      /* The server decides admin from the verified account email;
         only that account gets the Admin panel option. */
      tcIsAdmin = tcIsAdmin || r.data.user.role === "admin";
      if (!tcIsAdmin) tcAdminData = null;
      user = { name: tcProfile.displayName, email: email };
      syncNav();
    }
  }).catch(function () {}).then(function () {
    return tcHydratePromise;
  }).then(function () {
    tcRefreshViews();
  });
}
function tcInitAuth() {
  if (typeof firebase === "undefined" || !firebase.auth) {
    /* CDN blocked/offline: page still works for student links. */
    tcAuthFirstCallback = false;
    return;
  }
  try {
    if (!firebase.apps.length) firebase.initializeApp(TC_FIREBASE_CONFIG);
    tcAuth = firebase.auth();
    tcAuth.onAuthStateChanged(tcOnAuthUser);
  } catch (e) { tcAuth = null; tcAuthFirstCallback = false; }
}

/* ---------- mutations: publish / duplicate / delete / options ---------- */
function tcRequireTeacher(action) {
  if (tcFbUser) return true;
  toast("Sign in first — " + action + " saves to your account");
  openAuth(false);
  return false;
}
/* POST a new test or PUT an existing one. Resolves true on success. */
function tcSyncTest(t) {
  if (!tcFbUser) return Promise.resolve(false);
  if (tcPendingPublishes[t.id]) {
    /* Sync chal raha hai aur nayi edit aa gayi: gum na ho, khatam
       hotay hi ek aur sync queue kar do. */
    tcPendingPublishes[t.id].__tcDirty = true;
    return tcPendingPublishes[t.id];
  }
  var isNew = !t.serverId;
  var p = tcFetch(isNew ? "/api/tests" : "/api/tests/" + encodeURIComponent(t.serverId), {
    method: isNew ? "POST" : "PUT",
    body: tcTestToServer(t)
  }).then(function (r) {
    delete tcPendingPublishes[t.id];
    if (r.ok && r.data && r.data.test) {
      tcApplyServerTest(t, r.data.test);
      t.live = true;
      return true;
    }
    toast("Could not save “" + t.title + "” to the server — " +
      tcErrText(r, "please try again"));
    if (isNew) t.live = false;
    tcRestorePublishDraft(t, isNew);
    tcRefreshViews();
    return false;
  }).catch(function () {
    delete tcPendingPublishes[t.id];
    toast("Could not reach the server to save “" + t.title + "” — check your connection");
    if (isNew) t.live = false;
    tcRestorePublishDraft(t, isNew);
    tcRefreshViews();
    return false;
  });
  tcPendingPublishes[t.id] = p;
  p.then(function () {
    if (p.__tcDirty) { p.__tcDirty = false; tcSyncTest(t); }
  });
  return p;
}
/* The link modal only opens once the server has the test, so the link
   it shows is the real, shareable one. */
var tcShowLinkModal = showLinkModal;
showLinkModal = function (t) {
  if (!t || !tcFbUser) { tcShowLinkModal(t); return; }
  toast("Publishing “" + t.title + "”…");
  tcSyncTest(t).then(function (ok) {
    if (!ok) return;
    tcShowLinkModal(t);
    $("modalHint").textContent = "Share this link with your class — students open it " +
      "on any phone, no account or app needed. Results appear under this test as " +
      "students submit." +
      (notificationPrefs.published
        ? " Publish emails are on in Settings." : "");
    tcRefreshViews();
  });
};
/* If publishing a new test fails on the server, the Builder draft
   must come back — the duplicate clears it before the server reply,
   and a reload would otherwise lose the teacher's work. */
var tcPublishSnapshot = null;
function tcRestorePublishDraft(t, isNew) {
  if (!isNew || !tcPublishSnapshot || (draft && draft.length)) return;
  draft = tcPublishSnapshot.draft;
  builderOptions = tcPublishSnapshot.options;
  Object.keys(tcPublishSnapshot.fields).forEach(function (id) {
    if ($(id)) $(id).value = tcPublishSnapshot.fields[id];
  });
  tcPublishSnapshot = null;
  if (typeof renderDraft === "function") renderDraft();
  if (typeof syncBuilderOptionsUI === "function") syncBuilderOptionsUI();
  toast("Your draft is back in the Builder — nothing was lost");
}
var tcPublish = publish;
publish = function () {
  if (!tcRequireTeacher("publishing")) return;
  if (!editingTestId && draft && draft.length) {
    var fields = {};
    ["bTitle", "bSubject", "bInstructions", "bMarks", "bTime", "bLevel"]
      .forEach(function (id) { if ($(id)) fields[id] = $(id).value; });
    tcPublishSnapshot = {
      draft: JSON.parse(JSON.stringify(draft)),
      options: JSON.parse(JSON.stringify(builderOptions)),
      fields: fields
    };
  }
  tcPublish();
};
var tcPublishExisting = publishExisting;
publishExisting = function (id) {
  if (!tcRequireTeacher("publishing")) return;
  tcPublishExisting(id);
};
/* Chat publish: create on the server first, then show the real link. */
publishFromChat = function (id, btn) {
  var pt = (id && pendingTests[id]) || pendingTest;
  if (!pt) { toast("Ask me to draft a test first, then publish it"); return; }
  if (pt.published) {
    toast(pt.title + " is already published — its link is in the card below");
    return;
  }
  var problems = publishProblems(pt.questions);
  if (problems.length) {
    toast(problems[0] + " — open it in the Builder and fix it first");
    return;
  }
  if (!tcRequireTeacher("publishing")) return;
  if (btn) { btn.disabled = true; btn.textContent = "Publishing…"; }
  var t = {
    id: tcNextLocalId(), title: pt.title, subject: pt.subject || "General",
    instructions: "Read each question attentively. Answer every question, then submit before the timer ends.",
    creator: user ? user.name : "Teacher",
    qs: pt.questions.length, marks: totalMarksOf(pt.questions, pt.marksPer || 2),
    marksPer: pt.marksPer || 2, level: pt.level || "Balanced",
    time: pt.time, attempts: 0, avg: null, slug: uniqueSlug(pt.title),
    live: true, portable: true,
    options: JSON.parse(JSON.stringify(pt.options || defaultTestOptions())),
    questions: JSON.parse(JSON.stringify(pt.questions)), attemptLog: []
  };
  tests.unshift(t);
  tcSyncTest(t).then(function (ok) {
    if (!ok) {
      if (btn) { btn.disabled = false; btn.textContent = "Publish & get link"; }
      return;
    }
    pt.published = true;
    if (btn) { btn.disabled = true; btn.textContent = "Published ✓"; }
    if (pendingTest === pt) pendingTest = null;
    addMsg("Published — <b>share this link with your class</b>. Students open it on " +
      "any phone, no account or app needed, and results appear under this test " +
      "as they submit." +
      '<div class="chat-card"><h4>' + esc(t.title) + "</h4><p>testcraftai.online/?test=" +
      esc(t.slug) + "</p>" +
      '<p style="margin-top:6px">' + esc(optionsSummary(t)) +
      ". Change these on the test's page.</p>" +
      '<div class="row"><button class="btn primary" data-act="openStudentLink" data-arg="' +
      esc(t.slug) + '">Open link as student</button>' +
      '<button class="btn" data-act="copyLink" data-arg="' + esc(t.slug) +
      '">Copy test link</button>' +
      '<button class="btn" data-act="openAudience" data-arg="' + esc(t.slug) +
      '">Results for this test</button></div></div>');
    tcRefreshViews();
  });
};
var tcDuplicateTest = duplicateTest;
duplicateTest = function (id) {
  if (!tcRequireTeacher("duplicating")) return;
  var before = tests.length;
  tcDuplicateTest(id);
  if (tests.length <= before) return;
  var copy = tests[0];
  delete copy.serverId;
  delete copy.createdAt;
  copy.attemptLog = []; copy.attempts = 0; copy.avg = null;
  toast("Duplicating “" + copy.title + "”…");
  tcSyncTest(copy).then(function (ok) {
    if (ok) {
      copy.live = true;
      toast("Duplicated — the copy is live with its own link");
      tcRefreshViews();
    }
  });
};
/* Delete means delete everywhere: the server copy goes, so the test
   is gone on every device the teacher logs in on. The Undo toast
   lives ~6 seconds; the pending delete is written to this device
   immediately, so closing the tab or refreshing inside that window
   cannot resurrect the test — the next login finishes the delete
   before the dashboard loads. Undo inside the window cancels it. */
var TC_PENDING_DELETES_KEY = "testcraft-pending-deletes-v1";
function tcPendingDeletes() {
  try {
    var d = JSON.parse(window.localStorage.getItem(TC_PENDING_DELETES_KEY) || "[]");
    return Array.isArray(d) ? d : [];
  } catch (e) { return []; }
}
function tcSetPendingDeletes(list) {
  try {
    if (list.length)
      window.localStorage.setItem(TC_PENDING_DELETES_KEY, JSON.stringify(list));
    else
      window.localStorage.removeItem(TC_PENDING_DELETES_KEY);
  } catch (e) {}
}
function tcQueuePendingDelete(serverId, uid) {
  var list = tcPendingDeletes().filter(function (x) {
    return x.serverId !== serverId;
  });
  list.push({ serverId: serverId, uid: uid, at: Date.now() });
  tcSetPendingDeletes(list);
}
function tcDropPendingDelete(serverId) {
  tcSetPendingDeletes(tcPendingDeletes().filter(function (x) {
    return x.serverId !== serverId;
  }));
}
function tcProcessPendingDeletes() {
  if (!tcFbUser) return Promise.resolve();
  var uid = tcFbUser.uid;
  var mine = tcPendingDeletes().filter(function (x) { return x.uid === uid; });
  if (!mine.length) return Promise.resolve();
  return Promise.all(mine.map(function (x) {
    return tcFetch("/api/tests/" + encodeURIComponent(x.serverId),
      { method: "DELETE" }).then(function (r) {
        /* 404 = already gone on the server; either way it is deleted. */
        if (r.ok || r.status === 404) tcDropPendingDelete(x.serverId);
      }).catch(function () { /* stays queued for the next login */ });
  }));
}
var tcDeleteTest = deleteTest;
deleteTest = function (id, btn) {
  var t = tests.filter(function (x) { return x.id === id; })[0];
  var wasArmed = btn && btn.dataset.armed === "1";
  tcDeleteTest(id, btn);
  if (!t || !wasArmed || !t.serverId) return;
  if (tests.some(function (x) { return x.id === id; })) return; /* not removed */
  var serverId = t.serverId;
  if (tcFbUser) tcQueuePendingDelete(serverId, tcFbUser.uid);
  clearTimeout(tcDeleteTimers[id]);
  /* Only delete on the server once the Undo window has passed. */
  tcDeleteTimers[id] = setTimeout(function () {
    delete tcDeleteTimers[id];
    if (tests.some(function (x) { return x.id === id; })) {
      tcDropPendingDelete(serverId); /* undone */
      return;
    }
    tcFetch("/api/tests/" + encodeURIComponent(serverId), { method: "DELETE" })
      .then(function (r) {
        if (r.ok || r.status === 404) {
          tcDropPendingDelete(serverId);
          tcSaveDashStats();
          return;
        }
        tcDropPendingDelete(serverId);
        tests.unshift(t);
        tcRebuildActivity(); tcRefreshViews();
        toast("Could not delete “" + t.title + "” on the server — it has been restored. " +
          tcErrText(r, ""));
      }).catch(function () {
        /* Offline: keep it queued; the next login finishes the delete
           instead of the test quietly coming back. */
        toast("“" + t.title + "” will be deleted from the server as soon as " +
          "the connection is back");
      });
  }, 6500);
};
/* Undo pressed: cancel the queued server delete at once, so an undo
   followed by a refresh can never delete a restored test. */
var tcRunToastUndo = runToastUndo;
runToastUndo = function () {
  tcRunToastUndo();
  tcSetPendingDeletes(tcPendingDeletes().filter(function (x) {
    return !tests.some(function (t) { return t.serverId === x.serverId; });
  }));
};
var TC_SERVER_OPTION_KEYS = {
  availability: 1, closesAt: 1, lengthType: 1, time: 1,
  competitive: 1, showCreator: 1, timed: 1, secure: 1,
  instantResult: 1, oneAttempt: 1, shuffleQuestions: 1,
  rollRequired: 1, showAnswerKey: 1, negativeMark: 1,
  passMark: 1, partialRule: 1
};
var tcUpdateTestOption = updateTestOption;
updateTestOption = function (id, key, value) {
  tcUpdateTestOption(id, key, value);
  var t = tests.filter(function (x) { return x.id === id; })[0];
  if (!t || !t.serverId || !tcFbUser) return;
  if (!TC_SERVER_OPTION_KEYS[key]) {
    toast("Note: “" + key + "” is not stored on the server yet — it applies " +
      "on this device only");
    return;
  }
  clearTimeout(tcOptionTimers[id]);
  tcOptionTimers[id] = setTimeout(function () {
    delete tcOptionTimers[id];
    tcSyncTest(t);
  }, 700);
};

/* ---------- settings / teacher review / backup ---------- */
var tcRenderSettings = renderSettings;
renderSettings = function () {
  tcRenderSettings();
  if (user) {
    $("setWho").textContent = user.name + (user.email ? " (" + user.email + ")" : "") +
      " · signed in";
    $("setEmail").value = user.email || "";
    $("setEmail").readOnly = true;
  }
  var note = $("dataNote");
  if (note) note.textContent = tests.filter(function (t) { return t.serverId; }).length +
    " of your tests and " + allAttempts().length +
    " attempts are saved to your account on the server.";
};
var tcSaveSettings = saveSettings;
saveSettings = function () {
  var name = $("setName").value.trim();
  tcSaveSettings();
  if (user && tcProfile) user.email = tcProfile.email;
  if (!tcFbUser || name.length < 2) return;
  tcFetch("/api/auth/profile", {
    method: "PUT",
    body: { username: tcProfile.username, displayName: name }
  }).then(function (r) {
    if (r.ok) {
      tcProfile.displayName = name;
      if (user) user.name = name;
      syncNav();
      toast("Settings saved to your account" +
        (workspaceName ? " — workspace: " + workspaceName : ""));
    } else {
      toast("Settings saved on this device; server profile update failed — " +
        tcErrText(r, ""));
    }
  }).catch(function () {
    toast("Settings saved on this device; could not reach the server");
  });
};
var tcSaveTeacherReview = ACTIONS.saveTeacherReview;
ACTIONS.saveTeacherReview = function (el) {
  var i = +el.getAttribute("data-arg");
  var entry = currentPaperAttempt;
  var t = paperState ? findTest(paperState.slug) : null;
  var q = entry && entry.paper ? entry.paper.questions[i] : null;
  var marks = $("trMarks" + i) ? +$("trMarks" + i).value : NaN;
  var note = $("trNote" + i) ? $("trNote" + i).value.trim() : "";
  var serverReview = t && t.serverId && entry &&
    entry.serverSubmissionId && q && q.serverQid;
  if (!serverReview || isNaN(marks) ||
      marks < 0 || marks > qMarks(q, entry.paper.marksPer)) {
    tcSaveTeacherReview(el); /* duplicate validation/local raasta */
    return;
  }
  if (!note) {
    toast("Write a short explanation for the student, then save — final marks are saved with it");
    if ($("trNote" + i)) $("trNote" + i).focus();
    return;
  }
  el.disabled = true;
  el.textContent = "Saving…";
  tcFetch("/api/tests/" + encodeURIComponent(t.serverId) + "/submissions/" +
    encodeURIComponent(entry.serverSubmissionId) + "/review", {
      method: "POST",
      body: { questionId: q.serverQid, marks: marks, explanation: note }
    }).then(function (r) {
      if (r.ok) {
        q.tcUnderReview = false;
        delete q.tcServerMarks;
        tcSaveTeacherReview(el); /* local paper + pct update */
        toast("Teacher review saved — final marks updated");
        tcHydrate(); /* dashboard/results ka hisaab server se fresh */
      } else {
        el.disabled = false;
        el.textContent = "Save teacher marks";
        toast("Review could not be saved — " +
          tcErrText(r, "please try again"));
      }
    }).catch(function () {
      el.disabled = false;
      el.textContent = "Save teacher marks";
      toast("Review could not be saved — check your connection and try again");
    });
};
ACTIONS.exportBackup = function () {
  downloadBlob("testcraft-backup.json", new Blob([JSON.stringify({
    v: 2, exportedAt: new Date().toISOString(),
    tests: tests.filter(function (t) { return !t._fromLinkFetch; }),
    activity: activity, workspaceName: workspaceName,
    notificationPrefs: notificationPrefs
  }, null, 2)], { type: "application/json" }));
  toast("Backup exported — keep this file safe");
};
ACTIONS.clearSavedData = function () {
  askConfirm("Clear this device?",
    "Your unsaved Builder draft and Assistant chat on this device will be cleared. " +
    "Tests and results saved to your account on the server are not touched.",
    "Clear this device", function () {
      draft = []; editingTestId = null; renderDraft();
      tcChatHistory = []; chatStarted = false;
      $("chatMsgs").innerHTML = ""; startChat();
      toast("This device cleared — your account data is untouched");
    });
};
/* Import a duplicate-era backup: each test is created on the server. */
document.addEventListener("change", function (e) {
  if (e.target.id !== "importBackupFile") return;
  e.stopImmediatePropagation();
  var f = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!f) return;
  if (!tcRequireTeacher("importing")) return;
  f.text().then(function (text) {
    var d;
    try { d = JSON.parse(text); } catch (err) { d = null; }
    if (!d || !Array.isArray(d.tests)) {
      toast("That file is not a TestCraft backup");
      return;
    }
    var incoming = d.tests.filter(function (t) {
      return t && !t.sample && Array.isArray(t.questions) && t.questions.length;
    });
    if (!incoming.length) {
      toast("No publishable tests found in that backup");
      return;
    }
    askConfirm("Import this backup?",
      incoming.length + " test" + (incoming.length === 1 ? "" : "s") + " from the backup will be created in your account " +
      "with new links. Existing tests are kept.",
      "Import " + incoming.length + " test" + (incoming.length === 1 ? "" : "s"), function () {
        var chain = Promise.resolve(), done = 0, failed = 0;
        incoming.forEach(function (raw) {
          chain = chain.then(function () {
            var t = JSON.parse(JSON.stringify(raw));
            t.id = tcNextLocalId();
            delete t.serverId; delete t.createdAt;
            t.attemptLog = []; t.attempts = 0; t.avg = null;
            t.slug = uniqueSlug(t.slug || t.title);
            tests.unshift(t);
            return tcSyncTest(t).then(function (ok) {
              if (ok) done++; else failed++;
            });
          });
        });
        chain.then(function () {
          toast("Backup imported: " + done + " test" + (done === 1 ? "" : "s") + " created" +
            (failed ? ", " + failed + " failed" : ""));
          tcHydrate();
        });
      });
  });
}, true);

/* ---------- student link: ?test=slug from the real backend ---------- */
function tcTestFromTake(st) {
  var t = tcTestFromServer(st);
  t._fromLinkFetch = true;
  t.attemptLog = [];
  t.attempts = 0;
  /* The /take payload is sanitised: no keys. Mark sealed so local
     scoring never invents a key; the server marks on submit and its
     evaluations fill the result screen. */
  t.sealed = true;
  t.questions.forEach(function (q, i) {
    q.sealed = true;
    var raw = (st.questions || [])[i] || {};
    if (typeof raw.correctCount === "number") q.correctCount = raw.correctCount;
    if (raw.partialMarkingRule) q.partialRule = raw.partialMarkingRule;
  });
  var o = optOf(t);
  /* Teacher's real options come from the server now. Old tests with
     no saved options keep the historic defaults (secure, instant
     result, one attempt) via tcOptionsFromServer/optOf. */
  if (o.shuffleQuestions) {
    for (var i = t.questions.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = t.questions[i]; t.questions[i] = t.questions[j];
      t.questions[j] = tmp;
    }
  }
  return t;
}
var tcStudentRetrySlug = null;
/* Student link fail ho to homepage par redirect NAHI (Abdullah,
   21 Dec 2026): student screen par saaf message + Try again. */
function tcShowStudentError(slug, status, network) {
  tcStudentRetrySlug = slug;
  go("student");
  var panel = document.querySelector(".student-panel");
  if (panel) {
    panel.classList.remove("tc-loading");
    panel.classList.add("tc-error");
  }
  var title = status === 410 ? "This test has closed"
    : status === 404 ? "This test link was not recognised"
    : "Your test could not be opened";
  var body = status === 410
    ? "This test link has closed. Ask your teacher for a new link."
    : status === 404
      ? "Check the link your teacher sent — it may be incomplete. Then try again."
      : network
        ? "Check your internet connection, then try again. Your teacher's link is still the same."
        : "The server is busy just now. Wait a moment, then try again.";
  if ($("stuTitle")) $("stuTitle").textContent = title;
  if ($("stuSubject")) $("stuSubject").textContent = "";
  var old = $("tcStudentError");
  if (old) old.remove();
  if (panel) {
    var box = document.createElement("div");
    box.id = "tcStudentError";
    box.className = "tc-student-error";
    box.setAttribute("role", "alert");
    box.innerHTML = "<p>" + esc(body) + "</p>" +
      '<button type="button" class="btn grad big" data-act="tcRetryStudentLink">Try again</button>' +
      '<button type="button" class="tc-error-back" data-act="tcStudentErrorBack">Back</button>';
    panel.appendChild(box);
  }
}
function tcClearStudentError() {
  var panel = document.querySelector(".student-panel");
  if (panel) panel.classList.remove("tc-error");
  var old = $("tcStudentError");
  if (old) old.remove();
}
ACTIONS.tcRetryStudentLink = function () {
  if (tcStudentRetrySlug) tcOpenStudentSlug(tcStudentRetrySlug, true);
};
ACTIONS.tcStudentErrorBack = function () {
  tcClearStudentError();
  document.documentElement.classList.remove("tc-student-link");
  go(tcFbUser ? "dashboard" : "home");
};
ACTIONS.tcRetryHydrate = function () { tcHydrate(); };
function tcOpenStudentSlug(slug, force) {
  slug = String(slug || "").toLowerCase();
  var existing = tcStudentLinkTests.filter(function (t) {
    return t.slug === slug;
  })[0];
  if (existing && !force) {
    openStudentTest(existing);
    return Promise.resolve(true);
  }
  if (force)
    tcStudentLinkTests = tcStudentLinkTests.filter(function (t) {
      return t.slug !== slug;
    });
  /* The test face opens straight away in its loading state — the
     homepage never shows first on a student link. */
  go("student");
  tcClearStudentError();
  var panel = document.querySelector(".student-panel");
  if (panel) panel.classList.add("tc-loading");
  if ($("stuTitle")) $("stuTitle").textContent = "Loading your test…";
  if ($("stuSubject")) $("stuSubject").textContent =
    "One moment — your test is opening.";
  /* Link hamesha khule (Abdullah, 21 Dec 2026): busy/network par
     khud dobara koshish; phir bhi na khule to wahi student screen
     par message + Try again — homepage redirect kabhi nahi. */
  var tcFetchTake = function (triesLeft) {
    return tcFetch("/api/tests/" + encodeURIComponent(slug) + "/take")
      .then(function (r) {
        if (triesLeft > 0 && (r.status === 429 || r.status >= 500)) {
          if ($("stuSubject")) $("stuSubject").textContent =
            "One moment — your test is opening. Trying again…";
          return new Promise(function (resolve) {
            setTimeout(resolve, triesLeft === 2 ? 1200 : 2800);
          }).then(function () { return tcFetchTake(triesLeft - 1); });
        }
        return r;
      }, function (err) {
        if (triesLeft > 0) {
          if ($("stuSubject")) $("stuSubject").textContent =
            "One moment — your test is opening. Trying again…";
          return new Promise(function (resolve) {
            setTimeout(resolve, triesLeft === 2 ? 1200 : 2800);
          }).then(function () { return tcFetchTake(triesLeft - 1); });
        }
        throw err;
      });
  };
  return tcFetchTake(2)
    .then(function (r) {
      if (r.ok && r.data && r.data.test) {
        var t = tcTestFromTake(r.data.test);
        tcStudentLinkTests = tcStudentLinkTests.filter(function (x) {
          return x.slug !== t.slug;
        });
        tcStudentLinkTests.unshift(t);
        openStudentTest(t);
        return true;
      }
      tcShowStudentError(slug, r.status, false);
      return false;
    }).catch(function () {
      tcShowStudentError(slug, 0, true);
      return false;
    });
}
var tcHandleHashLink = handleHashLink;
window.removeEventListener("hashchange", tcHandleHashLink);
handleHashLink = function () {
  var h = (window.location.hash || "") + " " + (window.location.search || "");
  var m = h.match(/[?&#]test=([a-z0-9-]+)/i);
  var hasSealedCode = /[?&#]d=[A-Za-z0-9_-]+/.test(h);
  if (m && !hasSealedCode) {
    var slug = m[1].toLowerCase();
    var own = findTest(slug);
    /* Teacher previewing their own loaded test stays local; a student
       link (or a slug we do not own) always comes from the server. */
    if (own && own.serverId && !own._fromLinkFetch && tcFbUser) {
      openStudentTest(own);
      return;
    }
    tcOpenStudentSlug(slug);
    return;
  }
  tcHandleHashLink();
};
window.addEventListener("hashchange", handleHashLink);
var tcOpenPastedLink = openPastedLink;
openPastedLink = function () {
  var raw = $("linkCheckInput").value.trim();
  if (!raw) { toast("Paste a test link first"); $("linkCheckInput").focus(); return; }
  if (/[?&#]d=[A-Za-z0-9_-]+/.test(raw)) { tcOpenPastedLink(); return; }
  var m = raw.match(/[?&#]test=([a-z0-9-]+)/i);
  var slug = m ? m[1].toLowerCase()
    : slugify(raw.replace(/^https?:\/\/[^/]+\/?/i, ""));
  var own = findTest(slug);
  if (own && own.serverId && !own._fromLinkFetch && tcFbUser) {
    openStudentTest(own);
    return;
  }
  tcOpenStudentSlug(slug);
};
/* Student cover — clean face (Abdullah, 21 Dec 2026): title, subject,
   who made it, marks/time, instructions, name, roll, Start. No option
   chips (Always Open / Secure Mode / one attempt / result on submit /
   MCQs / copy restricted), and no avatar picking — the avatar is
   chosen by the system from the student's name. */
var tcOpenStudentTest = openStudentTest;
openStudentTest = function (t) {
  tcOpenStudentTest(t);
  if (!t || pendingStudent !== t) return;
  tcClearStudentError();
  var panel = document.querySelector(".student-panel");
  if (panel) panel.classList.remove("tc-loading");
  var options = $("stuOptions");
  if (options) options.innerHTML = "";
  var o = optOf(t);
  var creator = o.showCreator ? (t.creator || (user ? user.name : "")) : "";
  var ws = o.showCreator && workspaceName ? workspaceName : "";
  if ($("stuSubject")) $("stuSubject").textContent =
    [t.subject, creator ? "By " + creator : "", ws]
      .filter(Boolean).join(" · ");
  var hint = $("stuHint");
  if (hint) hint.textContent = o.timed
    ? "The timer starts when you press Start."
    : "This test is untimed — submit when you are done.";
};


/* ---------- live monitor + security alerts (real server) ----------
   Student side: join on start, progress heartbeat while attempting,
   tab-switch alert the moment the tab is left (secure mode).
   Teacher side: the test page polls /live and shows who is
   attempting right now, answered count, current question and tab
   switches — from every device, not just this browser. */
var tcLiveTimer = null;
var tcMonitorTimer = null;
function tcServerAttempt() {
  if (!attempt || attempt.submitted || !attempt.slug) return null;
  var linked = findTest(attempt.slug);
  if (linked && !linked._fromLinkFetch) return null; /* teacher preview */
  if (!attempt.qs.some(function (q) { return q.serverQid; })) return null;
  return (linked && linked.serverId) || attempt.slug;
}
function tcLivePost(path, body) {
  var id = tcServerAttempt();
  if (!id) return Promise.resolve(null);
  return tcFetch("/api/tests/" + encodeURIComponent(id) + path,
    { method: "POST", body: body }).catch(function () { return null; });
}
/* Tab chhupte hi aakhri progress beacon se bhejo: hidden tab mein
   aam fetch/interval browser rok deta hai, beacon phir bhi pohonch
   jata hai — student live monitor se gayab nahi hota. */
function tcLiveBeacon(path, body) {
  var id = tcServerAttempt();
  if (!id || !navigator.sendBeacon) return false;
  try {
    return navigator.sendBeacon(
      TC_API + "/api/tests/" + encodeURIComponent(id) + path,
      new Blob([JSON.stringify(body)], { type: "text/plain" }));
  } catch (e) { return false; }
}
function tcLiveProgressBody() {
  return {
    studentName: attempt.studentName,
    studentIdentifier: attempt.roll || "",
    answers: tcAnswersForServer(),
    currentQuestionIndex: attempt.i || 0,
    elapsedSeconds: Math.max(0, Math.round(
      (Date.now() - (attempt.startedAt || Date.now())) / 1000))
  };
}
/* Time khatam ho gaya ho to khud bakhud submit — tab switch karke
   wapas aane par bhi, heartbeat par bhi. */
function tcAutoSubmitIfExpired() {
  if (!attempt || attempt.submitted) return false;
  var dl = attempt.deadlineAt ||
    (attempt.closesAt ? new Date(attempt.closesAt).getTime() : null);
  if (dl && Date.now() >= dl) {
    submitTest(true);
    return true;
  }
  return false;
}
function tcLiveProgress() {
  if (!tcServerAttempt()) return;
  if (tcAutoSubmitIfExpired()) return;
  tcLivePost("/live/progress", tcLiveProgressBody()).then(function (r) {
    /* Ek heartbeat fail ho jaye (net/server busy) to foran dobara
       bhejo — student live monitor se gayab na ho. */
    if (!r || !r.ok) {
      setTimeout(function () {
        if (tcServerAttempt() && !tcAutoSubmitIfExpired())
          tcLivePost("/live/progress", tcLiveProgressBody());
      }, 2000);
    }
  });
}
/* Sawal badle ya jawab de to teacher monitor foran update ho,
   8-second heartbeat ka intezaar na kare (debounced, signature
   badle tab hi bhejta hai taake server par bojh na pare). */
var tcLiveSoonTimer = null;
var tcLiveLastSig = "";
function tcLiveProgressSoon() {
  if (!attempt || attempt.submitted) return;
  var sig = (attempt.i || 0) + "|" + answeredCount() + "|" +
    (attempt.tabSwitches || 0);
  if (sig === tcLiveLastSig) return;
  tcLiveLastSig = sig;
  if (tcLiveSoonTimer) clearTimeout(tcLiveSoonTimer);
  tcLiveSoonTimer = setTimeout(function () {
    tcLiveSoonTimer = null;
    tcLiveProgress();
  }, 900);
}
function tcLiveJoin() {
  if (!tcServerAttempt()) return;
  if (!attempt.startedAt) attempt.startedAt = Date.now();
  tcLivePost("/live/join", {
    studentName: attempt.studentName,
    studentIdentifier: attempt.roll || ""
  });
  if (tcLiveTimer) clearInterval(tcLiveTimer);
  tcLiveTimer = setInterval(function () {
    if (!tcServerAttempt()) { clearInterval(tcLiveTimer); tcLiveTimer = null; return; }
    tcLiveProgress();
  }, 5000);
}
/* Secure mode shuffles the option texts, but serverOptionIds stayed
   in the original order — a student's pick then mapped to the wrong
   server option and marking was wrong. Realign the IDs to the
   shuffled texts before the attempt starts. */
var tcPrepareQuestions = prepareQuestions;
prepareQuestions = function (t) {
  var qs = tcPrepareQuestions(t);
  var originals = {};
  (t.questions || []).forEach(function (q) { originals[q.id] = q; });
  qs.forEach(function (q) {
    var orig = originals[q.id];
    if (!orig || !Array.isArray(orig.serverOptionIds) ||
        !orig.serverOptionIds.length || !Array.isArray(q.opts)) return;
    var used = {};
    q.serverOptionIds = q.opts.map(function (text) {
      for (var j = 0; j < orig.opts.length; j++) {
        if (!used[j] && orig.opts[j] === text) {
          used[j] = true;
          return orig.serverOptionIds[j];
        }
      }
      return null;
    });
  });
  return qs;
};
var tcBeginStudentTest = beginStudentTest;
beginStudentTest = function () {
  var t = pendingStudent;
  /* Shared device: an unfinished attempt belongs to the name that
     started it. A different student must not resume (or see) it. */
  if (t && attempt && !attempt.submitted && attempt.slug === t.slug) {
    var entered = ($("stuName") && $("stuName").value.trim()) || "";
    if (entered && attempt.studentName &&
        entered.toLowerCase() !== attempt.studentName.trim().toLowerCase()) {
      attempt = null;
      if (typeof timerInt !== "undefined" && timerInt) {
        clearInterval(timerInt); timerInt = null;
      }
      try { window.localStorage.removeItem(TC_ATTEMPT_KEY); } catch (e) {}
    }
  }
  if (t) {
    var o = optOf(t);
    var roll = ($("stuRoll") && $("stuRoll").value.trim()) || "";
    if (o.rollRequired && !roll) {
      toast("Roll number is required for this test");
      if ($("stuRoll")) $("stuRoll").focus();
      return;
    }
  }
  tcBeginStudentTest();
  if (attempt && !attempt.submitted) tcLiveJoin();
};
document.addEventListener("visibilitychange", function () {
  if (!attempt || attempt.submitted) return;
  if (!document.hidden) {
    /* Tab switch karke wapas aaya: test direct running mile,
       koi overlay, koi message, sawal chhupa nahi (Abdullah,
       21 Dec 2026). Note sirf teacher ke live monitor mein hai.
       Live mein dobara join bhi ho jata hai taake monitor mein
       show hota rahe; time khatam ho gaya ho to khud submit. */
    var ov = $("secureOverlay");
    if (ov) ov.hidden = true;
    if (tcAutoSubmitIfExpired()) return;
    tcLiveJoin();
    tcLiveLastSig = "";
    tcLiveProgressSoon();
    return;
  }
  /* Tab chhupa: aakhri progress beacon se server tak pohoncha do,
     taake jawab mehfooz rahen aur student live mein show hota rahe. */
  tcLiveBeacon("/live/progress", tcLiveProgressBody());
  if (!attempt.secure) return;
  /* duplicate already counted this switch; tell the server now so
     the teacher's live monitor shows the alert immediately */
  setTimeout(function () {
    var body = {
      studentName: attempt.studentName,
      studentIdentifier: attempt.roll || "",
      tabSwitchCount: attempt.tabSwitches || 1
    };
    if (!tcLiveBeacon("/live/tab-switch", body))
      tcLivePost("/live/tab-switch", body);
  }, 50);
});
window.addEventListener("pagehide", function () {
  if (!attempt || attempt.submitted) return;
  tcLiveBeacon("/live/progress", tcLiveProgressBody());
});
window.addEventListener("focus", function () {
  if (!attempt || attempt.submitted) return;
  if (tcAutoSubmitIfExpired()) return;
  tcLiveProgressSoon();
});
window.addEventListener("online", function () {
  if (!attempt || attempt.submitted) return;
  tcLiveJoin();
});

var tcResumeAttempt = resumeAttempt;
resumeAttempt = function () {
  tcResumeAttempt();
  if (attempt && !attempt.submitted) {
    if (tcAutoSubmitIfExpired()) return;
    tcLiveJoin();
  }
};

/* The duplicate's 2-second local monitor must not overwrite the
   server live monitor for a published test. Hydration race fix
   (Abdullah, 21 Dec 2026 — "live mein banda aata hai chala jata
   hai"): while the teacher's tests are still loading, findTest
   can return a test without serverId (or nothing), and the local
   monitor then wiped the server monitor every 2 seconds until the
   5-second poll repainted it. The local monitor may only paint
   the detail panel when hydration is finished AND the test is
   definitely a local-only test. */
var tcRefreshMonitors = refreshMonitors;
refreshMonitors = function () {
  var t = currentDetailSlug ? findTest(currentDetailSlug) : null;
  var detailOn = $("view-testdetail") &&
    $("view-testdetail").classList.contains("on");
  if (detailOn && currentDetailSlug) {
    var definitelyLocal = t && !t.serverId && tcFbUser &&
      tcHydratedFor === tcFbUser.uid;
    if (!definitelyLocal) {
      var am = $("anaMonitor");
      if (am && $("view-analytics").classList.contains("on"))
        am.innerHTML = liveMonitorHTML(null);
      return;
    }
  }
  tcRefreshMonitors();
};
var tcNewChat = newChat;
newChat = function () {
  tcChatHistory = [];
  tcNewChat();
};
function tcRenderLiveMonitor(slug) {
  var box = $("detailMonitor");
  var t = findTest(slug);
  if (!box || !t || !t.serverId) return;
  tcFetch("/api/tests/" + encodeURIComponent(t.serverId) + "/live")
    .then(function (r) {
      if (!r.ok || !r.data || !Array.isArray(r.data.participants)) return;
      var box2 = $("detailMonitor");
      if (!box2 || !$("view-testdetail").classList.contains("on")) return;
      if (currentDetailSlug !== slug) return; /* purane test ka jawab */
      var parts = r.data.participants;
      var active = parts.filter(function (x) { return x.status !== "submitted"; });
      var submitted = parts.filter(function (x) { return x.status === "submitted"; });
      var switches = parts.reduce(function (n, x) {
        return n + (+x.tabSwitchCount || 0); }, 0);
      /* Avatar baqaida + poora likha aaye: kis question mein hai,
         kya kar raha hai, sab kuch (Abdullah, 21 Dec 2026). */
      var fmtClock = function (iso) {
        var d = new Date(iso);
        if (isNaN(d)) return "";
        var h = d.getHours(), m = d.getMinutes();
        var ap = h >= 12 ? "PM" : "AM";
        h = h % 12 || 12;
        return h + ":" + (m < 10 ? "0" : "") + m + " " + ap;
      };
      var fmtAgo = function (iso) {
        var ms = Date.now() - Date.parse(iso);
        if (!isFinite(ms) || ms < 0) return "";
        var s = Math.round(ms / 1000);
        if (s < 20) return "active just now";
        if (s < 90) return "active " + s + "s ago";
        return "active " + Math.round(s / 60) + " min ago";
      };
      var rows = active.map(function (x) {
        var total = +x.totalQuestions || 0;
        var answered = +x.answeredCount || 0;
        var qIdx = Math.min(Math.max(+x.currentQuestionIndex || 0, 0),
          Math.max(total - 1, 0));
        var pct = total ? Math.round(answered / total * 100) : 0;
        var q = (t.questions || [])[qIdx] || {};
        var qWhat = (q.q || q.topic || q.type)
          ? [qTypeLabel(q), q.topic].filter(Boolean).join(" · ") : "";
        var started = x.startedAt ? fmtClock(x.startedAt) : "";
        var elapsedMin = x.startedAt
          ? Math.max(0, Math.round((Date.now() - Date.parse(x.startedAt)) / 60000))
          : null;
        var leftMin = x.deadlineAt
          ? Math.max(0, Math.round((Date.parse(x.deadlineAt) - Date.now()) / 60000))
          : null;
        var detail = [
          "<b>On question " + (qIdx + 1) + " of " + total + "</b>" +
            (qWhat ? " (" + esc(qWhat) + ")" : ""),
          "Answered <b>" + answered + " of " + total + "</b> (" + pct + "%)",
          "Tab switches: <b>" + (+x.tabSwitchCount || 0) + "</b>" +
            (x.lastTabSwitchAt
              ? " (last " + fmtClock(x.lastTabSwitchAt) + ")" : ""),
          started ? "Started " + started +
            (elapsedMin != null ? " · " + elapsedMin + " min in" : "") : "",
          leftMin != null ? leftMin + " min left" : "",
          fmtAgo(x.lastUpdatedAt)
        ].filter(Boolean).join(" · ");
        var score = typeof x.accuracyPercentage === "number"
          ? '<div class="tc-mon-score"><b>' +
            Math.round(x.accuracyPercentage) + '%</b>' +
            "<span>score so far</span></div>"
          : "";
        var awayMs = Date.now() - Date.parse(x.lastUpdatedAt || "");
        var away = isFinite(awayMs) && awayMs > 45000;
        return '<div class="tc-mon-row">' +
          '<span class="tc-mon-av">' + avatarImg(x.studentName) + "</span>" +
          '<div class="tc-mon-main"><div class="tc-mon-name">' +
          esc(x.studentName) +
          (x.studentIdentifier
            ? '<span style="color:var(--muted);font-weight:600">(' +
              esc(x.studentIdentifier) + ")</span>" : "") +
          '<span class="tc-mon-live"' +
          (away ? ' style="color:#b45309"' : "") + ">● " +
          (away ? "In test — away / tab switched" : "Attempting now") +
          "</span></div>" +
          '<div class="tc-mon-detail">' + detail + "</div>" +
          '<div class="tc-mon-bar"><i style="width:' + pct + '%"></i></div>' +
          "</div>" + score + "</div>";
      }).join("");
      var monHTML = '<div class="monitor-panel"><div class="mon-head">' +
        '<span class="dot-live" aria-hidden="true"></span><b>Live monitor</b>' +
        '<span class="device-note">Live from every device — updates every few seconds.</span></div>' +
        (rows || '<div class="mon-grid"><span>No student is attempting right now.</span></div>') +
        '<div class="mon-grid" style="margin-top:6px"><span>' +
        submitted.length + " submitted</span><span>" + active.length +
        " attempting now</span><span>Tab switches noted: " + switches +
        "</span></div></div>";
      /* Sirf tab repaint karo jab asal mein kuch badla ho — har
         poll par poora panel dobara banana hi "atak raha hai"
         wala flicker tha. */
      if (box2.__tcMonHTML !== monHTML) {
        box2.__tcMonHTML = monHTML;
        box2.innerHTML = monHTML;
      }
    }).catch(function () {});
}

/* ---------- submit: server marks first, duplicate shows result ---------- */
function tcAnswersForServer() {
  return attempt.qs.map(function (q, i) {
    var a = attempt.answers[i];
    var out = { questionId: q.serverQid };
    if (qType(q) === "theory") {
      out.theoryAnswer = String(a || "");
    } else if (qType(q) === "true_false") {
      var sel = selectedKeys(a);
      out.selectedBoolean = sel.length ? sel[0] === 0 : null;
    } else {
      out.selectedOptionIds = selectedKeys(a).map(function (k) {
        return q.serverOptionIds && q.serverOptionIds[k];
      }).filter(Boolean);
    }
    return out;
  }).filter(function (a) { return a.questionId; });
}
function tcApplyEvaluations(sub) {
  var evals = Array.isArray(sub.evaluations) ? sub.evaluations : [];
  var byQid = {};
  evals.forEach(function (ev) { if (ev && ev.questionId) byQid[ev.questionId] = ev; });
  attempt.qs.forEach(function (q, i) {
    var ev = q.serverQid ? byQid[q.serverQid] : evals[i];
    if (!ev) return;
    delete q.sealed;
    q.marks = +ev.maxMarks || q.marks;
    if (qType(q) === "theory") {
      q.modelAnswer = String(ev.correctAnswerDisplay || "");
      var fb = ev.theoryFeedback || {};
      q.tcUnderReview = ev.status === "under_review" ||
        fb.reviewStatus === "under_review";
      q.tcSuggestedMarks = typeof fb.suggestedMarks === "number"
        ? fb.suggestedMarks : null;
      if (fb.reviewStatus === "teacher_reviewed") {
        q.teacherMarks = typeof fb.teacherMarks === "number"
          ? fb.teacherMarks : (+ev.marksAwarded || 0);
        delete q.tcServerMarks;
      } else {
        delete q.teacherMarks;
        q.tcServerMarks = +ev.marksAwarded || 0;
      }
      q.profile = "general";
      if (fb.teacherExplanation)
        q.teacherNote = fb.teacherExplanation;
    } else if (qType(q) === "true_false") {
      var corr = String(ev.correctAnswerDisplay || "").toLowerCase();
      if (corr === "true" || corr === "false")
        setCorrectKeys(q, [corr === "true" ? 0 : 1]);
    } else {
      var keys = tcParseOptionLetters(ev.correctAnswerDisplay);
      if (keys.length) setCorrectKeys(q, keys);
    }
  });
}
var tcSubmitTest = submitTest;
var tcSubmitInFlight = false;
var tcAutoSubmitFailed = false;
submitTest = function (auto) {
  if (!attempt || attempt.submitted || tcSubmitInFlight) return;
  if (auto && tcAutoSubmitFailed) return; /* manual retry still allowed */
  var linked = attempt.slug ? findTest(attempt.slug) : null;
  /* Server attempt = came from a student link. After a reload the
     linked test object may not be loaded yet; the slug still resolves
     on the server. Teacher preview (own test, not from a link) and
     the demo stay local. */
  var isServerAttempt = !!(attempt.slug &&
    (!linked || linked._fromLinkFetch) &&
    attempt.qs.some(function (q) { return q.serverQid; }));
  var serverTestId = linked && linked.serverId ? linked.serverId : attempt.slug;
  if (!isServerAttempt) { tcSubmitTest(auto); return; }
  /* Let the duplicate's confirm dialog run first: if it asks, it will
     call submitTest again with submitConfirmed set. */
  if (!auto && !submitConfirmed) { tcSubmitTest(auto); return; }
  submitConfirmed = false;
  tcSubmitInFlight = true;
  var btn = $("submitBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Submitting…"; }
  var startedAt = attempt.startedAt || Date.now();
  /* Quota/server busy ki wajah se submit kabhi na ruke (Abdullah,
     21 Dec 2026): khud dobara koshish hoti hai; theory AI na mile
     to server use provisional teacher review mein bhejta hai. */
  var tcPostSubmit = function (triesLeft) {
    return tcFetch("/api/tests/" + encodeURIComponent(serverTestId) + "/submit", {
      method: "POST",
      body: {
        studentName: attempt.studentName,
        studentIdentifier: attempt.roll || "",
        answers: tcAnswersForServer(),
        timeSpentSeconds: Math.max(1, Math.round((Date.now() - startedAt) / 1000)),
        tabSwitchCount: attempt.tabSwitches || 0
      }
    }).then(function (r) {
      if (triesLeft > 0 && (r.status === 429 || r.status >= 500)) {
        if (btn) btn.textContent = "Submitting… trying again";
        return new Promise(function (resolve) {
          setTimeout(resolve, triesLeft === 2 ? 1500 : 3500);
        }).then(function () { return tcPostSubmit(triesLeft - 1); });
      }
      return r;
    }, function (err) {
      if (triesLeft > 0) {
        if (btn) btn.textContent = "Submitting… trying again";
        return new Promise(function (resolve) {
          setTimeout(resolve, triesLeft === 2 ? 1500 : 3500);
        }).then(function () { return tcPostSubmit(triesLeft - 1); });
      }
      throw err;
    });
  };
  tcPostSubmit(2).then(function (r) {
    tcSubmitInFlight = false;
    if (btn) { btn.disabled = false; btn.textContent = "Submit test"; }
    if (r.ok && r.data && r.data.submission) {
      tcAutoSubmitFailed = false;
      tcApplyEvaluations(r.data.submission);
      window.__tcServerPct = (!r.data.submission.resultHidden &&
        typeof r.data.submission.percentage === "number")
        ? r.data.submission.percentage : null;
      submitConfirmed = true;
      tcSubmitTest(auto);
      submitConfirmed = false;
      var sub = r.data.submission;
      if (!sub.resultHidden && typeof sub.percentage === "number") {
        /* Server score is the truth (negative marking, pass mark,
           theory marking) — show it, not the local estimate. */
        if ($("resPct")) $("resPct").textContent = sub.percentage + "%";
        if ($("resArc"))
          $("resArc").style.strokeDashoffset = 402 - (402 * sub.percentage / 100);
        if ($("resSub") && attempt.instantResult)
          $("resSub").innerHTML = '<span class="meta-avatar">' +
            avatarImg(attempt.studentName, attempt.avatar) + "</span>" +
            esc(attempt.studentName + " · " + sub.totalScore + " of " +
              sub.maxScore + " marks · " + sub.percentage + "% · Grade " +
              sub.grade + " · " + (sub.passed ? "Passed" : "Not passed") +
              " · marked on submit");
      }
      var linkedT = attempt.slug ? findTest(attempt.slug) : null;
      if (sub.resultHidden) {
        ["resReviewTitle", "resReview", "resDownload", "resDownloadWord",
         "resDownloadPng", "resBars"].forEach(function (id) {
          var el = $(id);
          if (el) { el.style.display = "none"; el.innerHTML = ""; }
        });
      }
      if (linkedT && optOf(linkedT).showAnswerKey === false) {
        ["resReviewTitle", "resReview", "resDownload", "resDownloadWord",
         "resDownloadPng"].forEach(function (id) {
          if ($(id)) $(id).style.display = "none";
        });
      }
      var rankEl = $("resRank");
      if (rankEl) rankEl.textContent = rankEl.textContent.replace(" in this browser", "");
      if ((sub.reviewStatus === "provisional" || sub.pendingReviewCount > 0) &&
          $("resVerdict") &&
          $("resVerdict").textContent.indexOf("provisional") === -1)
        $("resVerdict").textContent +=
          " Theory marks are provisional — your teacher will review them and finalise your result.";
      return;
    }
    if (r.status === 409) {
      tcAutoSubmitFailed = true;
      if (tcLiveTimer) { clearInterval(tcLiveTimer); tcLiveTimer = null; }
      toast("You have already submitted this test — each student can attempt it once");
      return;
    }
    if (r.status === 410) {
      tcAutoSubmitFailed = true;
      if (tcLiveTimer) { clearInterval(tcLiveTimer); tcLiveTimer = null; }
      toast("This test has closed and can no longer accept submissions");
      return;
    }
    if (auto) tcAutoSubmitFailed = true;
    toast("The server is busy just now — your answers are safe here. Tap Submit again in a moment.");
  }).catch(function () {
    tcSubmitInFlight = false;
    if (auto) tcAutoSubmitFailed = true;
    if (btn) { btn.disabled = false; btn.textContent = "Submit test"; }
    toast("Could not reach the server — your answers are still here, try Submit again");
  });
};

/* ---------- teacher ki apni Gemini key, account par save ----------
   Abdullah (21 Dec 2026): server par meri key nahi rahegi. Har
   teacher sign in ke baad apni Gemini key lagaye; key us ke account
   par save ho jati hai, saare tests mein usi ki key lagti hai
   (generation, assistant, theory marking). Key save ho to box
   dobara nahi mangta. Browser wali local copy bhi rehti hai taake
   direct-Google wale raaste chalte rahen. */
var tcServerHasGeminiKey = null; /* null = abhi check nahi hua */
var tcServerGeminiKeyMasked = "";
var tcKeyPromptCheckedFor = null;
function tcMaybePromptGeminiKey(fbUser) {
  if (!fbUser || tcHasStudentLink()) return;
  if (tcKeyPromptCheckedFor === fbUser.uid) return;
  tcKeyPromptCheckedFor = fbUser.uid;
  tcFetch("/api/teacher/gemini-key/status").then(function (r) {
    if (!tcFbUser || tcFbUser.uid !== fbUser.uid) return;
    if (!r.ok || !r.data) return;
    tcServerHasGeminiKey = !!r.data.hasKey;
    tcServerGeminiKeyMasked = r.data.masked || "";
    renderAiStatus();
    if (!tcServerHasGeminiKey) {
      /* Sign in ke baad foran box khule: apni API key daalo. */
      setTimeout(function () {
        if (tcFbUser && tcFbUser.uid === fbUser.uid &&
            !tcHasStudentLink() && $("apiKeyModal").hidden)
          openApiKeyModal("signin");
      }, 700);
    }
  }).catch(function () {});
}
var tcOpenApiKeyModal = openApiKeyModal;
openApiKeyModal = function (reason, retry) {
  tcOpenApiKeyModal(reason, retry);
  var title = $("apiKeyTitle"), hint = $("apiKeyHint");
  if (reason === "signin" && !ownGeminiKey()) {
    title.textContent = "Add your Gemini API key";
    hint.textContent =
      "AI on TestCraft runs on your own Gemini key — test generation, " +
      "the assistant and theory marking for your tests. Paste your key " +
      "once; it is saved on your account and used for all your tests. " +
      "Manual questions and Smart Draft work without a key.";
  }
  var privacy = document.querySelector("#apiKeyModal .api-privacy");
  if (privacy)
    privacy.innerHTML =
      "<b>Your key stays yours.</b> It is saved encrypted on your " +
      "TestCraft account, shown masked, and used only for your tests. " +
      "Replace or remove it anytime in Settings.";
  var current = $("apiKeyCurrent");
  if (current && tcServerHasGeminiKey && !ownGeminiKey()) {
    current.hidden = false;
    current.innerHTML = "<b>Saved on your account</b><span>" +
      esc(tcServerGeminiKeyMasked || "••••••••") +
      " · paste a new key below to replace it</span>";
    $("apiKeyLabel").textContent = "New Gemini API key";
    $("apiKeyAttachBtn").textContent = "Replace key";
    $("apiKeyRemoveBtn").hidden = false;
  }
};
var tcAttachGeminiKey = attachGeminiKey;
attachGeminiKey = function () {
  var input = $("apiKeyInput"), key = input.value.trim();
  if (!tcFbUser || !validGeminiKeyFormat(key)) {
    tcAttachGeminiKey();
    return;
  }
  var btn = $("apiKeyAttachBtn");
  btn.disabled = true;
  btn.textContent = "Saving…";
  tcFetch("/api/teacher/gemini-key", { method: "PUT", body: { key: key } })
    .then(function (r) {
      btn.disabled = false;
      if (r.ok && r.data && r.data.saved) {
        aiStoreSet("gemini-key", key);
        tcServerHasGeminiKey = true;
        tcServerGeminiKeyMasked = r.data.masked || maskedGeminiKey(key);
        input.value = "";
        renderAiStatus();
        closeApiKeyModal();
        toast("Your Gemini key is saved on your account — AI for all your tests now runs on your key");
        if (pendingAiRetry) executePendingAiRetry();
        return;
      }
      btn.textContent = tcServerHasGeminiKey ? "Replace key" : "Attach key";
      showApiKeyError(
        (r.status === 400 && r.data && r.data.error) ||
        "Could not save your key. Check the key and try again.");
    })
    .catch(function () {
      btn.disabled = false;
      btn.textContent = tcServerHasGeminiKey ? "Replace key" : "Attach key";
      showApiKeyError("Could not reach the server — your key was not saved. Try again in a moment.");
    });
};
var tcRemoveGeminiKey = removeGeminiKey;
removeGeminiKey = function (btn) {
  if (!tcFbUser || (!ownGeminiKey() && !tcServerHasGeminiKey)) {
    tcRemoveGeminiKey(btn);
    return;
  }
  if (btn && btn.dataset.armed !== "1") {
    btn.dataset.armed = "1";
    btn.textContent = "Tap again to remove";
    toast("Remove your Gemini key from your account? Tap again to confirm");
    setTimeout(function () {
      if (btn.isConnected) {
        btn.dataset.armed = "";
        btn.textContent = "Remove key";
      }
    }, 4000);
    return;
  }
  tcFetch("/api/teacher/gemini-key", { method: "DELETE" })
    .then(function (r) {
      if (!r.ok) {
        toast("Could not remove your key — try again in a moment");
        return;
      }
      aiStoreRemove("gemini-key");
      tcServerHasGeminiKey = false;
      tcServerGeminiKeyMasked = "";
      pendingAiRetry = null;
      renderAiStatus();
      if (!$("apiKeyModal").hidden) closeApiKeyModal();
      toast("Gemini key removed from your account — manual questions and Smart Draft still work");
    })
    .catch(function () {
      toast("Could not remove your key — try again in a moment");
    });
};

/* ---------- AI: backend chat when signed in, Smart Draft/local
   fallback hamesha ready (quota system khatam — Abdullah,
   21 Dec 2026: teacher ka kaam kabhi na ruke, limit wali likhai
   aur rok frontend par nahi) ---------- */
beginAiUse = function () {
  renderAiStatus();
  return ownGeminiKey() ? "own" : "smart";
};
var tcRenderAiStatus = renderAiStatus;
renderAiStatus = function () {
  document.querySelectorAll("[data-ai-status]").forEach(function (el) {
    var context = el.getAttribute("data-ai-status");
    /* Settings ke andar apni key ka option duplicate wala hi rehta
       hai; Builder/Assistant banner mein key ki pitch nahi. */
    if (context === "settings") {
      /* Sirf settings wala hissa yahin render hota hai — duplicate
         ka poora renderAiStatus Builder/Assistant banner ko bhi
         key-pitch se overwrite kar deta tha. */
      var key = ownGeminiKey();
      var hasKey = !!key || tcServerHasGeminiKey === true;
      el.classList.toggle("own", hasKey); el.classList.remove("empty");
      if (hasKey) {
        var check = (typeof aiKeyCheckState !== "undefined" &&
          aiKeyCheckState[aiPersonId()]) || "";
        var masked = key ? maskedGeminiKey(key) : tcServerGeminiKeyMasked;
        var note = check === "verified"
          ? "Verified with Google · saved on your account · Key " + masked
          : check === "invalid"
            ? "Google did not accept this key · replace it · Key " + masked
            : check === "quota"
              ? "Your key is busy just now · Key " + masked
              : "Saved on your account · AI for all your tests runs on this key · Key " + masked;
        el.innerHTML = aiKeyIcon() +
          '<div class="ai-status-main"><b>Using your own key</b><span>' +
          esc(note) + '</span></div><div class="ai-status-actions">' +
          '<button type="button" class="btn" data-act="openApiKeyModal" data-arg="replace">Replace key</button>' +
          (key ? '<button type="button" class="btn" data-act="checkGeminiKey">Check key</button>' : "") +
          '<button type="button" class="btn ghost" data-act="removeGeminiKey">Remove key</button></div>';
        return;
      }
      el.classList.remove("own");
      el.innerHTML = aiKeyIcon() +
        '<div class="ai-status-main"><b>Your Gemini key</b><span>' +
        (tcFbUser
          ? "Add your own Gemini API key — AI generation, the assistant and theory marking for your tests run on your key"
          : "Sign in, then add your own Gemini API key") +
        ". Manual questions are always free.</span></div>" +
        '<div class="ai-status-actions">' +
        '<button type="button" class="btn" data-act="openApiKeyModal" data-arg="settings">Add my Gemini key</button></div>';
      return;
    }
    el.classList.remove("own"); el.classList.remove("empty");
    el.innerHTML = aiKeyIcon() +
      '<div class="ai-status-main"><b>TestCraft AI</b><span>' +
      (ownGeminiKey() || tcServerHasGeminiKey
        ? "AI runs on your own Gemini key, saved on your account. Manual questions are always free."
        : tcFbUser
          ? "Add your Gemini API key in Settings — AI runs on your own key. Manual questions are always free."
          : "Sign in and add your Gemini API key — AI runs on your own key. Manual questions are always free.") +
      "</span></div>";
  });
};
function tcBackendAiGenerate(cfg) {
  /* One complete interview message: the server harvests every field
     and generates immediately. */
  var typeWord = cfg.pref === "mcq" ? "MCQ"
    : cfg.pref === "true_false" ? "true/false"
    : cfg.pref === "theory" ? "theory" : "mixed";
  var difficulty = cfg.level === "Easy" ? "easy"
    : cfg.level === "Hard" || cfg.level === "Exam standard" ? "hard" : "medium";
  var count = Math.min(30, Math.max(1, +cfg.total || 10));
  var minutes = cfg.minutes || suggestedMinutes(count, "quick");
  var title = String(cfg.title || cfg.topic || "Class Test").slice(0, 80);
  var msg = "Make a test on " + String(cfg.topic || title).slice(0, 60) +
    ", " + count + " questions, " + typeWord + ", " + difficulty +
    " difficulty, " + (+cfg.marksPer || 2) + " marks each, timed " +
    minutes + " minutes, title is " + title;
  var body = { messages: [{ role: "user", text: msg }] };
  if (cfg.notes) { body.notesText = String(cfg.notes).slice(0, 120000); body.notesProvided = true; }
  return tcFetch("/api/ai-chat/generate", { method: "POST", body: body })
    .then(function (r) {
      if (r.ok && r.data && Array.isArray(r.data.questions) && r.data.questions.length) {
        return r.data.questions.map(function (q) {
          var mapped = tcQuestionFromServer(q, cfg.topic);
          delete mapped.serverQid;
          mapped.serverOptionIds = [];
          mapped.partialRule = builderPartialRule;
          mapped.included = true;
          return mapped;
        });
      }
      var err = new Error(tcErrText(r, "AI generation failed"));
      err.status = r.status;
      throw err;
    });
}
/* Builder Generate: backend AI first when signed in (apni key ho
   tab bhi); extract mode and non-English keep the duplicate's
   flows. Backend busy ho to Smart Draft fallback — kaam na ruke. */
var tcGenerate = generate;
generate = function () {
  var mode = $("bGenMode").value;
  if (!tcFbUser || mode === "extract" ||
      genLanguage !== "English") {
    tcGenerate();
    return;
  }
  var topic = $("bPrompt").value.trim();
  var notes = $("bNotes").value.trim();
  if (!topic && !notes) { tcGenerate(); return; }
  if (!topic) topic = notes.split(/\s+/).slice(0, 5).join(" ");
  var count = Math.min(50, Math.max(1, +$("bCount").value || 10));
  var marksPer = Math.min(10, Math.max(1, +$("bMarks").value || 2));
  var btn = $("genBtn");
  btn.disabled = true;
  btn.textContent = "Writing with TestCraft AI…";
  $("genError").hidden = true;
  $("genNote").textContent = "TestCraft AI is writing your questions" +
    (notes ? " from your notes" : "") + "…";
  tcBackendAiGenerate({
    topic: topic, title: $("bTitle").value.trim() || topic,
    total: count, pref: genType, notes: notes, marksPer: marksPer,
    level: $("bLevel").value,
    minutes: Math.min(300, Math.max(1, +$("bTime").value || 60))
  }).then(function (made) {
    var seen = {};
    draft.forEach(function (q) { seen[q.q.toLowerCase()] = 1; });
    made = made.filter(function (q) { return !seen[q.q.toLowerCase()]; });
    made.forEach(function (q) { draft.push(q); });
    if (!$("bTitle").value.trim()) $("bTitle").value = topic;
    btn.disabled = false;
    btn.textContent = "Generate questions";
    $("genNote").textContent = made.length + " questions added below (" +
      typeSummary(made) + ") — edit or remove any of them. Generated with TestCraft AI.";
    renderDraft(); renderAiStatus();
    toast(made.length + " questions generated: " + typeSummary(made));
  }).catch(function (err) {
    btn.disabled = false;
    btn.textContent = "Generate questions";
    $("genNote").textContent =
      "TestCraft AI is busy just now, so Smart Draft (offline templates) " +
      "is drafting instead — check every question.";
    tcGenerate();
  });
};
/* Apni key / AI error par Builder band na ho: Smart Draft se
   sawal ban jayen, teacher ka kaam chalta rahe. */
var tcShowGenAiError = showGenAiError;
showGenAiError = function (err) {
  if (err && err.kind === "blocked") { tcShowGenAiError(err); return; }
  try {
    var topic = $("bPrompt").value.trim();
    var notes = $("bNotes").value.trim();
    if (!topic && notes) topic = notes.split(/\s+/).slice(0, 5).join(" ");
    var count = Math.min(50, Math.max(1, +$("bCount").value || 10));
    var marksPer = Math.min(10, Math.max(1, +$("bMarks").value || 2));
    var made = ($("bGenMode").value === "extract" && notes)
      ? extractQuestions(notes, topic, marksPer)
      : makeQuestions(topic, count, genType, notes, marksPer);
    var seen = {};
    draft.forEach(function (q) { seen[q.q.toLowerCase()] = 1; });
    made = (made || []).filter(function (q) {
      return q && q.q && !seen[q.q.toLowerCase()];
    });
    if (made.length) {
      made.forEach(function (q) { draft.push(q); });
      if (!$("bTitle").value.trim() && topic) $("bTitle").value = topic;
      $("genError").hidden = true;
      $("genNote").textContent = made.length + " questions added below (" +
        typeSummary(made) + ") with Smart Draft — AI is busy just now, " +
        "so check every question before publishing.";
      renderDraft(); renderAiStatus();
      toast(made.length + " questions drafted with Smart Draft: " +
        typeSummary(made));
      return;
    }
  } catch (e) {}
  tcShowGenAiError(err);
};
/* Assistant interview finish: backend AI when signed in, else the
   duplicate's Smart Draft path. */
var tcFinishInterview = finishInterview;
finishInterview = function () {
  if (!tcFbUser) { tcFinishInterview(); return; }
  var d = interview.data;
  interview = null;
  var typing = addMsg('<span class="typing-dots"><i></i><i></i><i></i></span>');
  chatBusy = true;
  $("chatStatus").textContent = "TestCraft AI is building…";
  tcBackendAiGenerate({
    topic: d.topic, title: d.title, total: d.count, pref: d.type,
    notes: "", marksPer: d.marksPer, level: d.level,
    minutes: d.timed ? d.minutes : suggestedMinutes(d.count, "quick")
  }).then(function (questions) {
    typing.remove(); chatBusy = false;
    $("chatStatus").textContent = "Interviews, drafts tests · reads reports · explains topics";
    var pt = setPendingFromQuestions(d.title, questions);
    pt.subject = d.topic; pt.marksPer = d.marksPer; pt.level = d.level;
    pt.marks = totalMarksOf(questions, d.marksPer);
    pt.time = d.timed ? d.minutes : suggestedMinutes(d.count, "quick");
    pt.options = Object.assign(defaultTestOptions(), pt.options);
    pt.options.timed = !!d.timed;
    addMsg("Done — <b>" + esc(d.title) + "</b> drafted with TestCraft AI: <b>" +
      esc(typeSummary(questions)) + "</b>, " + pt.marks + " marks, " +
      (d.timed ? d.minutes + " minutes" : "untimed") + ", " + esc(d.level) +
      " level. Set this test's options below, then publish when ready." +
      pendingTestCard(pt));
  }).catch(function (err) {
    typing.remove(); chatBusy = false;
    $("chatStatus").textContent = "Interviews, drafts tests · reads reports · explains topics";
    addMsg("TestCraft AI is busy just now, so I drafted this with " +
      "<b>Smart Draft (offline templates)</b> — check every question.");
    interview = { data: d, step: 99 };
    tcFinishInterview();
  });
};
/* Assistant chat: explanations go to backend AI when signed in;
   test requests, reports and product answers stay local (real data). */
var tcContinueReply = continueReply;
continueReply = function (text) {
  if (!tcFbUser || interview || chatBusy) {
    tcContinueReply(text);
    return;
  }
  var t = String(text || "").toLowerCase();
  if (_parseTestRequest(text) ||
      /\b(make|create|build|generate|draft|banao)\b.*\b(test|quiz|paper)\b/.test(t) ||
      /weak|report|result|performance|average|share|link|whatsapp|cheat|secure|price|pricing|student/.test(t)) {
    tcContinueReply(text);
    return;
  }
  chatBusy = true;
  $("chatStatus").textContent = "TestCraft AI is replying…";
  var typing = addMsg('<span class="typing-dots"><i></i><i></i><i></i></span>');
  tcChatHistory.push({ role: "user", text: String(text).slice(0, 4000) });
  tcFetch("/api/ai-chat/generate", {
    method: "POST",
    body: { messages: tcChatHistory.slice(-20) }
  }).then(function (r) {
    typing.remove(); chatBusy = false;
    $("chatStatus").textContent = "Builds tests · reads reports · explains topics";
    if (r.ok && r.data && r.data.type === "chat" && r.data.reply) {
      tcChatHistory.push({ role: "assistant", text: String(r.data.reply).slice(0, 4000) });
      addMsg(formatGeminiChatText(r.data.reply));
      return;
    }
    if (r.ok && r.data && Array.isArray(r.data.questions)) {
      var questions = r.data.questions.map(function (q) {
        var mapped = tcQuestionFromServer(q, r.data.subject);
        delete mapped.serverQid; mapped.serverOptionIds = [];
        return mapped;
      });
      var pt = setPendingFromQuestions(r.data.title || "Draft test", questions);
      pt.subject = r.data.subject || "";
      addMsg("Done — drafted with TestCraft AI: <b>" +
        esc(typeSummary(questions)) + "</b>. Set this test's options below, " +
        "then publish when ready." + pendingTestCard(pt));
      return;
    }
    /* AI busy ho to band error nahi — local jawab se kaam chale. */
    tcChatHistory.pop();
    addMsg(botAnswer(text));
  }).catch(function () {
    typing.remove(); chatBusy = false;
    $("chatStatus").textContent = "Builds tests · reads reports · explains topics";
    tcChatHistory.pop();
    addMsg(botAnswer(text));
  });
};

/* ---------- copy: real account wording in dynamic strings ---------- */
var tcToast = toast;
toast = function (msg, undoFn) {
  /* Tab switch / screenshot ka note student ko kabhi na dikhe:
     test direct running rehta hai, note sirf teacher ke live
     monitor mein jata hai (Abdullah, 21 Dec 2026). */
  if (/tab switch|screenshot attempt|question is hidden|timer kept running/i
      .test(String(msg || ""))) return;
  var map = {
    "Create your browser profile to open your dashboard":
      "Sign in to open your dashboard",
    "Browser profile created — saved in this browser, not on a server":
      "Account created — welcome to TestCraft AI",
    "Welcome back — your browser profile is open": "Signed in successfully",
    "Profile closed — your tests and results stay saved in this browser":
      "Signed out",
    "No attempts in this browser yet — nothing to export":
      "No attempts yet — nothing to export",
    "That submission's paper is not stored in this browser":
      "That submission's paper could not be loaded"
  };
  if (map[msg]) msg = map[msg];
  msg = String(msg);
  /* Raw technical error toast mein kabhi na aaye. */
    if (/resource_exhausted|quota (finished|exceeded)|firestore|firebaseerror|failed to fetch|networkerror|typeerror|referenceerror|http \d{3}|auth\/[a-z-]+|generativelanguage|\bundefined\b|null%/.test(msg.toLowerCase()))
    msg = tcFriendlyErrorText(msg, 500);
  msg = msg
    .replace(/^Settings saved in this browser/, "Settings saved")
    .replace("Result saved under this test in this browser — email reports need the live site account",
      "Result saved under this test")
    .replace("will show on your submitted paper in this browser",
      "will show on your submitted paper")
    .replace("paste its access code after signing in", "check the link and try again")
    .replace("publish a test to get its sealed access code",
      "publish a test to get its student link");
  tcToast(msg, undoFn);
};
checkingCode = function (t) { return liveLink(t.slug); };
copyModalCode = function () {
  if (modalTest) copyText(liveLink(modalTest.slug), "Test link copied");
};
copyCheckingCode = function (slug) { copyText(liveLink(slug), "Test link copied"); };
var tcRenderDash = renderDash;
renderDash = function () {
  tcRenderDash();
  var note = document.querySelector("#dashCards .launch-note");
  if (note) note.innerHTML = "<b>No tests of your own yet.</b> Build your first paper " +
    "with the Builder, publish it, and share its link with your class. " +
    "Your work is saved to your account." +
    '<br><button class="btn grad" style="margin-top:16px" data-act="startNewTest">+ New test</button>';
};
var tcOpenAudience = openAudience;
openAudience = function (slug, keepScroll) {
  /* Re-rendering the detail page (hydrate, options change) reset
     the monitor to the local "No student is attempting" placeholder
     until the next poll — the student appeared to come and go.
     Keep the last server monitor paint across the re-render. */
  var prevMon = $("detailMonitor");
  var prevMonHTML = prevMon && prevMon.innerHTML.indexOf("tc-mon-") > -1
    ? prevMon.innerHTML : null;
  tcOpenAudience(slug, keepScroll);
  if (prevMonHTML && $("detailMonitor"))
    $("detailMonitor").innerHTML = prevMonHTML;
  var t = findTest(slug);
  if (!t) return;
  if ($("detailCheckCode"))
    $("detailCheckCode").value = t.live ? liveLink(t.slug)
      : "Publish this draft to generate its link.";
  var empty = document.querySelector("#detailAudience .empty");
  if (empty) empty.textContent = "No attempts yet. Share the test link with your " +
    "class — marked attempts will appear here, under this test only.";
  tcRenderLiveMonitor(slug);
  if (tcMonitorTimer) clearInterval(tcMonitorTimer);
  tcMonitorTimer = setInterval(function () {
    if (!$("view-testdetail").classList.contains("on")) {
      clearInterval(tcMonitorTimer); tcMonitorTimer = null; return;
    }
    tcRenderLiveMonitor(slug);
  }, 3000);
};
var tcLiveMonitorHTML = liveMonitorHTML;
liveMonitorHTML = function (slug) {
  return tcLiveMonitorHTML(slug)
    .replace("This device only — students on other phones are monitored through the live site, not this page.",
      "Submitted attempts from every device appear here; refresh for the latest.")
    .replace("No attempt is running in this browser right now.",
      "No attempt is running on this device right now.")
    .replace(" submitted here", " submitted");
};
var tcLiveRankText = liveRankText;
liveRankText = function () {
  return tcLiveRankText().replace(" in this browser", "");
};
var tcBotAnswer = botAnswer;
botAnswer = function (raw) {
  return tcBotAnswer(raw)
    .replace(/<b>access code<\/b>/g, "<b>test link</b>")
    .replace(/access code/g, "test link")
    /* purani browser-only copy build_index ki dynamic replacements
       se pehle hi saaf ho jati hai; yahan sirf bachi-khuchi safai hai */
    .replace(/no attempts in this browser yet/g, "no attempts yet")
    .replace(/attempts submitted in this browser/g, "submitted attempts")
    .replace(/attempted a test in this browser/g, "attempted a test")
    .replace("Open a test link as a student, submit an attempt here, and Results will show the real average and weak topics from it.",
      "Share a test link with your class and Results will show the real average and weak topics as students submit.")
    .replace("Share a test link, submit an attempt here, and submissions will appear under Students.",
      "Share a test link and submissions will appear under Students as students submit.");
};
var tcGeminiChatPrompt = geminiChatPrompt;
geminiChatPrompt = function (text) {
  return tcGeminiChatPrompt(text)
    .replace(/Product facts you may use:[^\n]*/,
      "Product facts you may use: teachers build MCQ, true/false and theory tests; " +
      "each published test gets one student link; tests and results are saved to the " +
      "teacher's account on the server; students need no account or app; the answer " +
      "key is never sent to students.")
    .replace(/attempts in this browser/g, "submitted attempts");
};
var tcStartChat = startChat;
startChat = function () {
  if (chatStarted) return;
  chatStarted = true;
  renderPrompts();
  addMsg("Hello" + (user ? ", <b>" + esc(user.name) + "</b>" : "") +
    (workspaceName ? " · <b>" + esc(workspaceName) + "</b>" : "") +
    ". I can <b>interview you and draft a test</b>, <b>read your class report</b>, or " +
    "<b>explain a topic</b>. " +
    (tcFbUser || ownGeminiKey() ? "Real AI runs on your TestCraft account."
      : "Sign in to use TestCraft AI on your account.") +
    " Tap a suggestion below, or type your own.");
};


/* Own Gemini key: current model with fallback. The duplicate's
   hardcoded gemini-2.5-flash is deprecated for new keys and its
   thinkingBudget field is rejected by newer models, which made a
   good key look invalid. */
GEMINI_MODEL = "gemini-3.5-flash-lite";
var tcGeminiModels = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite",
  "gemini-2.5-flash"];
geminiGenerate = async function (prompt, options) {
  options = options || {};
  var key = options.key || ownGeminiKey();
  if (!key) throw geminiError("invalid", "No Gemini API key is attached.");
  var lastErr = null;
  for (var m = 0; m < tcGeminiModels.length; m++) {
    var controller = window.AbortController ? new AbortController() : null;
    var timer = controller
      ? setTimeout(function () { controller.abort(); }, options.timeout || 45000)
      : null;
    var response;
    try {
      response = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/" +
        tcGeminiModels[m] + ":generateContent", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: options.temperature === undefined ? 0.6 : options.temperature,
              maxOutputTokens: options.maxTokens || 1200,
              responseMimeType: options.json ? "application/json" : "text/plain"
            }
          }),
          signal: controller ? controller.signal : undefined
        });
    } catch (e) {
      throw geminiError("network", "Could not reach Google Gemini.");
    } finally {
      if (timer) clearTimeout(timer);
    }
    var data = null;
    try { data = await response.json(); } catch (e) {}
    if (response.ok) {
      if (data && data.promptFeedback && data.promptFeedback.blockReason)
        throw geminiError("blocked", "Gemini blocked the request.");
      var candidate = data && data.candidates && data.candidates[0];
      var parts = candidate && candidate.content && candidate.content.parts;
      var text = Array.isArray(parts)
        ? parts.map(function (x) { return x && x.text ? x.text : ""; }).join("").trim()
        : "";
      if (!text) throw geminiError("parse", "Gemini returned an empty result.");
      return text;
    }
    var status = (data && data.error && data.error.status) || "";
    var msg = (data && data.error && data.error.message) || "";
    if (response.status === 404 || status === "NOT_FOUND") {
      lastErr = geminiError("unknown",
        "The AI model is not available just now — please try again later.");
      continue; /* try the next model */
    }
    if (response.status === 429 || status === "RESOURCE_EXHAUSTED")
      throw geminiError("quota", "AI is busy just now.");
    if (status === "API_KEY_INVALID" || /api key not valid/i.test(msg))
      throw geminiError("invalid", "Gemini API key was not accepted.");
    if (response.status === 401 || response.status === 403)
      throw geminiError("invalid",
        "Google refused this key — check it in Settings and try again.");
    throw geminiError("unknown",
      "The AI request could not finish — please try again in a moment.");
  }
  throw lastErr || geminiError("unknown", "Gemini model was not available for this key.");
};

/* ---------- logo reveal (every refresh, never on student links) ----------
   Abdullah: har refresh par logo aaye, oopar jaye, phir site khule.
   Student test links never get it — bachcha test dene aaya hai. */
function tcLogoReveal() {
  try {
    var params = new URLSearchParams(window.location.search);
    if (params.has("test") || params.has("d") ||
        /\/test\//.test(window.location.pathname) ||
        (typeof tcHasStudentLink === "function" && tcHasStudentLink())) return;
    if (window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    var el = document.createElement("div");
    el.className = "tc-logo-reveal";
    el.setAttribute("aria-hidden", "true");
    el.innerHTML = '<div class="tc-logo-reveal-inner">' +
      '<svg class="tc-logo-reveal-mark" width="96" height="96" viewBox="0 0 100 100" ' +
      'xmlns="http://www.w3.org/2000/svg"><path d="M4 29 L97 3 L40 38 L43 97 L26 45 Z" ' +
      'fill="#0a1512"/><circle cx="80" cy="80" r="11" fill="#0e7a5f"/></svg>' +
      '<div class="tc-logo-reveal-word">TestCraft <span>AI</span></div></div>';
    document.body.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 2000);
  } catch (e) {}
}

/* ---------- draft / attempt persistence ----------
   The guard blocks the duplicate's whole-state key (account data must
   come from the server), but an unsaved Builder draft and an
   in-progress student attempt are device-local by nature, so the
   bridge keeps those two under its own keys. */
var TC_DRAFT_KEY = "testcraft-builder-draft-v1";
var TC_ATTEMPT_KEY = "testcraft-student-attempt-v1";
function tcPersistLocal() {
  try {
    if (!editingTestId && draft && draft.length) {
      var fields = {};
      ["bTitle", "bSubject", "bInstructions", "bMarks", "bTime", "bLevel",
       "bPrompt", "bCount", "bGenMode", "bNotes"].forEach(function (id) {
        if ($(id)) fields[id] = $(id).value;
      });
      window.localStorage.setItem(TC_DRAFT_KEY, JSON.stringify({
        draft: draft, builderOptions: builderOptions, fields: fields,
        genType: genType, savedAt: Date.now()
      }));
    } else if (!editingTestId) {
      window.localStorage.removeItem(TC_DRAFT_KEY);
    }
  } catch (e) {}
  try {
    if (attempt && !attempt.submitted)
      window.localStorage.setItem(TC_ATTEMPT_KEY, JSON.stringify(attempt));
    else
      window.localStorage.removeItem(TC_ATTEMPT_KEY);
  } catch (e) {}
}
function tcRestoreLocal() {
  try {
    var rawDraft = window.localStorage.getItem(TC_DRAFT_KEY);
    if (rawDraft) {
      var d = JSON.parse(rawDraft);
      if (d && Array.isArray(d.draft) && d.draft.length &&
          Date.now() - (d.savedAt || 0) < 7 * 24 * 3600 * 1000) {
        draft = d.draft;
        if (d.builderOptions)
          builderOptions = Object.assign(defaultTestOptions(), d.builderOptions);
        if (d.fields) Object.keys(d.fields).forEach(function (id) {
          if ($(id) && typeof d.fields[id] === "string") $(id).value = d.fields[id];
        });
        if (d.genType) setGenType(d.genType);
      }
    }
  } catch (e) {}
  try {
    var rawAttempt = window.localStorage.getItem(TC_ATTEMPT_KEY);
    if (rawAttempt) {
      var a = JSON.parse(rawAttempt);
      if (a && Array.isArray(a.qs) && a.qs.length && !a.submitted) {
        attempt = a;
        if (attempt.deadlineAt)
          attempt.left = Math.max(0, Math.round((attempt.deadlineAt - Date.now()) / 1000));
      }
    }
  } catch (e) {}
}
setInterval(tcPersistLocal, 3000);
window.addEventListener("beforeunload", tcPersistLocal);

/* ---------- line breaks: notes ki line, test ki line ----------
   Jahan notes mein line khatam hoti hai, test mein bhi wahi break
   rahe — sawal, options, model answer sab mein. Teen raaste band
   kiye hain jahan line jud/gir jati thi:
   1. Extract parser sawal/option/model ki agli lines gira deta tha.
   2. PDF upload saare lafz space se jod deta tha (line khatam).
   3. Apni Gemini key wale prompt mein line-break ka hukm nahi tha. */
extractQuestions = function (notes, topic, marksPer) {
  marksPer = Math.min(10, Math.max(1, +marksPer || 2));
  var lines = String(notes || "").replace(/\r\n?/g, "\n").split("\n")
    .map(function (x) { return x.trim(); });
  var out = [], cur = null;
  function finish() {
    if (!cur) return;
    if (cur.opts.length >= 2) {
      var isTf = cur.opts.length === 2 && /true/i.test(cur.opts[0]) &&
        /false/i.test(cur.opts[1]);
      var item = { type: isTf ? "true_false" : "mcq", q: cur.q,
        opts: isTf ? ["True", "False"] : cur.opts.slice(0, 6),
        marks: marksPer, topic: topic };
      var foundKeys = isTf
        ? (cur.keys.length ? [cur.keys[0] === 1 ? 1 : 0]
          : (cur.tfKey !== undefined ? [cur.tfKey] : []))
        : cur.keys.filter(function (k) { return k < item.opts.length; });
      setCorrectKeys(item, foundKeys);
      if (!foundKeys.length) item.answerMissing = true;
      out.push(item);
    } else if (cur.tfKey !== undefined) {
      out.push({ type: "true_false", q: cur.q, opts: ["True", "False"],
        key: cur.tfKey, keys: [cur.tfKey], marks: marksPer, topic: topic });
    } else {
      out.push({ type: "theory", q: cur.q, opts: [], key: -1, keys: [],
        marks: Math.max(5, marksPer * 2), topic: topic,
        modelAnswer: cur.model || "", modelMissing: !cur.model });
    }
    cur = null;
  }
  lines.forEach(function (line) {
    if (!line) return;
    var opt = line.match(/^[A-F][.)]\s*(.+)$/i);
    var ans = line.match(/^(?:answers?|ans|correct)\s*[:\-]\s*(.+)$/i);
    var model = line.match(/^model answer\s*[:\-]\s*(.*)$/i);
    var numbered = line.match(/^(?:q\.?\s*)?\d+[.)]\s*(.+)$/i);
    if (cur && opt && cur.opts.length < 6 && !cur.model) {
      cur.opts.push(opt[1].trim()); cur.lastOpt = cur.opts.length - 1;
      return;
    }
    if (cur && ans) {
      var a = ans[1].trim();
      if (/^[A-F](?:\s*[,/&+]\s*[A-F])*$|^[A-F]{2,6}$/i.test(a)) {
        cur.keys = a.toUpperCase().replace(/[^A-F]/g, "").split("")
          .map(function (ch) { return "ABCDEF".indexOf(ch); });
      } else if (/^true$/i.test(a)) cur.tfKey = 0;
      else if (/^false$/i.test(a)) cur.tfKey = 1;
      else {
        var found = cur.opts.findIndex(function (o) {
          return o.toLowerCase() === a.toLowerCase();
        });
        if (found > -1) cur.keys = [found];
      }
      return;
    }
    if (cur && model) {
      cur.model = model[1].trim();
      cur.inModel = true;
      return;
    }
    if (numbered) {
      finish();
      cur = { q: numbered[1].trim(), opts: [], keys: [], lastOpt: -1 };
      return;
    }
    if (!cur) {
      if (/\?$/.test(line))
        cur = { q: line, opts: [], keys: [], lastOpt: -1 };
      return;
    }
    /* Unnumbered next question after a complete option set. */
    if (cur.opts.length >= 2 && /\?$/.test(line) && line.length > 15) {
      finish();
      cur = { q: line, opts: [], keys: [], lastOpt: -1 };
      return;
    }
    /* Continuation line: it belongs to whatever came just before it,
       on its own line — never dropped, never joined with a space. */
    if (cur.inModel || cur.model) {
      cur.model = cur.model ? cur.model + "\n" + line : line;
      cur.inModel = true;
    } else if (cur.opts.length && cur.lastOpt > -1) {
      cur.opts[cur.lastOpt] += "\n" + line;
    } else if (/\?$/.test(cur.q) && line.length > 30 && !cur.opts.length &&
        /\.\s*$/.test(line)) {
      cur.model = line; cur.inModel = true;
    } else {
      cur.q += "\n" + line;
    }
  });
  finish();
  return out.slice(0, 50);
};

/* PDF notes: pdf.js har line ke aakhir par hasEOL deta hai — wahi
   break notes box tak jaye, saare lafz ek line mein na judein. */
var tcReadNotesFile = readNotesFile;
readNotesFile = function (input) {
  var f = input.files && input.files[0];
  if (!f || !/\.pdf$/i.test(f.name)) { tcReadNotesFile(input); return; }
  $("fileNote").textContent = "Reading " + f.name + "…";
  loadScriptOnce("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js")
    .then(function () {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
      return f.arrayBuffer();
    })
    .then(function (buf) { return window.pdfjsLib.getDocument({ data: buf }).promise; })
    .then(function (doc) {
      var chain = Promise.resolve("");
      for (var i = 1; i <= Math.min(doc.numPages, 40); i++) {
        (function (pageNo) {
          chain = chain.then(function (acc) {
            return doc.getPage(pageNo)
              .then(function (page) { return page.getTextContent(); })
              .then(function (tc) {
                var pageText = (tc.items || []).map(function (it) {
                  return String(it.str || "") + (it.hasEOL ? "\n" : " ");
                }).join("");
                return acc + (acc ? "\n" : "") + pageText;
              });
          });
        })(i);
      }
      return chain;
    })
    .then(function (t) {
      var words = String(t || "").trim().split(/\s+/).filter(Boolean).length;
      if (words >= 12) { setNotesFromFile(t, f.name); return; }
      /* Scanned PDF: purana OCR raasta hi chalega. */
      tcReadNotesFile(input);
    })
    .catch(function () { tcReadNotesFile(input); });
};

/* Apni Gemini key: prompt mein line-break ka hukm lazmi jaye. */
var tcGeminiGenerate = geminiGenerate;
geminiGenerate = function (prompt, options) {
  if (typeof prompt === "string" &&
      prompt.indexOf("creating a school/academy test paper") > -1 &&
      prompt.indexOf("LINE BREAKS") === -1) {
    prompt += "\n\nLINE BREAKS ARE PART OF THE QUESTION: where a line ends " +
      "in the notes (lists, tables, multi-line statements, worked steps, " +
      "journal entries, calculations), keep that exact line break inside " +
      "\"q\", every option and \"modelAnswer\" using a newline character " +
      "(\\n in the JSON string). Never join separate source lines into " +
      "one running line, and never flatten a list/table into a sentence.";
  }
  return tcGeminiGenerate(prompt, options);
};

/* ---------- bridge init (duplicate init calls run right after) ---------- */
tests = [];
activity = [];
user = null;
syncNav();
tcRestoreLocal();
tcLogoReveal();
tcInitAuth();
if (tcAuth) {
  var tcGreetingReset = false;
  tcAuth.onAuthStateChanged(function (fbUser) {
    if (fbUser && !tcGreetingReset) {
      tcGreetingReset = true;
      chatStarted = false;
      $("chatMsgs").innerHTML = "";
      startChat();
    }
  });
}

/* Email-preference switches that could never send email are removed;
   the weak-topic alert switch stays because it really flags topics. */
["published", "reports"].forEach(function (key) {
  var b = document.querySelector('[data-notify="' + key + '"]');
  if (b) { var row = b.closest(".switch-row"); if (row) row.remove(); }
  if (typeof notificationPrefs !== "undefined") notificationPrefs[key] = false;
});
var tcNotifyHint = document.querySelector("#view-settings .panel .hint:last-child");

/* Screenshot keys cannot be blocked by any website (the operating
   system owns them), but in secure mode the attempt is noted and
   the teacher's live monitor gets the alert immediately. */
document.addEventListener("keyup", function (e) {
  if (!attempt || attempt.submitted || !attempt.secure) return;
  if (!$("view-take").classList.contains("on")) return;
  if (e.key === "PrintScreen" || (e.metaKey && e.shiftKey &&
      ["3", "4", "5"].indexOf(e.key) > -1)) {
    attempt.tabSwitches = (attempt.tabSwitches || 0) + 1;
    /* student ko message nahi; note sirf teacher monitor mein */
    tcLivePost("/live/tab-switch", {
      studentName: attempt.studentName,
      studentIdentifier: attempt.roll || "",
      tabSwitchCount: attempt.tabSwitches
    });
  }
});
/* Honest label: this clears only the builder draft and assistant
   chat on this device, not account data. */
var tcClearBtn = document.querySelector('[data-act="clearSavedData"]');
if (tcClearBtn) tcClearBtn.textContent = "Clear draft & chat (this device)";

/* ---------- professional polish (Abdullah, 21 Dec 2026) ----------
   Browser recheck ke negative points, display-only fixes. Data ko
   haath nahi lagta: test ka asal naam server par waisa hi rehta
   hai, sirf dikhne mein capitalised hota hai. */
function tcTitleCase(title) {
  var t = String(title || "").trim();
  if (!t) return t;
  var small = { of: 1, the: 1, and: 1, for: 1, in: 1, on: 1, to: 1,
    a: 1, an: 1, or: 1, with: 1 };
  var acronyms = { mcq: "MCQ", mcqs: "MCQs", foa: "FOA", dsr: "DSR",
    bld: "BLD", qab: "QAB", bei: "BEI", icap: "ICAP", ppe: "PPE",
    ca: "CA", caf: "CAF", cfap: "CFAP", prc: "PRC", ai: "AI",
    mba: "MBA", urdu: "Urdu" };
  function capWord(w, i) {
    var m = w.match(/^([^A-Za-z0-9]*)(.*?)([^A-Za-z0-9]*)$/);
    var pre = m[1], core = m[2], post = m[3];
    if (!core) return w;
    /* hyphen wale hisse alag alag: chapter-1 -> Chapter-1 */
    if (core.indexOf("-") > -1)
      return pre + core.split("-").map(function (part, j) {
        return capWord(part, j === 0 ? i : 1);
      }).join("-") + post;
    var lw = core.toLowerCase();
    if (acronyms[lw]) return pre + acronyms[lw] + post;
    if (/^[A-Z]{2,}$/.test(core)) return w; /* MCQ, FOA waghera */
    if (/[A-Z]/.test(core.slice(1))) return w; /* teacher ki spelling */
    if (i > 0 && small[lw]) return pre + lw + post;
    return pre + lw.charAt(0).toUpperCase() + lw.slice(1) + post;
  }
  return t.split(/\s+/).map(capWord).join(" ");
}
function tcPkDate(value) {
  var d = new Date(value);
  if (isNaN(d)) return "";
  var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return d.getDate() + " " + months[d.getMonth()] + " " + d.getFullYear();
}

/* Ek hi hisaab: submissions dedupe by id, students unique
   name+roll (spaces/case normalise karke). Dashboard, Results aur
   Students sab yahi do function istemal karte hain. */
var tcAllAttempts = allAttempts;
allAttempts = function () {
  var seen = {};
  return tcAllAttempts().filter(function (x) {
    var a = x.attempt;
    var key = a.serverSubmissionId || a.id ||
      (x.test.slug + "|" + a.name + "|" + (a.roll || "") + "|" + (a.at || ""));
    if (seen[key]) return false;
    seen[key] = 1;
    return true;
  });
};
derivedStudents = function () {
  var byKey = {}, order = [];
  allAttempts().forEach(function (x) {
    var a = x.attempt;
    var nameKey = String(a.name || "").trim().toLowerCase()
      .replace(/\s+/g, " ");
    var rollKey = String(a.roll || "").trim().toLowerCase();
    var key = nameKey + "|" + rollKey;
    if (!byKey[key]) {
      byKey[key] = { name: a.name, roll: a.roll, cls: x.test.subject,
        tests: 0, totalPct: 0, provisional: 0,
        last: x.test.title + " · " + a.pct + "%",
        lastSlug: x.test.slug, lastPct: a.pct, avatar: a.avatar };
      order.push(byKey[key]);
    }
    byKey[key].tests++;
    byKey[key].totalPct += a.pct;
    if (a.provisional) byKey[key].provisional++;
  });
  order.forEach(function (st) {
    st.avg = st.tests ? Math.round(st.totalPct / st.tests) : 0;
  });
  return order;
};
function tcProvisionalAttempts() {
  return allAttempts().filter(function (x) { return x.attempt.provisional; });
}
function tcReviewBanner(id, anchor, count, where) {
  var old = $(id);
  if (!count) { if (old) old.remove(); return; }
  var text = count + (count === 1 ? " submission is" : " submissions are") +
    " under review — theory marks are held until you review " +
    (count === 1 ? "it" : "them") + where + ".";
  if (old) { old.textContent = text; return; }
  if (!anchor || !anchor.parentNode) return;
  var div = document.createElement("div");
  div.id = id;
  div.className = "tc-review-banner";
  div.setAttribute("role", "status");
  div.textContent = text;
  anchor.parentNode.insertBefore(div, anchor);
}

/* Theory shak: server ka under_review hi sach hai. Local concept
   match server se alag ho sakta hai, is liye provisional/final
   marks server wale hi dikhen. */
var tcScoreQuestion = scoreQuestion;
scoreQuestion = function (q, answer, fallback) {
  var r = tcScoreQuestion(q, answer, fallback);
  if (qType(q) !== "theory") return r;
  if (q.teacherMarks !== undefined && q.teacherMarks !== null) return r;
  if (q.tcUnderReview) {
    r.suggested = q.tcSuggestedMarks != null ? q.tcSuggestedMarks
      : (r.suggested !== undefined ? r.suggested : r.awarded);
    r.awarded = 0;
    r.provisional = true;
    r.status = "provisional";
    r.verdict = "Under review — borderline theory answer. Marks are " +
      "held until the teacher reviews it." +
      (r.suggested ? " Suggested: " + fmtMarks(r.suggested) +
        " of " + fmtMarks(r.max) + "." : "");
    return r;
  }
  if (typeof q.tcServerMarks === "number") {
    r.awarded = Math.min(r.max, Math.max(0, q.tcServerMarks));
    r.pct = r.max ? Math.round(r.awarded / r.max * 100) : 0;
    r.status = r.pct >= 70 ? "correct" : r.awarded > 0 ? "partial" : "wrong";
    delete r.provisional;
  }
  return r;
};

var tcPolishRenderQ = renderQ;
renderQ = function () {
  tcPolishRenderQ();
  if (!attempt) return;
  var title = $("takeTitle");
  if (title) title.textContent = tcTitleCase(attempt.title);
  /* Exam screen par emoji/cartoon avatar nahi — sirf naam. */
  var metaAvatar = document.querySelector("#takeMeta .meta-avatar");
  if (metaAvatar) metaAvatar.remove();
  /* MCQ ek hi jagah: count line mein hai, sawal ke saath wala
     qbadge CSS se chhupa hai; yahan bhi hata do taake do jagah
     kabhi na dikhe. */
  var badge = document.querySelector("#takeQ .qbadge");
  if (badge) badge.remove();
  /* Submit sirf aakhri sawal par dikhe, pehle sawal par Next ke
     saath galti se dabne ka khatra na rahe. */
  var submit = $("submitBtn");
  if (submit)
    submit.style.display =
      attempt.i === attempt.qs.length - 1 ? "" : "none";
  var next = $("nextBtn");
  if (next)
    next.style.display =
      attempt.i === attempt.qs.length - 1 ? "none" : "";
  /* Teacher monitor ko foran pata chale student kis sawal par hai */
  tcLiveProgressSoon();
};
var tcSaveTheory = saveTheory;
saveTheory = function (el) {
  tcSaveTheory(el);
  tcLiveProgressSoon();
};

var tcPolishOpenStudent = openStudentTest;
openStudentTest = function (t) {
  tcPolishOpenStudent(t);
  if (!t || pendingStudent !== t) return;
  if ($("stuTitle")) $("stuTitle").textContent = tcTitleCase(t.title);
  /* Subject + teacher cover par saaf dikhen (class ka field site
     mein hai hi nahi, is liye jo data hai wahi dikhta hai). */
  var o = optOf(t);
  var creator = o.showCreator ? (t.creator || (user ? user.name : "")) : "";
  var parts = [t.subject, t.cls || t.className || "",
    creator ? "By " + creator : ""].filter(Boolean);
  if ($("stuSubject") && parts.length)
    $("stuSubject").textContent = parts.join(" · ");
};

var tcPolishRenderDash = renderDash;
renderDash = function () {
  tcPolishRenderDash();
  document.querySelectorAll("#dashCards .tcard h3 button")
    .forEach(function (b) { b.textContent = tcTitleCase(b.textContent); });
  /* Card meta mein "class average —" ki jagah kuch na likho jab
     tak submissions na aayen; "null%" kabhi nahi. */
  document.querySelectorAll("#dashCards .tcard .meta")
    .forEach(function (m) {
      m.textContent = m.textContent
        .replace(" · class average —", "")
        .replace("class average null%", "class average —");
    });
  /* Recent activity mein test naam capitalised. */
  document.querySelectorAll("#dashActivity .meta")
    .forEach(function (m) {
      tests.forEach(function (t) {
        if (t.title && m.textContent.indexOf("submitted " + t.title) === 0)
          m.textContent = "submitted " + tcTitleCase(t.title) +
            m.textContent.slice(("submitted " + t.title).length);
      });
    });
  tcReviewBanner("tcDashReviewBanner", $("dashCards"),
    tcProvisionalAttempts().length, " in Results");
  /* Dashboard number wahi hisaab jo Results ka hai. Submissions
     aane tak purane cached number, warna server counts + "—". */
  if (tcFbUser && tcHydratedFor === tcFbUser.uid) {
    var cells = document.querySelectorAll("#dashStats .stat b");
    if (tcSubmissionsLoadedFor === tcFbUser.uid) {
      var stats = tcComputeDashStats();
      if (cells[0]) cells[0].textContent = stats.tests;
      if (cells[1]) cells[1].textContent = stats.attempts;
      if (cells[2])
        cells[2].textContent = stats.avg == null ? "—" : stats.avg + "%";
      if (cells[3]) cells[3].textContent = stats.open;
    } else {
      var cached = tcLoadDashStats(tcFbUser.uid);
      if (cached && cells.length) {
        cells[0].textContent = cached.tests;
        if (cells[1]) cells[1].textContent = cached.attempts;
        if (cells[2]) cells[2].textContent =
          cached.avg != null ? cached.avg + "%" : "—";
        if (cells[3]) cells[3].textContent = cached.open;
      } else if (cells[2]) {
        cells[2].textContent = "—";
      }
    }
  }
};

var tcPolishRenderAnalytics = renderAnalytics;
renderAnalytics = function () {
  tcPolishRenderAnalytics();
  document.querySelectorAll("#anaAttempts .meta").forEach(function (m) {
    tests.forEach(function (t) {
      if (t.title && m.textContent.indexOf(t.title + " ·") === 0)
        m.textContent = tcTitleCase(t.title) +
          m.textContent.slice(t.title.length);
    });
  });
  /* Results ke number dashboard wale hisaab se hi. */
  var stats = tcComputeDashStats();
  var cells = document.querySelectorAll("#anaStats .stat b");
  if (cells[0]) cells[0].textContent = stats.attempts;
  if (cells[1]) cells[1].textContent = stats.students;
  if (cells[2])
    cells[2].textContent = stats.avg == null ? "—" : stats.avg + "%";
  tcReviewBanner("tcAnaReviewBanner", $("anaAttempts"),
    tcProvisionalAttempts().length, " below");
};

var tcPolishRenderStudents = renderStudents;
renderStudents = function () {
  tcPolishRenderStudents();
  document.querySelectorAll("#stuList .meta").forEach(function (m) {
    tests.forEach(function (t) {
      var needle = "Last: " + t.title + " ·";
      var at = m.textContent.indexOf(needle);
      if (t.title && at > -1)
        m.textContent = m.textContent.slice(0, at) +
          "Last: " + tcTitleCase(t.title) + " ·" +
          m.textContent.slice(at + needle.length);
    });
  });
  tcReviewBanner("tcStuReviewBanner", $("stuList"),
    tcProvisionalAttempts().length, " in Results");
};

var tcPolishOpenAudience = openAudience;
openAudience = function (slug, keepScroll) {
  tcPolishOpenAudience(slug, keepScroll);
  var t = findTest(slug);
  if (!t) return;
  if ($("detailTitle"))
    $("detailTitle").textContent = tcTitleCase(t.title);
  /* Is test ki under-review submissions saaf badge ke saath. */
  var rows = document.querySelectorAll("#detailAudience .srow");
  (t.attemptLog || []).forEach(function (a, i) {
    if (!a.provisional || !rows[i]) return;
    var meta = rows[i].querySelector(".meta");
    if (meta && !meta.querySelector(".tc-review-badge")) {
      var badge = document.createElement("span");
      badge.className = "tc-review-badge";
      badge.textContent = "Under review";
      meta.appendChild(badge);
    }
  });
  var pending = (t.attemptLog || []).filter(function (a) {
    return a.provisional;
  }).length;
  tcReviewBanner("tcDetailReviewBanner", $("detailAudience"), pending,
    " — tap the student to review");
};

var tcPolishOpenPaper = openPaper;
openPaper = function (arg) {
  tcPolishOpenPaper(arg);
  if ($("paperTitle") && paperState && paperState.reportTitle)
    $("paperTitle").textContent = tcTitleCase(paperState.reportTitle);
  var entry = (typeof currentPaperAttempt !== "undefined")
    ? currentPaperAttempt : null;
  if (entry && entry.provisional && $("paperVerdict") &&
      !$("paperVerdict").querySelector(".tc-review-badge")) {
    var badge = document.createElement("span");
    badge.className = "tc-review-badge";
    badge.textContent = "Under review — theory marks held";
    $("paperVerdict").appendChild(badge);
  }
};

var tcPolishShowLinkModal = showLinkModal;
showLinkModal = function (t) {
  tcPolishShowLinkModal(t);
  if (t && $("modalTitle"))
    $("modalTitle").textContent = tcTitleCase(t.title);
};

var tcPolishSyncResumeBar = syncResumeBar;
syncResumeBar = function () {
  tcPolishSyncResumeBar();
  if (attempt && $("resumeTitle"))
    $("resumeTitle").textContent =
      "Test in progress — " + tcTitleCase(attempt.title);
};

/* Result screen par bhi test naam capitalised. */
function tcTitleCaseResult() {
  if (!attempt) return;
  if ($("resTitle")) $("resTitle").textContent = tcTitleCase(attempt.title);
  var span = document.querySelector("#resIdentity span");
  if (span && span.textContent.indexOf(attempt.title) === 0)
    span.textContent = tcTitleCase(attempt.title) +
      span.textContent.slice(attempt.title.length);
}
var tcPolishSubmitTest = submitTest;
submitTest = function (auto) {
  var out = tcPolishSubmitTest(auto);
  tcTitleCaseResult();
  /* Server marking ke baad result dobara render hota hai. */
  setTimeout(tcTitleCaseResult, 600);
  setTimeout(tcTitleCaseResult, 1600);
  return out;
};

/* Assistant chat card mein test naam capitalised (sirf jab card
   asal test ka ho, aam heading na badle). */
var tcPolishAddMsg = addMsg;
addMsg = function (html, me) {
  var el = tcPolishAddMsg(html, me);
  try {
    var titles = tests.map(function (t) { return t.title; });
    if (pendingTest) titles.push(pendingTest.title);
    Object.keys(pendingTests || {}).forEach(function (k) {
      if (pendingTests[k]) titles.push(pendingTests[k].title);
    });
    (el || document).querySelectorAll(".chat-card h4").forEach(function (h) {
      if (titles.indexOf(h.textContent) > -1)
        h.textContent = tcTitleCase(h.textContent);
    });
  } catch (e) {}
  return el;
};

/* Builder mein Publish neeche sticky bar mein hamesha mile, sirf
   oopar scroll karke na dhoondhna pare. Bar fields na dhake —
   is ke liye CSS mein builder ko padding-bottom di hai. */
var tcPolishSyncBuilderBar = syncBuilderBar;
syncBuilderBar = function () {
  tcPolishSyncBuilderBar();
  var bar = $("builderBar");
  if (!bar || !$("view-builder").classList.contains("on")) return;
  bar.hidden = false;
  var btn = $("builderBarBtn"), pub = $("publishBtn");
  if (btn && pub) btn.disabled = pub.disabled;
  var text = $("builderBarText");
  if (text && typeof draft !== "undefined")
    text.textContent = draft.length +
      (draft.length === 1 ? " question" : " questions") + " in this test";
};
var tcPolishGo = go;
go = function (v) {
  var out = tcPolishGo(v);
  if (v === "builder") syncBuilderBar();
  return out;
};
