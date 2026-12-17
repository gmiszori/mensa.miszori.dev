// ---------- single choices as dropdowns where the buttons don't fit ----------
//
// A heading and its single-choice buttons share a line. Each row of buttons gets a dropdown
// twin, shown instead where heading and buttons don't fit next to each other (in a narrow
// window, or in the longer German texts). Choosing in the dropdown presses the matching
// button, so both always agree.

const visibleText = (el) => shownText(el, language());
const selects = [...dialog.querySelectorAll('.setting-head > .segmented[data-setting]')].map((group) => {
  const select = document.createElement('select');
  for (const button of group.querySelectorAll('button')) select.append(new Option('', button.value));
  select.addEventListener('change', () => group.querySelector(`button[value="${CSS.escape(select.value)}"]`)?.click());
  const wrap = Object.assign(document.createElement('span'), { className: 'select-wrap' });
  wrap.append(select);
  group.after(wrap);
  return { group, select, head: group.closest('.setting-head') };
});

// The dropdowns' texts, in the page's language (an <option> can't hold both).
function labelSelects() {
  for (const { group, select, head } of selects) {
    select.setAttribute('aria-label', visibleText(head.querySelector('h4')));
    [...group.querySelectorAll('button')].forEach((button, i) => { select.options[i].textContent = visibleText(button); });
  }
}

function syncSelects() {
  for (const { group, select } of selects) {
    const pressed = group.querySelector('button[aria-pressed="true"]');
    if (pressed) select.value = pressed.value;
  }
}

// Measured with every row's buttons in place: a line whose content is wider than the line
// shows its dropdown. All lines are reset first and measured together, so the page is laid
// out once.
function fitControls() {
  if (!dialog.open) return;
  for (const { head } of selects) head.classList.remove('compact');
  const tooWide = selects.map(({ head }) => head.scrollWidth > head.clientWidth);
  selects.forEach(({ head }, i) => head.classList.toggle('compact', tooWide[i]));
}
new ResizeObserver(fitControls).observe(dialog);

// A photo that cannot be loaded (or turned out to be a logo) is removed, so the dish row
// looks like one without a photo instead of showing an empty square.
function dropPhoto(img) {
  const row = img.closest('.dish-row');
  row?.classList.remove('has-photo');
  row?.querySelector('.photo')?.remove();
  img.remove();
}
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement)) return;
  // A photo drawn as ASCII art that can't be had (offline, say): the photo itself instead.
  if (img.dataset.photoSrc && img.getAttribute('src') !== img.dataset.photoSrc) {
    img.dataset.noAscii = '';
    showPhotos(img.parentElement);
    return;
  }
  if (img.classList.contains('thumb')) dropPhoto(img);
}, true);
