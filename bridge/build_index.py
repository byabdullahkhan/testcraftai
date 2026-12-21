#!/usr/bin/env python3
"""Generate the real site's index.html from the duplicate + bridge.

Duplicate source (kept untouched):
  ~/workspace/your_files/testcraft-duplicate-site/testcraft-duplicate-site.html
Bridge sources: bridge/guard.js (before main script), bridge/bridge.js
(inside main script, after every duplicate wrapper, before its init).
Static copy that claimed "browser only" is updated to the real account;
layout, pages and colours are the duplicate's, unchanged.
"""
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
DUP = pathlib.Path.home() / "workspace/your_files/testcraft-duplicate-site/testcraft-duplicate-site.html"

STATIC_REPLACEMENTS = [
    # --- head / meta ---
    ("This browser version keeps data in this browser; students need no account or app.",
     "Your tests and results are saved to your account; students need no account or app."),
    ("share its access code, and read marked, topic-wise results from attempts in this browser.",
     "share one link, and read marked, topic-wise results as students submit."),
    ('<meta name="twitter:card" content="summary">',
     '<meta name="twitter:card" content="summary_large_image">\n'
     '<meta property="og:image" content="https://testcraftai.online/logo-bordered.png">\n'
     '<meta name="twitter:image" content="https://testcraftai.online/logo-bordered.png">\n'
     '<meta name="google-site-verification" content="kKKLEstspOuPUSfPPUkJsNBrLHrLzaiZAY8lJoBk5Dw">\n'
     '<link rel="apple-touch-icon" href="/apple-touch-icon.png">\n'
     '<link rel="manifest" href="/site.webmanifest">'),
    # tab logo: borderless dart only — no white box, no border
    # (the bordered logo stays on og:image, the outside/Google logo)
    ('<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 100 100\'%3E%3Crect width=\'100\' height=\'100\' fill=\'white\'/%3E%3Cpath d=\'M4 29 L97 3 L40 38 L43 97 L26 45 Z\' fill=\'%230a1512\'/%3E%3Ccircle cx=\'80\' cy=\'80\' r=\'11\' fill=\'%230e7a5f\'/%3E%3C/svg%3E">',
     '<link rel="icon" type="image/svg+xml" href="/favicon.svg">\n'
     '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">\n'
     '<link rel="icon" type="image/png" sizes="192x192" href="/favicon-192x192.png">'),
    # --- hero / home ---
    ("Smart Draft (offline) or your own Gemini key drafts the questions and the answer key — you check the paper, share its access code, and read the scores and weak topics from attempts in this browser.",
     "TestCraft AI drafts the questions and the answer key — you check the paper, share one link, and read the scores and weak topics as students submit."),
    ("Free for teachers · No card required · Students need no account · This version saves in this browser, not on a server",
     "Free for teachers · No card required · Students need no account · Saved to your account"),
    ('data-name="Access code, whole class"', 'data-name="One link, whole class"'),
    ("Step 2 · Share the access code", "Step 2 · Share one link"),
    ("Students paste the access code on any phone — no app, no account. The answer key stays sealed inside the code.",
     "Students open the link on any phone — no app, no account. The answer key is never sent to students."),
    ("Copy sample access code", "Copy sample link"),
    ("<h3>Share the access code</h3><p>Each test gets a link and an access code. In this browser version the short link alone does not carry a new test to another device — share the access code — it carries the paper with the answer key sealed (hashed), not readable from the code.</p>",
     "<h3>Share one link</h3><p>Each test gets one link. Send it on WhatsApp, email, or write it on the board — students open it on any phone, no account and no app needed. The answer key stays on the server, never in the link.</p>"),
    ("Objective answers are marked as soon as a student submits in this browser. You see each score, the average per topic, and which topic to reteach first. Results from other devices need the server version.",
     "Answers are marked on the server as soon as a student submits. You see each score, the average per topic, and which topic to reteach first — from every student's device."),
    ("Without your Gemini key it uses Smart Draft (offline templates); with your key, real Gemini answers.",
     "TestCraft AI answers on your account."),
    ("<li><b>Smart Draft (offline) included</b> — template drafting in Builder and Assistant, no daily limit</li>",
     "<li><b>TestCraft AI included</b> — real AI drafting in Builder and Assistant on your account</li>"),
    ("<li>For real AI questions, attach your own Gemini API key and generate on your own quota</li>",
     "<li>AI drafting in Builder and Assistant — included in your account</li>"),
    ("<li>Access-code sharing in this browser version — students need no account or app</li>",
     "<li>One-link sharing — students need no account or app</li>"),
    ("Open the access code your teacher sends, attempt on any phone, and see your result and weak topics. No account needed.",
     "Open the link your teacher sends, attempt on any phone, and see your result and weak topics. No account needed."),
    ("No. Students open the access code your teacher shares in any phone browser, attempt the test, and see their result. Nothing to install, no sign-up. In this browser version, results stay in the browser where the attempt was made; cross-device results need the server version.",
     "No. Students open the link your teacher shares in any phone browser, attempt the test, and see their result. Nothing to install, no sign-up. Their result reaches your dashboard as soon as they submit."),
    ("Smart Draft (offline) builds template questions from your material; attach your own Gemini key for real AI questions in English, Urdu or Roman Urdu. Edit anything before publishing.",
     "TestCraft AI builds questions from your material on your account. Edit anything before publishing."),
    ("<details><summary>Is Smart Draft real AI?</summary><p>No — Smart Draft is offline templates that build questions from your topic and notes, with no daily limit. For real AI generation, paste your own free Gemini API key in Settings; requests then go from your browser to Google on your quota. Writing questions manually is always free.</p></details>",
     "<details><summary>Is the AI real?</summary><p>Yes — signed-in teachers get real AI generation on their TestCraft account. Writing questions manually is always free.</p></details>"),
    ("Start with one chapter: check the questions, share the access code with your class, and read the results from attempts in this browser.",
     "Start with one chapter: check the questions, share one link with your class, and read the results as students submit."),
    ("Test papers, access-code attempts and topic-wise results for teachers and academies. This version keeps data in this browser.",
     "Test papers, one-link attempts and topic-wise results for teachers and academies. Saved to your account."),
    ('<h3>Academy <span class="chip a">Coming soon</span></h3>', '<h3>Academy</h3>'),
    ("<li>Server accounts and cross-device results for your institute (coming soon)</li>",
     "<li>Teacher accounts and cross-device results for your institute</li>"),
    # --- auth ---
    ('<h2 id="authTitle">Your browser profile</h2>', '<h2 id="authTitle">Welcome back</h2>'),
    ("This version has no server account yet. Your profile, tests and results are saved in this browser only.",
     "Sign in to your dashboard, your tests and your results."),
    ('<button class="btn wide" style="margin-top:0" data-act="signIn" data-arg="Teacher">Continue as Teacher (browser profile)</button>',
     '<button class="btn wide" style="margin-top:0;display:flex;align-items:center;justify-content:center;gap:11px;background:#fff" data-act="signIn" data-arg="google"><svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true" style="flex:none"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>Continue with Google</button>'),
    ("OR WITH YOUR NAME AND EMAIL", "OR WITH EMAIL AND PASSWORD"),
    ('New here? <button data-act="toggleAuth">Create a browser profile</button>',
     'New to TestCraft AI? <button data-act="toggleAuth">Create an account</button>'),
    # --- dashboard ---
    ("Papers you have built in this browser — open a test for its access code, options and results. Sample tests are labelled separately below.",
     "Papers saved to your account — open a test for its link, options and results."),
    ("Each test keeps its own options and results. Data is saved in this browser — clearing browser data removes it, so export a backup from Settings.",
     "Each test keeps its own options and results, saved to your account."),
    ("Paste a test link or access code to see the paper exactly as your students see it.",
     "Paste a test link to see the paper exactly as your students see it."),
    ('placeholder="Paste a test link or access code" aria-label="Paste a test link or access code"',
     'placeholder="Paste a test link" aria-label="Paste a test link"'),
    ("<li><b>Publish</b>Build a test and press Publish to get its link and access code.</li>",
     "<li><b>Publish</b>Build a test and press Publish to get its link.</li>"),
    ("<li><b>Share</b>Send the access code to your class. Warning: the code contains the paper with the answer key sealed — send it only to your students, and results return only in the browser where they attempt.</li>",
     "<li><b>Share</b>Send the link to your class on WhatsApp or write it on the board. The answer key is never in the link.</li>"),
    ("<li><b>Read results</b>Scores and weak topics from attempts in this browser appear under that test.</li>",
     "<li><b>Read results</b>Scores and weak topics appear under that test as students submit.</li>"),
    # --- builder / test detail ---
    ("Once per name and roll number in this browser. Changing name, roll or device can bypass it.",
     "Once per name and roll number, checked on the server."),
    ("In this browser version the short link alone does not carry a new test to another device. Share the <b>access code</b> — it opens the paper from <b>Dashboard → Open a test link</b>. The answer key is sealed (hashed) inside the code, not readable from it — still send it only to your students. Results come back only in the browser where a student attempts.",
     "Share this link with your class — students open it on any phone, no account or app needed. The answer key is never sent to students, and results appear here as they submit."),
    ("Full access code (for opening this paper)", "Full test link"),
    ('<label class="f" for="detailCheckCode">Access code</label>',
     '<label class="f" for="detailCheckCode">Test link</label>'),
    ('aria-label="Access code"', 'aria-label="Test link"'),
    ("Students who attempted this test in this browser, with rank, speed rank and tab switches. Tap a student to open their marked paper. Attempts from other devices need the server version.",
     "Students who attempted this test, with rank, speed rank and tab switches. Tap a student to open their marked paper."),
    ("Publish a test and hand you its access code", "Publish a test and hand you its link"),
    # --- results / students ---
    ("Scores and weak topics from attempts saved in this browser. Attempts on other devices need the server version.",
     "Scores and weak topics from every submitted attempt."),
    ("Average per topic across attempts submitted in this browser.",
     "Average per topic across submitted attempts."),
    ("Marked on submit in this browser, newest first. Tap a student to open their marked paper.",
     "Marked on submit, newest first. Tap a student to open their marked paper."),
    ("Everyone who has attempted a test in this browser, with roll numbers. Tap a student to open their latest marked paper.",
     "Everyone who has attempted your tests, with roll numbers. Tap a student to open their latest marked paper."),
    # --- settings ---
    ("Saved in this browser profile only — no server account or email is created here.",
     "Your account email. Password resets and account emails go to this inbox."),
    ("These switches save your preference in this browser. Sending email needs the server version and its mail service.",
     "These switches save your email preference on this device."),
    ("<h3>Your data in this browser</h3>", "<h3>Your data</h3>"),
    ("Tests, results, settings, profile and drafts are saved in this browser and survive reloads. They are not on a server — clearing browser data removes them. Export a backup file to keep them safe or move them to another browser.",
     "Tests and results are saved to your account on the server. Export a backup file any time, or import a backup from the earlier browser version to create those tests in your account."),
    ("<h3>Browser profile</h3>", "<h3>Your account</h3>"),
    ('Profile in this browser: <b id="setWho" style="color:var(--ink)">Teacher</b> · Free · Data saved in this browser, not on a server',
     'Signed in as: <b id="setWho" style="color:var(--ink)">Teacher</b> · Free · Data saved to your account'),
    ("Let Smart Draft (offline) or your Gemini key draft it, or write questions yourself.",
     "Let TestCraft AI draft it, or write questions yourself."),
    ("Smart Draft is offline templates; real AI needs your Gemini key.",
     "TestCraft AI generates on your account."),
    ("Ask in plain words — it interviews you step by step, then drafts. Smart Draft offline, or real Gemini with your key.",
     "Ask in plain words — it interviews you step by step, then drafts with TestCraft AI."),
    ("Without your Gemini key, replies are Smart Draft (offline templates), not real AI. Always glance over questions before students attempt them.",
     "Replies use TestCraft AI on your account. Always glance over questions before students attempt them."),
    ("Smart Draft (offline templates) works without a key and has no daily limit. Attach your own free Gemini API key for real AI generation on your own Gemini quota.",
     "TestCraft AI works on your account with a daily limit. Attach your own free Gemini API key to generate on your own Gemini quota instead."),
    # --- help ---
    ("<h3>Smart Draft &amp; your Gemini key</h3>", "<h3>TestCraft AI &amp; your Gemini key</h3>"),
    ("<li><b>Smart Draft</b> is offline templates built from your topic and notes — it is not real AI, and it has no daily limit.</li>",
     "<li><b>TestCraft AI</b> generates real questions on your account, with a daily limit shown in the Builder.</li>"),
    ("<li>For real AI questions and explanations, attach your own Gemini key from <b>Settings → My Gemini API key</b>.</li>",
     "<li>To generate on your own quota instead, attach your own Gemini key from <b>Settings → My Gemini API key</b>.</li>"),
    ("<li>Publish the test to get its link and access code. In this browser version, share the <b>access code</b> — the short link alone does not carry a new test to another device.</li>",
     "<li>Publish the test to get its link.</li>"),
    ("<li>Send the access code on WhatsApp or write it on the board. <b>Warning:</b> the code contains the paper with the answer key sealed — send it only to your students.</li>",
     "<li>Send the link on WhatsApp or write it on the board. The answer key is never in the link.</li>"),
    ("<li>Students paste the code in Dashboard → Open a test link on any phone — no account and no app. Their result is saved in that browser; cross-device results need the server version.</li>",
     "<li>Students open the link on any phone — no account and no app. Their marked result reaches your dashboard as soon as they submit.</li>"),
    ("<li>To preview the paper yourself, paste the link or access code in <b>Dashboard → Open a test link</b>.</li>",
     "<li>To preview the paper yourself, paste the link in <b>Dashboard → Open a test link</b>.</li>"),
    ("<li>Open <b>Results</b> for the picture from attempts submitted in this browser: average, topic strength and weakest topics first. It starts empty — no sample numbers — and fills from real submissions here. Attempts from students’ own devices are collected by the live site.</li>",
     "<li>Open <b>Results</b> for the picture from submitted attempts: average, topic strength and weakest topics first. It starts empty — no sample numbers — and fills from real submissions.</li>"),
    ("This browser version saves everything in this browser; server accounts, cross-device results and member emails come with the server version.",
     "Your tests and results are saved to your account, and students attempt from one link on any phone."),
    # --- legal ---
    ("<p><b>Browser profile:</b> this version has no server account and no Google sign-in. The name and email you type, your tests, attempts, results, settings and drafts are saved only in this browser on this device.</p>",
     "<p><b>Teacher account:</b> when you create an account with email and password or Google sign-in, we store your name, email and profile photo (if any) so you can sign in and manage your tests.</p>"),
    ("<p>Tests, answers and results are stored in this browser so your dashboard, marking and reports work after a reload. They are not sent to a TestCraft server in this version, and clearing browser data removes them — export a backup from Settings. The access code you share contains the paper with the answer key sealed (hashed), not readable from the code. Teachers are responsible for having permission from their school, class or students before collecting student information.</p>",
     "<p>Tests, answers and results are stored on TestCraft servers under your account so your dashboard, marking and reports work on any device. Student links never contain the answer key. Teachers are responsible for having permission from their school, class or students before collecting student information.</p>"),
    ("<p>This browser version sends no email at all — no reset links, publish emails, result reports or member updates. Email preferences in Settings are saved in this browser for the server version.</p>",
     "<p>We send account email such as password resets and, where enabled, publish and result notifications to your account email. Every member email carries an unsubscribe link.</p>"),
    ("It is not sent to TestCraft and never included in access codes, downloaded papers or reports. Smart Draft works offline without a key.",
     "It is not sent to TestCraft and never included in test links, downloaded papers or reports."),
    ("<p>Data in this version stays in this browser until you delete a test, clear browser data, or use Settings → Clear saved data. The only outside services this page may contact are Google Gemini (only with your key), and public libraries for reading PDF/Word files and OCR in your browser.</p>",
     "<p>Your data stays in your account until you delete a test or ask us to delete your account. Service providers include Google Firebase (sign-in and storage), Google Gemini (AI generation and theory marking), and our hosting and email providers.</p>"),
    ("To delete this version's data, use Settings → Clear saved data or clear your browser data.",
     "To delete your account and its data, email us from your account email."),
    ("This browser version stores data locally; anyone with access to this browser profile can open it, so protect the device.",
     "Keep your account password private; anyone signed in to your account can open your tests and results."),
    # --- link modal / secure overlay ---
    ('<label class="f" for="modalCheckCode">Access code</label>',
     '<label class="f" for="modalCheckCode">Test link</label>'),
    ("Share the access code with your class. Results appear under this test for attempts in this browser.",
     "Share this link with your class. Results appear under this test as students submit."),
    ("this switch will show on your submitted paper in this browser.",
     "this switch will show on your submitted paper."),
]

