'use strict';
// トレカ売却ナビ — 掃描、比對、待售清單、報價與販售分析
const $ = id => document.getElementById(id);
const KIND = {haikyu: '排球少年', conan: '柯南', pokemon: '寶可夢'};

// ───────────────────────── 資料保存 ─────────────────────────
let data = {cards: [], quotes: [], staging: []};
try {
  const saved = JSON.parse(localStorage.getItem('toreka-v1'));
  if (saved) data = Object.assign(data, saved);
} catch {}
data.staging ||= [];
// 舊版「掃描結果（待確認）」裡的卡併進待售清單
if (data.staging.length) {
  for (const st of data.staging) {
    const code = st.kind === 'pokemon' ? st.code : `${st.code} ${st.variants?.[st.vi]?.label || ''}`.trim();
    data.cards.unshift({id: st.uid || Date.now() + Math.random(), kind: KIND[st.kind] || st.kind, kindId: st.kind, base: st.code, code, name: st.name, set: st.set, variants: st.variants, vi: st.vi, n: st.n, unsure: (st.variants?.length || 0) > 1});
  }
  data.staging = [];
}

function save() {
  try {
    localStorage.setItem('toreka-v1', JSON.stringify(data));
  } catch {
    setStatus('此瀏覽器無法保存資料，請匯出備份。');
  }
  render();
}

function el(tag, text, cls) {
  const x = document.createElement(tag);
  if (text != null) x.textContent = text;
  if (cls) x.className = cls;
  return x;
}

function setStatus(text) { $('status').textContent = text; }

// ───────────────────────── 卡片資料庫 ─────────────────────────
function parseHaikyu() {
  const map = new Map();
  for (const line of (window.HAIKYU_RAW || '').trim().split('\n')) {
    const [code, name, vs] = line.split('|');
    if (!code) continue;
    const variants = vs.split(',').map(r => ({
      label: r, rarity: r,
      img: `https://www.takaratomy.co.jp/products/haikyuvobacabreak/cardlist/card/${code}-${r.replace('秘', 'H').replace('頂', 'I').replace('極', 'K')}.webp`
    }));
    map.set(code, {kind: 'haikyu', code, name, set: code.replace(/-\d{3}$/, ''), variants});
  }
  return map;
}

function parseConan() {
  const map = new Map();
  for (const line of (window.CONAN_RAW || '').trim().split('\n')) {
    const [code, name, vs] = line.split('|');
    if (!code) continue;
    const def = code.startsWith('D') ? 'D' : code.startsWith('PR') ? 'PR' : code.startsWith('SP') ? 'SP' : 'C';
    const raw = (vs || def).split(',').map(v => {
      const [suf, rar] = v.includes(':') ? v.split(':') : ['', v];
      return {suf, rarity: rar};
    });
    const seen = {};
    const variants = raw.map(v => {
      let label = /^Sec/i.test(v.suf) ? 'SEC' + v.suf.slice(3) : v.rarity;
      if (/^_/.test(v.suf)) label = v.rarity + v.suf;
      seen[label] = (seen[label] || 0) + 1;
      if (seen[label] > 1) label += '-' + seen[label];
      return {label, rarity: v.rarity};
    });
    const pack = code.startsWith('B') ? 'CT-P' + code.slice(1, 3) : code.startsWith('D') ? 'CT-D' + code.slice(1, 3) : code.slice(0, 2) + 'カード';
    map.set(code, {kind: 'conan', code, name, set: pack, variants});
  }
  return map;
}

const DB = {haikyu: parseHaikyu(), conan: parseConan()};

// 排球少年卡圖指紋：順序 = 卡表展開後的版本順序
window.HAIKYU_HASH = (() => {
  const raw = (window.HAIKYU_HASH_RAW || '').replace(/\s/g, '');
  const full = (window.HAIKYU_HASH_FULL_RAW || '').replace(/\s/g, '');
  const list = [];
  let i = 0;
  for (const c of DB.haikyu.values()) c.variants.forEach((v, vi) => {
    const h = raw.slice(i * 16, i * 16 + 16), f = full.slice(i * 16, i * 16 + 16);
    if (h.length === 16 && f.length === 16) list.push([c.code, vi, h, f]);
    i++;
  });
  return list.length ? list : null;
})();

// 寶可夢：即時查 TCGdex（日文）
const TCGDEX = 'https://api.tcgdex.net/v2/ja';
let pokemonSets = null;
async function getPokemonSets() {
  if (pokemonSets) return pokemonSets;
  try {
    const cached = JSON.parse(localStorage.getItem('toreka-pk-sets') || 'null');
    if (cached && Date.now() - cached.t < 7 * 864e5) return pokemonSets = cached.sets;
  } catch {}
  const list = await (await fetch(`${TCGDEX}/sets`)).json();
  pokemonSets = list.map(s => ({id: s.id, name: s.name, official: s.cardCount?.official || 0}));
  try { localStorage.setItem('toreka-pk-sets', JSON.stringify({t: Date.now(), sets: pokemonSets})); } catch {}
  return pokemonSets;
}

function setRank(id) {
  const m = id.match(/^([A-Za-z]+)(\d*)/) || [];
  const order = {M: 6, SV: 5, S: 4, SM: 3, XY: 2, BW: 1};
  return (order[(m[1] || '').toUpperCase()] || 0) * 1000 + (+m[2] || 0);
}

const PK_RARITY = {
  'Common': 'C', 'Uncommon': 'U', 'Rare': 'R', 'Double rare': 'RR', 'Triple rare': 'RRR',
  'Illustration rare': 'AR', 'Special illustration rare': 'SAR', 'Ultra Rare': 'SR',
  'Hyper rare': 'UR', 'ACE SPEC Rare': 'ACE', 'Shiny rare': 'S', 'Shiny Ultra Rare': 'SSR',
  'Mega Hyper Rare': 'MUR', 'Black White Rare': 'BWR'
};

async function pokemonCard(setId, localId) {
  const r = await fetch(`${TCGDEX}/sets/${encodeURIComponent(setId)}/${encodeURIComponent(localId)}`);
  if (!r.ok) return null;
  const c = await r.json();
  const rarity = PK_RARITY[c.rarity] || (c.rarity && c.rarity !== 'None' ? c.rarity : '');
  return {
    kind: 'pokemon', code: `${c.set.id} ${c.localId}/${c.set.cardCount?.official || '?'}`,
    name: c.name, set: `${c.set.id} ${c.set.name}`,
    variants: [{label: rarity || '—', rarity, img: c.image ? c.image + '/low.webp' : ''}]
  };
}

// 依「卡號／總數」與系列代號找寶可夢卡
async function lookupPokemon(num, total, setHint) {
  const sets = await getPokemonSets();
  let pool;
  if (/^[A-Z]+-P$/i.test(total)) {
    pool = sets.filter(s => s.id.toUpperCase() === total.toUpperCase());
  } else {
    pool = sets.filter(s => s.official === +total);
    if (setHint) {
      const hinted = pool.filter(s => s.id.toUpperCase() === setHint.toUpperCase());
      if (hinted.length) pool = hinted;
    }
  }
  pool.sort((a, b) => setRank(b.id) - setRank(a.id));
  const localId = String(num).padStart(3, '0');
  const found = await Promise.all(pool.slice(0, 6).map(s => pokemonCard(s.id, localId).catch(() => null)));
  return found.filter(Boolean);
}

