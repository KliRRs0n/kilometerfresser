// Konten für Kilometerfresser: Registrieren, Anmelden, Spielstand sichern (Cloudflare Worker mit D1).
// Das Passwort verlässt den Browser nie: Er schickt nur einen daraus mit PBKDF2 gerechneten Schlüssel,
// und davon liegt hier nur ein HMAC mit eigenem Salz und dem geheimen PEPPER.
const MAXUSERS = 500, MAXSAVE = 300000, DAY = 864e5, KEEP = 90 * DAY;
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const rand = n => hex(crypto.getRandomValues(new Uint8Array(n)));
class Stop extends Error { constructor(status, code) { super(code); this.status = status } }
async function mac(env, s) {
  const k = await crypto.subtle.importKey('raw', enc.encode(env.PEPPER), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(s)));
}
const same = (a, b) => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0 };
const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => [...crypto.getRandomValues(new Uint8Array(20))].map((x, i) => (i && i % 5 === 0 ? '-' : '') + ABC[x & 31]).join('');
const nameOf = v => { const n = typeof v === 'string' ? v.trim().normalize('NFC') : ''; if (!/^[\p{L}\p{N}_-]{3,20}$/u.test(n)) throw new Stop(400, 'name'); return n };
const passOf = v => { if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v)) throw new Stop(400, 'anfrage'); return v };
const saveOf = v => { if (typeof v !== 'string' || v[0] !== '{') throw new Stop(400, 'anfrage'); if (v.length > MAXSAVE) throw new Stop(413, 'gross'); return v };