DYNAMIC_REPLACEMENTS = [
    # professional polish (Abdullah, 21 Dec 2026): one status chip,
    # correct singular/plural, positive student label at 70%+
    ('return {text:"LIVE · ALWAYS OPEN",cls:"c"};',
     'return {text:"LIVE",cls:"c"};'),
    ('(t.attempts?t.attempts+" student attempts · class average "+t.avg+"%":"No student attempts yet")',
     '(t.attempts?t.attempts+" student attempt"+(t.attempts===1?"":"s")+" · class average "+t.avg+"%":"No student attempts yet")'),
    ("st.avg>=75?\"ON TRACK\":st.avg>=60?\"WATCH\"",
     "st.avg>=70?\"ON TRACK\":st.avg>=45?\"WATCH\""),
    ("(st.avg>=75?\"c\":st.avg>=60?\"a\"",
     "(st.avg>=70?\"c\":st.avg>=45?\"a\""),
    ('stat(attempts.length,"Attempts here")+stat(studentsHere.length,"Students here")',
     'stat(attempts.length,"Attempts")+stat(studentsHere.length,"Students")'),
    ("+' attempted here · Last: '", "+' attempted · Last: '"),
    # student/teacher visible copy from the browser-only duplicate
    ("No attempts yet in this browser. Open the link as a student and submit — the marked attempt will appear here, under this test only.",
     "No attempts yet. Share the link with your class — marked attempts will appear here, under this test only."),
    ("it will show on the submitted paper in this browser",
     "it will show on your submitted paper"),
    ("Result saved under this test in this browser — email reports need the live site account",
     "Result saved under this test"),
    ("No attempt is running in this browser right now.",
     "No student is attempting right now."),
    ("<b>No students yet.</b><br>When a student submits a test in this browser, they will appear here with their roll number and average. Attempts from other devices are collected by the live site.",
     "<b>No students yet.</b><br>When a student submits one of your tests, they will appear here with their roll number and average."),
    ("No topic data yet. Submit an attempt in this browser and topic strength will be calculated from its marked answers.",
     "No topic data yet. When students submit, topic strength will be calculated from their marked answers."),
    ("<b>No attempts yet.</b><br>Open a test link as a student and submit in this browser — the marked result, average and topic weakness will appear here from that real attempt.",
     "<b>No attempts yet.</b><br>Share a test link with your class — marked results, averages and topic weaknesses will appear here as students submit."),
    ("That submission's paper is not stored in this browser",
     "That submission's paper could not be loaded"),
    ("Copy access code", "Copy test link"),
    ("Publish this draft to generate its access code.",
     "Publish this draft to generate its test link."),
    ('copyText(checkingCode(modalTest),"Access code copied")',
     'copyText(checkingCode(modalTest),"Test link copied")'),
    ("Sample reference copied — publish a test to get its sealed access code",
     "Sample reference copied — publish a test to get its link"),
    ("Paste a test link or access code first", "Paste a test link first"),
    ("That link was not recognised — paste the access code shown when the test was published",
     "That link was not recognised — paste the full test link"),
    ("That test link was not recognised — check the link your teacher sent, or paste its access code after signing in",
     "That test link was not recognised — check the link your teacher sent"),
    ("will show on your submitted paper in this browser. The timer kept running.",
     "will show on your submitted paper. The timer kept running."),
    ("publish it, and share its access code with your class. Your work is saved in this browser.",
     "publish it, and share its link with your class. Your work is saved to your account."),
    (" attempts are saved in this browser right now.",
     " attempts are saved to your account."),
    ('toast("Settings saved in this browser"', 'toast("Settings saved"'),
    ("No attempts in this browser yet — nothing to export",
     "No attempts yet — nothing to export"),
    # result score animation must count to the server percentage
    ("$(\"resArc\").style.strokeDashoffset=402-(402*pct/100);\n    var start=null;(function step(t){if(!start)start=t;var p=Math.min(1,(t-start)/1100);\n      $(\"resPct\").textContent=Math.round(pct*(1-Math.pow(1-p,3)))+\"%\";if(p<1)requestAnimationFrame(step)})(performance.now());",
     "var tcPct=(window.__tcServerPct!=null?window.__tcServerPct:pct);\n    $(\"resArc\").style.strokeDashoffset=402-(402*tcPct/100);\n    var start=null;(function step(t){if(!start)start=t;var p=Math.min(1,(t-start)/1100);\n      $(\"resPct\").textContent=Math.round(tcPct*(1-Math.pow(1-p,3)))+\"%\";if(p<1)requestAnimationFrame(step)})(performance.now());"),
]

