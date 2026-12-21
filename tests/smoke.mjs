const API_BASE = (process.env.TESTCRAFT_API_BASE || 'https://testcraftai-backend-gjnn.onrender.com').replace(/\/+$/, '');

let failures = 0;

function check(name, condition, detail = '') {
  if (condition) {
    console.log(`PASS ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

const health = await request('/api/health');
check('health endpoint returns 200', health.status === 200, `status ${health.status}`);
check('health endpoint reports ok', health.body?.status === 'ok' || health.body?.ok === true, JSON.stringify(health.body));

const generateUnauth = await request('/api/generate-test-from-document', {
  method: 'POST',
  body: JSON.stringify({ textContent: 'Smoke test text' }),
});
check('document generation requires auth', generateUnauth.status === 401, `status ${generateUnauth.status}`);

const reviewUnauth = await request('/api/tests/chapter-1-test/submissions/smoke/review', {
  method: 'POST',
  body: JSON.stringify({ questionId: 'q_1', marks: 1, explanation: 'Smoke test' }),
});
check('teacher review requires auth', reviewUnauth.status === 401, `status ${reviewUnauth.status}`);

const syncNoAnswers = await request('/api/submissions/sync', {
  method: 'POST',
  body: JSON.stringify({
    testId: 'chapter-1-test',
    submission: {
      id: 'smoke-sync-no-answers',
      studentName: 'Smoke Test',
      studentIdentifier: 'SMOKE_NO_ANSWERS',
      totalScore: 128,
    },
  }),
});
check('submission sync rejects missing raw answers', syncNoAnswers.status === 400, `status ${syncNoAnswers.status}`);

const emptyModel = await request('/api/evaluate-theory', {
  method: 'POST',
  body: JSON.stringify({
    questionText: 'Explain the accrual concept.',
    modelAnswer: '',
    studentAnswer: 'Accrual records income and expenses when earned or incurred.',
    maxMarks: 5,
    subject: 'CA Accounting',
  }),
});
check(
  'theory evaluation requires teacher sign-in (own Gemini key)',
  emptyModel.status === 401,
  `status ${emptyModel.status}`
);

const keyStatusUnauth = await request('/api/teacher/gemini-key/status');
check(
  'teacher Gemini key status requires auth',
  keyStatusUnauth.status === 401,
  `status ${keyStatusUnauth.status}`
);

if (failures > 0) {
  console.error(`\n${failures} smoke test(s) failed.`);
  process.exit(1);
}

console.log('\nAll smoke tests passed.');
