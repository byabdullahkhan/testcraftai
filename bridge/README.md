# TestCraft replacement build

`index.html` at the repo root is generated — do not edit it by hand.
It is the existing duplicate site (layout, pages, colours unchanged)
connected to the real backend by a bridge:

- `bridge/guard.js` — runs before the duplicate's main script;
  neutralises its browser-only `testcraft-browser-v2` localStorage key
  so account data always comes from the server. Other keys (Firebase
  session, teacher's own Gemini key) are untouched.
- `bridge/bridge.js` — inserted inside the main script after every
  duplicate wrapper, before its init calls. Wraps the outermost
  functions: Firebase Auth (email/password, Google, reset),
  hydrate tests/submissions, publish/publishExisting/publishFromChat/
  duplicate/delete (6s undo window)/options (debounced PUT),
  student `?test=slug` via `GET /take`, submit via server marking,
  settings profile PUT, teacher review POST, backend AI chat for
  Builder/Assistant (own Gemini key and Smart Draft remain fallbacks),
  logo reveal, draft/attempt persistence under bridge-owned keys.
- `bridge/avatars.js` — Abdullah's selected duplicate student
  avatars (ten girl + ten boy cartoon faces) as data URIs, matched
  from the student's name; replaces the generic inline-SVG faces.
- `bridge/build_index.py` — regenerates `index.html` from
  `~/workspace/your_files/testcraft-duplicate-site/testcraft-duplicate-site.html`
  plus the two bridge files, updating only copy that claimed
  "browser only" / "access code", and adding og:image
  (bordered logo), manifest, Clarity and site verification from the
  previous real index.

Regenerate after editing the duplicate or bridge:

```
python3 bridge/build_index.py
npx vite build --base=/
```

Deploy path is unchanged: push to `main` → GitHub Pages workflow →
vite build → `dist/`. Logo PNGs are generated at build time by the dart-logo plugin in
`vite.config.ts` (binary files cannot ride the snapshot push, the
GitHub App cannot edit the workflow, and the workflow still
regenerates the OLD blue-T icons into public/ before building — the
plugin overwrites dist/ after the bundle): tab icons borderless
dart on transparency, `logo-bordered.png` bordered for og:image
and email. `bridge/make_logos.py` is the same generator for local
use.
Sign-in nav state is driven only by the Firebase user (bridge wraps
`syncNav`); signed out always shows Sign in, never Sign out.

## Known gaps (server model limits, not hidden)

- Server stores only: title/subject/instructions/time/competitive/
  showCreator/expiry (as link-duration from creation). Duplicate
  options secure, instant-result, one-attempt, shuffle, roll-required,
  show-answer-key, negative marking, pass mark, partial rule,
  length type apply on the teacher's device only and reset on a new
  device. Student link defaults: secure, instant result, answer key
  shown, one attempt (server always enforces one attempt per
  name/roll, even if the toggle is off).
- "Closed" availability maps to a 1-minute link duration from
  creation; a just-created test can stay open up to a minute.
- Question topic, marking profile and level are not stored server-side.
- Duplicate test created via Duplicate button is live on the server
  immediately (server has no draft state), so it is shown live.
- Workspace name and notification prefs are device-local.
- AI: backend generation is capped at 30 questions and a daily limit;
  extract mode and non-English generation keep the duplicate's
  local/own-key flows. Partial-marking "half" edge cases can differ
  slightly between local display and server marking.
- Live monitor shows submitted attempts; in-progress students on
  other devices are not streamed into this front-end.

## Account, admin panel, avatars (21 Dec 2026)

- Teacher area is identical for every account, admin included:
  `GET /api/tests` returns only the signed-in account's own tests,
  and detail/edit/delete/submissions/review are owner-only. A
  student-link test never joins the teacher's list.
- Admin panel: only the verified admin account (server role from
  `/api/users/sync`) sees the "Admin panel" option. It reads
  `GET /api/admin/overview` (super-admin only): every teacher
  (admin included, as a teacher), every test, every student
  submission. Read-only summary, no answer keys.
- Signed-in top bar shows the account profile photo + name
  (Google photo when present, initials otherwise), desktop and
  mobile menu, so login state is unmistakable.
- Google sign-in button carries the multicolour Google "G" logo.