LOGO_REVEAL_CSS = """
<style>
/* Logo reveal: logo rises, then the site shows (~1.9s, once per
   session, never on a student test link). */
.tc-logo-reveal{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;
  justify-content:center;background:#f4f5f3;pointer-events:none;
  animation:tcRevealOut .45s ease 1.45s forwards}
.tc-logo-reveal-inner{display:flex;flex-direction:column;align-items:center;gap:14px;
  animation:tcRevealRise 1.9s cubic-bezier(.22,1,.36,1) forwards}
.tc-logo-reveal-mark{animation:tcRevealMark .9s cubic-bezier(.22,1,.36,1) both}
.tc-logo-reveal-word{font-family:'Libre Franklin',sans-serif;font-weight:800;
  letter-spacing:-.02em;color:#101613;font-size:clamp(26px,6vw,40px);
  animation:tcRevealWord .7s ease .25s both}
.tc-logo-reveal-word span{color:#0c6b52}
@keyframes tcRevealMark{from{opacity:0;transform:translateY(26px) scale(.86)}
  to{opacity:1;transform:translateY(0) scale(1)}}
@keyframes tcRevealWord{from{opacity:0;transform:translateY(12px)}
  to{opacity:1;transform:translateY(0)}}
@keyframes tcRevealRise{0%,62%{transform:translateY(0)}
  100%{transform:translateY(-46vh) scale(.72)}}
@keyframes tcRevealOut{to{opacity:0;visibility:hidden}}
@media (prefers-reduced-motion:reduce){.tc-logo-reveal{display:none}}
</style>
"""

