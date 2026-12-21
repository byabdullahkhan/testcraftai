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
import re
import subprocess
import sys
import tempfile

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
     "AI answers run on your own Gemini key, saved on your account."),
    ("<li><b>Smart Draft (offline) included</b> — template drafting in Builder and Assistant, no daily limit</li>",
     "<li><b>AI drafting on your own Gemini key</b> — Builder, Assistant and theory marking run on the key you save on your account</li>"),
    # pricing mein AI wali line sirf ek (oopar wali); doosri ek jaisi
    # line hata di (Abdullah, 21 Dec 2026 recheck)
    ("<li>For real AI questions, attach your own Gemini API key and generate on your own quota</li>",
     "<li>Manual questions always free — write your own anytime</li>"),
    ("<li>Access-code sharing in this browser version — students need no account or app</li>",
     "<li>One-link sharing — students need no account or app</li>"),
    ("Open the access code your teacher sends, attempt on any phone, and see your result and weak topics. No account needed.",
     "Open the link your teacher sends, attempt on any phone, and see your result and weak topics. No account needed."),
    ("No. Students open the access code your teacher shares in any phone browser, attempt the test, and see their result. Nothing to install, no sign-up. In this browser version, results stay in the browser where the attempt was made; cross-device results need the server version.",
     "No. Students open the link your teacher shares in any phone browser, attempt the test, and see their result. Nothing to install, no sign-up. Their result reaches your dashboard as soon as they submit."),
    ("Smart Draft (offline) builds template questions from your material; attach your own Gemini key for real AI questions in English, Urdu or Roman Urdu. Edit anything before publishing.",
     "AI builds questions from your material on your own Gemini key. Edit anything before publishing."),
    ("<details><summary>Is Smart Draft real AI?</summary><p>No — Smart Draft is offline templates that build questions from your topic and notes, with no daily limit. For real AI generation, paste your own free Gemini API key in Settings; requests then go from your browser to Google on your quota. Writing questions manually is always free.</p></details>",
     "<details><summary>Is the AI real?</summary><p>Yes — add your own free Gemini API key after sign-in and real AI generation, the assistant and theory marking run on your key, saved on your account. Smart Draft templates and manual questions work without a key, always free.</p></details>"),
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
     "Let AI draft it on your Gemini key, or write questions yourself."),
    ("Smart Draft is offline templates; real AI needs your Gemini key.",
     "AI generates on your own Gemini key."),
    ("Urdu and Roman Urdu generation runs with your Gemini key. Smart Draft (offline) keeps the language of your notes.",
     "Urdu and Roman Urdu generation runs on your Gemini key."),
    ("Ask in plain words — it interviews you step by step, then drafts. Smart Draft offline, or real Gemini with your key.",
     "Ask in plain words — it interviews you step by step, then drafts on your Gemini key."),
    ("Without your Gemini key, replies are Smart Draft (offline templates), not real AI. Always glance over questions before students attempt them.",
     "Replies use your Gemini key. Always glance over questions before students attempt them."),
    ("Smart Draft (offline templates) works without a key and has no daily limit. Attach your own free Gemini API key for real AI generation on your own Gemini quota.",
     "AI runs on your own free Gemini API key, saved on your account. Smart Draft templates work without a key."),
    ("<li>After that, AI runs on your own Gemini quota until your quota finishes. Replace or remove the key anytime in Settings.</li>",
     "<li>Key account par save rehti hai aur saare tests mein lagti hai. Key kabhi bhi Settings se badal ya hata sakte hain.</li>"),
    ('<p class="hint" id="apiKeyHint">Smart Draft works offline without a key. Add your own Gemini API key for real AI generation on your own Gemini quota.</p>',
     '<p class="hint" id="apiKeyHint">AI runs on your own Gemini key. Paste it once — it is saved on your account and used for all your tests.</p>'),
    ("<li>Paste it below and press <b id=\"apiKeyStepAction\">Attach key</b>. After that, real AI uses your Gemini quota; Smart Draft stays available offline.</li>",
     "<li>Paste it below and press <b id=\"apiKeyStepAction\">Attach key</b>. It is saved on your account; AI for all your tests then runs on your key.</li>"),
    ('<p class="hint" style="margin-top:14px">No key yet? Smart Draft (offline) and manual questions still work, with no daily limit.</p>',
     '<p class="hint" style="margin-top:14px">No key yet? Smart Draft templates and manual questions still work, always free.</p>'),
    # --- help ---
    ("<h3>Smart Draft &amp; your Gemini key</h3>", "<h3>AI on your own Gemini key</h3>"),
    ("<li><b>Smart Draft</b> is offline templates built from your topic and notes — it is not real AI, and it has no daily limit.</li>",
     "<li><b>AI generation</b> runs on your own free Gemini API key — add it after sign-in and it is saved on your account for all your tests.</li>"),
    ("<li>For real AI questions and explanations, attach your own Gemini key from <b>Settings → My Gemini API key</b>.</li>",
     "<li>Key badalni ya hatani ho to <b>Settings → My Gemini API key</b> se kar sakte hain.</li>"),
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
    # --- reference code hata diya (Abdullah, 21 Dec 2026): peeche
    # koi inaam/faida wala system nahi, dikhane ka matlab nahi ---
    ('<div class="ref-code"><span>Reference code</span><b id="detailRefCode">—</b><span>Quote this code if you contact support about this test.</span></div>',
     ''),
    ('<div class="ref-code"><span>Reference code</span><b id="modalRefCode">—</b><span>Quote this code if you contact support about this test.</span></div>',
     ''),
    # Secure overlay student ko kabhi na dikhe: tab switch karke
    # wapas aaye to test direct running mile, sawal chhupa na ho.
    # Note sirf teacher ke live monitor mein jata hai.
    ("""<div class="secure-overlay" id="secureOverlay" hidden role="alertdialog" aria-labelledby="secureOverlayTitle">
  <div>
    <h3 id="secureOverlayTitle">Test paused — tab switch noted</h3>
    <p id="secureOverlayBody">You left the test tab. The question is hidden and this switch will show on your submitted paper in this browser. The timer kept running.</p>
    <button type="button" class="btn grad big" data-act="secureResume">Back to my test</button>
  </div>
</div>""",
     '<div class="secure-overlay" id="secureOverlay" hidden></div>'),
    # --- link modal / secure overlay ---
    ('<label class="f" for="modalCheckCode">Access code</label>',
     '<label class="f" for="modalCheckCode">Test link</label>'),
    ("Share the access code with your class. Results appear under this test for attempts in this browser.",
     "Share this link with your class. Results appear under this test as students submit."),
]

