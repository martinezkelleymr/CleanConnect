import { onLocaleChange } from '../main';
import { t } from '../i18n';

const TOTAL = 7;
const STATUS_MS = 4000;

function renderProgress(): void {
  document.querySelectorAll<HTMLElement>('[data-progress-n]').forEach((el) => {
    el.textContent = t('guide.progress', { n: el.dataset.progressN ?? '', total: TOTAL });
  });
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Copy buttons: [data-copy="id of the <code>"]. The status line next to the button is a polite live region. */
function wireCopy(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((btn) => {
    const source = document.getElementById(btn.dataset.copy ?? '');
    const status = btn.parentElement?.querySelector<HTMLElement>('.code-block__status');
    if (!source || !status) return;
    let timer: number | undefined;
    btn.addEventListener('click', () => {
      void copyText(source.textContent ?? '').then((ok) => {
        status.textContent = t(ok ? 'guide.copy.done' : 'guide.copy.fail');
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          status.textContent = '';
        }, STATUS_MS);
      });
    });
  });
}

/** The page's own anchor links move focus to the step heading, so keyboard and screen reader users land there. */
function wireAnchors(): void {
  const focusTarget = (): void => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    const heading = id ? document.getElementById(`${id}-title`) : null;
    heading?.focus({ preventScroll: false });
  };
  window.addEventListener('hashchange', focusTarget);
  if (window.location.hash) focusTarget();
}

renderProgress();
onLocaleChange(renderProgress);
wireCopy();
wireAnchors();