STUDENT_FACE_HEAD = """
<script>
/* Student link: the test opens straight away — the homepage never
   flashes first. Runs in <head>, before first paint. */
(function () {
  try {
    var h = (window.location.search || "") + " " + (window.location.hash || "");
    if (/[?&#]test=[a-z0-9-]+/i.test(h))
      document.documentElement.classList.add("tc-student-link");
  } catch (e) {}
})();
</script>
<style>
/* Student test face: clean and simple (Abdullah, 21 Dec 2026).
   No option chips, no avatar picking — name, roll, start. */
html.tc-student-link nav,
html.tc-student-link #view-home,
html.tc-student-link #stuBackBtn{display:none!important}
html.tc-student-link #view-student{display:block!important}
/* Start test dabate hi naam wala panel gayab — saamne sirf test
   (Abdullah, 21 Dec 2026). Result par bhi panel wapas na aaye. */
html.tc-student-link body:has(.view.on:not(#view-student):not(#view-home)) #view-student{display:none!important}
/* Test ka font: halka, balanced, parhne mein asaan — heading wala
   bold font sawal par nahi (Abdullah, 21 Dec 2026). */
#takeTitle{font-size:clamp(22px,3vw,28px);font-weight:700}
#view-take .take-q{font-family:'Source Sans 3',system-ui,sans-serif;
  font-size:clamp(18px,2.4vw,21px);font-weight:600;line-height:1.55;
  letter-spacing:0;margin-bottom:22px}
#view-take .take-opt{font-size:15.5px;font-weight:500;line-height:1.5;
  padding:16px 18px}
#view-take .take-opt .key{font-weight:700}
/* The test opens different from the website: no nav, no Sign in,
   no New test on the student cover or the attempt screen. */
body:has(#view-student.on) nav,
body:has(#view-take.on) nav{display:none!important}
#view-student .avatar-pick{display:none!important}
#view-student .stu-options{display:none!important}
.student-panel{max-width:640px;margin:34px auto 0;padding:40px 42px 34px;
  border-radius:24px}
.student-panel .chip.c{display:none}
#stuTitle{letter-spacing:-.02em;line-height:1.15}
#stuSubject{color:var(--muted);font-weight:600}
.student-stats{margin:22px 0 4px;gap:10px}
.student-stats .stat{padding:16px 14px;border-radius:16px;box-shadow:none;
  background:#f7f8f6;text-align:center;align-items:center}
#stuInstructions{color:var(--muted)}
#view-student input[type=text]{width:100%;padding:14px 16px;font-size:16px;
  border:1.5px solid var(--line);border-radius:14px;background:#fff}
#view-student input[type=text]:focus{outline:none;border-color:var(--indigo);
  box-shadow:0 0 0 3px var(--tint)}
#view-student .btn.grad.big.wide{margin-top:22px;padding:16px;font-size:17px;
  border-radius:16px}
.student-panel.tc-loading label.f,
.student-panel.tc-loading input,
.student-panel.tc-loading .btn,
.student-panel.tc-loading #stuHint,
.student-panel.tc-loading #stuNameError{display:none!important}
@media (max-width:640px){
  .student-panel{margin-top:14px;padding:28px 20px 24px;border-radius:20px}
}
</style>
"""

