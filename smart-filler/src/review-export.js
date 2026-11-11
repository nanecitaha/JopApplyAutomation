// Runs in the page so we can use Workday's label and answer structure before removing its scripts and styling.
export function offlineReview(documentToRead = document) {
  const headings = [...documentToRead.querySelectorAll('h3')];
  const review = headings.find((heading) => /^review$/i.test(heading.textContent.trim()));
  if (!review) return null;
  const container = documentToRead.querySelector('[data-automation-id="applyFlowReviewPage"]') || review.parentElement;
  const sections = headings.slice(headings.indexOf(review) + 1).filter((heading) => heading.parentElement === container);
  if (!sections.length) return null;

  const escape = (text) => text.replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[char]));
  const blocks = new Set(['div', 'p', 'ul', 'ol', 'li', 'h4', 'h5', 'br', 'span', 'strong', 'em']);
  const ignored = new Set(['script', 'style', 'svg', 'button', 'input', 'select', 'textarea', 'abbr', 'iframe', 'img']);
  const render = (node, inQuestion = false) => {
    if (node.nodeType === 3) return escape(node.textContent);
    if (node.nodeType !== 1) return '';
    const tag = node.localName;
    if (ignored.has(tag) || node.hidden || node.getAttribute('aria-hidden') === 'true'
      || node.matches('[data-automation-id="pageFooter"]')) return '';
    const question = !inQuestion && node.matches('label, [id^="rich-label"], [data-automation-id="richText"]');
    const content = [...node.childNodes].map((child) => render(child, inQuestion || question)).join('');
    if (question && content.trim()) return '<div class="question">' + content + '</div>';
    if (tag === 'br') return '<br>';
    if (!blocks.has(tag)) return content;
    if (!content.trim()) return '';
    const answer = node.previousElementSibling?.matches('label, [id^="rich-label"], [data-automation-id="richText"]');
    return '<' + tag + (answer ? ' class="answer"' : '') + '>' + content + '</' + tag + '>';
  };

  const body = sections.map((heading, i) => {
    const end = sections[i + 1];
    let content = '';
    for (let node = heading.nextElementSibling; node && node !== end; node = node.nextElementSibling) content += render(node);
    return '<section><h2>' + escape(heading.textContent.trim()) + '</h2>' + content + '</section>';
  }).join('');
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Workday application review</title>
<style>
body{margin:0 auto;padding:2rem 1rem;max-width:56rem;font:1rem/1.55 system-ui;color:#18253a;background:#f4f6fa}
section{background:white;border:1px solid #dce3ee;border-radius:.6rem;padding:1.25rem;margin:1rem 0}
h1,h2,h4,h5{line-height:1.25}h2{margin:0 0 1rem}h4{font-size:1.15rem;margin:1.3rem 0 .4rem}h5{font-size:1rem;margin:1.1rem 0 .4rem}
.question{font-weight:700;margin-top:1rem}.question p{margin:0}.answer{padding:.4rem .75rem;border-left:3px solid #7296c8;background:#edf3fc;margin:.25rem 0 .9rem;white-space:pre-wrap;overflow-wrap:anywhere}
@media print{body{background:white}section{border:0;padding:0}.answer{break-inside:avoid}}
</style><h1>Workday application review</h1>${body}</html>`;
}