// ───────────────────────── 卡號解析 ─────────────────────────
const DIGIT = {O: '0', Q: '0', D: '0', I: '1', L: '1', '|': '1', '!': '1', Z: '2', S: '5', B: '8', G: '6', T: '7'};
const fixDigits = s => s.replace(/[OQDILZSBGT|!]/g, ch => DIGIT[ch] || ch);

function findCodes(rawText, setIds) {
  const text = rawText.normalize('NFKC').replace(/[‐‑‒–—−_~=]/g, '-');
  const up = text.toUpperCase();
  const flat = up.replace(/\s+/g, '');
  const out = [];
  const push = (kind, code, extra = {}) => {
    if (!out.some(o => o.kind === kind && o.code === code)) out.push({kind, code, ...extra});
  };

  // 排球少年：HV-P01-009、HV-D01-001、HV-PR-012、HVBP-001、HVBP2-001
  for (const m of flat.matchAll(/H[VYW]-?(PR|BP2|BP|[PD][0-9OQDILZSBGT]{2})-?([0-9OQDILZSBGT|!]{3})/g)) {
    let mid = m[1];
    if (/^[PD]/.test(mid) && mid !== 'PR') mid = mid[0] + fixDigits(mid.slice(1));
    const num = fixDigits(m[2]);
    const code = mid.startsWith('BP') ? `HV${mid}-${num}` : `HV-${mid}-${num}`;
    if (DB.haikyu.has(code)) push('haikyu', code);
  }

  // 柯南：B01001、D01001、PR001、SP001（印在右下角直向）
  for (const m of flat.matchAll(/([B8D0])([0-9OQDILZSBGT|!]{5})/g)) {
    const code = (m[1] === '8' ? 'B' : m[1] === '0' ? 'D' : m[1]) + fixDigits(m[2]);
    if (DB.conan.has(code)) push('conan', code);
  }
  for (const m of flat.matchAll(/(PR|SP)([0-9OQDILZSBGT|!]{3})(?![0-9])/g)) {
    const code = m[1] + fixDigits(m[2]);
    if (DB.conan.has(code)) push('conan', code);
  }

  // 寶可夢：069/108、001/SV-P，加上系列代號（SV3、M2a…）
  // 系列代號通常緊貼在卡號前面（OCR 常會把空格吃掉，或漏掉第一個字）
  const setUpper = (setIds || []).map(s => s.toUpperCase()).filter(s => /\d/.test(s)).sort((a, b) => b.length - a.length);
  const hintBefore = before => {
    const tail = before.replace(/[^A-Z0-9]/g, '').slice(-6);
    for (const id of setUpper) if (tail.endsWith(id)) return id;
    for (const id of setUpper) if (id.length >= 3 && tail.endsWith(id.slice(1))) return id;
    return null;
  };
  for (const m of flat.matchAll(/([0-9OQDILZSBGT|!]{3})\/([0-9OQDILZSBGT|!]{2,3}|[A-Z]{1,2}-P)(?![0-9])/g)) {
    const num = fixDigits(m[1]);
    const total = /-P$/.test(m[2]) ? m[2] : fixDigits(m[2]);
    if (!/^\d{3}$/.test(num) || (!/-P$/.test(total) && !/^\d{2,3}$/.test(total))) continue;
    if (+num === 0) continue;
    push('pokemon', `${num}/${total}`, {num, total, setHint: hintBefore(flat.slice(Math.max(0, m.index - 8), m.index))});
  }
  return out;
}

// ───────────────────────── 影像處理與 OCR ─────────────────────────
const CARD_W = 900, CARD_H = Math.round(900 * 88 / 63);

function cardCanvas(source, sx, sy, sw, sh) {
  const c = document.createElement('canvas');
  c.width = CARD_W; c.height = CARD_H;
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, sx, sy, sw, sh, 0, 0, CARD_W, CARD_H);
  return c;
}

// 卡片沒對正時：以中心旋轉 rot 度、縮放 z、位移 (dx, dy)（以卡寬高比例計）後重畫成卡片尺寸
function transformCard(card, z, rot, dx = 0, dy = 0) {
  const c = document.createElement('canvas');
  c.width = card.width; c.height = card.height;
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.translate(c.width / 2, c.height / 2);
  g.rotate(rot * Math.PI / 180);
  g.scale(1 / z, 1 / z);
  g.translate(-c.width / 2 - dx * c.width, -c.height / 2 - dy * c.height);
  g.drawImage(card, 0, 0);
  return c;
}

// 排球少年圖像比對：先找最好的縮放與角度，再微調位置
function bestImageMatch(card) {
  let best = null;
  const tryOne = (z, rot, dx, dy) => {
    const m = matchHaikyuImage(transformCard(card, z, rot, dx, dy));
    if (!best || (m.scored[0]?.dist ?? 99) < (best.scored[0]?.dist ?? 99)) { best = m; best.t = [z, rot, dx, dy]; }
  };
  for (const z of [1, 0.95, 0.9, 0.85, 0.8]) for (const rot of [0, -3, 3, -6, 6]) tryOne(z, rot, 0, 0);
  if ((best.scored[0]?.dist ?? 99) > 8) {
    const [z, rot] = best.t;
    for (const r of [rot - 1.5, rot, rot + 1.5]) for (const dx of [-0.03, 0, 0.03]) for (const dy of [-0.03, 0, 0.03]) if (r !== rot || dx || dy) tryOne(z, r, dx, dy);
  }
  return best;
}

// 卡片比框小時：取中央 z 倍的範圍放大回卡片尺寸
function zoomCard(card, z) {
  return cardCanvas(card, card.width * (1 - z) / 2, card.height * (1 - z) / 2, card.width * z, card.height * z);
}

