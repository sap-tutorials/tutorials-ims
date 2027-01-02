// code-walkthrough.ts — activates line-range highlighting for :::walkthrough blocks.

function initWalkthroughs(): void {
  document.querySelectorAll<HTMLElement>('[data-walkthrough]').forEach((wt) => {
    if (wt.dataset.wtInit === '1') return;
    wt.dataset.wtInit = '1';
    const codeEl = wt.querySelector<HTMLElement>('.tut-walkthrough-code');
    const notesEl = wt.querySelector<HTMLElement>('.tut-walkthrough-notes');
    if (!codeEl || !notesEl) return;

    const noteItems = notesEl.querySelectorAll<HTMLElement>('li');
    const activate = (note: HTMLElement) => {
      codeEl.querySelectorAll('.wt-hl').forEach((el) => el.classList.remove('wt-hl'));
      const wasActive = note.classList.contains('wt-active');
      noteItems.forEach((n) => n.classList.remove('wt-active'));
      if (wasActive) return;
      note.classList.add('wt-active');
      const rangeMatch = note.textContent?.match(/\{(\d+)(?:-(\d+))?\}/);
      if (!rangeMatch) return;
      const start = parseInt(rangeMatch[1], 10);
      const end = rangeMatch[2] ? parseInt(rangeMatch[2], 10) : start;
      const lines = codeEl.querySelectorAll<HTMLElement>('.line');
      lines.forEach((line, i) => {
        if (i + 1 >= start && i + 1 <= end) {
          line.classList.add('wt-hl');
          if (i + 1 === start) line.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      });
    };

    noteItems.forEach((note) => {
      note.style.cursor = 'pointer';
      if (!note.hasAttribute('tabindex')) note.setAttribute('tabindex', '0');
      note.addEventListener('click', () => activate(note));
      note.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate(note);
        }
      });
    });
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initWalkthroughs);
} else {
  initWalkthroughs();
}