DYNAMIC_REPLACEMENTS = [
    # professional polish (Abdullah, 21 Dec 2026): one status chip,
    # correct singular/plural, positive student label at 70%+
    ('return {text:"LIVE · ALWAYS OPEN",cls:"c"};',
     'return {text:"LIVE",cls:"c"};'),
    ('(t.attempts?t.attempts+" student attempts · class average "+t.avg+"%":"No student attempts yet")',
     '(t.attempts?t.attempts+" student attempt"+(t.attempts===1?"":"s")+" · class average "+(t.avg==null?"—":t.avg+"%"):"No student attempts yet")'),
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
    # --- "your Gemini key" / "in this browser version" safai ---
    # Settings ke andar apni key ka option rehta hai; banner, feature,
    # builder note aur assistant copy mein ye likhai nahi (21 Dec recheck).
    ("No questions were made from it. Paste the notes as text, upload a clearer scan, or attach your Gemini key and try again.",
     "No questions were made from it. Paste the notes as text, or upload a clearer scan and try again."),
    ("Your general AI limit is finished for today. Attach your Gemini API key to generate now, or add questions manually below.",
     "TestCraft AI is busy just now, so Smart Draft is drafting instead — check every question."),
    ('btn.textContent=aiMode==="own"?"Writing with your Gemini key…":"Smart Draft is building…";',
     'btn.textContent=aiMode==="own"?"Writing with TestCraft AI…":"Smart Draft is building…";'),
    ('"Using your Gemini API key — this request uses your own Gemini quota. "',
     '"Using your Gemini key, saved on your account. "'),
    ("Attach your own Gemini API key and I will continue this request on your Gemini quota. Manual questions still work, and general AI resets tomorrow.",
     "Smart Draft is ready instead, and manual questions always work."),
    ('<div class="chat-card"><h4>Continue with your Gemini API key</h4><p>Your key stays in this browser and is sent directly to Google Gemini.</p>',
     '<div class="chat-card"><h4>Smart Draft is ready</h4><p>Manual questions, publishing and marking work anytime.</p>'),
    ("'<div class=\"row\"><button class=\"btn primary\" data-act=\"openApiKeyModal\" data-arg=\"limit\">Add my Gemini key</button>'+",
     "'<div class=\"row\">'+"),
    ('$("chatStatus").textContent=aiMode==="own"?"Working with your Gemini key…":"Working…";',
     '$("chatStatus").textContent=aiMode==="own"?"TestCraft AI is working…":"Working…";'),
    ('addMsg("Published — <b>share the access code with your class</b>. The short link alone does not carry a new test to another device in this browser version, and the access code contains the paper with the answer key sealed (hashed), so send it only to your students. Results return in the browser where a student attempts."+',
     'addMsg("Published — <b>share this link with your class</b>. Students open it on any phone, no account or app needed, and results appear under this test as they submit."+'),
    ('toast(genLanguage+" generation needs your Gemini key — Smart Draft keeps the language of your notes")};',
     'toast(genLanguage+" generation needs your Gemini key — add it in Settings")};'),
    ("'Attach your Gemini key for real AI questions.</span></div>'+",
     "'Add your Gemini key in Settings for real AI questions.</span></div>'+"),
    ("""    }else{
      actions='<button type="button" class="btn" data-act="openApiKeyModal" data-arg="settings">'+
        (key?"Manage key":"Add my Gemini key")+'</button>';
    }""",
     """    }else{
      actions="";
    }"""),
    # (generate wrapper ka .replace oopar wali replacement se khud match ho jata hai)
    ('"Smart Draft is ready offline. Attach your Gemini key for real AI, or add questions manually below.")',
     '"TestCraft AI is busy just now, so Smart Draft is drafting instead — check every question.")'),
    ('" generation needs your Gemini key.";',
     '" generation needs your Gemini key — add it in Settings.";'),
    ('$("modalHint").textContent="Share the access code with your class — the short link alone does not carry "+',
     '$("modalHint").textContent="Share this link with your class — students open it on any phone. "+'),
    ('"a new test to another device in this browser version. Warning: the access code contains the paper "+',
     '"The answer key is never sent to students. "+'),
    ('"with the answer key sealed inside it. Send it only to your students. Results appear under this test for attempts in "+',
     '"Results appear under this test as students submit. "+'),
    ('"this browser; no email is sent.";',
     '"";'),
    ('?" Questions will be generated with <b>your Gemini key</b>."',
     '?" Questions will be generated with <b>TestCraft AI</b>."'),
    (':" Questions will be <b>Smart Draft (offline templates)</b>; attach your Gemini key for real AI."));',
     ':" Questions will be <b>Smart Draft (offline templates)</b> — sign in to use TestCraft AI."));'),
    ('(ownGeminiKey()?" (your Gemini key).":" (Smart Draft offline — check every question).")+',
     '(ownGeminiKey()?" (TestCraft AI).":" (Smart Draft offline — check every question).")+'),
    ('$("chatStatus").textContent=ownGeminiKey()?"Working with your Gemini key…":"Smart Draft is building…";',
     '$("chatStatus").textContent=ownGeminiKey()?"TestCraft AI is working…":"Smart Draft is building…";'),
    ('(ownGeminiKey()?"Real AI runs on your Gemini key."',
     '(ownGeminiKey()?"Real AI runs on your TestCraft account."'),
    (':"Without your Gemini key I use Smart Draft (offline templates), not real AI.")+',
     ':"Sign in to use TestCraft AI on your account.")+'),
    ('"</b> — it has no real AI without your Gemini key, and I will not invent an explanation. "+',
     '"</b> — sign in to use TestCraft AI for a real explanation. I will not invent one. "+'),
    ('"Attach your key in Settings for a real explanation, paste your notes on "+esc(topic)+',
     '"Paste your notes on "+esc(topic)+'),
    ("'<button class=\"btn\" data-act=\"openApiKeyModal\" data-arg=\"settings\">Add my Gemini key</button></div></div>';",
     "'</div></div>';"),
    ('"Publish a test first and share its <b>access code</b> with your class. In this browser version the short link alone does not carry a new test to another device, and the code contains the paper with the answer key sealed — send it only to your students.")',
     '"Publish a test first and it gets <b>one link</b> for your whole class. Students open it on any phone — no account and no app needed.")'),
    ('"Share the test\'s <b>access code</b> on WhatsApp or write it on the board. The answer key is sealed inside the code — still send it only to your students. Results return in the browser where a student attempts.")',
     '"Every published test gets <b>one link</b>. Send it on WhatsApp, email, or write it on the board — students open it on any phone, no account and no app needed.")'),
    ('"the Builder, access-code sharing in this browser, auto marking and topic reports")',
     '"the Builder, one-link sharing, auto marking and topic reports")'),
    ('"Product facts you may use: teachers build MCQ, true/false and theory tests; in this browser version data is saved in the browser, there is no server account, no email, and results from other devices do not reach the teacher; the access code contains the paper with the answer key sealed; Smart Draft is offline templates and real AI runs only on the teacher\'s own Gemini key; students need no account or app.");',
     '"Product facts you may use: teachers build MCQ, true/false and theory tests; each published test gets one student link; tests and results are saved to the teacher\'s account; students need no account or app; the answer key is never sent to students.");'),
    # homepage feature labels (featGrid IIFE)
    ('"Give a topic, notes, PDF, Word or image. Smart Draft offline, or real AI with your Gemini key.")',
     '"Give a topic, notes, PDF, Word or image. TestCraft AI drafts it on your account — edit anything before publishing.")'),
    ('.replace("One-link sharing","Access-code sharing")',
     ''),
    ('"Access code for WhatsApp or the classroom board in this browser version.")',
     '"One link for WhatsApp, email or the classroom board.")'),
    # --- quota system khatam (Abdullah, 21 Dec 2026): limit wali
    # likhai aur rok kahin na dikhe; AI busy ho to Smart Draft ---
    ('"><b>General AI: \'+left+\' of \'+GENERAL_AI_DAILY_LIMIT+',
     '"><b>TestCraft AI ready\'+'),
    ("' left today</b><span>'+(left>0",
     "'</b><span>'+(left>0"),
    ('"Shared TestCraft AI first. Each Builder generation or Assistant reply uses 1. Manual questions never use this limit."',
     '"Real AI on your account, whenever you need it. Manual questions are always free."'),
    ('"Your general AI limit is finished. Add your own Gemini API key to continue, or wait until tomorrow. Manual questions still work."',
     '"TestCraft AI is ready on your account. Manual questions always work."'),
    ('toast("Smart Draft (offline) has no daily limit. Manual questions, publishing and marking work anytime.");',
     'toast("Smart Draft is ready offline. Manual questions, publishing and marking work anytime.");'),
    ('chip.textContent="GENERAL AI LIMIT FINISHED";',
     'chip.textContent="TESTCRAFT AI";'),
    ('title.textContent="Add your Gemini API key to continue";',
     'title.textContent="Your Gemini API key";'),
    ('hint.textContent="Your "+GENERAL_AI_DAILY_LIMIT+" general AI uses for today are finished. Add your own Gemini API key and AI will continue on your own Gemini quota, for as long as your quota lasts.";',
     'hint.textContent="TestCraft AI is ready on your account whenever you need it. Apni key lagani ho to yahan laga sakte hain — zaroori nahi hai.";'),
    ('hint.textContent="General TestCraft AI is used first ("+left+" of "+GENERAL_AI_DAILY_LIMIT+" left today). You can attach your own Gemini API key anytime; after that, AI runs on your own Gemini quota.";',
     'hint.textContent="TestCraft AI is ready on your account whenever you need it. You can attach your own key anytime in Settings.";'),
    ('hint.textContent="AI is using your own Gemini quota. Paste a new key below to replace the attached one, check the attached key with Google, or remove it and return to Smart Draft (offline).";',
     'hint.textContent="Your key is attached. Paste a new key below to replace it, check it with Google, or remove it — TestCraft AI works on your account either way.";'),
    ('"Verified with Google · AI runs on your own Gemini quota · Key "+maskedGeminiKey(key)',
     '"Verified with Google · real AI ready · Key "+maskedGeminiKey(key)'),
    ('"Your Gemini quota looks finished · Replace the key or wait · Key "+maskedGeminiKey(key)',
     '"Your key is busy just now · TestCraft AI still works on your account · Key "+maskedGeminiKey(key)'),
    ('"AI runs on your own Gemini quota · Key "+maskedGeminiKey(key)',
     '"Real AI ready · Key "+maskedGeminiKey(key)'),
    ('title:"Your Gemini quota is finished for now"',
     'title:"AI is busy just now"'),
    ('body:"Google says this key has no Gemini quota left right now. Replace it with another key, remove it and use Smart Draft (offline), or try again after your Gemini quota resets. TestCraft has not switched you back silently."',
     'body:"Smart Draft is ready instead, so your work does not stop. Check every question before publishing."'),
    ('body:"The attached key may be wrong, deleted, or restricted. Replace it with a fresh key from Google AI Studio, or remove it and use Smart Draft (offline)."',
     'body:"The attached key may be wrong, deleted, or restricted. Smart Draft is ready instead, and TestCraft AI works on your account."'),
    ('body:"Your browser could not reach Google, so this AI request did not run. Check your internet connection and try again, replace the key, or remove it and use Smart Draft (offline)."',
     'body:"Your browser could not reach Google just now. Smart Draft is ready instead, so your work does not stop."'),
    ('"Replace the key, or remove it and use Smart Draft (offline)."',
     '"Smart Draft is ready instead."'),
    ('body:"Nothing was added. Try again, replace the key, or remove it and use Smart Draft (offline)."',
     'body:"Smart Draft is ready instead, so your work does not stop."'),
    ("'<button type=\"button\" class=\"btn ghost\" data-act=\"waitForGeneralReset\">Wait until tomorrow</button></div>';",
     "'</div>';"),
    ('"Using general AI — "+generalAiLeft()+" of "+GENERAL_AI_DAILY_LIMIT+" left today. "',
     '"Using TestCraft AI. "'),
    ('(aiMode==="own"?" Generated with your Gemini API key.":" General AI: "+generalAiLeft()+" of "+GENERAL_AI_DAILY_LIMIT+" left today.");',
     '" Generated with TestCraft AI.";'),
    ('$("genNote").textContent="No questions were added. Your general AI limit was not used.";',
     '$("genNote").textContent="Smart Draft is drafting instead — check every question.";'),
    ('"No written questions found in the notes — switch to Generate, or number your questions in the notes. This did not use your AI limit."',
     '"No written questions found in the notes — switch to Generate, or number your questions in the notes."'),
    ('addMsg("Your <b>general AI limit is finished for today</b> ("+GENERAL_AI_DAILY_LIMIT+" of "+GENERAL_AI_DAILY_LIMIT+" used). "+',
     'addMsg("TestCraft AI is <b>busy just now</b>. "+'),
    ("'<button class=\"btn\" data-act=\"waitForGeneralReset\">Wait until tomorrow</button></div></div>');",
     "'</div></div>');"),
    ('toast("Gemini API key removed — back to Smart Draft (offline, no daily limit)");',
     'toast("Key removed — TestCraft AI works on your account, and Smart Draft is ready offline");'),
    ("'Template drafting from your topic and notes — not real AI, and no daily limit. '+",
     "'Template drafting from your topic and notes — check every question. '+"),
    ('toast("Smart Draft (offline) has no daily limit — manual questions, publishing and marking work anytime.");',
     'toast("Smart Draft is ready offline — manual questions, publishing and marking work anytime.");'),
    ('.replace(/General AI:[^.]*\./,"Smart Draft has no daily limit.")',
     '.replace(/General AI:[^.]*\./,"Smart Draft is ready offline.")'),
    ('.replace("No questions were added. Your general AI limit was not used.",',
     '.replace("Smart Draft is drafting instead — check every question.",'),
    ('.replace("This did not use your AI limit.","");',
     '.replace("This did not use your AI limit.","");'),
    ("general AI is 3 uses per person per day, then the teacher may attach their own Gemini API key in Settings; manual questions never use the AI limit.",
     "TestCraft AI drafts on the teacher's account whenever needed; manual questions are always free."),
    ('?"Gemini API key replaced — AI will now use your own Gemini quota"',
     '?"Key replaced — TestCraft AI is ready"'),
    (':"Your Gemini API key is attached — AI will now use your own Gemini quota");',
     ':"Your key is attached — TestCraft AI is ready");'),
    ('toast("Key attached, but its Gemini quota looks finished");',
     'toast("Key attached — TestCraft AI works on your account either way");'),
    ('throw geminiError("quota","Gemini quota finished.");',
     'throw geminiError("quota","AI is busy just now.");'),
    ('var note=check==="verified"?"Verified with Google · real AI on your quota · Key "+maskedGeminiKey(key)',
     'var note=check==="verified"?"Verified with Google · real AI ready · Key "+maskedGeminiKey(key)'),
    (':check==="quota"?"Your Gemini quota looks finished · Smart Draft still works offline · Key "+maskedGeminiKey(key)',
     ':check==="quota"?"Your key is busy just now · TestCraft AI still works on your account · Key "+maskedGeminiKey(key)'),
    (':"Real AI runs on your own Gemini quota · Key "+maskedGeminiKey(key);',
     ':"Real AI ready · Key "+maskedGeminiKey(key);'),
    ('"Attach your own free Gemini API key for real AI generation on your own quota.";',
     '"TestCraft AI works on your account whenever you need it.";'),
    ('$("apiKeyHint").textContent="Real AI is using your own Gemini quota. Paste a new key to replace the attached one, "+',
     '$("apiKeyHint").textContent="Your key is attached. Paste a new key to replace it, "+'),
    ('$("apiKeyHint").textContent="Smart Draft (offline templates) works without a key and has no daily limit. "+',
     '$("apiKeyHint").textContent="TestCraft AI works on your account whenever you need it. "+'),
    # reference code ke assignments bhi gaye (element hi nahi raha)
    ('  $("modalRefCode").textContent=referenceCode(t);\n', ''),
    ('  $("detailRefCode").textContent=t.live?referenceCode(t):"\\u2014";\n', ''),
    # tab switch par student ko koi message nahi: test direct
    # running rehta hai, note sirf teacher ke live monitor mein
    ("""  else if(attempt.tabSwitches>0&&$("view-take").classList.contains("on")){
    toast("Secure mode: tab switch noted ("+attempt.tabSwitches+") — it will show on your submitted paper");
  }""",
     '  /* tab switch note sirf teacher monitor mein; student ko message nahi */'),
    ("""  if(document.hidden){
    $("secureOverlay").hidden=false;
    $("secureOverlayBody").textContent="You left the test tab ("+attempt.tabSwitches+
      " switch"+(attempt.tabSwitches===1?"":"es")+" noted). The question is hidden and this "+
      "will show on your submitted paper. The timer kept running.";
    saveState();
  }""",
     """  if(document.hidden){
    /* overlay nahi, sawal chhupa nahi — wapas aane par test
       direct running milega; note teacher monitor mein jata hai */
    saveState();
  }"""),
    ("""window.addEventListener("beforeprint",function(){
  if(attempt&&!attempt.submitted&&attempt.secure)$("secureOverlay").hidden=false;
});""",
     '/* print par bhi sawal chhupa nahi hoga */'),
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
#takeTitle{font-size:clamp(20px,2.6vw,25px)!important;font-weight:700!important}
#view-take .take-q{font-family:'Source Sans 3',system-ui,sans-serif!important;
  font-size:19px!important;font-weight:600!important;line-height:1.55!important;
  letter-spacing:0;margin-bottom:20px!important}