async function limit(env, what, max, secs) {
  const now = Date.now(), k = await mac(env, 'l:' + what);
  const r = await env.DB.prepare('INSERT INTO tries(k,n,until) VALUES(?1,1,?2) ON CONFLICT(k) DO UPDATE SET n=CASE WHEN until<?3 THEN 1 ELSE n+1 END, until=CASE WHEN until<?3 THEN ?2 ELSE until END RETURNING n').bind(k, now + secs * 1000, now).first();
  if (r.n > max) throw new Stop(429, 'zuviel');
  return k;
}
async function session(env, user) {
  const token = rand(32), h = await mac(env, 's:' + token);
  await env.DB.prepare('INSERT INTO sessions(hash,user,exp) VALUES(?,?,?)').bind(h, user, Date.now() + KEEP).run();
  return { token, h };
}
async function auth(env, req) {
  const t = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get('authorization') || '');
  if (!t) throw new Stop(401, 'abgemeldet');
  const h = await mac(env, 's:' + t[1]);
  const u = await env.DB.prepare('SELECT u.id,u.name,u.salt,u.pass,u.seat,u.writer FROM sessions s JOIN users u ON u.id=s.user WHERE s.hash=? AND s.exp>?').bind(h, Date.now()).first();
  if (!u) throw new Stop(401, 'abgemeldet');
  return { ...u, h };
}
const api = {
  async register(env, req, b, ip) {
    const name = nameOf(b.name), key = name.toLowerCase(), pass = passOf(b.pass), stand = saveOf(b.stand);
    await limit(env, 'neu:' + ip, 10, 86400);
    const c = await env.DB.prepare('SELECT COUNT(*) AS n, SUM(key=?) AS taken FROM users').bind(key).first();
    if (c.taken) throw new Stop(409, 'vergeben');
    if (c.n >= MAXUSERS) throw new Stop(403, 'voll');
    const salt = rand(16), code = newCode(), now = Date.now();
    const u = await env.DB.prepare('INSERT INTO users(key,name,salt,pass,code,stand,made,saved) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(key) DO NOTHING RETURNING id')
      .bind(key, name, salt, await mac(env, 'p:' + salt + pass), await mac(env, 'c:' + salt + code), stand, now, now).first();
    if (!u) throw new Stop(409, 'vergeben');
    const s = await session(env, u.id);
    await env.DB.prepare('UPDATE users SET seat=?1, writer=?1 WHERE id=?2').bind(s.h, u.id).run();
    return { name, token: s.token, code };
  },
  async login(env, req, b, ip) {
    const key = nameOf(b.name).toLowerCase(), pass = passOf(b.pass);
    await limit(env, 'ip:' + ip, 40, 900); await limit(env, 'name:' + key, 100, 900);
    const pair = await limit(env, 'paar:' + ip + ':' + key, 10, 900);
    const u = await env.DB.prepare('SELECT id,name,salt,pass FROM users WHERE key=?').bind(key).first();
    const got = await mac(env, 'p:' + (u ? u.salt : '') + pass);
    if (!u || !same(got, u.pass)) throw new Stop(403, 'falsch');
    await env.DB.prepare('DELETE FROM tries WHERE k=?').bind(pair).run();
    return { name: u.name, token: (await session(env, u.id)).token };
  },
  async recover(env, req, b, ip) {
    const key = nameOf(b.name).toLowerCase(), pass = passOf(b.pass);
    const code = String(b.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/(.{5})(?=.)/g, '$1-');
    await limit(env, 'code:' + ip, 10, 900); await limit(env, 'codename:' + key, 50, 900);
    const u = await env.DB.prepare('SELECT id,name,salt,code FROM users WHERE key=?').bind(key).first();
    const got = await mac(env, 'c:' + (u ? u.salt : '') + code);
    if (!u || !same(got, u.code)) throw new Stop(403, 'code');
    const salt = rand(16), next = newCode();
    const r = await env.DB.batch([
      env.DB.prepare('UPDATE users SET salt=?,pass=?,code=? WHERE id=? AND code=?').bind(salt, await mac(env, 'p:' + salt + pass), await mac(env, 'c:' + salt + next), u.id, u.code),
      env.DB.prepare('DELETE FROM sessions WHERE user=?').bind(u.id)]);
    if (!r[0].meta.changes) throw new Stop(403, 'code');
    return { name: u.name, token: (await session(env, u.id)).token, code: next };
  },
  // Wer das Spiel öffnet, übernimmt den Platz. Stammt der letzte Stand von dieser Anmeldung, ist der Browser auf dem neuesten Stand
  async load(env, req, b) {
    const u = await auth(env, req), mine = u.writer === u.h && !b.all;
    const r = await env.DB.batch([
      env.DB.prepare('UPDATE users SET seat=? WHERE id=?').bind(u.h, u.id),
      env.DB.prepare('UPDATE sessions SET exp=? WHERE hash=?').bind(Date.now() + KEEP, u.h),
      env.DB.prepare('SELECT ' + (mine ? 'NULL AS stand' : 'stand') + ' FROM users WHERE id=?').bind(u.id)]);
    return { name: u.name, mine, stand: r[2].results[0].stand };
  },
  async save(env, req, b) {
    const u = await auth(env, req), stand = saveOf(b.stand);
    if (u.seat !== u.h) throw new Stop(409, 'woanders');
    const now = Date.now();
    const r = await env.DB.prepare('UPDATE users SET stand=?1,writer=?2,saved=?3 WHERE id=?4 AND seat=?2 AND saved<?5').bind(stand, u.h, now, u.id, now - 1500).run();
    if (!r.meta.changes) throw new Stop(429, 'warte');
    return { ok: true };
  },
  async logout(env, req) {
    const u = await auth(env, req);
    await env.DB.prepare('DELETE FROM sessions WHERE hash=?').bind(u.h).run();
    return { ok: true };
  },
  async remove(env, req, b) {
    const u = await auth(env, req);
    await limit(env, 'weg:' + u.id, 10, 900);
    if (!same(await mac(env, 'p:' + u.salt + passOf(b.pass)), u.pass)) throw new Stop(403, 'falsch');
    await env.DB.batch([env.DB.prepare('DELETE FROM sessions WHERE user=?').bind(u.id), env.DB.prepare('DELETE FROM users WHERE id=?').bind(u.id)]);
    return { ok: true };
  }
};
export default {
  async fetch(req, env) {
    const origin = req.headers.get('origin') || '', ok = env.ORIGINS.split(' ').includes(origin);
    const head = { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'vary': 'Origin', ...(ok ? { 'access-control-allow-origin': origin } : {}) };
    const answer = (status, body) => new Response(body === null ? null : JSON.stringify(body), { status, headers: head });
    if (!ok) return answer(403, { fehler: 'herkunft' });
    if (req.method === 'OPTIONS') { head['access-control-allow-methods'] = 'POST'; head['access-control-allow-headers'] = 'authorization, content-type'; head['access-control-max-age'] = '86400'; return answer(204, null) }
    const path = new URL(req.url).pathname.slice(1);
    if (req.method !== 'POST' || !Object.hasOwn(api, path)) return answer(404, { fehler: 'anfrage' });
    try {
      if (!(+req.headers.get('content-length') <= MAXSAVE * 2)) throw new Stop(413, 'gross');
      let b; try { b = await req.json() } catch { throw new Stop(400, 'anfrage') }
      if (!b || typeof b !== 'object') throw new Stop(400, 'anfrage');
      return answer(200, await api[path](env, req, b, req.headers.get('cf-connecting-ip') || ''));
    } catch (e) {
      if (e instanceof Stop) return answer(e.status, { fehler: e.message });
      return answer(500, { fehler: 'server' });
    }
  },
  async scheduled(event, env) {
    const now = Date.now();
    await env.DB.batch([env.DB.prepare('DELETE FROM tries WHERE until<?').bind(now), env.DB.prepare('DELETE FROM sessions WHERE exp<?').bind(now)]);
  }
};
