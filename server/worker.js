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
// Kredite unter Freunden. loans.state: 0 Angebot (Geld liegt bereit), 1 Bitte, 2 läuft, 3 erledigt.
// moves ist das Kassenbuch: Jede Buchung hat eine Nummer, und der Spielstand merkt sich die letzte. So zählt jede genau einmal.
// tx kennzeichnet den Aufruf: Die Buchungen entstehen nur, wenn genau dieser Aufruf den Kredit geändert hat.
const OPEN = 5, MAXOWED = 500000;
const idOf = v => { if (!Number.isSafeInteger(v) || v < 1) throw new Stop(400, 'anfrage'); return v };
const seated = async (env, req) => { const u = await auth(env, req); if (u.seat !== u.h) throw new Stop(409, 'woanders'); return u };
const move = (env, who, other, kind, sum, tx, now) => env.DB.prepare(`INSERT INTO moves(user,kind,sum,name,made) SELECT l.${who},?1,${sum},o.name,?2 FROM loans l JOIN users o ON o.id=l.${other} WHERE l.tx=?3`).bind(kind, now, tx);
async function view(env, u, after) {
  const from = Number.isSafeInteger(after) && after >= 0 ? after : null;
  const r = await env.DB.batch([
    env.DB.prepare('SELECT l.id,l.lender=?1 AS mine,o.name,l.amount,l.owed,l.state FROM loans l JOIN users o ON o.id=CASE WHEN l.lender=?1 THEN l.borrower ELSE l.lender END WHERE (l.lender=?1 OR l.borrower=?1) AND l.state<3 ORDER BY l.id DESC').bind(u.id),
    env.DB.prepare('SELECT id,kind,sum,name FROM moves WHERE user=? AND id>? ORDER BY id LIMIT 200').bind(u.id, from ?? Number.MAX_SAFE_INTEGER),
    env.DB.prepare('SELECT COALESCE(MAX(id),0) AS last FROM moves')]);
  return { rows: r[0].results, moves: r[1].results, last: r[2].results[0].last };
}
async function start(env, u, b, state) {
  const key = nameOf(b.name).toLowerCase(), now = Date.now(), tx = rand(16);
  if (!Number.isSafeInteger(b.amount) || b.amount < 1000 || b.amount > 250000 || ![0, 5, 10].includes(b.rate)) throw new Stop(400, 'anfrage');
  await limit(env, 'kredit:' + u.id, 30, 3600);
  const o = await env.DB.prepare('SELECT id FROM users WHERE key=?').bind(key).first();
  if (!o) throw new Stop(404, 'niemand');
  if (o.id === u.id) throw new Stop(400, 'selbst');
  const l = state ? o.id : u.id, d = state ? u.id : o.id;
  const r = await env.DB.batch([
    env.DB.prepare(`INSERT INTO loans(lender,borrower,amount,owed,state,tx,made) SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE (SELECT COUNT(*) FROM loans WHERE ${state ? 'borrower=?2' : 'lender=?1'} AND state=?5)<${OPEN}`)
      .bind(l, d, b.amount, Math.round(b.amount * (100 + b.rate) / 100), state, tx, now),
    ...(state ? [] : [move(env, 'lender', 'borrower', 'aus', '-l.amount', tx, now)])]);
  if (!r[0].meta.changes) throw new Stop(409, 'offen');
}
// Treffpunkt: Spielerliste (nur wer sich einträgt), Chat und gemeinsame Firmen.
// msgs.room: 0 alle, -1 privat zwischen a und b, sonst die Nummer der Firma. groups.pay ist der Betrag, den der Aufruf tx auszahlt.
const CREW = 8, LEVEL = [100000, 250000, 500000], CHATDAYS = 30;
const count = v => Number.isFinite(v) ? Math.max(0, Math.min(1e7, Math.round(v))) : 0;
const plain = (v, n) => (typeof v === 'string' ? v : '').normalize('NFC').replace(/[\p{Cc}\u2028\u2029]/gu, ' ').replace(/[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').replace(/(\p{M}{3})\p{M}+/gu, '$1').trim().slice(0, n);
const groupOf = v => { const n = plain(v, 60).replace(/ +/g, ' '); if (!/^[\p{L}\p{N}][\p{L}\p{N} .-]{2,29}$/u.test(n)) throw new Stop(400, 'firmenname'); return n };
const guest = async (env, u) => { if (!await env.DB.prepare('SELECT 1 FROM profiles WHERE user=?').bind(u.id).first()) throw new Stop(403, 'eintragen'); return u };
const crewOf = async (env, u) => { const g = await env.DB.prepare('SELECT g.id,g.owner FROM members m JOIN groups g ON g.id=m.grp WHERE m.user=? AND m.state=1').bind(u.id).first(); if (!g) throw new Stop(409, 'keinefirma'); return g };
const other = async (env, u, name) => {
  const o = await env.DB.prepare('SELECT u.id,u.name,EXISTS(SELECT 1 FROM blocks WHERE (user=u.id AND other=?1) OR (user=?1 AND other=u.id)) AS stop FROM users u JOIN profiles p ON p.user=u.id WHERE u.key=?2').bind(u.id, nameOf(name).toLowerCase()).first();
  if (!o) throw new Stop(404, 'unbekannt');
  if (o.id === u.id) throw new Stop(400, 'anfrage');
  if (o.stop) throw new Stop(403, 'blockiert');
  return o;
};
const roomOf = async (env, u, v) => {
  if (v === 'alle') return [0, 0, 0];
  if (v === 'firma') return [(await crewOf(env, u)).id, 0, 0];
  if (typeof v !== 'string' || v[0] !== '@') throw new Stop(400, 'anfrage');
  const o = await other(env, u, v.slice(1));
  return [-1, Math.min(u.id, o.id), Math.max(u.id, o.id)];
};
const note = (env, user, text, tx, now) => env.DB.prepare('INSERT INTO msgs(room,a,b,user,text,made,sys) SELECT id,0,0,?1,?2,?3,1 FROM groups WHERE tx=?4').bind(user, text, now, tx);
const paid = (env, user, kind, sign, tx, now) => env.DB.prepare('INSERT INTO moves(user,kind,sum,name,made) SELECT ?1,?2,?3*pay,name,?4 FROM groups WHERE tx=?5 AND pay>0').bind(user, kind, sign, now, tx);
// Beim Ausscheiden gibt es die eigene Einlage zurück, soweit die Kasse reicht. Der Letzte löst die Firma auf und bekommt den Rest
async function part(env, gid, uid, text) {
  const tx = rand(16), now = Date.now(), last = rand(16);
  const here = ' AND EXISTS(SELECT 1 FROM members WHERE grp=groups.id AND user=?2 AND state=1) AND (SELECT COUNT(*) FROM members WHERE grp=groups.id AND state=1)';
  const mine = 'MIN(cash,(SELECT put FROM members WHERE grp=groups.id AND user=?2))';
  const r = await env.DB.batch([
    env.DB.prepare('UPDATE groups SET pay=' + mine + ',cash=cash-' + mine + ',owner=CASE WHEN owner=?2 THEN (SELECT user FROM members WHERE grp=groups.id AND state=1 AND user<>?2 ORDER BY since,user LIMIT 1) ELSE owner END,tx=?3 WHERE id=?1' + here + '>1').bind(gid, uid, tx),
    paid(env, uid, 'gaus', 1, tx, now), note(env, uid, text, tx, now),
    env.DB.prepare('DELETE FROM members WHERE user=?1 AND grp IN (SELECT id FROM groups WHERE tx=?2)').bind(uid, tx),
    env.DB.prepare('UPDATE groups SET pay=cash,cash=0,tx=?3 WHERE id=?1' + here + '=1').bind(gid, uid, last),
    paid(env, uid, 'gaus', 1, last, now),
    env.DB.prepare('DELETE FROM msgs WHERE room>0 AND room IN (SELECT id FROM groups WHERE tx=?)').bind(last),
    env.DB.prepare('DELETE FROM members WHERE grp IN (SELECT id FROM groups WHERE tx=?)').bind(last),
    env.DB.prepare('DELETE FROM groups WHERE tx=?').bind(last)]);
  if (!r[0].meta.changes && !r[4].meta.changes) throw new Stop(409, 'keinefirma');
}
const api = {
  async treff(env, req, b) {
    const u = await auth(env, req), now = Date.now(), me = await env.DB.prepare('SELECT seen FROM profiles WHERE user=?').bind(u.id).first();
    if (!me) return { on: false };
    if (now - me.seen > 24e4) await env.DB.prepare('UPDATE profiles SET firm=?,city=?,rep=?,done=?,trucks=?,seen=? WHERE user=?').bind(plain(b.firm, 40), plain(b.city, 40), count(b.rep), count(b.done), count(b.trucks), now, u.id).run();
    const open = 'm.user<>?1 AND m.user NOT IN (SELECT other FROM blocks WHERE user=?1)';
    const q = [
      env.DB.prepare('SELECT g.id,g.name,g.owner=?1 AS boss,g.cash,g.t,g.w,g.v,(SELECT MAX(m.id) FROM msgs m WHERE m.room=g.id AND m.user<>?1) AS last FROM members x JOIN groups g ON g.id=x.grp WHERE x.user=?1 AND x.state=1').bind(u.id),
      env.DB.prepare('SELECT u.name,m.state,m.put,m.user=g.owner AS boss,m.user=?1 AS mine,p.firm,p.city,p.rep,p.done,p.trucks,p.seen FROM members x JOIN groups g ON g.id=x.grp JOIN members m ON m.grp=x.grp JOIN users u ON u.id=m.user LEFT JOIN profiles p ON p.user=m.user WHERE x.user=?1 AND x.state=1 ORDER BY m.state DESC,m.since').bind(u.id),
      env.DB.prepare('SELECT g.id,g.name,u.name AS boss FROM members m JOIN groups g ON g.id=m.grp JOIN users u ON u.id=g.owner WHERE m.user=?1 AND m.state=0 ORDER BY m.since DESC LIMIT 20').bind(u.id),
      env.DB.prepare('SELECT u.name,MAX(CASE WHEN m.user<>?1 THEN m.id ELSE 0 END) AS last FROM msgs m JOIN users u ON u.id=CASE WHEN m.a=?1 THEN m.b ELSE m.a END WHERE ((m.room=-1 AND m.a=?1) OR (m.room=-1 AND m.b=?1)) AND u.id NOT IN (SELECT other FROM blocks WHERE user=?1) GROUP BY u.id ORDER BY MAX(m.id) DESC LIMIT 50').bind(u.id),
      env.DB.prepare('SELECT m.id FROM msgs m WHERE m.room=0 AND m.a=0 AND m.b=0 AND m.bad<3 AND ' + open + ' ORDER BY m.id DESC LIMIT 1').bind(u.id),
      env.DB.prepare('SELECT u.name FROM blocks b JOIN users u ON u.id=b.other WHERE b.user=?').bind(u.id)];
    if (b.list) q.push(env.DB.prepare('SELECT u.name,p.firm,p.city,p.rep,p.done,p.trucks,p.seen,p.user=?1 AS mine,(SELECT g.name FROM members m JOIN groups g ON g.id=m.grp WHERE m.user=p.user AND m.state=1) AS grp FROM profiles p JOIN users u ON u.id=p.user ORDER BY p.seen DESC LIMIT 200').bind(u.id));
    const r = (await env.DB.batch(q)).map(x => x.results);
    let msgs = null;
    if (b.room) try {
      const [room, x, y] = await roomOf(env, u, b.room);
      msgs = (await env.DB.prepare('SELECT m.id,u.name,m.user=?1 AS mine,m.text,m.made,m.sys FROM msgs m JOIN users u ON u.id=m.user WHERE m.room=?2 AND m.a=?3 AND m.b=?4 AND m.bad<3 AND m.user NOT IN (SELECT other FROM blocks WHERE user=?1) AND NOT EXISTS(SELECT 1 FROM reports WHERE msg=m.id AND user=?1) ORDER BY m.id DESC LIMIT 60').bind(u.id, room, x, y).all()).results.reverse();
    } catch (e) { if (!(e instanceof Stop)) throw e }
    return { on: true, now, group: r[0][0] ? { ...r[0][0], crew: r[1] } : null, asks: r[2], talks: r[3], last: r[4][0]?.id || 0, blocked: r[5].map(x => x.name), players: r[6] || null, room: b.room || '', msgs };
  },
  async show(env, req, b) {
    const u = await auth(env, req);
    await limit(env, 'treff:' + u.id, 20, 3600);
    if (b.on) await env.DB.prepare('INSERT INTO profiles(user,firm,city,rep,done,trucks,seen) VALUES(?,?,?,?,?,?,?) ON CONFLICT(user) DO NOTHING').bind(u.id, plain(b.firm, 40), plain(b.city, 40), count(b.rep), count(b.done), count(b.trucks), Date.now()).run();
    else {
      const r = await env.DB.prepare('DELETE FROM profiles WHERE user=?1 AND NOT EXISTS(SELECT 1 FROM members WHERE user=?1 AND state=1)').bind(u.id).run();
      if (!r.meta.changes) throw new Stop(409, 'erstraus');
      await env.DB.prepare('DELETE FROM members WHERE user=? AND state=0').bind(u.id).run();
    }
    return { ok: true };
  },
  async say(env, req, b) {
    const u = await guest(env, await auth(env, req)), text = plain(b.text, 300);
    if (!text) throw new Stop(400, 'leer');
    await limit(env, 'chat:' + u.id, 12, 60); await limit(env, 'chattag:' + u.id, 600, 86400);
    const [room, x, y] = await roomOf(env, u, b.room);
    await env.DB.prepare('INSERT INTO msgs(room,a,b,user,text,made) VALUES(?,?,?,?,?,?)').bind(room, x, y, u.id, text, Date.now()).run();
    return { ok: true };
  },
  async unsay(env, req, b) {
    const u = await auth(env, req);
    await env.DB.prepare('DELETE FROM msgs WHERE id=? AND user=? AND sys=0').bind(idOf(b.id), u.id).run();
    return { ok: true };
  },
  // Wer meldet, sieht die Nachricht sofort nicht mehr. Ab drei Meldungen verschwindet sie für alle
  async report(env, req, b) {
    const u = await guest(env, await auth(env, req)), id = idOf(b.id);
    await limit(env, 'melden:' + u.id, 30, 86400);
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO reports(msg,user) SELECT id,?2 FROM msgs WHERE id=?1 AND user<>?2 AND sys=0 AND (room=0 OR a=?2 OR b=?2 OR room IN (SELECT grp FROM members WHERE user=?2 AND state=1))').bind(id, u.id),
      env.DB.prepare('UPDATE msgs SET bad=(SELECT COUNT(*) FROM reports WHERE msg=?1) WHERE id=?1').bind(id)]);
    return { ok: true };
  },
  async block(env, req, b) {
    const u = await auth(env, req), key = nameOf(b.name).toLowerCase();
    await limit(env, 'block:' + u.id, 60, 3600);
    await env.DB.prepare(b.on ? 'INSERT OR IGNORE INTO blocks(user,other) SELECT ?1,id FROM users WHERE key=?2 AND id<>?1' : 'DELETE FROM blocks WHERE user=?1 AND other=(SELECT id FROM users WHERE key=?2)').bind(u.id, key).run();
    return { ok: true };
  },
  async found(env, req, b) {
    const u = await guest(env, await auth(env, req)), name = groupOf(b.name), tx = rand(16), now = Date.now();
    await limit(env, 'firma:' + u.id, 10, 86400);
    const r = await env.DB.batch([
      env.DB.prepare('INSERT INTO groups(key,name,owner,cash,pay,t,w,v,tx,made) SELECT ?1,?2,?3,0,0,0,0,0,?4,?5 WHERE NOT EXISTS(SELECT 1 FROM members WHERE user=?3 AND state=1) ON CONFLICT(key) DO NOTHING').bind(name.toLowerCase(), name, u.id, tx, now),
      env.DB.prepare('INSERT INTO members(user,grp,state,put,since) SELECT ?1,id,1,0,?2 FROM groups WHERE tx=?3 ON CONFLICT(user,grp) DO UPDATE SET state=1').bind(u.id, now, tx),
      note(env, u.id, 'hat die Firma gegründet.', tx, now)]);
    if (!r[0].meta.changes) throw new Stop(409, 'firmaweg');
    return { ok: true };
  },
  async invite(env, req, b) {
    const u = await guest(env, await auth(env, req)), g = await crewOf(env, u);
    if (g.owner !== u.id) throw new Stop(403, 'chef');
    await limit(env, 'einladen:' + u.id, 40, 86400);
    const o = await other(env, u, b.name);
    const r = await env.DB.prepare('INSERT INTO members(user,grp,state,put,since) SELECT ?1,?2,0,0,?3 WHERE (SELECT COUNT(*) FROM members WHERE grp=?2)<?4 ON CONFLICT(user,grp) DO NOTHING').bind(o.id, g.id, Date.now(), CREW).run();
    if (!r.meta.changes) throw new Stop(409, 'einladung');
    return { ok: true };
  },
  async enter(env, req, b) {
    const u = await guest(env, await auth(env, req)), id = idOf(b.id), tx = rand(16), now = Date.now();
    const r = await env.DB.batch([
      env.DB.prepare('UPDATE members SET state=1,since=?3 WHERE user=?1 AND grp=?2 AND state=0 AND NOT EXISTS(SELECT 1 FROM members WHERE user=?1 AND state=1)').bind(u.id, id, now),
      env.DB.prepare('UPDATE groups SET tx=?1 WHERE id=?2 AND EXISTS(SELECT 1 FROM members WHERE user=?3 AND grp=?2 AND state=1 AND since=?4)').bind(tx, id, u.id, now),
      note(env, u.id, 'ist jetzt dabei.', tx, now)]);
    if (!r[0].meta.changes) throw new Stop(409, 'schondrin');
    return { ok: true };
  },
  // Einladung ablehnen, oder als Chef zurücknehmen
  async decline(env, req, b) {
    const u = await auth(env, req);
    if (b.name === undefined) await env.DB.prepare('DELETE FROM members WHERE user=? AND grp=? AND state=0').bind(u.id, idOf(b.id)).run();
    else await env.DB.prepare('DELETE FROM members WHERE state=0 AND user=(SELECT id FROM users WHERE key=?1) AND grp=(SELECT id FROM groups WHERE owner=?2)').bind(nameOf(b.name).toLowerCase(), u.id).run();
    return { ok: true };
  },
  async leave(env, req, b) {
    const u = await seated(env, req), g = await crewOf(env, u);
    await part(env, g.id, u.id, 'hat die Firma verlassen.');
    return view(env, u, b.after);
  },
  async kick(env, req, b) {
    const u = await seated(env, req), g = await crewOf(env, u), key = nameOf(b.name).toLowerCase();
    const o = await env.DB.prepare('SELECT u.id FROM users u JOIN members m ON m.user=u.id WHERE u.key=? AND m.grp=? AND m.state=1').bind(key, g.id).first();
    if (g.owner !== u.id || !o || o.id === u.id) throw new Stop(403, 'chef');
    await part(env, g.id, o.id, 'gehört nicht mehr zur Firma.');
    return view(env, u, b.after);
  },
  async payin(env, req, b) {
    const u = await seated(env, req), g = await crewOf(env, u), sum = idOf(b.sum), tx = rand(16), now = Date.now();
    if (sum < 1000 || sum > 1e6) throw new Stop(400, 'anfrage');
    const r = await env.DB.batch([
      env.DB.prepare('UPDATE groups SET cash=cash+?1,pay=?1,tx=?2 WHERE id=?3 AND EXISTS(SELECT 1 FROM members WHERE grp=?3 AND user=?4 AND state=1)').bind(sum, tx, g.id, u.id),
      env.DB.prepare('UPDATE members SET put=put+?1 WHERE user=?2 AND grp IN (SELECT id FROM groups WHERE tx=?3)').bind(sum, u.id, tx),
      paid(env, u.id, 'gein', -1, tx, now), note(env, u.id, 'hat ' + sum.toLocaleString('de-DE') + ' € eingezahlt.', tx, now)]);
    if (!r[0].meta.changes) throw new Stop(409, 'keinefirma');
    return view(env, u, b.after);
  },
  // Mitglieder holen höchstens ihre eigene Einlage zurück, der Chef darf jedem Mitglied auszahlen
  async payout(env, req, b) {
    const u = await seated(env, req), g = await crewOf(env, u), sum = idOf(b.sum), tx = rand(16), now = Date.now(), boss = g.owner === u.id;
    let to = u.id, who = 'sich';
    if (b.name !== undefined) {
      if (!boss) throw new Stop(403, 'chef');
      const o = await env.DB.prepare('SELECT u.id,u.name FROM users u JOIN members m ON m.user=u.id WHERE u.key=? AND m.grp=? AND m.state=1').bind(nameOf(b.name).toLowerCase(), g.id).first();
      if (!o) throw new Stop(404, 'unbekannt');
      to = o.id; if (to !== u.id) who = o.name;
    }
    const r = await env.DB.batch([
      env.DB.prepare('UPDATE groups SET cash=cash-?1,pay=?1,tx=?2 WHERE id=?3 AND cash>=?1 AND EXISTS(SELECT 1 FROM members WHERE grp=?3 AND user=?4 AND state=1 AND (put>=?1 OR groups.owner=?5))').bind(sum, tx, g.id, to, u.id),
      env.DB.prepare('UPDATE members SET put=MAX(0,put-?1) WHERE user=?2 AND grp IN (SELECT id FROM groups WHERE tx=?3)').bind(sum, to, tx),
      paid(env, to, 'gaus', 1, tx, now), note(env, u.id, 'hat ' + who + ' ' + sum.toLocaleString('de-DE') + ' € ausgezahlt.', tx, now)]);
    if (!r[0].meta.changes) throw new Stop(409, 'firmenkasse');
    return view(env, u, b.after);
  },
  async build(env, req, b) {
    const u = await auth(env, req), g = await crewOf(env, u), tx = rand(16), now = Date.now(), what = { t: 'den Tankvertrag', w: 'die Werkstatt', v: 'den Vertrieb' };
    if (g.owner !== u.id) throw new Stop(403, 'chef');
    if (typeof b.k !== 'string' || !Object.hasOwn(what, b.k)) throw new Stop(400, 'anfrage');
    const cost = 'CASE ' + b.k + ' WHEN 0 THEN ' + LEVEL[0] + ' WHEN 1 THEN ' + LEVEL[1] + ' ELSE ' + LEVEL[2] + ' END';
    const r = await env.DB.batch([
      env.DB.prepare('UPDATE groups SET cash=cash-(' + cost + '),' + b.k + '=' + b.k + '+1,tx=?1 WHERE id=?2 AND owner=?3 AND ' + b.k + '=?4 AND ' + b.k + '<3 AND cash>=(' + cost + ')').bind(tx, g.id, u.id, count(b.level)),
      note(env, u.id, 'hat ' + what[b.k] + ' ausgebaut.', tx, now)]);
    if (!r[0].meta.changes) throw new Stop(409, 'firmenkasse');
    return { ok: true };
  },
  async loans(env, req, b) { return view(env, await seated(env, req), b.after) },
  async lend(env, req, b) { const u = await seated(env, req); await start(env, u, b, 0); return view(env, u, b.after) },
  async ask(env, req, b) { const u = await seated(env, req); await start(env, u, b, 1); return view(env, u, b.after) },
  // Ein Angebot nimmt der Empfänger an, eine Bitte der Geber
  async agree(env, req, b) {
    const u = await seated(env, req), id = idOf(b.id), tx = rand(16), now = Date.now();
    const l = await env.DB.prepare('SELECT state FROM loans WHERE id=?1 AND ((state=0 AND borrower=?2) OR (state=1 AND lender=?2))').bind(id, u.id).first();
    if (!l) throw new Stop(409, 'kredit');
    const r = await env.DB.batch([
      env.DB.prepare(`UPDATE loans SET state=2,tx=?1 WHERE id=?2 AND state=?3 AND owed+(SELECT COALESCE(SUM(owed),0) FROM loans x WHERE x.borrower=loans.borrower AND x.state=2)<=${MAXOWED}`).bind(tx, id, l.state),
      ...(l.state ? [move(env, 'lender', 'borrower', 'aus', '-l.amount', tx, now)] : []),
      move(env, 'borrower', 'lender', 'ein', 'l.amount', tx, now)]);
    if (!r[0].meta.changes) throw new Stop(409, 'grenze');
    return view(env, u, b.after);
  },
  // Ablehnen oder zurückziehen dürfen beide, solange noch nichts geflossen ist
  async refuse(env, req, b) {
    const u = await seated(env, req), id = idOf(b.id), tx = rand(16), now = Date.now();
    const l = await env.DB.prepare('SELECT state FROM loans WHERE id=?1 AND state<2 AND (borrower=?2 OR lender=?2)').bind(id, u.id).first();
    if (!l) throw new Stop(409, 'kredit');
    const r = await env.DB.batch([
      env.DB.prepare('UPDATE loans SET state=3,tx=?1 WHERE id=?2 AND state=?3').bind(tx, id, l.state),
      ...(l.state ? [] : [move(env, 'lender', 'borrower', 'back', 'l.amount', tx, now)])]);
    if (!r[0].meta.changes) throw new Stop(409, 'kredit');
    return view(env, u, b.after);
  },
  async repay(env, req, b) {
    const u = await seated(env, req), id = idOf(b.id), sum = idOf(b.sum), tx = rand(16), now = Date.now();
    const r = await env.DB.batch([
      env.DB.prepare('UPDATE loans SET owed=owed-?1,state=CASE WHEN owed=?1 THEN 3 ELSE 2 END,tx=?2 WHERE id=?3 AND borrower=?4 AND state=2 AND owed>=?1').bind(sum, tx, id, u.id),
      move(env, 'borrower', 'lender', 'zahl', String(-sum), tx, now), move(env, 'lender', 'borrower', 'tilg', String(sum), tx, now)]);
    if (!r[0].meta.changes) throw new Stop(409, 'kredit');
    return view(env, u, b.after);
  },
  async forgive(env, req, b) {
    const u = await seated(env, req);
    const r = await env.DB.prepare('UPDATE loans SET state=3,tx=?1 WHERE id=?2 AND lender=?3 AND state=2').bind(rand(16), idOf(b.id), u.id).run();
    if (!r.meta.changes) throw new Stop(409, 'kredit');
    return view(env, u, b.after);
  },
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
    const g = await env.DB.prepare('SELECT grp FROM members WHERE user=? AND state=1').bind(u.id).first();
    if (g) await part(env, g.grp, u.id, 'hat die Firma verlassen.');
    // Offene Angebote an dieses Konto gehen zurück, alle anderen Kredite verfallen
    await env.DB.batch([
      ...['DELETE FROM profiles WHERE user=?1', 'DELETE FROM members WHERE user=?1', 'DELETE FROM blocks WHERE user=?1 OR other=?1', 'DELETE FROM reports WHERE user=?1', 'DELETE FROM msgs WHERE user=?1 OR a=?1 OR b=?1'].map(q => env.DB.prepare(q).bind(u.id)),
      env.DB.prepare("INSERT INTO moves(user,kind,sum,name,made) SELECT lender,'back',amount,?1,?2 FROM loans WHERE borrower=?3 AND state=0").bind(u.name, Date.now(), u.id),
      env.DB.prepare('DELETE FROM loans WHERE lender=?1 OR borrower=?1').bind(u.id), env.DB.prepare('DELETE FROM moves WHERE user=?').bind(u.id),
      env.DB.prepare('DELETE FROM sessions WHERE user=?').bind(u.id), env.DB.prepare('DELETE FROM users WHERE id=?').bind(u.id)]);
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
    await env.DB.batch([env.DB.prepare('DELETE FROM tries WHERE until<?').bind(now), env.DB.prepare('DELETE FROM sessions WHERE exp<?').bind(now),
      env.DB.prepare('DELETE FROM msgs WHERE made<?').bind(now - CHATDAYS * DAY), env.DB.prepare('DELETE FROM reports WHERE msg NOT IN (SELECT id FROM msgs)')]);
  }
};