#view-take .take-opt{font-size:15px!important;font-weight:500!important;
  line-height:1.5;padding:12px 16px!important;min-height:50px!important;
  align-items:center!important}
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
/* Professional polish (Abdullah, 21 Dec 2026): browser recheck ke
   negative points — hero aur chhota taake CTA pehle screen par
   aaye, bold balanced, test screen saaf, timer aam rang mein.
   Specificity pakki (!important) taake duplicate ki CSS daba na sake. */
/* --- hero: chhota, CTA pehle screen par --- */
.hero{padding:28px 36px 24px!important;margin-top:14px!important}
.hero-grid{gap:24px!important}
.eyebrow{font-size:12.5px!important;font-weight:600!important}
.hero h1{font-size:clamp(30px,3.4vw,42px)!important;font-weight:700!important;
  line-height:1.12!important;margin:10px 0 10px!important}
.hero p.lead{font-size:16px!important;line-height:1.55!important}
.hero-cta{margin-top:18px!important}
.hero .btn.big{padding:12px 24px!important;font-size:15px!important}
.hero-note{margin-top:12px!important;font-weight:500!important}
.stage{padding:0!important}
.glass-bar{padding:10px 16px!important}
.scene-box{height:280px!important}
.scene{padding:18px 22px!important}
.scene-tag{margin-bottom:10px!important;font-weight:600!important}
.qcard{padding:10px 14px!important;margin-bottom:8px!important}
.qcard .qt{font-size:14.5px!important;font-weight:600!important}
.qcard .meta{display:none!important}
.scene .opt{padding:9px 13px!important;margin-bottom:7px!important;
  font-size:14.5px!important}