// 從卡片畫面切出一塊，放大、轉灰階、拉高對比；rotate: 0 / 90 / -90；invert: 反白
function region(card, fx, fy, fw, fh, {rotate = 0, skew = 0, scale = 3, invert = false, bin = false, adapt = '', smooth = false} = {}) {
  const sw = card.width * fw, sh = card.height * fh;
  const out = document.createElement('canvas');
  const w = Math.round(sw * scale), h = Math.round(sh * scale);
  if (rotate) { out.width = h; out.height = w; } else { out.width = w; out.height = h; }
  const g = out.getContext('2d');
  g.imageSmoothingQuality = 'high';
  if (rotate || skew) {
    g.fillStyle = '#888'; g.fillRect(0, 0, out.width, out.height);
    g.translate(out.width / 2, out.height / 2);
    g.rotate((rotate + skew) * Math.PI / 180);
    g.drawImage(card, card.width * fx, card.height * fy, sw, sh, -w / 2, -h / 2, w, h);
    g.setTransform(1, 0, 0, 1, 0, 0);
  } else {
    g.drawImage(card, card.width * fx, card.height * fy, sw, sh, 0, 0, w, h);
  }
  const img = g.getImageData(0, 0, out.width, out.height);
  const d = img.data;
  if (smooth) {
    // 5×5 平均：放大後的雜訊點會被抹掉，字的筆畫還留著
    const W = out.width, H = out.height, src = new Uint8ClampedArray(d.length);
    src.set(d);
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
      for (let ch = 0; ch < 3; ch++) {
        let t = 0;
        for (let k = -2; k <= 2; k++) for (let j = -2; j <= 2; j++) t += src[((y + k) * W + x + j) * 4 + ch];
        d[(y * W + x) * 4 + ch] = t / 25;
      }
    }
  }
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) {
    const y = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0;
    d[i] = y; hist[y]++;
  }
  const total = d.length / 4;
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > total * 0.02) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > total * 0.02) { hi = v; break; } }
  const span = Math.max(1, hi - lo);
  const h2 = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) {
    let v = Math.max(0, Math.min(255, (d[i] - lo) * 255 / span)) | 0;
    if (invert) v = 255 - v;
    d[i] = d[i + 1] = d[i + 2] = v;
    h2[v]++;
  }
  if (adapt) {
    // 局部門檻：每個像素和周圍平均比較。light = 找比周圍亮的字，dark = 找比周圍暗的字
    const W = out.width, H = out.height;
    const ii = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) {
        row += d[(y * W + x) * 4];
        ii[(y + 1) * (W + 1) + x + 1] = ii[y * (W + 1) + x + 1] + row;
      }
    }
    const r = Math.max(8, Math.round(Math.min(W, H) / 8));
    const bw = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
        const mean = (ii[y1 * (W + 1) + x1] - ii[y0 * (W + 1) + x1] - ii[y1 * (W + 1) + x0] + ii[y0 * (W + 1) + x0]) / ((y1 - y0) * (x1 - x0));
        const v = d[(y * W + x) * 4];
        bw[y * W + x] = adapt === 'light' ? (v > mean + 18 ? 0 : 255) : (v < mean - 18 ? 0 : 255);
      }
    }
    for (let i = 0; i < bw.length; i++) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = bw[i];
  } else if (bin) {
    // Otsu 門檻，並讓多數像素（底色）變白、文字變黑
    let sum = 0, sumB = 0, wB = 0, best = 0, th = 128;
    for (let v = 0; v < 256; v++) sum += v * h2[v];
    for (let v = 0; v < 256; v++) {
      wB += h2[v]; if (!wB) continue;
      const wF = total - wB; if (!wF) break;
      sumB += v * h2[v];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) ** 2;
      if (between > best) { best = between; th = v; }
    }
    let dark = 0;
    for (let v = 0; v <= th; v++) dark += h2[v];
    const flip = dark > total / 2;
    for (let i = 0; i < d.length; i += 4) {
      let v = d[i] > th ? 255 : 0;
      if (flip) v = 255 - v;
      d[i] = d[i + 1] = d[i + 2] = v;
    }
  }
  g.putImageData(img, 0, 0);
  return out;
}

// ───────────────────────── 圖像指紋（pHash） ─────────────────────────
// 取卡片插圖區域，縮成 32×32 灰階，做 DCT，取低頻 8×8 與中位數比較 → 64 bit
function shrink(src, sx, sy, sw, sh, size) {
  let c = document.createElement('canvas');
  let w = Math.round(sw), h = Math.round(sh);
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  while (w > size * 2 || h > size * 2) {
    const n = document.createElement('canvas');
    w = Math.max(size, Math.round(w / 2)); h = Math.max(size, Math.round(h / 2));
    n.width = w; n.height = h;
    const g = n.getContext('2d'); g.imageSmoothingQuality = 'high';
    g.drawImage(c, 0, 0, w, h); c = n;
  }
  const o = document.createElement('canvas');
  o.width = o.height = size;
  const g = o.getContext('2d'); g.imageSmoothingQuality = 'high';
  g.drawImage(c, 0, 0, size, size);
  return g.getImageData(0, 0, size, size).data;
}

const DCT32 = (() => {
  const m = [];
  for (let u = 0; u < 8; u++) {
    m[u] = new Float64Array(32);
    for (let x = 0; x < 32; x++) m[u][x] = Math.cos((2 * x + 1) * u * Math.PI / 64);
  }
  return m;
})();

function phash(card, fx = 0.08, fy = 0.06, fw = 0.84, fh = 0.74) {
  const d = shrink(card, card.width * fx, card.height * fy, card.width * fw, card.height * fh, 32);
  const gray = new Float64Array(1024);
  for (let i = 0; i < 1024; i++) gray[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
  const coef = [];
  for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) {
    let sum = 0;
    for (let y = 0; y < 32; y++) {
      let row = 0;
      for (let x = 0; x < 32; x++) row += gray[y * 32 + x] * DCT32[v][x];
      sum += row * DCT32[u][y];
    }
    coef.push(sum);
  }
  const sorted = coef.slice(1).sort((a, b) => a - b);
  const med = sorted[31];
  let hex = '';
  for (let i = 0; i < 64; i += 4) {
    let n = 0;
    for (let j = 0; j < 4; j++) n = n * 2 + (coef[i + j] > med ? 1 : 0);
    hex += n.toString(16);
  }
  return hex;
}

const POP = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
function hamming(a, b) {
  let n = 0;
  for (let i = 0; i < 16; i++) n += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
  return n;
}

// 排球少年：和官方卡圖比對。dist = 插圖區差異 + 整張卡（版型）差異，0～128，越小越像
function matchHaikyuImage(card) {
  const list = window.HAIKYU_HASH;
  if (!list) return {hash: '', scored: []};
  const h = phash(card), f = phash(card, 0, 0, 1, 1);
  const scored = list.map(([code, vi, hash, fhash]) => {
    const a = hamming(h, hash), b = hamming(f, fhash);
    return {code, vi, dist: a + b, art: a, full: b};
  }).sort((x, y) => x.dist - y.dist);
  return {hash: h, scored};
}

