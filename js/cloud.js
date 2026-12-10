// Supabase: prijava (e-pošta + geslo) in branje/pisanje šifrirane shrambe. Brez zunanjih knjižnic.

import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import * as db from './db.js';

let session = null;

export const configured = () => Boolean(SUPABASE_URL && SUPABASE_KEY);
export const currentUser = () => session?.user ?? null;

const fail = (message, extra = {}) => Object.assign(new Error(message), extra);

async function request(path, { method = 'GET', body, auth = true, headers = {} } = {}) {
  const h = { apikey: SUPABASE_KEY, 'Content-Type': 'application/json', ...headers };
  if (auth) h.Authorization = `Bearer ${await accessToken()}`;
  let res;
  try {
    res = await fetch(SUPABASE_URL + path, { method, headers: h, body: body && JSON.stringify(body) });
  } catch {
    throw fail('Ni povezave s strežnikom.', { name: 'Offline' });
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* odgovor ni JSON */ }
  if (!res.ok) {
    const message = json?.msg ?? json?.message ?? json?.error_description ?? `Napaka strežnika (${res.status})`;
    throw fail(message, { status: res.status, code: json?.error_code ?? json?.code });
  }
  return json;
}

// ---------- Prijava ----------

async function saveSession(s) {
  session = s && {
    access_token: s.access_token,
    refresh_token: s.refresh_token,
    expires_at: s.expires_at ?? Math.floor(Date.now() / 1000) + (s.expires_in ?? 3600),
    user: { id: s.user.id, email: s.user.email },
  };
  await (session ? db.put('meta', { key: 'session', value: session }) : db.removeMany('meta', ['session']));
}

export async function loadSession() {
  session = (await db.getAll('meta')).find(m => m.key === 'session')?.value ?? null;
  return session;
}

const AUTH_MESSAGES = {
  invalid_credentials: 'Napačen e-naslov ali geslo.',
  user_already_exists: 'Račun s tem e-naslovom že obstaja. Prijavi se.',
  signup_disabled: 'Ustvarjanje novih računov je izklopljeno.',
  weak_password: 'Geslo je prešibko (vsaj 8 znakov).',
  email_not_confirmed: 'E-naslov še ni potrjen.',
};
const authError = err => fail(AUTH_MESSAGES[err.code] ?? err.message, { code: err.code });

export async function signIn(email, password) {
  try {
    await saveSession(await request('/auth/v1/token?grant_type=password', { method: 'POST', auth: false, body: { email, password } }));
  } catch (err) {
    throw authError(err);
  }
}

export async function signUp(email, password) {
  let res;
  try {
    res = await request('/auth/v1/signup', { method: 'POST', auth: false, body: { email, password } });
  } catch (err) {
    throw authError(err);
  }
  if (!res?.access_token) throw fail('Račun je ustvarjen, a zahteva potrditev e-pošte. V Supabase izklopi »Confirm email« in se prijavi.');
  await saveSession(res);
}

export async function signOut() {
  try { await request('/auth/v1/logout', { method: 'POST' }); } catch { /* odjava lokalno vseeno uspe */ }
  await saveSession(null);
}

async function accessToken() {
  if (!session) throw fail('Nisi prijavljen.', { name: 'NotSignedIn' });
  if (session.expires_at * 1000 - 60_000 > Date.now()) return session.access_token;
  try {
    const refreshed = await request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', auth: false, body: { refresh_token: session.refresh_token } });
    await saveSession(refreshed);
    return session.access_token;
  } catch (err) {
    if (err.name === 'Offline') throw err;
    await saveSession(null);
    throw fail('Prijava je potekla. Prijavi se znova.', { name: 'NotSignedIn' });
  }
}

// ---------- Šifrirana shramba ----------

export async function getVault() {
  const rows = await request('/rest/v1/vault?select=version,payload,updated_at');
  return rows?.[0] ?? null;
}

/** Vrne true, če je zapis ustvarjen; false, če ga je medtem ustvarila druga naprava. */
export async function createVault(payload) {
  try {
    await request('/rest/v1/vault', { method: 'POST', body: { payload, version: 1 }, headers: { Prefer: 'return=minimal' } });
    return true;
  } catch (err) {
    if (err.status === 409) return false;
    throw err;
  }
}

// ---------- Samodejno beleženje ur (dogodki s telefona) ----------

/** Shrani odtis ključa, s katerim telefon vpisuje prihode/odhode. */
export async function setWorkToken(tokenHash) {
  await request('/rest/v1/work_tokens?on_conflict=user_id', {
    method: 'POST',
    body: { user_id: session.user.id, token_hash: tokenHash },
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
  });
}

/** Neprevzeti dogodki; prazen seznam, če tabela še ne obstaja. */
export async function getWorkEvents() {
  try {
    return await request('/rest/v1/work_events?select=id,kind,at&order=at.asc');
  } catch (err) {
    if (err.status === 404 || err.code === 'PGRST205' || err.code === '42P01') return [];
    throw err;
  }
}

export async function deleteWorkEvents(ids) {
  if (ids.length) await request(`/rest/v1/work_events?id=in.(${ids.join(',')})`, { method: 'DELETE' });
}

export const workEventUrl = () => `${SUPABASE_URL}/rest/v1/rpc/log_work_event`;
export const publishableKey = () => SUPABASE_KEY;

