// Voice mode for Income Entry (tithe-entry.html): turns one spoken or dictated sentence into form values.
// Pure parsing and name matching only - the page applies the result to its form; nothing here saves anything.
(function (root) {
  const NUM = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
    thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
    forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
    isa: 1, dalawa: 2, tatlo: 3, apat: 4, lima: 5, anim: 6, pito: 7, walo: 8, siyam: 9, sampu: 10, dalawampu: 20,
    tatlumpu: 30, apatnapu: 40, limampu: 50, animnapu: 60, pitumpu: 70, walumpu: 80, siyamnapu: 90
  };
  const MULT = { hundred: 100, daan: 100, raan: 100, thousand: 1000, libo: 1000 };
  const FUSED = { sandaan: 100, isandaan: 100, sanlibo: 1000, isanlibo: 1000 };

  // "limang daan" / "apat na raan" / "isandaan" carry Tagalog linkers.
  function baseWord(w) {
    if (w in NUM || w in MULT || w in FUSED) return w;
    for (const end of ['ng', 'g']) {
      const b = w.slice(0, -end.length);
      if (w.endsWith(end) && (b in NUM || b in FUSED)) return b;
    }
    return null;
  }

  function wordsToNumbers(text) {
    const tokens = text.split(' ').filter(Boolean);
    const out = [];
    let total = 0, cur = 0, open = false;
    const flush = () => { if (open) out.push(String(total + cur)); total = 0; cur = 0; open = false; };
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i], next = tokens[i + 1] || '';
      const digits = /^\d+(\.\d+)?$/.test(t);
      const b = baseWord(t);
      if (digits && (next in MULT)) { flush(); cur = Number(t); open = true; continue; }
      if (b && b in NUM) {
        // "five five" is two numbers, "twenty five" is one.
        const small = cur % 100;
        if (open && small && !(small >= 20 && small % 10 === 0 && NUM[b] < 10)) flush();
        cur += NUM[b]; open = true; continue;
      }
      if (b && b in FUSED) { if (FUSED[b] === 1000) total += 1000; else cur += 100; open = true; continue; }
      if (t in MULT && open) {
        if (MULT[t] === 100) cur *= 100; else { total += (cur || 1) * 1000; cur = 0; }
        continue;
      }
      if (open && (t === 'and' || t === 'at' || t === 'na') && (baseWord(next) || next in MULT)) continue;
      flush();
      out.push(t);
    }
    flush();
    return out.join(' ');
  }

  const TYPES = [
    ['Occasional Offering', /\boccasional(?: offering)?\b/],
    ['Special Offering', /\bspecial(?: offering)?\b/],
    ['Building Fund', /\bbuilding(?: fund)?\b/],
    ['Mission Fund', /\bmissions?(?: fund)?\b/],
    ['Investment Income', /\binvestment(?: income)?\b/],
    ['Source of Funds', /\bsource of funds?\b/]
  ];
  // Spoken word -> word to look for in the income budget lines.
  const LINE_WORDS = [
    [/\b(?:tithes?|tithing|ikapu|tights?)\b/, 'tithe'],
    [/\bloose(?: offering)?\b/, 'loose offering'],
    [/\bsunday school\b/, 'sunday school'],
    [/\b(?:pledges?|pangako)\b/, 'pledge'],
    [/\blove gift\b/, 'love gift'],
    [/\bdonation\b/, 'donation']
  ];
  const FILLER = new Set(('ang ng sa si ni kay po opo na at and the of for from mula galing is si amount halaga pesos peso piso ' +
    'cash offering fund member tither number numero id name pangalan please paki naman yung iyong').split(' '));

  const clean = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/₱\s*([\d.]+)/g, ' $1 pesos ')
    .replace(/[^a-z0-9. ]+/g, ' ').replace(/\.(?!\d)/g, ' ').replace(/\s+/g, ' ').trim();
  const titleCase = s => s.replace(/\b[a-z]/g, c => c.toUpperCase());
  const words = s => clean(s).split(' ').filter(Boolean);

  // categories: the income budget line names offered by the form.
  function parse(raw, categories) {
    const r = { amount: null, memberNo: '', type: '', category: '', payment: '', details: '', notes: '', isNew: false,
      first: '', last: '', pledgeTarget: null, pledgePaymentNo: null, add: false, nameWords: [] };
    let s = String(raw || '').trim();
    const cmd = /[\s,.]*\b(?:add to list|add na|add|save|idagdag|i[- ]?add)\b[\s.!]*$/i;
    if (cmd.test(s)) { r.add = true; s = s.replace(cmd, ''); }
    // Free text comes last in a sentence: "... notes para sa youth"
    const noteAt = s.match(/\b(?:notes?|tala)\b[:\s]+(.*)$/i);
    if (noteAt) { r.notes = noteAt[1].trim(); s = s.slice(0, noteAt.index); }
    const detAt = s.match(/\b(?:details?|remarks?|detalye)\b[:\s]+(.*)$/i);
    if (detAt) { r.details = detAt[1].trim(); s = s.slice(0, detAt.index); }

    let t = wordsToNumbers(clean(s));
    const take = (re, fn) => { const m = t.match(re); if (m) { if (fn) fn(m); t = (t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim(); } return !!m; };

    take(/\b(?:bank transfer|bank|gcash|transfer)\b/, () => { r.payment = 'Bank Transfer'; });
    take(/\bcash\b/, () => { r.payment = r.payment || 'Cash'; });
    take(/\bpayment (?:number|no) (\d+)\b/, m => { r.pledgePaymentNo = Number(m[1]); });
    take(/\btarget (\d+(?:\.\d+)?)\b/, m => { r.pledgeTarget = Number(m[1]); });
    take(/\b(?:new|bagong) (?:member|tither)\b/, () => { r.isNew = true; });
    take(/\b(?:member|tither|id)(?: (?:number|no|numero|id))? (\d+)\b/, m => { r.memberNo = m[1]; }) ||
      take(/\b(?:number|numero) (\d+)\b/, m => { r.memberNo = m[1]; });

    // Budget line: its full name said, else a known word; then the main category.
    const lines = categories || [];
    const said = ` ${t} `;
    const byName = lines.map(k => ({ k, n: clean(k.split(' - ').pop()) }))
      .filter(x => x.n && x.n !== 'not in the budget' && said.includes(` ${x.n} `)).sort((a, b) => b.n.length - a.n.length)[0];
    if (byName) { r.category = byName.k; t = said.replace(` ${byName.n} `, ' ').trim(); }
    for (const [re, word] of LINE_WORDS) {
      if (!re.test(t)) continue;
      if (!r.category) r.category = lines.find(k => clean(k).includes(word)) || '';
      t = t.replace(re, ' ').replace(/\s+/g, ' ').trim();
      if (!r.type && /tithe|loose|sunday school/.test(word)) r.type = 'Source of Funds';
    }
    if (!r.type && /tithe|loose|sunday school/i.test(r.category)) r.type = 'Source of Funds';
    for (const [type, re] of TYPES) if (take(re, () => { r.type = type; })) break;

    const num = '(\\d+(?:\\.\\d{1,2})?)';
    if (!take(new RegExp(`\\b(?:amount|halaga)(?: is| na)? ${num}\\b`), m => { r.amount = Number(m[1]); }) &&
        !take(new RegExp(`\\b${num} (?:pesos?|piso)\\b`), m => { r.amount = Number(m[1]); })) {
      const nums = t.split(' ').filter(w => /^\d+(\.\d{1,2})?$/.test(w));
      // Two loose numbers would be a guess - leave the amount for the counter.
      if (nums.length === 1) { r.amount = Number(nums[0]); take(new RegExp(`(?:^| )${nums[0].replace('.', '\\.')}(?= |$)`)); }
    }
    r.nameWords = t.split(' ').filter(w => w && !FILLER.has(w) && !/^\d/.test(w));
    if (r.isNew && r.nameWords.length >= 2) {
      // "bagong member Maria Dela Cruz" -> first Maria, last Dela Cruz
      r.first = titleCase(r.nameWords[0]);
      r.last = titleCase(r.nameWords.slice(1).join(' '));
    }
    return r;
  }

  // members: [{ first, last, name, item }]. One clear match or none; never a guess between two.
  function matchMember(nameWords, members) {
    const said = new Set(nameWords);
    if (!said.size) return { match: null, candidates: [] };
    const scored = members.map(m => {
      const first = words(m.first), last = words(m.last);
      const all = first.length || last.length ? first.concat(last) : words(m.name);
      const hit = all.filter(w => said.has(w)).length;
      const full = last.length ? last.every(w => said.has(w)) && first.some(w => said.has(w)) : all.length > 0 && hit === all.length;
      return { m, hit, full };
    }).filter(x => x.hit);
    const full = scored.filter(x => x.full);
    const best = Math.max(0, ...full.map(x => x.hit));
    const top = full.filter(x => x.hit === best);
    if (top.length === 1) return { match: top[0].m.item, candidates: [] };
    return { match: null, candidates: (top.length ? top : scored.sort((a, b) => b.hit - a.hit)).slice(0, 8).map(x => x.m.item) };
  }

  const api = { parse, matchMember, wordsToNumbers };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GraceBooksVoice = api;
})(typeof window !== 'undefined' ? window : this);