let workerPromise = null;
function getWorker() {
  if (!workerPromise) {
    if (!window.Tesseract) throw new Error('OCR 引擎沒有載入，請確認網路後重新整理');
    workerPromise = Tesseract.createWorker('eng', 1, {
      logger: m => {
        if (m.status && m.status !== 'recognizing text' && busy) {
          setStatus(`第一次使用，正在下載文字辨識引擎… ${Math.round((m.progress || 0) * 100)}%`);
        }
      }
    }).then(async w => {
      await w.setParameters({
        tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-/',
        tessedit_pageseg_mode: '11',
        user_defined_dpi: '300'
      });
      return w;
    }).catch(e => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

let currentPsm = '11';
async function ocr(canvas, psm = '11') {
  const w = await getWorker();
  if (psm !== currentPsm) { await w.setParameters({tessedit_pageseg_mode: psm}); currentPsm = psm; }
  const {data} = await w.recognize(canvas);
  return data.text || '';
}

// 一張卡片畫面 → 可能的卡號（依序嘗試，找到就停）
async function readCard(card, {deep = false} = {}) {
  const sets = pokemonSets || await getPokemonSets().catch(() => []);
  const setIds = sets.map(s => s.id);
  // 依卡片版面：寶可夢、排球少年的卡號在左下；柯南的卡號在右下角、直向印刷
  const passes = [
    ['左下', () => region(card, 0, 0.895, 0.45, 0.1, {scale: 4, bin: true}), '6'],
    ['左下淺字', () => region(card, 0, 0.895, 0.45, 0.1, {scale: 4, adapt: 'light'}), '6'],
    ['右下直向', () => region(card, 0.945, 0.76, 0.055, 0.24, {rotate: 90, scale: 4, bin: true}), '6'],
    ['右下直向淺字', () => region(card, 0.945, 0.76, 0.055, 0.24, {rotate: 90, scale: 4, adapt: 'light'}), '6'],
    ['下緣', () => region(card, 0, 0.84, 1, 0.16, {scale: 3, bin: true}), '11'],
    ['右側直向', () => region(card, 0.88, 0.5, 0.12, 0.5, {rotate: 90, scale: 3, bin: true}), '11'],
  ];
  if (deep) {
    passes.push(
      ['左下去雜訊', () => region(card, 0, 0.895, 0.45, 0.1, {scale: 4, bin: true, smooth: true}), '6'],
      ['右下直向去雜訊', () => region(card, 0.945, 0.76, 0.055, 0.24, {rotate: 90, scale: 4, bin: true, smooth: true}), '6'],
      ['右下直向淺字去雜訊', () => region(card, 0.945, 0.76, 0.055, 0.24, {rotate: 90, scale: 4, adapt: 'light', smooth: true}), '6'],
      ['左下深字', () => region(card, 0, 0.895, 0.45, 0.1, {scale: 4, adapt: 'dark'}), '6'],
      ['下緣淺字', () => region(card, 0, 0.84, 1, 0.16, {scale: 3, adapt: 'light'}), '11'],
      ['下緣灰階', () => region(card, 0, 0.84, 1, 0.16, {scale: 3}), '11'],
      ['下緣反白', () => region(card, 0, 0.84, 1, 0.16, {scale: 3, invert: true}), '11'],
      ['右側直向灰階', () => region(card, 0.88, 0.5, 0.12, 0.5, {rotate: 90, scale: 3}), '11'],
      ['右側反向', () => region(card, 0.88, 0.5, 0.12, 0.5, {rotate: -90, scale: 3, bin: true}), '11'],
      ['整張', () => region(card, 0, 0, 1, 1, {scale: 1.6, bin: true}), '11']
    );
  }
  let raw = '';
  for (const [label, make, psm] of passes) {
    const text = await ocr(make(), psm);
    raw += `【${label}】${text.trim()}\n`;
    const codes = findCodes(text, setIds);
    if (codes.length) return {codes, raw};
  }
  return {codes: [], raw};
}

// 圖像比對結果 → 候選（同一卡號只取最像的版本）
function imageCandidates(scored, maxDist, limit = 3) {
  const out = [], seen = new Set();
  for (const s of scored) {
    if (s.dist > maxDist || out.length >= limit) break;
    if (seen.has(s.code)) continue;
    seen.add(s.code);
    out.push({...DB.haikyu.get(s.code), pick: s.vi, via: `圖像比對（可能是，請核對）`});
  }
  return out;
}

// 圖像夠確定：最像的距離小，而且和第二像的「不同卡號」拉開差距
function confidentImage(scored) {
  const best = scored[0];
  if (!best || best.dist > 20) return null;
  const other = scored.find(s => s.code !== best.code);
  if (other && other.dist - best.dist < 12) return null;
  return best;
}

async function codesToCandidates(codes) {
  const out = [];
  for (const c of codes) {
    if (c.kind === 'haikyu' || c.kind === 'conan') out.push(DB[c.kind].get(c.code));
    else if (c.kind === 'pokemon') out.push(...await lookupPokemon(c.num, c.total, c.setHint).catch(() => []));
  }
  return out.filter(Boolean);
}

// ───────────────────────── 候選卡片 UI ─────────────────────────
function candidateEl(cand, onPick) {
  const box = el('div', null, 'cand');
  const pick = cand.pick || 0;
  const firstImg = cand.variants[pick]?.img || cand.variants.find(v => v.img)?.img;
  if (firstImg) {
    const img = el('img');
    img.src = firstImg; img.alt = ''; img.loading = 'lazy';
    img.onerror = () => img.remove();
    box.append(img);
  }
  const body = el('div', null, 'body');
  body.append(el('div', cand.name, 'name'));
  const meta = el('div');
  meta.append(el('span', KIND[cand.kind], 'tag'), el('span', cand.code, 'code'));
  body.append(meta, el('div', cand.set + (cand.via ? `｜${cand.via}` : ''), 'muted'));
  const row = el('div', null, 'row');
  row.style.marginTop = '6px';
  cand.variants.forEach((v, i) => {
    const b = el('button', `＋ ${v.label && v.label !== '—' ? v.label : '加入'}`, 'small' + (i === pick ? '' : ' secondary'));
    b.onclick = () => onPick(cand, i);
    if (v.img && cand.variants.length > 1) {
      b.onmouseenter = b.onfocus = () => { const im = box.querySelector('img'); if (im) im.src = v.img; };
    }
    row.append(b);
  });
  body.append(row);
  box.append(body);
  return box;
}

// 掃描／搜尋到的卡片直接加入待售清單（之後可改版本、數量）
function keyOf(kind, base, variants, vi) {
  const v = variants?.[vi];
  return kind === 'pokemon' ? base : `${base} ${v?.label || ''}`.trim();
}

let lastAdded = null;
function addScanned(cand, vi = 0) {
  const kind = KIND[cand.kind];
  const code = keyOf(cand.kind, cand.code, cand.variants, vi);
  let c = data.cards.find(x => x.code === code && x.kind === kind);
  if (c) c.n++;
  else {
    c = {id: Date.now() + Math.random(), kind, kindId: cand.kind, base: cand.code, code, name: cand.name,
      set: cand.set, variants: cand.variants, vi, n: 1,
      unsure: cand.variants.length > 1 && !cand.via};
    data.cards.unshift(c);
  }
  lastAdded = c.id;
  save();
  toast(`已加入：${cand.name} ${cand.variants[vi]?.label || ''}`, () => {
    const x = data.cards.find(y => y.id === lastAdded);
    if (x && --x.n <= 0) data.cards.splice(data.cards.indexOf(x), 1);
    save();
  });
  return c;
}

let toastTimer = null;
function toast(text, undo) {
  const t = $('toast');
  t.replaceChildren(el('span', text));
  if (undo) {
    const b = el('button', '復原', 'small secondary');
    b.onclick = () => { undo(); t.hidden = true; };
    t.append(b);
  }
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 5000);
}

function showCandidates(cands, target = $('candidates')) {
  target.replaceChildren();
  for (const c of cands) target.append(candidateEl(c, (cand, i) => {
    addScanned(cand, i);
    flash();
    setStatus('已加入待售清單。繼續下一張。');
    if (target === $('candidates')) target.replaceChildren();
  }));
}

// ───────────────────────── 掃描流程 ─────────────────────────
let busy = false;
let lastAuto = {code: '', t: 0};

async function recognizeCard(card, {auto = false, deep = false} = {}) {
  if (busy) return null;
  busy = true;
  $('scan').disabled = true;
  if (!auto) setStatus('辨識中…');
  try {
    // 1) 排球少年：先比對整張卡圖（很快）。卡片不一定填滿框，試幾種縮放取最像的
    const img = bestImageMatch(card);
    const sure = confidentImage(img.scored);
    if (sure) {
      $('ocr-details').hidden = false;
      $('ocr-raw').textContent = `圖像比對：最像 ${sure.code}（差異 ${sure.dist}/128）`;
      return [{...DB.haikyu.get(sure.code), pick: sure.vi, via: "圖像比對・很像"}];
    }
    // 2) 讀卡號（照片裡卡片較小時，也試縮放後的版本）
    let {codes, raw} = await readCard(card, {deep});
    if (!codes.length && deep) {
      for (const z of [0.85, 0.75]) {
        const r = await readCard(zoomCard(card, z));
        raw += `（縮放 ${z}）\n` + r.raw;
        if (r.codes.length) { codes = r.codes; break; }
      }
    }
    $('ocr-details').hidden = false;
    $('ocr-raw').textContent = (raw.trim() || '（沒有讀到文字）') + `\n圖像比對：最像 ${img.scored.slice(0, 3).map(s => s.code + '(' + s.dist + ')').join(' ')}`;
    if (!codes.length) {
      // 3) 讀不到卡號時，退回圖像比對的前幾名（手動模式才顯示）
      const guess = auto ? [] : imageCandidates(img.scored, 24, 3);
      if (guess.length) return guess;
      if (!auto) setStatus('沒認出來。常見原因：光線太暗（開「補光」或靠近窗邊）、卡片下緣模糊或反光。也可以用下面的搜尋。');
      return null;
    }
    let cands = await codesToCandidates(codes);
    if (!cands.length && !auto) cands = imageCandidates(img.scored, 24, 3);
    // 讀到排球少年卡號時，用圖像比對猜版本（例如アートイラスト版）
    for (const c of cands) if (c.kind === 'haikyu') {
      const m = img.scored.find(s => s.code === c.code);
      if (m && m.dist <= 26) c.pick = m.vi;
    }
    if (!cands.length) {
      setStatus(`讀到 ${codes.map(c => c.code).join('、')}，但資料庫查不到。可以用搜尋手動找。`);
      return null;
    }
    return cands;
  } catch (e) {
    setStatus(`辨識失敗：${e.message || e}`);
    return null;
  } finally {
    busy = false;
    $('scan').disabled = !cameraSession?.stream;
  }
}

function handleResult(cands, {auto = false} = {}) {
  if (!cands) return;
  if (auto) {
    const key = cands.map(c => c.code).join(',');
    if (key === lastAuto.code && Date.now() - lastAuto.t < 4000) { lastAuto.t = Date.now(); return; }
    lastAuto = {code: key, t: Date.now()};
    if (cands.length === 1) {
      addScanned(cands[0], cands[0].pick || 0);
      beep(true); flash();
      const c = cands[0];
      setStatus(`✓ ${c.name}（${c.code}）已加入${c.variants.length > 1 && !c.via ? '，版本請在清單裡確認' : ''}。換下一張。`);
      $('candidates').replaceChildren();
      return;
    }
    beep(false);
    setStatus('找到幾個可能的卡片，請點選正確的那張。');
    showCandidates(cands);
    return;
  }
  setStatus(cands.length === 1 ? '請核對卡片，點選版本加入。' : '找到幾個可能的卡片，請點選正確的那張。');
  showCandidates(cands);
}

// ───────────────────────── 相機 ─────────────────────────
const video = $('video');
const frame = $('frame');
let cameraSession = null;
let autoOn = false;

function stopCamera() {
  const old = cameraSession;
  cameraSession = null;
  old?.stream?.getTracks().forEach(t => t.stop());
  video.srcObject = null;
  $('preview').hidden = true;
  $('camera-tools').hidden = true;
  $('scan').disabled = true;
  $('auto').disabled = true;
  setAuto(false);
  $('camera-info').textContent = '';
}

function fitFrame() {
  if (!video.videoWidth) return;
  const w = Math.min(88, 88 * video.videoHeight / video.videoWidth * 63 / 88);
  frame.style.width = `${w}%`;
}

async function openCamera(deviceId = '') {
  stopCamera();
  const session = {};
  cameraSession = session;
  setStatus('正在開啟相機…');
  try {
    const media = navigator.mediaDevices;
    if (!media?.getUserMedia) throw new Error('請用 Safari 開啟這個網址（需要 HTTPS）');
    const stream = await media.getUserMedia({
      audio: false,
      video: {
        ...(deviceId ? {deviceId: {exact: deviceId}} : {facingMode: {ideal: 'environment'}}),
        width: {ideal: 3840}, height: {ideal: 2160}
      }
    });
    if (cameraSession !== session) { stream.getTracks().forEach(t => t.stop()); return; }
    session.stream = stream;
    const track = stream.getVideoTracks()[0];
    session.track = track;
    video.srcObject = stream;
    $('preview').hidden = false;
    await video.play();
    if (cameraSession !== session) return;
    fitFrame();

    const caps = track.getCapabilities?.() || {};
    const adv = {};
    if (caps.focusMode?.includes('continuous')) adv.focusMode = 'continuous';
    if (Object.keys(adv).length) await track.applyConstraints({advanced: [adv]}).catch(() => {});
    $('camera-tools').hidden = false;
    if (caps.zoom && caps.zoom.max > caps.zoom.min) {
      const z = $('zoom');
      z.min = caps.zoom.min; z.max = Math.min(caps.zoom.max, 5); z.step = caps.zoom.step || 0.1;
      z.value = track.getSettings().zoom || caps.zoom.min;
      $('zoom-label').hidden = false;
    } else $('zoom-label').hidden = true;
    $('torch').hidden = !caps.torch;

    const devices = await media.enumerateDevices().catch(() => []);
    const cams = devices.filter(d => d.kind === 'videoinput' && d.deviceId);
    const sel = $('camera');
    sel.replaceChildren(new Option('自動（後鏡頭）', ''));
    cams.forEach((d, i) => sel.add(new Option(d.label || `相機 ${i + 1}`, d.deviceId)));
    sel.value = deviceId || '';
    $('camera-label').hidden = cams.length < 2;

    const s = track.getSettings?.() || {};
    $('camera-info').textContent = `畫面 ${video.videoWidth}×${video.videoHeight}` +
      (s.focusMode ? `｜對焦：${s.focusMode === 'continuous' ? '連續' : s.focusMode}` : '');
    $('scan').disabled = false;
    $('auto').disabled = false;
    setStatus('把卡片對齊綠框，按「辨識框內」，或開「自動連續掃描」一直換卡。');
  } catch (e) {
    if (cameraSession !== session) return;
    stopCamera();
    setStatus(`相機開啟失敗（${e.name || '錯誤'}）：${e.message}。可以改用「用相機拍一張」。`);
  }
}

function grabFrame() {
  if (!cameraSession?.stream || video.readyState < 2) return null;
  const vb = video.getBoundingClientRect();
  const fb = frame.getBoundingClientRect();
  const sx = video.videoWidth / vb.width, sy = video.videoHeight / vb.height;
  return cardCanvas(video, (fb.left - vb.left) * sx, (fb.top - vb.top) * sy, fb.width * sx, fb.height * sy);
}

$('start').onclick = () => { unlockAudio(); openCamera(); };
$('stop').onclick = () => { stopCamera(); setStatus('相機已停止。'); };
$('camera').onchange = () => openCamera($('camera').value);
$('zoom').oninput = () => cameraSession?.track?.applyConstraints({advanced: [{zoom: +$('zoom').value}]}).catch(() => {});
$('torch').onclick = async () => {
  const t = cameraSession?.track; if (!t) return;
  const on = !$('torch').classList.contains('on');
  await t.applyConstraints({advanced: [{torch: on}]}).catch(() => {});
  $('torch').classList.toggle('on', on);
};
video.onresize = fitFrame;
window.addEventListener('pagehide', stopCamera);
document.addEventListener('visibilitychange', () => { if (document.hidden) setAuto(false); });

$('scan').onclick = async () => {
  const card = grabFrame();
  if (!card) return;
  handleResult(await recognizeCard(card, {deep: true}));
};

function setAuto(on) {
  autoOn = on;
  const b = $('auto');
  b.textContent = `自動連續掃描：${on ? '開' : '關'}`;
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', on);
  if (on) autoLoop();
}
$('auto').onclick = () => { unlockAudio(); setAuto(!autoOn); if (autoOn) setStatus('自動掃描中：把卡片放進框內，聽到「嗶」就換下一張。'); };

async function autoLoop() {
  while (autoOn && cameraSession?.stream) {
    if (!busy && !$('candidates').children.length) {
      const card = grabFrame();
      if (card) handleResult(await recognizeCard(card, {auto: true}), {auto: true});
    }
    await new Promise(r => setTimeout(r, 300));
  }
}

// 拍照／相簿
async function fromFile(file) {
  if (!file) return;
  setAuto(false);
  setStatus('讀取相片中…');
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let {naturalWidth: w, naturalHeight: h} = img;
    // 橫拍的照片轉成直的
    let src = img;
    if (w > h) {
      const r = document.createElement('canvas');
      r.width = h; r.height = w;
      const g = r.getContext('2d');
      g.translate(h, 0); g.rotate(Math.PI / 2); g.drawImage(img, 0, 0);
      src = r; [w, h] = [h, w];
    }
    // 依卡片比例取中央最大的一塊
    let cw = w, ch = w * 88 / 63;
    if (ch > h) { ch = h; cw = h * 63 / 88; }
    const card = cardCanvas(src, (w - cw) / 2, (h - ch) / 2, cw, ch);
    let cands = await recognizeCard(card, {deep: true});
    if (!cands) {
      // 卡片沒有填滿照片時，改讀整張照片
      const whole = document.createElement('canvas');
      const s = Math.min(1, 2400 / Math.max(w, h));
      whole.width = w * s; whole.height = h * s;
      whole.getContext('2d').drawImage(src, 0, 0, whole.width, whole.height);
      setStatus('再試一次：讀取整張照片…');
      busy = true;
      try {
        const text = await ocr(region(whole, 0, 0, 1, 1, {scale: 1}));
        $('ocr-raw').textContent += `\n【整張照片】${text.trim()}`;
        const codes = findCodes(text, (pokemonSets || []).map(s => s.id));
        cands = codes.length ? await codesToCandidates(codes) : null;
      } finally { busy = false; }
    }
    if (cands?.length) handleResult(cands);
    else setStatus('沒認出來。拍照時讓卡片填滿畫面、光線充足、下緣的卡號清楚；或用下面的搜尋。');
  } catch (e) {
    setStatus(`無法讀取相片：${e.message || e}`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
$('photo-camera').onchange = e => { const f = e.target.files[0]; e.target.value = ''; fromFile(f); };
$('photo-album').onchange = e => { const f = e.target.files[0]; e.target.value = ''; fromFile(f); };

// 提示音與閃光
let audioCtx = null;
function unlockAudio() {
  try { audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch {}
}
function beep(ok) {
  if (!audioCtx) return;
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.frequency.value = ok ? 1320 : 520;
  g.gain.setValueAtTime(0.18, audioCtx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.18);
  o.connect(g).connect(audioCtx.destination);
  o.start(); o.stop(audioCtx.currentTime + 0.2);
  navigator.vibrate?.(ok ? 60 : [40, 60, 40]);
}
function flash() {
  const f = $('flash');
  f.style.transition = 'none'; f.style.opacity = '.55';
  requestAnimationFrame(() => { f.style.transition = 'opacity .4s'; f.style.opacity = '0'; });
}

// ───────────────────────── 搜尋 ─────────────────────────
let searchSeq = 0;
$('search').oninput = () => {
  clearTimeout($('search')._t);
  $('search')._t = setTimeout(runSearch, 250);
};
async function runSearch() {
  const q = $('search').value.trim();
  const seq = ++searchSeq;
  const box = $('search-results');
  if (!q) { box.replaceChildren(); return; }
  const qn = q.normalize('NFKC').toUpperCase().replace(/[\s-]/g, '');
  const results = [];
  for (const db of [DB.haikyu, DB.conan]) {
    for (const c of db.values()) {
      const codeN = c.code.replace(/-/g, '');
      if (codeN.includes(qn) || c.name.normalize('NFKC').replace(/\s/g, '').includes(q.normalize('NFKC').replace(/\s/g, ''))) {
        results.push(c);
        if (results.length >= 30) break;
      }
    }
  }
  // 寶可夢：卡號／總數，或卡名
  const pk = q.toUpperCase().match(/(?:([A-Z]+\d*[A-Z]?)\s+)?(\d{1,3})\s*\/\s*(\d{2,3}|[A-Z]+-P)/);
  const pkSetNum = !pk && q.toUpperCase().match(/^([A-Z]+\d+[A-Z]?)\s+(\d{1,3})$/);
  showCandidates(results, box);
  if (pk || pkSetNum || (!results.length && /[぀-ヿ一-鿿]/.test(q))) {
    box.append(el('p', '查詢寶可夢資料中…', 'muted'));
    let pkc = [];
    try {
      if (pk) pkc = await lookupPokemon(pk[2], pk[3], pk[1]);
      else if (pkSetNum) {
        const set = (await getPokemonSets()).find(s => s.id.toUpperCase() === pkSetNum[1]);
        if (set) pkc = [await pokemonCard(set.id, pkSetNum[2].padStart(3, '0'))].filter(Boolean);
      }
      else {
        const r = await fetch(`${TCGDEX}/cards?name=${encodeURIComponent(q)}`);
        const list = r.ok ? await r.json() : [];
        list.sort((a, b) => setRank(b.id.split('-')[0]) - setRank(a.id.split('-')[0]));
        pkc = (await Promise.all(list.slice(0, 12).map(c => {
          const i = c.id.lastIndexOf('-');
          return pokemonCard(c.id.slice(0, i), c.localId).catch(() => null);
        }))).filter(Boolean);
      }
    } catch {}
    if (seq !== searchSeq) return;
    showCandidates([...results, ...pkc], box);
    if (!results.length && !pkc.length) box.append(el('p', '找不到符合的卡片。', 'muted'));
  } else if (!results.length) {
    box.append(el('p', '找不到符合的卡片。寶可夢請輸入「卡號/總數」，例如 069/108。', 'muted'));
  }
}

// ───────────────────────── 待售清單 ─────────────────────────
// 舊資料（只有卡號字串）也照常顯示；新資料多了圖片、版本選單與報價
function cardImg(c) {
  return c.variants?.[c.vi]?.img || c.variants?.find(v => v.img)?.img || '';
}

function bestQuote(c) {
  return data.quotes.filter(q => q.code === c.code).sort((a, b) => b.price - a.price)[0];
}

function setVersion(c, vi) {
  const oldCode = c.code;
  c.vi = vi;
  c.code = keyOf(c.kindId, c.base, c.variants, vi);
  c.unsure = false;
  const dup = data.cards.find(x => x !== c && x.code === c.code && x.kind === c.kind);
  if (dup) { dup.n += c.n; data.cards.splice(data.cards.indexOf(c), 1); }
  // 這張卡已填的報價屬於舊版本，換版本時一起清掉，避免拿錯價格
  if (!data.cards.some(x => x.code === oldCode)) data.quotes = data.quotes.filter(q => q.code !== oldCode);
  save();
}

function shopLinks(c) {
  const q = `${c.name || ''} ${c.base || c.code}`.trim();
  return [
    ['駿河屋 買取', `https://www.suruga-ya.jp/kaitori/search_buy?search_word=${encodeURIComponent(q)}`],
    ['Google', `https://www.google.com/search?q=${encodeURIComponent(q + ' 買取')}`]
  ];
}

const openPanels = new Set();
function cardRow(c, i) {
  const r = el('div', null, 'item card-item');
  const img = cardImg(c);
  if (img) {
    const im = el('img', null, 'thumb');
    im.src = img; im.alt = ''; im.loading = 'lazy'; im.onerror = () => im.remove();
    r.append(im);
  }
  const body = el('div', null, 'body');
  const title = el('div', c.name || c.code, c.name ? 'name' : 'code');
  body.append(title);
  const meta = el('div', null, 'meta');
  meta.append(el('span', c.kind, 'tag'), el('span', c.base || c.code, 'code muted'));
  if (c.variants?.length > 1) {
    const sel = el('select');
    c.variants.forEach((v, j) => sel.add(new Option(v.label, j)));
    sel.value = c.vi;
    sel.onchange = () => setVersion(c, +sel.value);
    meta.append(sel);
    if (c.unsure) {
      const ok = el('button', '版本待確認 ✓', 'small warn');
      ok.title = '看過實卡、版本正確就按這裡';
      ok.onclick = () => { c.unsure = false; save(); };
      meta.append(ok);
    }
  } else if (c.variants?.[c.vi]?.label && c.variants[c.vi].label !== '—') {
    meta.append(el('span', c.variants[c.vi].label, 'tag'));
  }
  body.append(meta);

  // 報價摘要
  const qs = data.quotes.filter(q => q.code === c.code).sort((a, b) => b.price - a.price);
  const qline = el('div', null, 'quotes-line');
  if (qs.length) {
    qs.forEach(q => {
      const chip = el('span', `${q.store} ¥${q.price.toLocaleString()}`, 'chip');
      const x = el('button', '×', 'chip-x');
      x.setAttribute('aria-label', `刪除 ${q.store} 的報價`);
      x.onclick = () => { data.quotes.splice(data.quotes.indexOf(q), 1); save(); };
      chip.append(x);
      qline.append(chip);
    });
  } else qline.append(el('span', '還沒有報價', 'muted small-text'));
  const toggle = el('button', openPanels.has(c.id) ? '收起' : '查價・填報價', 'small secondary');
  toggle.onclick = () => { openPanels.has(c.id) ? openPanels.delete(c.id) : openPanels.add(c.id); render(); };
  qline.append(toggle);
  body.append(qline);

  if (openPanels.has(c.id)) {
    const panel = el('div', null, 'panel');
    const links = el('div', null, 'row');
    for (const [label, href] of shopLinks(c)) {
      const a = el('a', `${label} ↗`, 'linkbtn');
      a.href = href; a.target = '_blank'; a.rel = 'noopener';
      links.append(a);
    }
    panel.append(links);
    const form = el('div', null, 'row');
    const store = el('input'); store.placeholder = '店名（例：カードラッシュ秋葉原）';
    store.setAttribute('list', 'store-list'); store.className = 'grow';
    store.value = data.lastStore || '';
    const price = el('input'); price.type = 'number'; price.inputMode = 'numeric'; price.min = '0'; price.placeholder = '買取價 ¥'; price.style.width = '110px';
    const add = el('button', '記下', 'small');
    add.onclick = () => {
      const st = store.value.trim(), pr = Number(price.value);
      if (!st || !Number.isFinite(pr) || pr < 0 || price.value === '') { price.focus(); return; }
      data.quotes = data.quotes.filter(q => !(q.code === c.code && q.store === st));
      data.quotes.push({code: c.code, store: st, price: pr, t: Date.now()});
      data.lastStore = st;
      save();
    };
    price.onkeydown = e => { if (e.key === 'Enter') add.click(); };
    form.append(store, price, add);
    panel.append(form, el('small', '只填你確認過的「店頭」買取價。同一家店再填一次會覆蓋。'));
    body.append(panel);
  }
  r.append(body);

  const q = el('div', null, 'qty col');
  const plus = el('button', '+', 'secondary small');
  plus.onclick = () => { c.n++; save(); };
  const minus = el('button', '−', 'secondary small');
  minus.onclick = () => { if (--c.n <= 0) { data.cards.splice(i, 1); } save(); };
  q.append(plus, el('span', `×${c.n}`), minus);
  r.append(q);
  return r;
}

function render() {
  const total = data.cards.reduce((s, c) => s + c.n, 0);
  let priced = 0, sum = 0, unsure = 0;
  for (const c of data.cards) {
    const b = bestQuote(c);
    if (b) { priced += c.n; sum += b.price * c.n; }
    if (c.unsure) unsure += c.n;
  }
  $('count').replaceChildren(
    el('strong', `${total} 張`),
    el('span', `｜已有報價 ${priced} 張｜各卡最高價合計 ¥${sum.toLocaleString()}`),
    ...(unsure ? [el('span', `｜${unsure} 張版本待確認`, 'warn-text')] : [])
  );
  const d = $('cards');
  d.replaceChildren();
  if (!data.cards.length) d.append(el('p', '還沒有卡片。掃描或搜尋後會出現在這裡。', 'muted'));
  data.cards.forEach((c, i) => d.append(cardRow(c, i)));
  // 店名自動完成
  const dl = $('store-list');
  dl.replaceChildren(...[...new Set(data.quotes.map(q => q.store))].map(s => new Option(s)));
  $('qstatus').textContent = `已保存 ${data.quotes.length} 筆報價`;
  if (document.activeElement !== $('quotes')) $('quotes').value = data.quotes.map(q => [q.code, q.store, q.price, q.url || ''].join(',')).join('\n');
}

function addCard({code, kind, name = '', n = 1}, doSave = true) {
  code = code.trim();
  if (!code) return;
  const c = data.cards.find(x => x.code === code && x.kind === kind);
  if (c) { c.n += n; if (name && !c.name) c.name = name; }
  else data.cards.push({code, kind, name, n, id: Date.now() + Math.random()});
  if (doSave) save();
}

$('add').onclick = () => {
  $('codes').value.split('\n').forEach(c => addCard({code: c, kind: $('kind').value}, false));
  $('codes').value = '';
  save();
};

// ───────────────────────── 報價與分析（沿用原本邏輯） ─────────────────────────
$('saveq').onclick = () => {
  const rows = $('quotes').value.split('\n').filter(x => x.trim()).map(x => x.split(',').map(v => v.trim()));
  if (rows.some(r => !r[0] || !r[1] || !r[2] || !Number.isFinite(Number(r[2])) || Number(r[2]) < 0)) {
    $('qstatus').textContent = '格式錯誤，請檢查卡片識別碼、分店與價格';
    return;
  }
  data.quotes = rows.map(r => ({code: r[0], store: r[1], price: Number(r[2]), url: r.slice(3).join(',')}));
  save();
};

$('analyze').onclick = () => {
  $('toast').hidden = true;
  const out = $('result');
  out.replaceChildren();
  const stores = [...new Set(data.quotes.map(q => q.store))];
  const cost = Math.max(0, +$('cost').value || 0);
  const threshold = Math.max(0, +$('threshold').value || 0);
  if (!stores.length || !data.cards.length) {
    out.append(el('p', '需要待售卡片與已確認店頭報價才能計算。'));
    return;
  }
  function calc(ss) {
    let gross = 0, covered = 0;
    const groups = {}, unknown = [];
    data.cards.forEach((c, i) => {
      const q = data.quotes.filter(q => q.code === c.code && ss.includes(q.store)).sort((a, b) => b.price - a.price)[0];
      const label = `${c.name ? c.name + ' ' : ''}${c.code}`;
      if (!q) { unknown.push(`${label} ×${c.n}`); return; }
      gross += q.price * c.n;
      covered += c.n;
      (groups[q.store] ??= []).push({label, n: c.n, sub: q.price * c.n});
    });
    const n = Object.keys(groups).length;
    return {gross, covered, groups, unknown, net: gross - Math.max(0, n - 1) * cost, n};
  }
  const rank = (a, b) => b.covered - a.covered || b.net - a.net || a.n - b.n;
  const oneAll = stores.map(s => calc([s])).sort(rank);
  const one = oneAll[0];
  const pairs = [];
  for (let i = 0; i < stores.length; i++)
    for (let j = i + 1; j < stores.length; j++) pairs.push(calc([stores[i], stores[j]]));
  pairs.sort(rank);
  const bestPair = pairs[0];
  const two = [one, ...pairs.filter(p => p.covered > one.covered || p.net - one.net >= threshold)].sort(rank)[0];
  const all = calc(stores);
  const yen = v => `¥${v.toLocaleString()}`;

  // 建議方案
  const rec = el('section', null, 'rec');
  const storesOf = p => Object.keys(p.groups);
  rec.append(el('h2', `建議：${storesOf(two).length === 1 ? `全部拿去「${storesOf(two)[0]}」` : `分兩家賣：${storesOf(two).join('＋')}`}`));
  rec.append(el('p', `預估拿到 ${yen(two.net)}${two.n > 1 ? `（已扣多跑一家的交通費 ${yen(cost)}）` : ''}｜${two.covered} 張有報價`, 'big'));
  if (two === one && bestPair && bestPair.covered === one.covered && bestPair.net > one.net) {
    rec.append(el('p', `多跑一家（${storesOf(bestPair).join('＋')}）只多 ${yen(bestPair.net - one.net)}，低於你設定的 ${yen(threshold)}，所以不建議。`, 'muted'));
  }
  // 分揀清單
  for (const [store, items] of Object.entries(two.groups)) {
    const box = el('div', null, 'pick-list');
    const subtotal = items.reduce((t, x) => t + x.sub, 0);
    box.append(el('strong', `${store}（${items.reduce((t, x) => t + x.n, 0)} 張・${yen(subtotal)}）`));
    const ul = el('ul');
    items.sort((x, y) => y.sub - x.sub).forEach(x => ul.append(el('li', `${x.label} ×${x.n}　${yen(x.sub)}`)));
    box.append(ul);
    rec.append(box);
  }
  if (two.unknown.length) rec.append(el('p', `還沒報價（先不算進去）：${two.unknown.join('、')}`, 'muted small-text'));
  const unsure = data.cards.filter(c => c.unsure).length;
  if (unsure) rec.append(el('p', `⚠ 有 ${unsure} 種卡的版本還沒確認，價格可能差很多，出門前請先核對。`, 'warn-text'));
  out.append(rec);

  // 比較表
  const tbl = el('table', null, 'cmp');
  const head = el('tr');
  ['方案', '店數', '有報價', '合計', '扣交通費後'].forEach(h => head.append(el('th', h)));
  tbl.append(head);
  const rows = [['只跑一家', one], ...(bestPair ? [['最多兩家', bestPair]] : []), ...(stores.length > 2 ? [['每張都賣最高價', all]] : [])];
  for (const [name, p] of rows) {
    const tr = el('tr');
    if (p === two) tr.className = 'hl';
    [name + (p === two ? ' ★' : ''), p.n, `${p.covered} 張`, yen(p.gross), yen(p.net)].forEach(v => tr.append(el('td', v)));
    tbl.append(tr);
  }
  out.append(tbl);
  out.append(el('small', '先比「有報價的張數」，再比扣掉交通費後的金額。沒報價的卡不代表店家不收。'));
};

$('export').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'}));
  a.download = 'toreka-backup.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

$('clear').onclick = () => {
  if (confirm('確定清空卡片與報價？')) {
    data = {cards: [], quotes: [], staging: []};
    openPanels.clear();
    $('result').replaceChildren();
    save();
  }
};

render();
getPokemonSets().catch(() => {});

// 給測試頁使用
window.TorekaTest = {phash, bestImageMatch, transformCard, recognizeCard, findCodes, region, ocr, phash, hamming, matchHaikyuImage, readCard, cardCanvas, codesToCandidates, DB, getPokemonSets, lookupPokemon};
