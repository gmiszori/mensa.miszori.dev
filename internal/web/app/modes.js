// ---------- modes ----------

// In a mode, the dish photos show as ASCII art the server draws from them (see ASCIISuffix in
// photos.go): /photos/<key>-ascii2.png in place of /photos/<key>.jpg, and
// /photos/<key>-ascii2-large.png in place of /photos/<key>-large3.jpg. Each photo keeps its
// own address in data-photo-src, to go back to it.
const ASCII_SUFFIX = '-ascii2';
const asciiURL = (url) => url.replace(/\/photos\/([0-9a-f]+)(-large\d*)?\.jpg$/,
  (_, key, large) => `/photos/${key}${ASCII_SUFFIX}${large ? '-large' : ''}.png`);

// showPhotos shows the photos within an element or document as the page's mode wants them.
// The thumbnail's address is its src, the large photo's its data-src until it is first shown.
function showPhotos(within = document) {
  for (const img of within.querySelectorAll('img.thumb, img.photo')) {
    const attr = img.classList.contains('thumb') ? 'src' : 'data-src';
    img.dataset.photoSrc ||= img.getAttribute(attr);
    const url = mode() && img.dataset.noAscii === undefined ? asciiURL(img.dataset.photoSrc) : img.dataset.photoSrc;
    if (img.getAttribute(attr) !== url) img.setAttribute(attr, url);
    if (attr === 'data-src' && img.getAttribute('src') && img.getAttribute('src') !== url) img.src = url;
  }
}

// setMode turns a mode on, or with '' off, and saves it. The texts change at once (see
// setText and nerdText), the photos as their drawings arrive. Turning it off loads the page
// again, the simplest way to have every text back as it was.
function setMode(next) {
  const was = mode();
  if (MODES.includes(next)) settings.mode = next;
  else delete settings.mode;
  saveSettings();
  if (was && !mode()) {
    location.reload();
    return;
  }
  if (mode()) root.dataset.mode = mode();
  else delete root.dataset.mode;
  showLanguage();
  showSummaries();
  showBudget();
  labelSelects();
  fitControls();
  showPhotos();
  refreshStatus();
  if (mode() === 'informatiker') nerdText();
}

// In the Informatiker mode, every text on the page has ae, oe and ue for its umlauts, and the
// names of dishes (.name-text, and [data-dish-name] in the settings) _ for their spaces. The
// texts are rewritten where they are, and so are those added or changed later, as they come
// (a new day, the open label every minute).
function nerdNode(node) {
  const parent = node.parentElement;
  if (!parent || parent.closest('script, style')) return;
  let text = asciiUmlauts(node.data);
  if (parent.closest('.name-text, [data-dish-name]')) text = text.replace(/\s+/g, '_');
  if (text !== node.data) node.data = text; // a change seen again below changes nothing
}
function nerdTree(el) {
  if (el.nodeType === Node.TEXT_NODE) {
    nerdNode(el);
    return;
  }
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) nerdNode(walker.currentNode);
}
let nerdObserver = null;
function nerdText() {
  if (nerdObserver) return;
  nerdTree(document.body);
  nerdObserver = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') nerdNode(record.target);
      else for (const node of record.addedNodes) nerdTree(node);
    }
  });
  nerdObserver.observe(document.body, { subtree: true, childList: true, characterData: true });
}

// The way in: three taps (or clicks) in a row on the label of a canteen that is open for
// exactly 42 more minutes ("Open · 42 min") ask whether the visitor studies computer science;
// "Yes" turns the mode on. What the label shows counts, as it is up to a minute old.
const question = document.getElementById('cs-question');
const THE_ANSWER = '42';
const TAPS = 3;
const TAP_GAP = 500; // ms at most between two taps
let taps = { label: null, count: 0, at: 0 };
grid.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || mode()) return;
  const label = e.target.closest('.status.open');
  if (!label || !isToday || label.dataset.minutes !== THE_ANSWER) return;
  const now = e.timeStamp;
  taps = taps.label === label && now - taps.at < TAP_GAP
    ? { label, count: taps.count + 1, at: now }
    : { label, count: 1, at: now };
  if (taps.count < TAPS) return;
  taps = { label: null, count: 0, at: 0 };
  window.getSelection()?.removeAllRanges(); // a triple click selects the line
  askInformatiker();
});
function askInformatiker() {
  openSheet(question);
}
closesSheet(question, document.getElementById('cs-no'));
swipeCloses(question);
document.getElementById('cs-yes').addEventListener('click', async () => {
  await closeSheet(question);
  setMode('informatiker');
});
// In the mode, its switch in the settings, on: switching it off leaves the mode.
document.getElementById('mode-switch').addEventListener('click', (e) => {
  e.currentTarget.setAttribute('aria-checked', 'false');
  setMode('');
});
