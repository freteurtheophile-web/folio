// Dictionnaire : définitions, étymologie et famille de mots.
// Sources (gratuites, sans clé) :
//  - Wiktionnaire français : définitions structurées, exemples, étymologie, dérivés, synonymes ;
//  - Wiktionary anglais : filiation détaillée (ancien français, latin, grec…) et racines
//    plus anciennes (proto-indo-européen), traduites automatiquement en français.

const cache = new Map();

// Page du Wiktionnaire analysée (HTML structuré). null si la page n'existe pas.
export function fetchPage(wiki, title) {
  const key = wiki + ':' + title;
  if (!cache.has(key)) {
    const p = (async () => {
      const r = await fetch(`https://${wiki}.wiktionary.org/w/api.php?action=parse&format=json&formatversion=2&origin=*&redirects=1&prop=text&disableeditsection=1&disablelimitreport=1&page=` + encodeURIComponent(title));
      if (!r.ok) throw new Error('Wiktionnaire indisponible');
      const j = await r.json();
      if (j.error || !j.parse) return null;
      return { title: j.parse.title, doc: new DOMParser().parseFromString(j.parse.text, 'text/html') };
    })();
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return cache.get(key);
}

// --- Préparation du mot sélectionné ---------------------------------------------------
const STOP = new Set(['le', 'la', 'les', 'un', 'une', 'des', 'de', 'du', 'au', 'aux', 'et', 'ou', 'en', 'à', 'a', 'the', 'of', 'to', 'an', 'and', 'in', 'on']);

export function cleanQuery(raw) {
  let s = String(raw || '').normalize('NFKC').replace(/­/g, '').replace(/[‐‑]/g, '-');
  s = s.replace(/(\p{L})-[ \t]*\r?\n[ \t]*(\p{Ll})/gu, '$1$2');   // césure en fin de ligne : photo-\nsynthèse
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');          // ponctuation, guillemets, parenthèses
  s = s.replace(/^(?:l|d|j|m|n|s|t|c|qu|jusqu|lorsqu|puisqu|quoiqu)['’](?=\p{L})/iu, ''); // élision : l’arbre
  const words = s.split(' ');
  if (words.length > 4) s = words.slice(0, 4).join(' ');
  return s;
}

// Variantes à essayer, de la plus fidèle à la plus large.
export function candidates(q) {
  const out = [];
  const add = (x) => { x = x && x.trim(); if (x && !out.includes(x)) out.push(x); };
  const vars = (x) => { add(x); add(x.replace(/'/g, '’')); add(x.replace(/’/g, "'")); };
  vars(q); vars(q.toLowerCase());
  if (q.includes(' ')) {
    const w = q.split(' ').map(x => x.replace(/^(?:l|d|j|m|n|s|t|c|qu)['’]/iu, '')).find(x => x.length > 2 && !STOP.has(x.toLowerCase()));
    if (w) { vars(w); vars(w.toLowerCase()); }
  }
  return out;
}

// --- Lecture d'une page -------------------------------------------------------------------
const textOf = (node) => {
  const c = node.cloneNode(true);
  c.querySelectorAll('sup.reference, style, script, .mw-editsection, .noprint, .ebauche, .bandeau-ebauche').forEach(x => x.remove());
  return c.textContent.replace(/\[\d+\]/g, '').replace(/\s+/g, ' ').trim();
};

// Sections d'une langue (h3/h4…) : [{ title, level, nodes }]
function sectionsOf(doc, langId) {
  const h = doc.getElementById(langId);
  const h2 = h?.closest('.mw-heading2') || (h?.tagName === 'H2' ? h : null);
  if (!h2) return null;
  const secs = [];
  let cur = null;
  for (let n = h2.nextElementSibling; n && !(n.classList.contains('mw-heading2') || n.tagName === 'H2'); n = n.nextElementSibling) {
    if (n.classList.contains('mw-heading') || /^H[3-6]$/.test(n.tagName)) {
      const hh = n.matches('h3,h4,h5,h6') ? n : n.querySelector('h3,h4,h5,h6');
      cur = { title: (hh || n).textContent.trim(), id: hh?.id || '', level: +((hh || n).tagName[1] || 3), nodes: [] };
      secs.push(cur);
    } else if (cur) cur.nodes.push(n);
  }
  return secs;
}

const LANG_FR = { fr: 'Français', en: 'Anglais' };
const LANG_EN = { fr: 'French', en: 'English' };
const POS = /^(Nom|Verbe|Adjectif|Adverbe|Pronom|Préposition|Conjonction|Interjection|Locution|Article|Préfixe|Suffixe|Particule|Onomatopée|Forme de|Symbole|Sigle|Abréviation)/i;

function linkTitles(nodes, max) {
  const out = [];
  for (const n of nodes) for (const a of n.querySelectorAll('a[href^="/wiki/"]')) {
    if (a.classList.contains('new')) continue;
    const t = (a.getAttribute('title') || a.textContent).trim();
    if (!t || t.includes(':') || out.includes(t)) continue;
    out.push(t);
    if (out.length >= max) return out;
  }
  return out;
}

// Entrée du Wiktionnaire français pour une langue donnée.
function readFrEntry(page, lang) {
  const secs = sectionsOf(page.doc, LANG_FR[lang]);
  if (!secs) return null;
  const e = { title: page.title, lang, senses: [], etym: [], forms: [], family: [], synonyms: [] };
  for (const s of secs) {
    if (/^Étymologie/.test(s.title)) {
      for (const n of s.nodes) {
        const parts = n.matches('dl') ? [...n.querySelectorAll(':scope > dd')] : n.matches('p, ul') ? [n] : [];
        for (const p of parts) {
          const t = textOf(p);
          if (t && !/Étymologie manquante|à compléter|Ajouter une étymologie/i.test(t)) e.etym.push(t);
        }
      }
    } else if (POS.test(s.title)) {
      const head = s.nodes.find(n => n.matches('p'));
      const ol = s.nodes.find(n => n.matches('ol'));
      const items = [];
      for (const li of ol ? ol.querySelectorAll(':scope > li') : []) {
        const c = li.cloneNode(true);
        c.querySelectorAll(':scope > ul, :scope > ol, :scope > dl').forEach(x => x.remove());
        const def = textOf(c);
        if (!def) continue;
        const ex = li.querySelector(':scope > ul .example q, :scope > ul .example, :scope > ul > li');
        items.push({ def, ex: ex ? textOf(ex).replace(/\s*—\s*\(.*$/, '') : '' });
        if (/^Forme de/i.test(s.title)) {
          const a = [...li.querySelectorAll('a[href^="/wiki/"]')].find(x => !x.classList.contains('new') && !(x.getAttribute('title') || '').includes(':'));
          const lemma = a && (a.getAttribute('title') || a.textContent).trim();
          if (lemma && lemma !== page.title && !e.forms.some(f => f.lemma === lemma)) e.forms.push({ lemma, note: def });
        }
      }
      e.senses.push({ title: s.title.replace(/\s+\d+$/, ''), head: head ? textOf(head) : '', items });
    } else if (/^(Apparentés étymologiques|Dérivés|Composés)/.test(s.title)) {
      for (const t of linkTitles(s.nodes, 24)) if (!e.family.includes(t) && t !== page.title) e.family.push(t);
    } else if (/^Synonymes/.test(s.title)) {
      e.synonyms.push(...linkTitles(s.nodes, 10).filter(t => !e.synonyms.includes(t)));
    }
  }
  e.family = e.family.slice(0, 24);
  e.formOnly = e.senses.length > 0 && e.senses.every(s => /^Forme de/i.test(s.title));
  return e;
}

// Cherche le mot (variantes) ; renvoie { page, entry, lang }.
export async function lookupFr(q, prefLang) {
  const order = prefLang === 'en' ? ['en', 'fr'] : ['fr', 'en'];
  let firstPage = null;
  for (const c of candidates(q)) {
    const page = await fetchPage('fr', c);
    if (!page) continue;
    firstPage ??= page;
    for (const l of order) {
      const entry = readFrEntry(page, l);
      if (entry && (entry.senses.length || entry.etym.length)) return { page, entry, lang: l };
    }
  }
  return firstPage ? { page: firstPage, entry: null, lang: prefLang } : null;
}

// --- Wiktionary anglais : filiation et racines -------------------------------------------------
// Les mots étrangers (latin, grec…) sont remplacés par ⟦n⟧ avant la traduction automatique,
// pour qu'ils ne soient pas « traduits » (ex. latin arbor ≠ « tonnelle »), puis remis en place.
function protect(node) {
  const c = node.cloneNode(true);
  c.querySelectorAll('sup.reference, style, script').forEach(x => x.remove());
  const terms = [];
  for (const x of [...c.querySelectorAll('[lang]')]) {
    const l = x.getAttribute('lang');
    if (!l || l === 'en' || !c.contains(x) || x.parentElement?.closest('[data-prot]')) continue;
    const t = x.textContent;
    if (!t.trim()) continue;
    x.setAttribute('data-prot', '1');
    x.replaceWith(c.ownerDocument.createTextNode(`⟦${terms.length}⟧`));
    terms.push(t);
  }
  const norm = (s) => s.replace(/\[\d+\]/g, '').replace(/\s+/g, ' ').trim();
  const tmpl = norm(c.textContent);
  return { text: restore(tmpl, terms), tmpl, terms };
}
export const restore = (s, terms) => s.replace(/⟦(\d+)⟧/g, (m, i) => terms[+i] ?? m);
const ANCESTOR = /#(Latin|Ancient_Greek|Old_French|Old_English|Old_Norse|Late_Latin|Medieval_Latin)$/;

function etymParagraphs(doc, langId) {
  const secs = sectionsOf(doc, langId);
  if (!secs) return [];
  const out = [];
  for (const s of secs) {
    if (!/^Etymology/.test(s.title)) continue;
    for (const n of s.nodes) {
      if (!n.matches('p')) continue;
      const t = textOf(n);
      if (!t || /^See the etymology of the (corresponding )?(lemma|main)/i.test(t)) continue;
      // « Either: » / « From: » suivi d'une liste : on joint la liste.
      const next = n.nextElementSibling;
      const holder = n.ownerDocument.createElement('p');
      holder.append(...[...n.childNodes].map(x => x.cloneNode(true)));
      if (/:$/.test(t) && next?.matches('ul, ol')) {
        [...next.querySelectorAll(':scope > li')].forEach((li, i) => { holder.append(i ? ' ; ' : ' '); holder.append(...[...li.childNodes].filter(x => !(x.matches?.('ul, ol, dl'))).map(x => x.cloneNode(true))); });
      }
      const pr = protect(holder);
      if (pr.text.length > 700) { pr.text = pr.text.slice(0, 700).replace(/\s+\S*$/, '') + '…'; pr.tmpl = ''; }
      out.push({ ...pr, node: n });
    }
  }
  return out;
}

export async function englishEtymology(title, lang) {
  const page = await fetchPage('en', title);
  if (!page) return null;
  const paras = etymParagraphs(page.doc, LANG_EN[lang]).slice(0, 3);
  if (!paras.length) return null;
  // Ancêtres latins / grecs… : on remonte d'un cran pour les plus anciens cités.
  const links = [];
  for (const p of paras) for (const a of p.node.querySelectorAll('a[href^="/wiki/"]')) {
    const href = decodeURIComponent(a.getAttribute('href'));
    if (ANCESTOR.test(href) && !href.includes('Reconstruction:') && !links.some(l => l.href === href)) links.push({ href, word: a.textContent.trim() });
  }
  const roots = [];
  for (const l of links.slice(-2)) {
    const [p, anchor] = l.href.replace(/^\/wiki\//, '').split('#');
    try {
      const pg = await fetchPage('en', p);
      const et = pg && etymParagraphs(pg.doc, anchor)[0];
      if (et) roots.push({ word: l.word || p, lang: anchor.replace(/_/g, ' '), text: et.text, tmpl: et.tmpl, terms: et.terms });
    } catch {}
  }
  return { title: page.title, paras: paras.map(({ text, tmpl, terms }) => ({ text, tmpl, terms })), roots };
}

export const ROOT_LANG_FR = { 'Latin': 'latin', 'Ancient Greek': 'grec ancien', 'Old French': 'ancien français', 'Old English': 'vieil anglais', 'Old Norse': 'vieux norrois', 'Late Latin': 'bas latin', 'Medieval Latin': 'latin médiéval' };