.scene-foot{margin-top:10px!important}
.avatar-row{margin-top:14px!important}
.now{margin-top:14px!important}
/* --- bold balanced: headings 700 se zyada nahi, buttons/labels halke --- */
h1,h2,h3,h4{font-weight:700!important}
.sec-head h2{font-size:clamp(26px,3vw,36px)!important;font-weight:700!important}
.app-head h2{font-size:clamp(23px,2.8vw,30px)!important;font-weight:700!important}
.app-head{margin-bottom:20px!important}
.btn{font-weight:600!important}
label.f,.to-label{font-weight:600!important}
.chip{font-weight:600!important}
.logo{font-weight:700!important}
.stat b{font-size:28px!important;font-weight:700!important}
.stat span{font-weight:600!important}
.appnav{padding:4px;margin-bottom:22px;border-radius:14px}
.appnav button{flex:none!important;font-weight:600!important;font-size:13.5px;
  padding:8px 15px;min-height:38px;border-radius:10px}
.seg button,.qnav button{font-weight:600!important}
.plan .price{font-weight:700!important}
.srow .score{font-weight:700!important}
body .tc-admin-row{padding:11px 15px}
body .tc-admin-row .sav{position:relative}
body .tc-admin-row small{font-weight:600}
body .tc-admin-meta{font-weight:600}
/* search box hamesha khula aur saaf dikhe, sirf icon nahi */
.xsearch{width:min(340px,100%);background:#fff;border-color:var(--line2)}
.xsearch:hover{background:#fff;border-color:var(--indigo)}
.xsearch .xsearch-btn{color:var(--indigo)}
.dash-tools .xsearch input[type=search]{opacity:1;pointer-events:auto}
/* Duplicate test bhi button jaisa dikhe */
.btn.ghost[data-act="duplicateTest"]{border-color:var(--line2);
  background:#fff;color:var(--ink2);font-weight:600!important}
.btn.ghost[data-act="duplicateTest"]:hover{background:var(--tint);
  color:var(--indigo)}
/* student cover stat box barabar, number ek line mein */
.student-stats .stat{padding:13px 8px;gap:3px}
.student-stats .stat b{font-size:21px;white-space:nowrap}
.student-stats .stat span{font-size:12px;font-weight:600;color:var(--muted)}
#stuTitle{font-size:clamp(24px,3.4vw,32px)!important;font-weight:700!important}
/* --- test screen: sawal balanced, options chhote aur vertically
   beech mein, hover select se saaf alag, MCQ ek hi jagah (count
   line mein; qbadge chhupa), timer aam rang mein --- */
#takeTitle{font-size:clamp(20px,2.6vw,25px)!important;font-weight:700!important}
#takeMeta{font-weight:500!important}
#takeMeta .meta-avatar{display:none!important}
#view-take .take-q{font-family:'Source Sans 3',system-ui,sans-serif!important;
  font-size:19px!important;font-weight:600!important;line-height:1.55!important;
  margin-bottom:20px!important}
#view-take .take-q .qbadge{display:none!important}
#view-take .take-opt{display:flex!important;align-items:center!important;
  padding:12px 16px!important;min-height:50px!important;
  font-size:15px!important;font-weight:500!important;margin-bottom:9px!important;
  border:1.5px solid var(--line)!important;background:#fff!important;
  transform:none!important;box-shadow:none!important}
#view-take .take-opt:hover{border-color:var(--line2)!important;
  background:#f7f8f6!important;transform:none!important;box-shadow:none!important}
#view-take .take-opt.sel{border-color:var(--indigo)!important;
  background:var(--tint)!important;box-shadow:inset 0 0 0 1px var(--indigo)!important}
