<div align="center">

# TestCraft AI

**Turn your notes into a test. Share one link. Get marked results.**

[![Status: Live](https://img.shields.io/badge/status-live-2ee6a8?style=flat-square)](https://testcraftai.online)

### [testcraftai.online](https://testcraftai.online)

</div>

---

TestCraft AI turns study material into ready-to-attempt tests. Upload your notes or a document, generate questions with AI (or write them yourself), and share a single link. Students attempt the test from that link, and results come back marked, with a topic-by-topic breakdown.

Built for students, teachers, and anyone who needs a test — no app install, no complicated setup.

## How it works

| Step | What happens |
| --- | --- |
| **1. Create** | Upload notes or a document (PDF/Word), or write questions manually. AI generates MCQ, true/false, and theory questions from your material. |
| **2. Share** | Publish the test and share its link. Students open it, enter their name and roll number, and attempt the paper. |
| **3. Get results** | MCQ and true/false answers are marked automatically. Theory answers get AI-assisted checking. Results show scores and topic breakdown per student. |

## Features

- **AI question generation** — questions generated from your uploaded notes and documents
- **Three question types** — MCQ, true/false, and theory (written) questions in one test
- **PDF and Word upload** — bring existing material instead of retyping it
- **Shareable test link** — one link per test; students attempt it in the browser
- **Roll number support** — student attempts are identified by name and roll number
- **Auto-marking** — MCQ and true/false marked instantly on submission
- **AI-assisted theory checking** — written answers checked with AI help
- **Results with topic breakdown** — see exactly which topics a student is strong or weak in
- **Per-test options** — timer and secure-mode features, set per test
- **Edit in place** — update a test after publishing; the same link keeps working
- **Duplicate a test** — copy an existing test for another class or sitting, then edit the copy without touching the original

## Who it's for

- **Students** — turn your own notes into practice tests before an exam
- **Teachers** — make a class test from your material in minutes, not hours
- **Anyone** — coaching centres, academies, or self-learners who need a quick, marked test

## Tech stack

- **Frontend** — web app, works in the browser on mobile and desktop
- **Backend** — Node.js service hosted on Render
- **Auth and data** — Firebase Authentication and Cloud Firestore
- **AI** — Google Gemini for question generation and theory checking

## Local development

```bash
git clone https://github.com/byabdullahkhan/testcraftai.git
cd testcraftai
npm install
```

You will need your own environment variables for the backend and services, for example:

```env
GEMINI_API_KEY=your_gemini_api_key
# Firebase project configuration
FIREBASE_API_KEY=your_firebase_api_key
FIREBASE_PROJECT_ID=your_firebase_project_id
```

> The live product runs at [testcraftai.online](https://testcraftai.online). A local setup needs your own Firebase project and Gemini API key; no production credentials are included in this repository.

## Contributing

Issues and suggestions are welcome. If you find a bug or have an idea that would make TestCraft AI more useful for students and teachers, open an issue describing it clearly.

## About

TestCraft AI was launched in August 2026 and is built and maintained solo by [M Abdullah Khan](https://byabdullahkhan.com).
