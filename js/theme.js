// Pomočniki za videz brez DOM (testirani): velik znesek s centi v manjši pisavi, stalne barve kategorij.

const parts = new Map();
function formatter(currency) {
  if (!parts.has(currency)) {
    let f;
    try { f = new Intl.NumberFormat('sl-SI', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }); } catch { f = new Intl.NumberFormat('sl-SI', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
    parts.set(currency, f);
  }
  return parts.get(currency);
}

/**
 * Znesek razdeljen za prikaz »382« + »,67 €«: { main, rest }.
 * main = predznak in cela števila (z ločili tisočic), rest = decimalna vejica, centi in valuta.
 */
export function moneySplit(value, currency = 'EUR') {
  let main = '', rest = '', inFraction = false;
  for (const p of formatter(currency).formatToParts(value)) {
    if (p.type === 'decimal' || p.type === 'fraction') inFraction = true;
    if (!inFraction && (p.type === 'minusSign' || p.type === 'plusSign' || p.type === 'integer' || p.type === 'group')) main += p.value;
    else if (!inFraction && p.type === 'currency' && !main) main += p.value; // valuta pred zneskom (npr. $)
    else rest += p.value;
  }
  return { main, rest };
}

// Stalne barve glavnih kategorij (krog porabe, ikone): ista kategorija ima vedno isto barvo, ne glede na mesec.
const CATEGORY_COLORS = {
  food: '#ff8a1f',
  transport: '#2b8cff',
  housing: '#7b61ff',
  subscriptions: '#e61e49',
  shopping: '#f2389a',
  sport: '#00b884',
  fun: '#ffb020',
  travel: '#1fb6d9',
  health: '#ff5a68',
  education: '#8f7cf2',
  gifts: '#ff6fb5',
  other: '#8d969e',
};
const PALETTE = ['#4f55f1', '#00a87e', '#ec7e00', '#007bc2', '#e61e49', '#936d62', '#b09000', '#2bb5a0', '#a35cff', '#d9480f'];

/** Barva kategorije: znana glavna kategorija ima svojo, ostale dobijo barvo iz razpršitve id-ja (stalno). */
export function categoryColor(id) {
  if (CATEGORY_COLORS[id]) return CATEGORY_COLORS[id];
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
