// Traduction, définitions et étymologies (Wiktionnaire), lecture à voix haute,
// explications par Claude (clé API personnelle, facultative).
// Seul le texte sélectionné est envoyé au service choisi, à la demande.
import { el, icon, btn, toast } from './ui.js';
import { getSettings, setSetting } from './store.js';
import { cleanQuery, lookupFr, englishEtymology, restore, ROOT_LANG_FR, FORM } from './dict.js';

export const LANGS = [
  ['fr', 'Français'], ['en', 'Anglais'], ['es', 'Espagnol'], ['de', 'Allemand'], ['it', 'Italien'],
  ['pt', 'Portugais'], ['nl', 'Néerlandais'], ['la', 'Latin'], ['el', 'Grec'], ['ar', 'Arabe'],
  ['zh-CN', 'Chinois'], ['ja', 'Japonais'], ['ru', 'Russe'], ['pl', 'Polonais'], ['tr', 'Turc'],
];

// --- Panneau latéral ------------------------------------------------------------
function panel(view, title, iconName) {
  const p = view.rpanel;
  p.innerHTML = '';
  p.classList.add('open');
  const body = el('div', { class: 'rp-body' });
  p.append(el('div', { class: 'rp-head' }, icon(iconName, 18), el('h3', {}, title), el('div', { class: 'grow' }),
    btn('close', 'Fermer', () => { p.classList.remove('open'); p.innerHTML = ''; window.speechSynthesis?.cancel(); })), body);
  return body;
}
const loading = (b, msg = 'Recherche…') => { b.innerHTML = ''; b.append(el('div', { class: 'rp-loading' }, el('div', { class: 'spinner' }), msg)); };

// --- Traduction -------------------------------------------------------------------
async function translateGoogle(text, to) {
  const out = [];
  for (const chunk of chunks(text, 1800)) {
    const r = await fetch('https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&dt=t&tl=' + encodeURIComponent(to) + '&q=' + encodeURIComponent(chunk));
    if (!r.ok) throw new Error('Service de traduction indisponible');
    const j = await r.json();
    out.push(j[0].map(x => x[0]).join(''));
    var detected = j[2];
  }
  return { text: out.join(' '), from: detected };
}
async function translateMyMemory(text, to) {
  const out = [];
  for (const chunk of chunks(text, 480)) {
    const r = await fetch('https://api.mymemory.translated.net/get?langpair=' + encodeURIComponent('autodetect|' + to) + '&q=' + encodeURIComponent(chunk));
    const j = await r.json();
    out.push(j.responseData?.translatedText || '');
  }
  return { text: out.join(' ') };
}
function chunks(text, n) {
  const parts = []; let cur = '';
  for (const s of text.split(/(?<=[.!?;:])\s+/)) {
    if ((cur + ' ' + s).length > n && cur) { parts.push(cur); cur = s; } else cur = cur ? cur + ' ' + s : s;
  }
  if (cur) parts.push(cur);
  return parts.flatMap(p => p.length > n ? p.match(new RegExp(`[\\s\\S]{1,${n}}`, 'g')) : [p]);
}

// --- Claude (SDK officiel chargé à la demande) --------------------------------------
let sdkP;
async function claudeClient() {
  const key = getSettings().claudeKey;
  if (!key) return null;
  sdkP ??= import('https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.5.0/+esm');
  const { default: Anthropic } = await sdkP;
  return new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
}

