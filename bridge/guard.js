/* TestCraft real-site guard — runs BEFORE the duplicate's main script.
   The duplicate was a browser-only page: it persisted everything
   (profile, tests, results) in localStorage under one key and restored
   it on load. On the real site the account and the backend are the
   source of truth, so that key is neutralised: reads return null
   (loadState() finds nothing, sample state is not restored) and
   writes/removes are dropped (saveState() becomes a no-op).
   Every other localStorage key is untouched — Firebase Auth keeps its
   session there, and the teacher's own Gemini key (aiStore) still
   works exactly as in the duplicate. */
(function () {
  var BLOCKED = "testcraft-browser-v2";
  try {
    var proto = window.Storage && window.Storage.prototype;
    if (!proto || proto.__tcGuarded) return;
    var getItem = proto.getItem;
    var setItem = proto.setItem;
    var removeItem = proto.removeItem;
    proto.getItem = function (key) {
      if (String(key) === BLOCKED) return null;
      return getItem.apply(this, arguments);
    };
    proto.setItem = function (key) {
      if (String(key) === BLOCKED) return undefined;
      return setItem.apply(this, arguments);
    };
    proto.removeItem = function (key) {
      if (String(key) === BLOCKED) return undefined;
      return removeItem.apply(this, arguments);
    };
    proto.__tcGuarded = true;
    /* Drop any stale browser-only copy left by an earlier visit to the
       duplicate on this origin, so it can never resurface. */
    try { removeItem.call(window.localStorage, BLOCKED); } catch (e) {}
  } catch (e) { /* storage unavailable: duplicate already copes */ }
})();

/* Student link: show the test face in its loading state straight
   away, before the main script runs — never the homepage first. */
(function () {
  try {
    if (!document.documentElement.classList.contains("tc-student-link")) return;
    var panel = document.querySelector(".student-panel");
    if (panel) panel.classList.add("tc-loading");
    var title = document.getElementById("stuTitle");
    if (title) title.textContent = "Loading your test…";
    var subject = document.getElementById("stuSubject");
    if (subject) subject.textContent = "One moment — your test is opening.";
  } catch (e) {}
})();