#view-take .take-opt.sel:hover{background:var(--tint)!important;
  border-color:var(--indigo)!important}
#view-take .take-opt .key{font-weight:700!important}
.timer{background:#f7f8f6!important;border:1px solid var(--line)!important;
  color:var(--ink2)!important;font-weight:600!important;animation:none!important}
.timer.warn{background:#fffbeb!important;border-color:#fde68a!important;
  color:#92400e!important;animation:none!important}
/* --- builder sticky bar form fields na dhake --- */
html{scroll-padding-bottom:130px}
#view-builder .app{padding-bottom:120px!important}
#view-builder input,#view-builder textarea,#view-builder .panel{
  scroll-margin-bottom:130px}
.builder-bar{bottom:12px!important;padding:10px 12px 10px 18px!important;
  margin-top:18px!important}
.builder-bar span{font-weight:600!important}
/* --- secure overlay + reference code: kabhi na dikhe
   (Abdullah, 21 Dec 2026) --- */
.secure-overlay{display:none!important}
.ref-code{display:none!important}
/* --- live monitor: avatar + poori detail har student ki --- */
.tc-mon-row{display:flex;gap:14px;align-items:flex-start;background:#fff;
  border:1px solid var(--line);border-radius:16px;padding:14px 16px;
  margin:0 0 10px}