POLISH_CSS = """
<style>
/* Professional polish (Abdullah, 21 Dec 2026): browser check ke
   negative points — hero chhota, bold balanced, options saaf,
   timer aam rang mein, search box saaf dikhe. */
.hero{padding:40px 44px 34px}
.hero h1{font-size:clamp(34px,4vw,50px);font-weight:700;line-height:1.1;margin:16px 0 14px}
.hero p.lead{font-size:17px;line-height:1.6}
.hero-cta{margin-top:24px}
.hero-note{font-weight:600}
.scene-box{height:332px}
h1,h2,h3{font-weight:700}
.sec-head h2{font-size:clamp(27px,3.2vw,38px);font-weight:700}
.app-head h2{font-size:clamp(24px,3vw,32px);font-weight:700}
.app-head{margin-bottom:22px}
.btn{font-weight:700}
.stat b{font-size:29px;font-weight:700}
.appnav{padding:4px;margin-bottom:22px;border-radius:14px}
.appnav button{flex:none!important;font-weight:600;font-size:13.5px;
  padding:8px 15px;min-height:38px;border-radius:10px}
body .tc-admin-row{padding:11px 15px}
body .tc-admin-row .sav{position:relative}
body .tc-admin-row small{font-weight:600}
body .tc-admin-meta{font-weight:700}
/* search box hamesha khula aur saaf dikhe, sirf icon nahi */
.xsearch{width:min(340px,100%);background:#fff;border-color:var(--line2)}
.xsearch:hover{background:#fff;border-color:var(--indigo)}
.xsearch .xsearch-btn{color:var(--indigo)}
.dash-tools .xsearch input[type=search]{opacity:1;pointer-events:auto}
/* Duplicate test bhi button jaisa dikhe */
.btn.ghost[data-act="duplicateTest"]{border-color:var(--line2);
  background:#fff;color:var(--ink2);font-weight:700}
.btn.ghost[data-act="duplicateTest"]:hover{background:var(--tint);
  color:var(--indigo)}
/* student cover stat box barabar, number ek line mein */
.student-stats .stat{padding:13px 8px;gap:3px}
.student-stats .stat b{font-size:21px;white-space:nowrap}
.student-stats .stat span{font-size:12px;font-weight:600;color:var(--muted)}
#stuTitle{font-size:clamp(24px,3.4vw,32px)!important;font-weight:700!important}
/* test screen: sawal balanced, options chhote aur beech mein,
   hover select se alag, timer aam rang mein */
#takeTitle{font-size:clamp(20px,2.6vw,25px);font-weight:700}
#view-take .take-q{font-size:clamp(17px,2vw,20px);font-weight:600;
  line-height:1.55;margin-bottom:20px}
#view-take .take-q .qbadge{display:none}
#view-take .take-opt{padding:13px 16px;min-height:52px;align-items:center;
  font-size:15.5px;font-weight:500;margin-bottom:10px}
#view-take .take-opt:hover{border-color:var(--line2);background:#f7f8f6;
  transform:none;box-shadow:none}
#view-take .take-opt.sel{border-color:var(--indigo);background:var(--tint);
  box-shadow:none}
.timer{background:#f7f8f6;border-color:var(--line);color:var(--ink2)}
.timer.warn{background:#fffbeb;border-color:#fde68a;color:#92400e;
  animation:none}
@media(max-width:640px){
  .hero{padding:30px 20px 22px}
  .scene-box{height:300px}
  .xsearch{width:100%}
}
</style>
"""