async function askClaude(system, user, onText) {
  const client = await claudeClient();
  if (!client) throw Object.assign(new Error('nokey'), { nokey: true });
  const stream = client.beta.messages.stream({
    model: getSettings().claudeModel || 'claude-opus-5-5',
    max_tokens: 16000,
    output_config: { effort: 'low' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system,
    messages: [{ role: 'user', content: user }],
  });
  let acc = '';
  stream.on('text', (t) => { acc += t; onText?.(acc); });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('Claude a refusé de répondre à cette demande.');
  return msg.content.filter(b => b.type === 'text').map(b => b.text).join('');
}

function noKeyBox(b) {
  b.append(el('div', { class: 'card-soft' },
    el('p', {}, 'Cette fonction utilise Claude avec votre propre clé API Anthropic (facturée par Anthropic, à l\'usage).'),
    el('p', { class: 'muted small' }, 'La clé reste enregistrée sur cet appareil. Seul le texte que vous sélectionnez est envoyé.'),
    el('button', { class: 'btn primary small', onclick: () => document.dispatchEvent(new CustomEvent('folio:settings', { detail: 'ia' })) }, 'Ajouter ma clé dans les réglages')));
}

// Mise en forme minimale du Markdown renvoyé par l'IA.
function md(text) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return esc(text)
    .replace(/^### (.*)$/gm, '<h4>$1</h4>').replace(/^## (.*)$/gm, '<h4>$1</h4>').replace(/^# (.*)$/gm, '<h4>$1</h4>')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>')
    .replace(/^\s*[-•] (.*)$/gm, '<li>$1</li>').replace(/(<li>.*<\/li>\n?)+/g, (m) => '<ul>' + m + '</ul>')
    .replace(/\n{2,}/g, '<br><br>').replace(/\n/g, '<br>');
}

// --- API publique ----------------------------------------------------------------------
export const lookup = {
  async translate(view, text) {
    view.hideSelPop?.();
    const b = panel(view, 'Traduction', 'translate');
    const s = getSettings();
    const to = el('select', { class: 'input', onchange: () => { setSetting('translateTo', to.value); run(); } },
      LANGS.map(([v, l]) => { const o = el('option', {}, l); o.value = v; o.selected = v === s.translateTo; return o; }));
    const eng = el('select', { class: 'input', onchange: () => { setSetting('translateEngine', eng.value); run(); } },
      [['google', 'Google Traduction'], ['mymemory', 'MyMemory'], ['claude', 'Claude (IA)']].map(([v, l]) => { const o = el('option', {}, l); o.value = v; o.selected = v === s.translateEngine; return o; }));
    const res = el('div', { class: 'rp-result' });
    const orig = el('details', { class: 'rp-orig' }, el('summary', {}, 'Texte d\'origine'), el('p', {}, text));
    b.append(el('div', { class: 'grid2' }, to, eng), res, orig);
    const run = async () => {
      loading(res, 'Traduction…');
      try {
        let r;
        if (eng.value === 'claude') {
          const target = LANGS.find(l => l[0] === to.value)?.[1] || to.value;
          const p = el('p', { class: 'rp-text' });
          res.innerHTML = ''; res.append(p);
          r = { text: await askClaude('Tu es un traducteur. Traduis fidèlement le texte fourni, en conservant le sens et le registre. Réponds uniquement par la traduction.', `Traduis en ${target} :\n\n${text}`, (t) => (p.textContent = t)) };
        } else r = await (eng.value === 'mymemory' ? translateMyMemory : translateGoogle)(text, to.value);
        res.innerHTML = '';
        res.append(el('p', { class: 'rp-text' }, r.text),
          el('div', { class: 'row' },
            el('button', { class: 'btn small', onclick: () => { navigator.clipboard.writeText(r.text); toast('Traduction copiée'); } }, icon('copy', 16), ' Copier'),
            el('button', { class: 'btn small', onclick: () => lookup.speak(r.text, to.value) }, icon('speak', 16), ' Écouter'),
            el('button', { class: 'btn small', onclick: () => view.annotator.addTranslationNote?.(text, r.text) }, icon('note', 16), ' En note')));
        if (r.from) res.append(el('p', { class: 'muted small' }, 'Langue détectée : ' + (LANGS.find(l => l[0] === r.from)?.[1] || r.from)));
      } catch (e) {
        res.innerHTML = '';
        if (e.nokey) noKeyBox(res); else res.append(el('p', { class: 'error' }, 'Traduction impossible : ' + e.message + '. Vérifiez la connexion internet ou changez de service.'));
      }
    };
    run();
  },

  async translatePage(view) {
    const t = await view.pageText(view.current);
    if (!t.trim()) { toast('Aucun texte sur cette page (scan ? essayez l\'OCR).', 'error', 5000); return; }
    this.translate(view, t.trim());
  },

  // Volet unique : définitions + étymologie (+ famille de mots, racines).
  async define(view, raw, opts = {}) {
    view.hideSelPop?.();
    const b = panel(view, 'Définition et étymologie', 'book');
    const s = getSettings();
    const lang = el('select', { class: 'input', title: 'Langue du mot', onchange: () => { setSetting('dictLang', lang.value); run(); } },
      [['fr', 'Mot français'], ['en', 'Mot anglais']].map(([v, l]) => { const o = el('option', {}, l); o.value = v; o.selected = v === (s.dictLang === 'en' ? 'en' : 'fr'); return o; }));
    const q = el('input', { class: 'input', value: cleanQuery(raw), enterkeyhint: 'search', onkeydown: (e) => { if (e.key === 'Enter') run(); } });
    const res = el('div', { class: 'rp-result dict' });
    b.append(el('div', { class: 'grid2' }, q, lang), res);
    let token = 0;
    const run = async (word) => {
      if (word) q.value = word;
      const my = ++token, alive = () => my === token && res.isConnected;
      const query = cleanQuery(q.value);
      q.value = query;
      loading(res);
      if (!query) { res.innerHTML = ''; res.append(el('p', { class: 'muted' }, 'Tapez un mot à chercher.')); return; }
      let found;
      try { found = await lookupFr(query, lang.value); }
      catch { if (alive()) { res.innerHTML = ''; res.append(el('p', { class: 'error' }, 'Recherche impossible : vérifiez la connexion internet.')); } return; }
      if (!alive()) return;
      res.innerHTML = '';
      let entry = found?.entry, wl = found?.lang || lang.value;
      // Forme fléchie (pluriel, féminin, verbe conjugué…) : on affiche le mot de base.
      let formNote = null;
      if (entry?.formOnly && entry.forms.length) {
        formNote = el('div', { class: 'dict-form' }, el('b', {}, `« ${entry.title} »`), ' : ',
          ...entry.forms.flatMap((f, i) => [i ? ' ; ' : '', f.note.replace(/\.$/, '') + ' ',
            el('button', { class: 'linkish', onclick: () => run(f.lemma) }, '→ ' + f.lemma)]));
        if (entry.formOnly) {
          try {
            const base = await lookupFr(entry.forms[0].lemma, wl);
            if (!alive()) return;
            if (base?.entry) { entry = base.entry; wl = base.lang; }
          } catch {}
        }
      }
      if (found?.guessedFrom && entry && !formNote)
        formNote = el('div', { class: 'dict-form' }, el('b', {}, `« ${found.guessedFrom} »`), ` : forme (pluriel, féminin…) de « ${entry.title} ».`);
      if (!entry) {
        res.append(el('p', {}, `« ${query} » n'a pas été trouvé dans le Wiktionnaire.`),
          el('p', { class: 'muted small' }, 'Vérifiez l\'orthographe, ou cherchez la forme de base (singulier, infinitif).'));
        res.append(this._etymLinks(query, wl));
        return;
      }
      const title = entry.title;
      res.append(el('div', { class: 'dict-top' }, el('h2', { class: 'dict-word' }, title),
        btn('speak', 'Prononcer', () => lookup.speak(title, wl === 'en' ? 'en-US' : 'fr-FR'))));
      if (wl !== lang.value) res.append(el('p', { class: 'muted small' }, wl === 'en' ? 'Mot anglais (définitions en français).' : 'Mot français.'));
      if (formNote) res.append(formNote);
      const base = entry.base;
      if (base) res.append(el('div', { class: 'dict-form dict-basenote' },
        base.how === 'rel' ? `${base.pos} lié au mot ` : 'Dérivé du mot ',
        el('button', { class: 'linkish', onclick: () => run(base.word) }, base.word),
        ' (définition et étymologie plus bas).'));

      // Définitions
      const defs = el('section', { class: 'dict-sec' }, el('h3', { class: 'dict-h' }, 'Définitions'));
      const senses = entry.senses.filter(x => !FORM.test(x.title) || entry.formOnly);
      if (!senses.length) defs.append(el('p', { class: 'muted' }, 'Pas de définition dans le Wiktionnaire.'));
      for (const sense of senses) {
        const list = el('ol', {}, sense.items.map((it, i) => el('li', { class: i >= 5 ? 'more' : '' }, it.def, it.ex ? el('div', { class: 'dict-ex' }, it.ex.length > 220 ? it.ex.slice(0, 220) + '…' : it.ex) : null)));
        const blk = el('div', { class: 'dict-sense' }, el('h4', {}, sense.title), sense.head ? el('p', { class: 'muted small' }, sense.head) : null, list);
        if (sense.items.length > 5) blk.append(el('button', { class: 'linkish small', onclick: (e) => { list.classList.add('all'); e.target.remove(); } }, `Voir les ${sense.items.length - 5} autres sens`));
        defs.append(blk);
      }
      if (entry.synonyms.length) defs.append(el('div', { class: 'dict-sense' }, el('h4', {}, 'Synonymes'), this._chips(entry.synonyms, run)));
      res.append(defs);

      // Mot d'origine (« proprioceptif » → « proprioception ») : son sens et son étymologie.
      if (base) {
        const bs = el('section', { class: 'dict-sec dict-base' }, el('h3', { class: 'dict-h' }, `Mot d'origine : ${base.word}`),
          el('div', { class: 'rp-loading small' }, el('div', { class: 'spinner' }), 'Chargement…'));
        res.append(bs);
        lookupFr(base.word, wl, { noGuess: true }).catch(() => null).then((b) => {
          if (!alive()) return;
          bs.querySelector('.rp-loading')?.remove();
          const be = b?.entry;
          if (!be) bs.append(el('p', { class: 'muted' }, 'Pas d\'article pour ce mot.'));
          else {
            const items = be.senses.filter(x => !FORM.test(x.title)).flatMap(x => x.items.map(it => ({ pos: x.title, def: it.def })));
            if (items.length) bs.append(el('h4', {}, items[0].pos), el('ol', {}, items.slice(0, 3).map(it => el('li', {}, it.def))));
            if (be.etym.length) bs.append(el('h4', {}, `Étymologie de « ${base.word} »`), ...be.etym.slice(0, 2).map(t => el('p', {}, t)));
          }
          bs.append(el('button', { class: 'btn small', onclick: () => run(base.word) }, `Tout voir sur « ${base.word} » →`));
          bs.dataset.done = '1';
        });
      }

      // Étymologie
      const et = el('section', { class: 'dict-sec dict-etym' }, el('h3', { class: 'dict-h' }, base ? `Étymologie de « ${title} »` : 'Étymologie'));
      if (entry.etym.length) et.append(el('div', { class: 'dict-src' }, el('h4', {}, 'Wiktionnaire'), ...entry.etym.map(t => el('p', {}, t))));
      const more = el('div', {}, el('div', { class: 'rp-loading small' }, el('div', { class: 'spinner' }), 'Recherche de la filiation détaillée…'));
      et.append(more);
      if (entry.family.length) et.append(el('div', { class: 'dict-src' }, el('h4', {}, 'Famille du mot'), this._chips(entry.family, run)));
      et.append(this._etymLinks(title, wl));
      et.append(el('div', { class: 'row wrap' },
        el('button', { class: 'btn small', onclick: () => lookup.explain(view, title, 'etym') }, icon('sparkle', 16), ' Étymologie détaillée (IA)'),
        el('button', { class: 'btn small', onclick: () => lookup.explain(view, title, 'word') }, icon('sparkle', 16), ' Sens dans ce contexte (IA)')));
      res.append(et);
      res.append(el('p', { class: 'muted small' }, 'Sources : ',
        el('a', { href: `https://fr.wiktionary.org/wiki/${encodeURIComponent(title)}`, target: '_blank', rel: 'noopener' }, 'Wiktionnaire'), ', ',
        el('a', { href: `https://en.wiktionary.org/wiki/${encodeURIComponent(title)}`, target: '_blank', rel: 'noopener' }, 'Wiktionary'), ' (CC BY-SA).'));
      if (opts.focus === 'etym') et.scrollIntoView({ block: 'start' });

      // Filiation détaillée et racines (Wiktionary anglais, traduit).
      let en = null;
      try { en = await englishEtymology(title, wl); } catch {}
      if (!alive()) return;
      if (!en) {
        more.innerHTML = '';
        if (!entry.etym.length) more.append(el('p', { class: 'muted' }, 'Pas d\'étymologie dans le Wiktionnaire pour ce mot. Essayez les dictionnaires ci-dessous ou l\'IA.'));
        more.dataset.done = '1';
        return;
      }
      // Traduction en protégeant les mots étrangers (⟦n⟧) ; si un repère se perd, on garde l'anglais.
      const tr = async (it) => {
        if (!it.tmpl) return null;
        try {
          const out = (await translateGoogle(it.tmpl, 'fr')).text;
          const n = (s) => (s.match(/⟦\d+⟧/g) || []).length;
          return n(out) === n(it.tmpl) ? restore(out, it.terms) : null;
        } catch { return null; }
      };
      const [paras, roots] = await Promise.all([Promise.all(en.paras.map(tr)), Promise.all(en.roots.map(tr))]);
      if (!alive()) return;
      more.innerHTML = '';
      more.dataset.done = '1';
      const fil = el('div', { class: 'dict-src' }, el('h4', {}, 'Filiation détaillée'),
        en.paras.length > 1 ? el('p', { class: 'muted small' }, 'Plusieurs origines (mots homonymes) :') : null,
        ...en.paras.map((p, i) => el('p', {}, en.paras.length > 1 ? `${i + 1}. ` : '', paras[i] || p.text)));
      if (en.roots.length) {
        fil.append(el('h4', {}, 'Racines plus anciennes'));
        en.roots.forEach((r, i) => fil.append(el('p', {}, el('b', {}, `${ROOT_LANG_FR[r.lang] || r.lang} ${r.word}`), ' : ', roots[i] || r.text)));
      }
      fil.append(el('details', { class: 'rp-orig' }, el('summary', {}, 'Texte d\'origine (Wiktionary anglais)'),
        ...en.paras.map(p => el('p', {}, p.text)), ...en.roots.map(r => el('p', {}, `${r.lang} ${r.word}: ${r.text}`))));
      if (paras.some(x => x)) fil.append(el('p', { class: 'muted small' }, 'Traduit automatiquement de l\'anglais.'));
      more.append(fil);
    };
    run();
  },

  _chips(words, run) {
    return el('div', { class: 'chips' }, words.map(w => el('button', { class: 'chip', onclick: () => run(w) }, w)));
  },

  _etymLinks(word, wl) {
    const enc = encodeURIComponent(word.toLowerCase());
    const links = wl === 'en'
      ? [['Etymonline', `https://www.etymonline.com/word/${enc}`]]
      : [['CNRTL', `https://www.cnrtl.fr/etymologie/${enc}`], ['Littré', `https://www.littre.org/definition/${enc}`], ['Etymonline', `https://www.etymonline.com/word/${enc}`]];
    return el('div', { class: 'row wrap dict-links' }, el('span', { class: 'muted small' }, 'Aller plus loin :'),
      links.map(([l, h]) => el('a', { class: 'btn small', href: h, target: '_blank', rel: 'noopener' }, l)));
  },

  // Ancien bouton « Étymologie » : même volet, ouvert sur l'étymologie.
  etymology(view, raw) { return this.define(view, raw, { focus: 'etym' }); },

  speak(text, lang) {
    const synth = window.speechSynthesis;
    if (!synth) { toast('La lecture à voix haute n\'est pas disponible ici.', 'error'); return; }
    if (synth.speaking) { synth.cancel(); return; }
    const u = new SpeechSynthesisUtterance(text);
    const l = lang || (/[àâçéèêëîïôûùüÿœ]/i.test(text) || getSettings().dictLang === 'fr' ? 'fr-FR' : 'en-US');
    u.lang = l;
    const voice = synth.getVoices().find(v => v.lang.startsWith(l.slice(0, 2)) && /natural|online|neural/i.test(v.name)) || synth.getVoices().find(v => v.lang.startsWith(l.slice(0, 2)));
    if (voice) u.voice = voice;
    u.rate = 1;
    synth.speak(u);
    toast('Lecture… (cliquez à nouveau sur « Lire » pour arrêter)', 'info', 2200);
  },

  async readPage(view) {
    const t = await view.pageText(view.current);
    if (!t.trim()) { toast('Aucun texte lisible sur cette page.', 'error'); return; }
    this.speak(t);
  },

  async explain(view, text, mode = 'explain') {
    view.hideSelPop?.();
    const titles = { explain: 'Expliquer', word: 'Sens du mot', etym: 'Étymologie (IA)',summary: 'Résumé de la page', quiz: 'Questions de révision' };
    const b = panel(view, titles[mode] || 'IA', 'sparkle');
    const res = el('div', { class: 'rp-result rp-ai' });
    b.append(res);
    if (!getSettings().claudeKey) { noKeyBox(res); return; }
    loading(res, 'Claude réfléchit…');
    const ctx = (await view.pageText(view.current)).slice(0, 6000);
    const prompts = {
      explain: [`Tu aides un étudiant francophone à comprendre un document. Explique clairement et simplement le passage demandé, en t'appuyant sur le contexte de la page. Donne les notions clés, un exemple si utile. Réponds en français, de façon concise.`, `Contexte (page ${view.current + 1} du document « ${view.name} ») :\n${ctx}\n\nPassage à expliquer :\n${text}`],
      word: [`Tu es un lexicographe. Donne le sens du mot ou de l'expression dans le contexte fourni, puis son étymologie, en français et en quelques lignes.`, `Contexte :\n${ctx}\n\nMot ou expression : ${text}`],
      etym: [`Tu es un étymologiste. Retrace l'origine du mot ou de l'expression : langue et forme d'origine (latin, grec, francique, arabe…), sens premier, évolution de la forme et du sens jusqu'au sens actuel, avec les dates de première attestation si elles sont connues. Cite quelques mots de la même famille. Signale les hypothèses incertaines. Réponds en français, de façon structurée et concise.`, `Mot ou expression : ${text}\n\nContexte où il apparaît :\n${ctx.slice(0, 1500)}`],
      summary: [`Tu aides un étudiant à réviser. Résume la page fournie en français : les idées principales en puces, puis les termes clés à retenir avec une courte définition.`, `Page ${view.current + 1} du document « ${view.name} » :\n${text}`],
      quiz: [`Tu prépares un étudiant à un examen. À partir du texte fourni, écris 6 questions de révision variées (définitions, compréhension, application), chacune suivie de sa réponse courte. Réponds en français.`, text],
    };
    try {
      const [sys, user] = prompts[mode];
      const out = await askClaude(sys, user, (t) => { res.innerHTML = md(t); });
      res.innerHTML = md(out);
      res.append(el('div', { class: 'row' }, el('button', { class: 'btn small', onclick: () => { navigator.clipboard.writeText(out); toast('Copié'); } }, icon('copy', 16), ' Copier')));
    } catch (e) {
      res.innerHTML = '';
      res.append(el('p', { class: 'error' }, e.status === 401 ? 'Clé API refusée. Vérifiez-la dans les réglages.' : 'Erreur : ' + (e.message || e)));
    }
  },

  async summarizePage(view) {
    const t = await view.pageText(view.current);
    if (!t.trim()) { toast('Aucun texte sur cette page.', 'error'); return; }
    this.explain(view, t, 'summary');
  },
  async quizPage(view) {
    const t = await view.pageText(view.current);
    if (!t.trim()) { toast('Aucun texte sur cette page.', 'error'); return; }
    this.explain(view, t, 'quiz');
  },
};