/** Posodobi samo, če je verzija v oblaku še vedno `version`. Vrne false ob sočasni spremembi z druge naprave. */
export async function updateVault(version, payload) {
  const rows = await request(`/rest/v1/vault?user_id=eq.${session.user.id}&version=eq.${version}`, {
    method: 'PATCH',
    body: { payload, version: version + 1 },
    headers: { Prefer: 'return=representation' },
  });
  return rows.length > 0;
}

// ---------- Cene delnic (supabase/stock-quotes.sql) ----------

const missingFn = err => err.code === 'PGRST202' || err.status === 404;

/** Dnevne cene za oznake (Yahoo Finance prek funkcije v bazi). */
export async function stockChart(symbols, range = '1y') {
  try {
    return await request('/rest/v1/rpc/stock_chart', { method: 'POST', body: { p_symbols: symbols, p_range: range } });
  } catch (err) {
    if (missingFn(err)) throw fail('Funkcija za cene še ni nameščena (v Supabase zaženi supabase/stock-quotes.sql).', { name: 'NoQuotes' });
    throw err;
  }
}

export async function stockSearch(query) {
  try {
    return await request('/rest/v1/rpc/stock_search', { method: 'POST', body: { p_query: query } });
  } catch (err) {
    if (missingFn(err)) throw fail('Funkcija za cene še ni nameščena (v Supabase zaženi supabase/stock-quotes.sql).', { name: 'NoQuotes' });
    throw err;
  }
}

// ---------- Obvestila o akcijah (supabase/deal-alerts.sql) ----------

const missingTable = err => err.status === 404 || err.code === 'PGRST205' || err.code === '42P01';
const noAlerts = () => fail('Obvestila še niso nameščena (v Supabase zaženi supabase/deal-alerts.sql).', { name: 'NoAlerts' });

async function alertsRequest(path, opts) {
  try { return await request(path, opts); } catch (err) { throw missingTable(err) ? noAlerts() : err; }
}

/** Shrani naročnino naprave (PushSubscription.toJSON()) in katero aplikacijo odpre klik. */
export async function savePushSubscription({ endpoint, keys }, app) {
  await alertsRequest('/rest/v1/push_subscriptions?on_conflict=endpoint', {
    method: 'POST',
    body: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, app, user_id: session.user.id },
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
  });
}

export async function deletePushSubscription(endpoint) {
  await alertsRequest(`/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`, { method: 'DELETE' });
}

/** Izdelek z zvoncem (samo podatki za prepoznavanje, brez cen in računov). */
export async function saveDealAlert(productId, product) {
  await alertsRequest('/rest/v1/deal_alerts?on_conflict=user_id,product_id', {
    method: 'POST',
    body: { user_id: session.user.id, product_id: productId, product, updated_at: new Date().toISOString() },
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
  });
}

export async function deleteDealAlert(productId) {
  await alertsRequest(`/rest/v1/deal_alerts?product_id=eq.${encodeURIComponent(productId)}`, { method: 'DELETE' });
}

// ---------- Vrste izdelkov (supabase/shop-types.sql) ----------
// Samo imena izdelkov z računov (brez cen, datumov in trgovin) in tvoji izdelki iz knjižnice za večerno razvrščanje.

async function shopRequest(path, opts) {
  try { return await request(path, opts); } catch (err) { throw missingTable(err) ? fail('Vrste izdelkov še niso nameščene (v Supabase zaženi supabase/shop-types.sql).', { name: 'NoShopTypes' }) : err; }
}

/** Ključi imen, ki so že v bazi. */
export async function getShopItemKeys() {
  const rows = await shopRequest('/rest/v1/shop_items?select=key', {});
  return new Set((rows ?? []).map(r => r.key));
}

export async function saveShopItems(items) {
  for (let i = 0; i < items.length; i += 500) {
    await shopRequest('/rest/v1/shop_items?on_conflict=user_id,key', {
      method: 'POST',
      body: items.slice(i, i + 500).map(it => ({ ...it, user_id: session.user.id, updated_at: new Date().toISOString() })),
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    });
  }
}

/** Tvoji izdelki iz knjižnice (samo za prepoznavanje: id, ime, velikost, iskalna imena, oznaka RTC). */
export async function saveShopCatalog(products) {
  await shopRequest('/rest/v1/shop_catalog?on_conflict=user_id', {
    method: 'POST',
    body: { user_id: session.user.id, data: { products }, updated_at: new Date().toISOString() },
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
  });
}

/** Razvrstitev iz večernega opravila ali null. */
export async function getShopTypes() {
  const rows = await shopRequest('/rest/v1/shop_types?select=data,updated_at', {});
  return rows?.[0] ? { ...rows[0].data, updatedAt: rows[0].updated_at } : null;
}

/** Odstrani imena, ki niso več med nakupi (npr. račun iz restavracije ali izbrisan račun). */
export async function deleteShopItems(keys) {
  for (let i = 0; i < keys.length; i += 100) {
    const list = keys.slice(i, i + 100).map(k => `"${k.replace(/["\\]/g, '')}"`).join(',');
    await shopRequest(`/rest/v1/shop_items?key=in.(${encodeURIComponent(list)})`, { method: 'DELETE' });
  }
}
