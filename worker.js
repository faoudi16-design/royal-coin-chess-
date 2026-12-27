import { DurableObject } from 'cloudflare:workers';
import { newGame, legal, apply, key, status, inCheck, bareSide } from './engine.js';
import HTML from './index.html';
import ICONS from './icons.js';

const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const fail = (error, s = 400) => json({ error }, s);
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const rand = n => hex(crypto.getRandomValues(new Uint8Array(n)));
async function pbkdf(pass, salt) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 100000 }, k, 256));
}
const paypalUrl = env => env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
async function paypal(env, path, body, id) {
  const tk = await (await fetch(paypalUrl(env) + '/v1/oauth2/token', { method: 'POST', headers: { authorization: 'Basic ' + btoa(env.PAYPAL_CLIENT_ID + ':' + env.PAYPAL_SECRET), 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' })).json();
  if (!tk.access_token) throw new Error('paypal auth');
  const headers = { authorization: 'Bearer ' + tk.access_token, 'content-type': 'application/json' };
  if (id) headers['paypal-request-id'] = id;
  const r = await fetch(paypalUrl(env) + path, { method: 'POST', headers, body: JSON.stringify(body || {}) });
  return r.json();
}
const profile = u => ({ name: u.name, coins: u.coins, won: u.won, trial: u.trial, rating: u.rating, country: u.country, photo: u.photo, gifts: u.gifts });
const clean = (b, u) => {
  if (/^[A-Z]{2}$/.test(b.country)) u.country = b.country;
  if (+b.rating >= 100 && +b.rating <= 3200 && !u.games) u.rating = Math.round(+b.rating); // only before the first match
  if (typeof b.photo === 'string' && b.photo.length < 40000 && (b.photo === '' || /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(b.photo))) u.photo = b.photo;
};

/* One object holds every account, so coin transfers are atomic. */
export class Bank extends DurableObject {
  get s() { return this.ctx.storage; }
  user(name) { return this.s.get('u:' + name); }
  put(u) { return this.s.put('u:' + u.name, u); }
  async who(token) { const n = token && await this.s.get('t:' + token); return n ? this.user(n) : null; }
  async limited(k) {
    const now = Date.now(); let r = await this.s.get('f:' + k);
    if (!r || now - r.at > 900000) r = { n: 0, at: now };
    return { blocked: r.n >= 10, hit: () => this.s.put('f:' + k, { n: r.n + 1, at: r.at }) };
  }
  /* credit a paid order exactly once */
  async credit(orderId) {
    const o = await this.s.get('o:' + orderId); if (!o || o.done) return o;
    const u = await this.user(o.name); if (!u) return null;
    u.coins += o.coins; o.done = true;
    await this.s.put({ ['u:' + u.name]: u, ['o:' + orderId]: o });
    return o;
  }
  checkCapture(o, cap) {
    return cap && cap.status === 'COMPLETED' && cap.amount.currency_code === o.currency && Number(cap.amount.value) === Number(o.value);
  }
  async api(path, b, token, origin) {
    const env = this.env;
    if (path === 'register' || path === 'login') {
      const name = String(b.name || '').trim(), pass = String(b.pass || '');
      if (!/^[\p{L}\p{N}_ -]{2,20}$/u.test(name) || pass.length < 6 || pass.length > 100) return fail('fill');
      let u = await this.user(name);
      if (path === 'register') {
        if (u) return fail('taken');
        const salt = rand(16);
        u = { name, salt, hash: await pbkdf(pass, salt), coins: 0, won: 0, trial: 3, games: 0, rating: 1200, country: 'PS', photo: '', gifts: [] };
        clean(b, u);
        if (await this.user(name)) return fail('taken'); // someone registered it while we hashed
        await this.put(u);
      } else {
        const lim = await this.limited('login:' + name);
        if (lim.blocked) return fail('slow', 429);
        if (!u || u.hash !== await pbkdf(pass, u.salt)) { await lim.hit(); return fail('bad', 401); }
      }
      const t = rand(32);
      await this.s.put('t:' + t, name);
      u = await this.user(name);
      return json({ token: t, me: profile(u) });
    }
    if (path === 'codes') { // owner only: create recharge cards
      const lim = await this.limited('admin');
      if (lim.blocked) return fail('slow', 429);
      if (!env.ADMIN_KEY || b.key !== env.ADMIN_KEY) { await lim.hit(); return fail('bad', 401); }
      const coins = +b.coins, count = Math.min(100, Math.max(1, +b.count | 0));
      if (!(coins >= 30 && coins <= 900 && coins % 30 === 0)) return fail('coins');
      const codes = [];
      for (let i = 0; i < count; i++) { const c = rand(8).toUpperCase(); await this.s.put('c:' + c, { coins }); codes.push(c.match(/.{4}/g).join('-')); }
      return json({ codes });
    }
    const u = await this.who(token);
    if (!u) return fail('auth', 401);
    if (path === 'me') return json({ me: profile(u) });
    if (path === 'logout') { await this.s.delete('t:' + token); return json({}); }
    if (path === 'profile') { clean(b, u); await this.put(u); return json({ me: profile(u) }); }
    if (path === 'gift') {
      const i = +b.i, price = (i + 1) * 3;
      if (!Number.isInteger(i) || i < 0 || i > 29) return fail('bad');
      const r = await this.user(String(b.to || '').trim());
      if (!r || r.name === u.name) return fail('noUser');
      if (u.coins < price) return fail('poor');
      u.coins -= price; r.coins += price; r.gifts = [...r.gifts, { i, from: u.name }].slice(-24);
      await this.s.put({ ['u:' + u.name]: u, ['u:' + r.name]: r });
      return json({ me: profile(u) });
    }
    if (path === 'redeem') {
      const lim = await this.limited('redeem:' + u.name);
      if (lim.blocked) return fail('slow', 429);
      const code = String(b.code || '').toUpperCase().replace(/[^0-9A-F]/g, '');
      const c = await this.s.get('c:' + code);
      if (!c || c.used) { await lim.hit(); return fail('badCode'); }
      c.used = u.name; u.coins += c.coins;
      await this.s.put({ ['c:' + code]: c, ['u:' + u.name]: u });
      return json({ me: profile(u), added: c.coins });
    }
    if (path === 'paypal/create') {
      if (!env.PAYPAL_CLIENT_ID || !env.PAYPAL_SECRET) return fail('noPay', 503);
      const packs = +b.packs, currency = b.currency === 'EUR' ? 'EUR' : 'USD';
      if (!Number.isInteger(packs) || packs < 1 || packs > 30) return fail('bad');
      const value = (packs * 10).toFixed(2);
      const o = await paypal(env, '/v2/checkout/orders', {
        intent: 'CAPTURE',
        purchase_units: [{ amount: { currency_code: currency, value }, description: packs * 30 + ' chess coins' }],
        payment_source: { paypal: { experience_context: { shipping_preference: 'NO_SHIPPING', user_action: 'PAY_NOW', return_url: origin + '/?paypal=1', cancel_url: origin + '/' } } }
      });
      const link = (o.links || []).find(l => l.rel === 'payer-action' || l.rel === 'approve');
      if (!link) return fail('payFail', 502);
      await this.s.put('o:' + o.id, { name: u.name, coins: packs * 30, currency, value });
      return json({ url: link.href });
    }
    if (path === 'paypal/capture') {
      const id = String(b.order || ''), o = await this.s.get('o:' + id);
      if (!o || o.name !== u.name) return fail('bad');
      if (!o.done) {
        const r = await paypal(env, '/v2/checkout/orders/' + encodeURIComponent(id) + '/capture', {}, 'cap-' + id);
        const cap = r.purchase_units?.[0]?.payments?.captures?.[0];
        if (cap?.status === 'PENDING') return fail('pending', 202);
        if (!this.checkCapture(o, cap)) return fail('payFail', 402);
        await this.credit(id);
      }
      return json({ me: profile(await this.user(u.name)), added: o.coins });
    }
    return fail('bad', 404);
  }
  /* PayPal tells us about payments that were pending at return time */
  async webhook(headers, event) {
    if (!this.env.PAYPAL_WEBHOOK_ID) return fail('off', 503);
    const v = await paypal(this.env, '/v1/notifications/verify-webhook-signature', {
      auth_algo: headers['paypal-auth-algo'], cert_url: headers['paypal-cert-url'], transmission_id: headers['paypal-transmission-id'],
      transmission_sig: headers['paypal-transmission-sig'], transmission_time: headers['paypal-transmission-time'],
      webhook_id: this.env.PAYPAL_WEBHOOK_ID, webhook_event: event
    });
    if (v.verification_status !== 'SUCCESS') return fail('sig', 401);
    if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
      const id = event.resource?.supplementary_data?.related_ids?.order_id, o = id && await this.s.get('o:' + id);
      if (o && this.checkCapture(o, event.resource)) await this.credit(id);
    }
    return json({});
  }
  /* ----- called by rooms ----- */
  async player(token) {
    const u = await this.who(token); if (!u) return null;
    return { name: u.name, country: u.country, photo: u.photo, won: u.won, rating: u.rating, coins: u.coins, trial: u.trial };
  }
  /* take the stakes when both players have arrived */
  async begin(a, b, premium) {
    const A = await this.user(a), B = await this.user(b);
    if (!premium) return { ok: true, modes: ['free', 'free'] };
    const modes = [A, B].map(u => u.coins >= 3 ? 'paid' : u.trial > 0 ? 'trial' : null);
    if (modes.includes(null)) return { ok: false };
    const stake = modes.every(m => m === 'paid'); // coins move only between two paying players
    [A, B].forEach((u, i) => { if (modes[i] === 'trial') u.trial--; else if (stake) u.coins -= 3; });
    await this.s.put({ ['u:' + a]: A, ['u:' + b]: B });
    return { ok: true, modes, stake };
  }
  async settle(id, a, b, winner, stake) {
    if (await this.s.get('g:' + id)) return;
    const A = await this.user(a), B = await this.user(b);
    const s = winner === 'w' ? 1 : winner === 'b' ? 0 : .5;
    const d = Math.round(32 * (s - 1 / (1 + 10 ** ((B.rating - A.rating) / 400))));
    A.rating = Math.max(100, A.rating + d); B.rating = Math.max(100, B.rating - d); A.games++; B.games++;
    if (stake) {
      if (winner) { const W = winner === 'w' ? A : B; W.coins += 6; W.won += 3; }
      else { A.coins += 3; B.coins += 3; }
    }
    await this.s.put({ ['u:' + a]: A, ['u:' + b]: B, ['g:' + id]: 1 });
  }
}

/* One object per match. The server checks every move and runs the clocks. */
export class Room extends DurableObject {
  get bank() { return this.env.BANK.get(this.env.BANK.idFromName('main')); }
  async fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }
  clocks(r) {
    const t = { ...r.clock };
    if (r.started && !r.result) t[r.g.turn] = Math.max(0, t[r.g.turn] - (Date.now() - r.at) / 1000);
    return t;
  }
  send(ws, r) {
    const you = ws.deserializeAttachment()?.color;
    ws.send(JSON.stringify({ t: 'state', room: { ...r, clock: this.clocks(r), hist: undefined, at: undefined }, you }));
  }
  async push(r) {
    await this.ctx.storage.put('r', r);
    for (const ws of this.ctx.getWebSockets()) if (ws.deserializeAttachment()) this.send(ws, r);
  }
  async end(r, winner, why) {
    r.clock = this.clocks(r); r.result = { winner, why };
    await this.bank.settle(r.id, r.players.w.name, r.players.b.name, winner, !!r.stake);
    await this.ctx.storage.deleteAlarm();
  }
  async timeUp(r) {
    const c = r.g.turn; if (!r.started || r.result || this.clocks(r)[c] > 0) return false;
    const o = c === 'w' ? 'b' : 'w', lone = r.g.b.filter(p => p && p[0] === o).length === 1;
    await this.end(r, lone ? null : o, lone ? 'draw' : 'timeout'); return true;
  }
  /* one event at a time, even while we wait for the bank */
  queue(f) { const p = (this.q || Promise.resolve()).then(f); this.q = p.catch(e => console.log(e.message)); return p; }
  alarm() { return this.queue(async () => { const r = await this.ctx.storage.get('r'); if (r && await this.timeUp(r)) await this.push(r); }); }
  webSocketMessage(ws, data) { return this.queue(() => this.handle(ws, data)); }
  async handle(ws, data) {
    if (typeof data !== 'string' || data.length > 2000) return;
    let m; try { m = JSON.parse(data); } catch { return; }
    const err = e => ws.send(JSON.stringify({ t: 'error', error: e }));
    let r = await this.ctx.storage.get('r');
    if (m.t === 'join') {
      const p = await this.bank.player(String(m.token || ''));
      if (!p) return err('auth');
      const pub = { name: p.name, country: p.country, photo: p.photo, won: p.won, rating: p.rating };
      const eligible = plan => plan !== 'premium' || p.coins >= 3 || p.trial > 0;
      let color = r && ['w', 'b'].find(c => r.players[c]?.name === p.name);
      if (!r) {
        if (!m.create) return err('noRoom');
        const time = [300, 600, 900, 1800, 3600, 86400].includes(m.time) ? m.time : 600, plan = m.plan === 'premium' ? 'premium' : 'free';
        if (!eligible(plan)) return err('need');
        r = { id: rand(12), plan, time, g: newGame(), hist: [], players: { w: pub }, clock: { w: time, b: time }, chat: [], last: null, started: false, result: null };
        r.hist.push(key(r.g)); color = 'w';
      } else if (!color) {
        if (r.players.b) return err('full');
        if (!eligible(r.plan)) return err('need');
        const s = await this.bank.begin(r.players.w.name, p.name, r.plan === 'premium');
        if (!s.ok) return err('need');
        r.players.b = pub; r.modes = { w: s.modes[0], b: s.modes[1] }; r.stake = s.stake; r.started = true; r.at = Date.now(); color = 'b';
        await this.ctx.storage.setAlarm(Date.now() + r.time * 1000);
      }
      ws.serializeAttachment({ color });
      return this.push(r);
    }
    const color = ws.deserializeAttachment()?.color;
    if (!r || !color) return;
    if (m.t === 'chat') {
      const x = String(m.x || '').trim().slice(0, 200); if (!x) return;
      r.chat = [...r.chat, { n: r.players[color].name, x }].slice(-60);
      return this.push(r);
    }
    if (!r.started || r.result) return;
    if (await this.timeUp(r)) return this.push(r);
    if (m.t === 'resign') { await this.end(r, color === 'w' ? 'b' : 'w', 'resigned'); return this.push(r); }
    if (m.t === 'move' && r.g.turn === color) {
      const mv = legal(r.g).find(x => x.from === m.from && x.to === m.to && (x.promo || null) === (m.promo || null));
      if (!mv) return this.send(ws, r);
      r.clock = this.clocks(r); r.at = Date.now();
      r.g = apply(r.g, mv); r.last = [mv.from, mv.to];
      const s = status(r.g, r.hist); r.hist.push(key(r.g));
      if (s) await this.end(r, s === 'mate' ? color : null, s);
      else await this.ctx.storage.setAlarm(Date.now() + r.clock[r.g.turn] * 1000);
      return this.push(r);
    }
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname;
    const bank = () => env.BANK.get(env.BANK.idFromName('main'));
    if (p === '/ws') {
      const code = (url.searchParams.get('room') || '').toUpperCase();
      if (!/^[A-Z0-9]{6}$/.test(code) || req.headers.get('upgrade') !== 'websocket' || req.headers.get('origin') !== url.origin) return fail('bad');
      return env.ROOM.get(env.ROOM.idFromName(code)).fetch(req);
    }
    if (p.startsWith('/api/') && req.method === 'POST') {
      const text = await req.text(); if (text.length > 60000) return fail('bad', 413);
      let body; try { body = JSON.parse(text || '{}'); } catch { return fail('bad'); }
      if (p === '/api/paypal/webhook') return bank().webhook(Object.fromEntries(req.headers), body);
      const token = (req.headers.get('authorization') || '').replace('Bearer ', '');
      try { return await bank().api(p.slice(5), body, token, url.origin); } catch (e) { console.log(e.message); return fail('payFail', 500); }
    }
    if (ICONS[p]) return new Response(Uint8Array.from(atob(ICONS[p]), c => c.charCodeAt(0)), { headers: { 'content-type': 'image/png' } });
    if (p === '/manifest.webmanifest') return new Response(JSON.stringify({ name: 'chess coin', short_name: 'chess coin', start_url: '/', display: 'standalone', background_color: '#1b120d', theme_color: '#1b120d', icons: [192, 512].map(s => ({ src: `/icon-${s}.png`, sizes: `${s}x${s}`, type: 'image/png' })) }), { headers: { 'content-type': 'application/manifest+json' } });
    if (p === '/sw.js') return new Response("self.addEventListener('fetch',()=>{})", { headers: { 'content-type': 'text/javascript' } });
    return new Response(HTML, { headers: { 'content-type': 'text/html;charset=utf-8' } });
  }
};
