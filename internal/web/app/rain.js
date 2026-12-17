// ---------- The Konami code in the Informatiker mode: Matrix rain ----------
// ↑ ↑ ↓ ↓ ← → ← → B A, typed while the mode is on (it doesn't turn the mode on), lets green
// words rain down the page for a few seconds: the names of the day's dishes, and one term of
// a computer science course to about three of them.

const KONAMI = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a'];
const CS_TERMS = ['modus_ponens', 'induction', 'equivalence_relation', 'bijection', 'pigeonhole_principle', 'RSA',
  'group', 'abelian_group', 'cyclic_group', 'monoid', 'ring', 'field', 'polynomial_ring', 'finite_field', 'GF(p)',
  'irreducible_polynomial', 'integral_domain', 'homomorphism', 'isomorphism', 'lagranges_theorem', 'eigenvalue',
  'gaussian_elimination', 'CR_decomposition', 'spectral_theorem', 'null_space', 'column_space', 'span', 'determinant',
  'orthogonal_projection', 'gram_schmidt', 'least_squares', 'SVD', 'O(n_log_n)', 'mergesort', 'quicksort', 'heap',
  'AVL_tree', 'dijkstra', 'dynamic_programming', 'invariant', 'master_theorem', 'NullPointerException',
  'StackOverflowError', 'recursion', 'precondition', 'postcondition', 'hoare_triple', 'EBNF'];
const RAIN_MS = 6000;
let konami = 0;

document.addEventListener('keydown', (e) => {
  if (mode() !== 'informatiker' || e.target.closest?.('input, textarea, select, [contenteditable]')) {
    konami = 0;
    return;
  }
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  konami = key === KONAMI[konami] ? konami + 1 : (key === KONAMI[0] ? 1 : 0);
  if (konami === KONAMI.length) {
    konami = 0;
    matrixRain();
  }
});

const shuffled = (list) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// rainWords are the words to rain: the day's dishes in random order, with _ for their spaces,
// and after every third a term.
function rainWords() {
  const dishes = [...new Set([...document.querySelectorAll('.dish .name-text')]
    .map((el) => asciiUmlauts(shownText(el, language())).replace(/\s+/g, '_')).filter(Boolean))];
  const terms = shuffled(CS_TERMS);
  const words = [];
  shuffled(dishes).forEach((dish, i) => {
    words.push(dish);
    if (i % 3 === 2) words.push(terms[(i / 3 | 0) % terms.length]);
  });
  return words.length ? words : terms;
}

function matrixRain() {
  if (document.getElementById('matrix-rain')) return;
  const canvas = Object.assign(document.createElement('canvas'), { id: 'matrix-rain' });
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  const ctx = canvas.getContext('2d');
  const scale = devicePixelRatio || 1;
  const width = innerWidth;
  const height = innerHeight;
  canvas.width = width * scale;
  canvas.height = height * scale;
  ctx.scale(scale, scale);
  const size = 15;
  const line = size * 1.15;
  const styles = getComputedStyle(root);
  const green = styles.getPropertyValue('--green-mark').trim();
  const head = root.dataset.theme === 'dark' || (root.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
    ? '#d8ffe9' : styles.getPropertyValue('--diet-vegan').trim();
  ctx.font = `600 ${size}px ${styles.getPropertyValue('--font-mono')}`;
  ctx.textBaseline = 'top';

  const words = rainWords();
  let next = 0;
  // A drop is a word falling down a column, its last letter ahead; it starts after delay ms.
  const drop = (x, delay) => ({
    x, word: [...words[next++ % words.length]], delay, y: -line, speed: 0.12 + Math.random() * 0.16,
  });
  const columns = Math.floor(width / (size * 1.25));
  const drops = Array.from({ length: columns }, (_, i) => drop(i * size * 1.25 + 4, Math.random() * 1800));
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let start;
  function frame(now) {
    start ??= now;
    const t = still ? 2500 : now - start;
    ctx.clearRect(0, 0, width, height);
    for (const d of drops) {
      if (t < d.delay) continue;
      const y = (t - d.delay) * d.speed;
      // The word's letters stand above its head, fading upwards.
      d.word.forEach((c, i) => {
        const from = d.word.length - 1 - i;
        const cy = y - from * line;
        if (cy < -line || cy > height) return;
        ctx.globalAlpha = i === d.word.length - 1 ? 1 : Math.max(0.15, 1 - from / (d.word.length + 2));
        ctx.fillStyle = i === d.word.length - 1 ? head : green;
        ctx.fillText(c, d.x, cy);
      });
      // Once its last letter is gone below the page, the column takes the next word.
      if (!still && y - d.word.length * line > height && t < RAIN_MS - 1500) {
        Object.assign(d, drop(d.x, t + Math.random() * 400));
      }
    }
    ctx.globalAlpha = 1;
    if (!still && t < RAIN_MS) requestAnimationFrame(frame);
    else setTimeout(() => {
      canvas.classList.add('gone');
      setTimeout(() => canvas.remove(), 700);
    }, still ? 2500 : 0);
  }
  requestAnimationFrame(frame);
}
// Photos that already failed before this script ran.
for (const img of document.querySelectorAll('.thumb')) {
  if (img.complete && img.naturalWidth === 0) dropPhoto(img);
}