CLARITY = """<script type="text/javascript">
(function(c,l,a,r,i,t,y){
  c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
  t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
  y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
})(window, document, "clarity", "script", "ypptpf1lh2");
</script>
"""


def main() -> int:
    html = DUP.read_text(encoding="utf-8")
    marker = "\n<script>\n/* Small compatibility"
    head_static, sep, rest = html.partition(marker)
    if not sep:
        print("main script marker not found", file=sys.stderr)
        return 1
    missing = []
    for old, new in STATIC_REPLACEMENTS:
        if old in head_static:
            head_static = head_static.replace(old, new)
        else:
            missing.append(old[:70])
    if missing:
        print("STATIC REPLACEMENTS NOT FOUND:", file=sys.stderr)
        for m in missing:
            print("  -", m, file=sys.stderr)
        return 1
    head_static = head_static.replace(
        "</head>", STUDENT_FACE_HEAD + POLISH_CSS + LOGO_REVEAL_CSS + CLARITY + "</head>", 1)

    guard = (ROOT / "bridge/guard.js").read_text(encoding="utf-8")
    avatars = (ROOT / "bridge/avatars.js").read_text(encoding="utf-8")
    bridge = avatars + "\n" + (ROOT / "bridge/bridge.js").read_text(encoding="utf-8")
    cfg = json.loads((ROOT / "firebase-applet-config.json").read_text(encoding="utf-8"))
    public_cfg = {k: cfg[k] for k in
                  ("apiKey", "authDomain", "projectId", "storageBucket",
                   "messagingSenderId", "appId") if cfg.get(k)}
    bridge = bridge.replace("__TC_FIREBASE_CONFIG__", json.dumps(public_cfg))

    missing_dyn = []
    for old, new in DYNAMIC_REPLACEMENTS:
        if old in rest:
            rest = rest.replace(old, new)
        else:
            missing_dyn.append(old[:70])
    if missing_dyn:
        print("DYNAMIC REPLACEMENTS NOT FOUND:", file=sys.stderr)
        for m in missing_dyn:
            print("  -", m, file=sys.stderr)
        return 1

    init_marker = "/* each setup step is isolated:"
    if init_marker not in rest:
        print("init marker not found", file=sys.stderr)
        return 1
    rest = rest.replace(
        init_marker,
        bridge.rstrip() + "\n\n" + init_marker, 1)

    firebase_cdn = (
        '<script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js"></script>\n'
        '<script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js"></script>\n'
    )
    out = (head_static + "\n<script>\n" + guard + "</script>\n" + firebase_cdn +
           "<script>\n/* Small compatibility" + rest)
    (ROOT / "index.html").write_text(out, encoding="utf-8")
    print(f"index.html written: {len(out.splitlines())} lines, {len(out)} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