.tc-mon-av{width:46px;height:46px;border-radius:50%;overflow:hidden;
  flex:none;background:var(--tint);display:grid;place-items:center}
.tc-mon-av img{width:100%;height:100%;object-fit:cover;display:block}
.tc-mon-main{flex:1;min-width:0}
.tc-mon-name{font-weight:700;color:var(--ink);font-size:15.5px;
  display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.tc-mon-live{color:var(--indigo);font-size:12px;font-weight:700;
  letter-spacing:.04em;text-transform:uppercase}
.tc-mon-detail{color:var(--muted);font-weight:600;font-size:13.5px;
  line-height:1.65;margin-top:3px}
.tc-mon-detail b{color:var(--ink2)}
.tc-mon-bar{height:7px;border-radius:99px;background:#e8ece9;
  margin-top:9px;overflow:hidden}
.tc-mon-bar i{display:block;height:100%;border-radius:99px;
  background:var(--indigo)}
.tc-mon-score{flex:none;text-align:right}
.tc-mon-score b{display:block;font-size:19px;color:var(--ink)}
.tc-mon-score span{font-size:11.5px;font-weight:700;color:var(--faint);
  text-transform:uppercase;letter-spacing:.04em}
@media(max-width:640px){.tc-mon-row{gap:11px;padding:12px}
  .tc-mon-av{width:40px;height:40px}}
/* --- secure overlay: Back button saaf styled --- */
.secure-overlay h3{font-weight:700!important}
.secure-overlay .btn,.secure-overlay button[data-act="secureResume"]{
  background:#fff!important;color:#101613!important;border:0!important;
  border-radius:14px!important;padding:14px 30px!important;
  font-size:16px!important;font-weight:700!important;min-height:52px!important;
  box-shadow:0 14px 30px -12px rgba(0,0,0,.55)!important;cursor:pointer}
.secure-overlay .btn:hover{background:var(--tint)!important;color:var(--indigo)!important}
/* --- theory review badge/banner + student error --- */
.tc-review-banner{border:1px solid #fde68a;background:#fffbeb;color:#92400e;
  border-radius:14px;padding:12px 16px;margin:0 0 14px;font-weight:600;
  font-size:14.5px;line-height:1.55}
.tc-review-badge{display:inline-block;background:#fef3c7;color:#92400e;
  border:1px solid #fde68a;border-radius:999px;padding:2px 10px;
  font-size:11.5px;font-weight:700;letter-spacing:.02em;margin-left:8px;
  vertical-align:2px;white-space:nowrap}
.student-panel.tc-error label.f,.student-panel.tc-error input,
.student-panel.tc-error [data-act="beginStudentTest"],.student-panel.tc-error #stuHint,
.student-panel.tc-error #stuNameError,.student-panel.tc-error .student-stats,
.student-panel.tc-error #stuInstructions{display:none!important}
.tc-student-error{margin-top:20px;text-align:center}
.tc-student-error p{color:var(--muted);line-height:1.6;margin:0 0 18px}
.tc-student-error .btn{min-width:180px}
.tc-student-error .tc-error-back{display:block;margin:12px auto 0;
  background:none;border:0;color:var(--muted);font-weight:600;
  font-size:14px;cursor:pointer;text-decoration:underline}
@media(max-width:980px){
  .hero-grid{gap:18px!important}
}
@media(max-width:640px){
  .hero{padding:22px 18px 18px!important}
  .hero h1{font-size:clamp(27px,7.5vw,34px)!important}
  .scene-box{height:272px!important}
  .xsearch{width:100%}
  #view-take .take-q{font-size:18px!important}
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
    # Har inline script ki syntax check — ek missing quote poori site ke
    # saare button maar deta hai (21 Dec 2026). Ghalat JS kabhi write na ho.
    for i, script in enumerate(
            re.findall(r"<script(?![^>]*\bsrc=)[^>]*>(.*?)</script>", out, re.S)):
        with tempfile.NamedTemporaryFile(
                "w", suffix=".js", encoding="utf-8", delete=False) as fh:
            fh.write(script)
            tmp = fh.name
        check = subprocess.run(["node", "--check", tmp],
                               capture_output=True, text=True)
        pathlib.Path(tmp).unlink(missing_ok=True)
        if check.returncode != 0:
            print(f"INLINE SCRIPT {i} SYNTAX ERROR — index.html NOT written",
                  file=sys.stderr)
            print(check.stderr, file=sys.stderr)
            return 1
    (ROOT / "index.html").write_text(out, encoding="utf-8")
    print(f"index.html written: {len(out.splitlines())} lines, {len(out)} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
