// Sobotno razvrščanje izdelkov z računov (opravilo Claude v oblaku). Navodila: scraper/razvrscanje.md.
//
//   node scraper/razvrsti.mjs prenesi            → /tmp/razvrsti/jobs.json (imena izdelkov + dosedanja razvrstitev)
//   node scraper/razvrsti.mjs akcije <out.json>  → za vsako vrsto iz out.json izpiše, katere današnje akcije ujame
//   node scraper/razvrsti.mjs izdelki [out.json] → tvoji izdelki in imena z računov, ki so jim pripisana (p) ali se jim ujemajo
//   node scraper/razvrsti.mjs shrani <out.json>  → združi spremembo z dosedanjo razvrstitvijo, preveri in zapiše
//
// Ključ (glava x-agent-secret) doda posrednik okolja; skripta ga ne vidi. Izpisuje samo števila in imena izdelkov,
// nikoli cen ali datumov nakupov (teh tu sploh ni).

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { SUPABASE_URL, SUPABASE_KEY } from '../js/config.js';
import { nameMatches } from '../js/catalog.js';
import { DEALS_URL } from '../js/deals.js';
import { validateTypes, mergeTypes } from '../js/shoptypes.js';

const DIR = '/tmp/razvrsti';

async function rpc(name, body = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${name}: ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

const [cmd, file] = process.argv.slice(2);

if (cmd === 'prenesi') {
  const jobs = await rpc('shop_jobs');
  await mkdir(DIR, { recursive: true });
  await writeFile(`${DIR}/jobs.json`, JSON.stringify(jobs, null, 1));
  for (const [n, j] of jobs.entries()) {
    const known = j.data?.items ?? {};
    const fresh = (j.items ?? []).filter(i => !(i.key in known)).length;
    const linked = Object.values(j.data?.items ?? {}).filter(i => i && 'p' in i).length;
    console.log(`uporabnik ${n + 1}: ${j.items?.length ?? 0} imen, novih ${fresh}, vrst ${Object.keys(j.data?.types ?? {}).length}, tvojih izdelkov ${j.catalog?.length ?? 0} (RTC ${(j.catalog ?? []).filter(p => p.rtc).length}), imen s povezavo ${linked}`);
  }
  console.log(`zapisano: ${DIR}/jobs.json`);
} else if (cmd === 'akcije') {
  // Akcije, ki jih ujamejo besede vrst (dosedanje + iz delte), da preveriš terms/not.
  const out = JSON.parse(await readFile(file, 'utf8'));
  const jobs = JSON.parse(await readFile(`${DIR}/jobs.json`, 'utf8'));
  const res = await fetch(DEALS_URL);
  if (!res.ok) throw new Error(`akcije: ${res.status}`);
  const deals = (await res.json()).deals.filter(d => d.food !== false);
  console.log(`akcij danes: ${deals.length}`);
  for (const d of out) {
    const types = d.types ?? {};
    for (const [id, t] of Object.entries(types)) {
      const hits = deals.filter(x => nameMatches(t, x.n));
      console.log(`\n${id} (${t.name}): ${hits.length} akcij`);
      for (const x of hits.slice(0, 12)) console.log(`  ${x.s}: ${x.n}`);
    }
    if (!jobs.some(j => j.user_id === d.user_id)) console.log('neznan uporabnik v out.json');
  }
} else if (cmd === 'izdelki') {
  // Tvoji izdelki (catalog) in imena z računov: katera so povezana (p), katera se jim samo po besedah ujemajo.
  const jobs = JSON.parse(await readFile(`${DIR}/jobs.json`, 'utf8'));
  const out = file ? JSON.parse(await readFile(file, 'utf8')) : [];
  for (const [n, j] of jobs.entries()) {
    const delta = out.find(d => d.user_id === j.user_id)?.items ?? {};
    const items = { ...(j.data?.items ?? {}), ...delta };
    console.log(`
uporabnik ${n + 1}`);
    for (const p of j.catalog ?? []) {
      const linked = j.items.filter(i => items[i.key]?.p === p.id);
      const words = j.items.filter(i => !linked.includes(i) && nameMatches(p, i.name) && !('p' in (items[i.key] ?? {})));
      console.log(`${p.id} ${p.name}${p.size ? ` (${p.size})` : ''}${p.rtc ? ' [RTC]' : ''}`);
      for (const i of linked) console.log(`  = ${i.name}${items[i.key].k ? `  k ${items[i.key].k}` : ''}`);
      for (const i of words) console.log(`  ? ${i.name}  (ujema se po besedah, brez p)`);
    }
  }
} else if (cmd === 'shrani') {
  // out.json: [{ user_id, types: {nove/spremenjene}, items: {nove/spremenjene}, note }] – samo sprememba.
  const out = JSON.parse(await readFile(file, 'utf8'));
  const jobs = JSON.parse(await readFile(`${DIR}/jobs.json`, 'utf8'));
  const merged = [];
  let bad = 0;
  for (const d of out) {
    const job = jobs.find(j => j.user_id === d.user_id);
    if (!job) { bad++; console.log('neznan uporabnik'); continue; }
    const keys = new Set(job.items.map(i => i.key));
    const data = mergeTypes(job.data, d, keys);
    const err = validateTypes(data, keys, job.catalog ? new Set(job.catalog.map(p => p.id)) : null);
    if (!job.catalog && Object.values(d.items ?? {}).some(i => i?.p != null)) err.push('p brez catalog (uporabnik še ni poslal izdelkov)');
    const missing = job.items.filter(i => !(i.key in data.items)).length;
    if (missing) err.push(`${missing} izdelkov še ni razvrščenih (vsak key mora biti v items, tudi t: null)`);
    if (err.length) { bad++; console.log(['napake:', ...err.slice(0, 30)].join('\n  ')); }
    merged.push({ user_id: d.user_id, data, fresh: Object.keys(d.items ?? {}).length, newTypes: Object.keys(d.types ?? {}).length });
  }
  if (bad) process.exit(1);
  for (const m of merged) {
    await rpc('shop_save', { p_user: m.user_id, p_data: { ...m.data, at: new Date().toISOString() } });
    console.log(`shranjeno: ${Object.keys(m.data.types).length} vrst (spremenjenih ${m.newTypes}), ${Object.keys(m.data.items).length} izdelkov (spremenjenih ${m.fresh})`);
  }
} else {
  console.log('uporaba: node scraper/razvrsti.mjs prenesi | akcije <out.json> | izdelki [out.json] | shrani <out.json>');
  process.exit(1);
}
