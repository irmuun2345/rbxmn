// Prices in MNT. Apply one tier to the whole quantity, then round once.
export const tiers = [
  { min:100, discount:0 },
  { min:200, discount:5 },
  { min:300, discount:10 },
  { min:3000, discount:15 }
];
export const shortcuts = [100,200,300,500,1000,2000,3000,5000];
// The invoice ledger stores amount_mnt as a signed PostgreSQL integer.
export const maxRobux = Math.floor(2147483647 / 25.5);
export function quoteRobux(amount, level = 0) {
  if (!Number.isSafeInteger(amount) || amount < tiers[0].min || amount > maxRobux) return null;
  const {discount} = tiers.findLast(t => amount >= t.min);
  const priceMnt = amount * 30;
  const per100 = 30 * (100 - discount);
  const effectivePriceMnt = Math.round(amount * per100 / 100);
  const total = Math.round(amount * per100 * (100 - level) / 10000);
  return {robuxAmount:amount, priceMnt, effectivePriceMnt, discountPercent:discount,
    unitPrice:per100 / 100, total, savings:priceMnt-total};
}

export function parseAmount(text) {
  const value = String(text).trim();
  if (!/^(?:[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)$/.test(value)) return null;
  return quoteRobux(Number(value.replaceAll(',','')))?.robuxAmount ?? null;
}

// Original poster order. Position also selects the supplied artwork.
export const fruits = [
  ['Dragon',4000], ['Control',3200], ['Kitsune',3200], ['Magnet',2800], ['Tiger',2400],
  ['Yeti',2400], ['Spirit',2040], ['Gas',2000], ['Shadow',1940], ['Dough',1920],
  ['Mammoth',1880], ['T-Rex',1880], ['Gravity',1840], ['Blizzard',1800], ['Pain',1760],
  ['Lightning',1680], ['Portal',1600], ['Phoenix',1600], ['Sound',1520], ['Spider',1440],
  ['Creation',1400], ['Buddha',1320], ['Magma',1040], ['Rubber',960], ['Diamond',800],
  ['Dark',760], ['Spike',304], ['Bomb',176],
  ['Love',1360], ['Quake',1200], ['Ghost',1020], ['Light',880], ['Eagle',780],
  ['Sand',680], ['Smoke',200], ['Flame',440]
].map(([name,amount], index) => ({
  id:name.toLowerCase(), name, amount, index, title:'Permanent ' + name
}));
export const fruitContact = 'https://www.facebook.com/rbx.mn.shop';
export const fruitById = id => fruits.find(item => item.id === id);

// The gold frames in the two 1024 × 1536 posters have different row pitches.
export function fruitFrame(index) {
  const first = index < 20;
  const position = first ? index : index-20;
  const row = position % (first ? 10 : 8);
  const right = position >= (first ? 10 : 8);
  const centers = first ? [479,586,691,795,898,997,1094,1189,1283,1376] : [490,618,740,860,977,1090,1203,1317];
  const size = first ? 99-row*1.7 : 114-row*2;
  return [(right ? (first?580:587) : (first?89:94))-size/2,centers[row]-size/2-6,size,size].join(' ');
}
