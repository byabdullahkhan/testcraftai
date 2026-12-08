import type { DocumentAnalysisResult, Question } from '../types';

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function correctAnswerText(q: Question): string {
  if (q.type === 'mcq') {
    const correctIds = new Set(q.correctOptionIds || []);
    const correct = (q.options || []).filter(o => correctIds.has(o.id));
    if (correct.length > 0) {
      return correct
        .map(o => {
          const idx = (q.options || []).findIndex(x => x.id === o.id);
          return `${String.fromCharCode(65 + idx)}. ${o.text}`;
        })
        .join('; ');
    }
    return 'See question';
  }
  if (q.type === 'true_false') {
    return q.correctBoolean === true ? 'True' : q.correctBoolean === false ? 'False' : 'See question';
  }
  return q.modelAnswer ? q.modelAnswer : 'See model answer';
}

function renderQuestionHtml(q: Question, index: number): string {
  const letter = (i: number) => String.fromCharCode(65 + i);
  let body = '';
  if (q.type === 'mcq') {
    body = `<ol class="options">${(q.options || [])
      .map((o, i) => `<li><span class="opt-letter">${letter(i)}.</span> ${escapeHtml(o.text)}</li>`)
      .join('')}</ol>`;
  } else if (q.type === 'true_false') {
    body = `<p class="tf">True &nbsp;/&nbsp; False</p>`;
  } else {
    body = `<div class="answer-lines"><span></span><span></span><span></span></div>`;
  }
  return `<section class="question">
    <p class="q-head"><strong>Q${index + 1}.</strong> <span class="marks">${q.marks} mark${q.marks === 1 ? '' : 's'}</span></p>
    <p class="q-text">${escapeHtml(q.questionText)}</p>
    ${body}
  </section>`;
}

/**
 * Download the chat-built test as a PDF using the browser's own print-to-PDF.
 * Opens a print-friendly view of the test (questions + answer key) and calls
 * window.print(); the user picks "Save as PDF" in the print dialog. No extra
 * PDF library is required. Returns false when the pop-up was blocked.
 */
export function openTestPrintWindow(result: DocumentAnalysisResult): boolean {
  const totalMarks = result.questions.reduce((sum, q) => sum + (Number(q.marks) || 0), 0);
  const questionsHtml = result.questions.map(renderQuestionHtml).join('');
  const keyHtml = result.questions
    .map((q, i) => `<li><strong>Q${i + 1}.</strong> ${escapeHtml(correctAnswerText(q))}</li>`)
    .join('');

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${escapeHtml(result.title)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: Georgia, 'Times New Roman', serif; color: #111; margin: 0; padding: 32px 40px; line-height: 1.55; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .meta { font-size: 13px; color: #444; margin: 0 0 4px; }
  .instructions { font-size: 13px; font-style: italic; color: #333; border-bottom: 2px solid #111; padding-bottom: 12px; margin: 0 0 20px; }
  .question { margin: 0 0 18px; page-break-inside: avoid; }
  .q-head { margin: 0 0 4px; font-size: 14px; }
  .q-head .marks { float: right; font-size: 12px; color: #444; }
  .q-text { margin: 0 0 8px; font-size: 14px; white-space: pre-wrap; }
  .options { list-style: none; padding: 0 0 0 8px; margin: 0; font-size: 13px; }
  .options li { margin: 3px 0; }
  .opt-letter { font-weight: bold; margin-right: 6px; }
  .tf { font-size: 13px; margin: 0; }
  .answer-lines span { display: block; border-bottom: 1px solid #bbb; height: 26px; }
  .answer-key { page-break-before: always; }
  .answer-key h2 { font-size: 18px; border-bottom: 2px solid #111; padding-bottom: 6px; }
  .answer-key ol { font-size: 13px; }
  .answer-key li { margin: 5px 0; }
  @media print { body { padding: 0; } }
</style>
</head>
<body>
  <h1>${escapeHtml(result.title)}</h1>
  <p class="meta">Subject: ${escapeHtml(result.subject)} &nbsp;·&nbsp; ${result.questions.length} questions &nbsp;·&nbsp; Total marks: ${totalMarks}</p>
  <p class="instructions">${escapeHtml(result.instructions || 'Read every question carefully and select or write the most accurate answer.')}</p>
  ${questionsHtml}
  <section class="answer-key">
    <h2>Answer Key</h2>
    <ol>${keyHtml}</ol>
  </section>
</body>
</html>`;

  const printWindow = window.open('', '_blank');
  if (!printWindow) return false;
  printWindow.document.write(html);
  printWindow.document.close();
  printWindow.focus();
  // Give the new window a moment to render before opening the print dialog.
  window.setTimeout(() => {
    try {
      printWindow.print();
    } catch {
      // The user can still print from the open window.
    }
  }, 400);
  return true;
}
