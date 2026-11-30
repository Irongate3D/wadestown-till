// Wadestown Till API — Pages Function (catch-all router), D1 bound as env.DB
const json = (d, s = 200) =>
  new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const bad = (m, s = 400) => json({ ok: false, error: m }, s);
const enc = new TextEncoder();

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

async function hashPin(pin, saltHex) {
  let salt = saltHex ? Uint8Array.from(saltHex.match(/.{2}/g).map(h => parseInt(h, 16)))
                     : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return { salt: hex(salt), hash: hex(bits) };
}

async function getSetting(env, key) {
  const r = await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(key).first();
  return r ? r.value : null;
}

async function isAuthed(request, env) {
  const t = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!t) return false;
  const r = await env.DB.prepare('SELECT 1 AS ok FROM sessions WHERE token=? AND expires_at>?')
    .bind(t, Date.now()).first();
  return !!r;
}

async function createSession(env) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at<?').bind(Date.now()),
    env.DB.prepare('INSERT INTO sessions (token, expires_at) VALUES (?,?)')
      .bind(token, Date.now() + 30 * 864e5),
  ]);
  return token;
}

async function body(request) { try { return await request.json(); } catch { return {}; } }

// mods.item_ids: null/'' = offered on every item with has_mods, else "5,6,8" (item ids)
const cleanIds = v => {
  if (v == null) return null;
  const ids = (Array.isArray(v) ? v : String(v).split(',')).map(x => parseInt(x, 10)).filter(Number.isFinite);
  return [...new Set(ids)].join(',');
};
// mods.kind: 'coffee' (default) or 'food'
const cleanKind = v => (v === 'food' || v === 'coffee') ? v : null;

// ---------- PUBLIC ----------
async function getMenu(env) {
  const tabs = (await env.DB.prepare('SELECT * FROM tabs ORDER BY sort_order').all()).results;
  const subs = (await env.DB.prepare('SELECT * FROM subs ORDER BY sort_order').all()).results;
  const items = (await env.DB.prepare(
    `SELECT i.*, s.tab_id FROM items i JOIN subs s ON s.id=i.sub_id ORDER BY i.sort_order`).all()).results;
  const mods = (await env.DB.prepare('SELECT * FROM mods ORDER BY sort_order').all()).results;
  return json({
    ok: true, tabs, subs, items, mods,
    business: {
      name: await getSetting(env, 'business_name'),
      address: await getSetting(env, 'business_address'),
      phone: await getSetting(env, 'business_phone'),
      gst: await getSetting(env, 'gst_number'),
      gstRate: parseFloat(await getSetting(env, 'gst_rate') || '0.15'),
    },
  });
}

async function login(request, env) {
  const { pin } = await body(request);
  const storedHash = await getSetting(env, 'pin_hash'), storedSalt = await getSetting(env, 'pin_salt');
  if (!storedHash) {                       // first-ever login: accept default, then lock it in hashed
    if (pin !== '1234') return bad('Incorrect PIN', 401);
    const { salt, hash } = await hashPin('1234');
    await env.DB.batch([
      env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind('pin_salt', salt),
      env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind('pin_hash', hash),
    ]);
  } else {
    const attempt = await hashPin(String(pin), storedSalt);
    if (attempt.hash !== storedHash) return bad('Incorrect PIN', 401);
  }
  return json({ ok: true, token: await createSession(env) });
}

// ---------- MAIN ROUTER ----------
export async function onRequest(context) {
  const { request, env } = context;
  const raw = context.params.path || [];
  const p = Array.isArray(raw) ? raw : [raw];
  const m = request.method;

  try {
    if (!env.DB) return bad('D1 binding "DB" not configured in Pages settings', 500);
    if (m === 'OPTIONS') return new Response(null, { status: 204 });

    if (m === 'GET'  && p[0] === 'menu')  return getMenu(env);
    if (m === 'POST' && p[0] === 'login') return login(request, env);

    if (!(await isAuthed(request, env))) return bad('Unauthorized', 401);

    const d = (m === 'POST' || m === 'PUT') ? await body(request) : {};

    // ---- SESSION
    if (m === 'POST' && p[0] === 'logout')
      { /* token invalidation handled client-side by deleting stored token */ return json({ ok: true }); }

    // ---- TABS
    if (p[0] === 'tabs') {
      if (m === 'POST' && !p[1]) {
        if (!d.name?.trim()) return bad('Name required');
        const max = await env.DB.prepare('SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM tabs').first();
        const r = await env.DB.prepare('INSERT INTO tabs (name, sort_order) VALUES (?,?)')
          .bind(d.name.trim(), max.n).run();
        return json({ ok: true, id: r.meta.last_row_id });
      }
      if (m === 'PUT' && p[1]) {
        await env.DB.prepare('UPDATE tabs SET name=COALESCE(?,name), active=COALESCE(?,active) WHERE id=?')
          .bind(d.name ?? null, d.active ?? null, +p[1]).run();
        return json({ ok: true });
      }
      if (m === 'DELETE' && p[1]) {
        const id = +p[1];
        const subs = (await env.DB.prepare('SELECT id FROM subs WHERE tab_id=?').bind(id).all()).results;
        const stmts = subs.map(s => env.DB.prepare('DELETE FROM items WHERE sub_id=?').bind(s.id));
        stmts.push(env.DB.prepare('DELETE FROM subs WHERE tab_id=?').bind(id));
        stmts.push(env.DB.prepare('DELETE FROM tabs WHERE id=?').bind(id));
        await env.DB.batch(stmts);
        return json({ ok: true, deleted: true });
      }
    }

    // ---- SUBCATEGORIES
    if (p[0] === 'subs') {
      if (m === 'POST' && !p[1]) {
        if (!d.name?.trim() || !d.tab_id) return bad('Name and tab required');
        const max = await env.DB.prepare('SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM subs WHERE tab_id=?').bind(+d.tab_id).first();
        const r = await env.DB.prepare('INSERT INTO subs (tab_id, name, sort_order) VALUES (?,?,?)')
          .bind(+d.tab_id, d.name.trim(), max.n).run();
        return json({ ok: true, id: r.meta.last_row_id });
      }
      if (m === 'PUT' && p[1])
        { await env.DB.prepare('UPDATE subs SET name=COALESCE(?,name) WHERE id=?').bind(d.name ?? null, +p[1]).run(); return json({ ok: true }); }
      if (m === 'DELETE' && p[1])
        { await env.DB.batch([
            env.DB.prepare('DELETE FROM items WHERE sub_id=?').bind(+p[1]),
            env.DB.prepare('DELETE FROM subs WHERE id=?').bind(+p[1]),
          ]); return json({ ok: true }); }
    }

    // ---- ITEMS
    if (p[0] === 'items') {
      if (m === 'POST' && !p[1]) {
        if (!d.name?.trim() || !d.button_name?.trim() || isNaN(+d.price) || !d.sub_id)
          return bad('Name, button label, price and subcategory required');
        const max = await env.DB.prepare('SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM items WHERE sub_id=?').bind(+d.sub_id).first();
        const r = await env.DB.prepare(
          'INSERT INTO items (sub_id, name, button_name, price, has_mods, active, sort_order) VALUES (?,?,?,?,?,1,?)')
          .bind(+d.sub_id, d.name.trim(), d.button_name.trim(), Math.round(+d.price*100)/100, d.has_mods ? 1 : 0, max.n).run();
        return json({ ok: true, id: r.meta.last_row_id });
      }
      if (m === 'PUT' && p[1]) {
        const id = +p[1];
        if (d.sub_id) {  // moving between subcategories -> send to end of new sub
          const max = await env.DB.prepare('SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM items WHERE sub_id=?').bind(+d.sub_id).first();
          await env.DB.prepare('UPDATE items SET sub_id=?, sort_order=?, name=?, button_name=?, price=?, has_mods=?, active=? WHERE id=?')
            .bind(+d.sub_id, max.n, String(d.name), String(d.button_name), Math.round(+d.price*100)/100,
                  d.has_mods ? 1 : 0, d.active ? 1 : 0, id).run();
        } else {
          await env.DB.prepare('UPDATE items SET name=?, button_name=?, price=?, has_mods=?, active=? WHERE id=?')
            .bind(String(d.name), String(d.button_name), Math.round(+d.price*100)/100,
                  d.has_mods ? 1 : 0, d.active ? 1 : 0, id).run();
        }
        return json({ ok: true });
      }
      if (m === 'DELETE' && p[1])
        { await env.DB.prepare('DELETE FROM items WHERE id=?').bind(+p[1]).run(); return json({ ok: true }); }
    }

    // ---- REORDER  body: { kind: 'tabs'|'subs'|'items', ids: [ordered ids] }
    if (m === 'POST' && p[0] === 'reorder') {
      const table = { tabs: 'tabs', subs: 'subs', items: 'items' }[d.kind];
      if (!table || !Array.isArray(d.ids)) return bad('kind and ids required');
      await env.DB.batch(d.ids.map((id, i) =>
        env.DB.prepare(`UPDATE ${table} SET sort_order=? WHERE id=?`).bind(i, +id)));
      return json({ ok: true });
    }

    // ---- MODS
    if (p[0] === 'mods') {
      if (m === 'GET') return json({ ok: true, mods: (await env.DB.prepare('SELECT * FROM mods ORDER BY sort_order').all()).results });
      if (m === 'POST' && !p[1]) {
        const max = await env.DB.prepare('SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM mods').first();
        const r = await env.DB.prepare('INSERT INTO mods (name, price, category, sort_order, item_ids, kind) VALUES (?,?,?,?,?,?)')
          .bind(String(d.name), +d.price || 0, String(d.category || 'Extras'), max.n, cleanIds(d.item_ids), cleanKind(d.kind) || 'coffee').run();
        return json({ ok: true, id: r.meta.last_row_id });
      }
      if (m === 'PUT' && p[1])
        { await env.DB.prepare('UPDATE mods SET name=COALESCE(?,name), price=COALESCE(?,price), category=COALESCE(?,category), item_ids=COALESCE(?,item_ids), kind=COALESCE(?,kind) WHERE id=?')
            .bind(d.name != null ? String(d.name) : null,
                  d.price != null ? (+d.price || 0) : null,
                  d.category != null ? String(d.category) : null,
                  cleanIds(d.item_ids), cleanKind(d.kind), +p[1]).run(); return json({ ok: true }); }
      if (m === 'DELETE' && p[1])
        { await env.DB.prepare('DELETE FROM mods WHERE id=?').bind(+p[1]).run(); return json({ ok: true }); }
    }

    // ---- SETTINGS (public-safe subset returned; PIN keys never exposed)
    if (p[0] === 'settings') {
      if (m === 'GET') return json({ ok: true, settings: {
        business_name: await getSetting(env, 'business_name'),
        business_address: await getSetting(env, 'business_address'),
        business_phone: await getSetting(env, 'business_phone'),
        gst_number: await getSetting(env, 'gst_number'),
        gst_rate: await getSetting(env, 'gst_rate'),
      }});
      if (m === 'PUT') {
        const allowed = ['business_name','business_address','business_phone','gst_number','gst_rate'];
        const stmts = [];
        for (const k of allowed) if (k in d)
          stmts.push(env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(k, String(d[k])));
        if (stmts.length) await env.DB.batch(stmts);
        return json({ ok: true });
      }
    }

    // ---- PIN CHANGE
    if (m === 'PUT' && p[0] === 'pin') {
      if (!/^\d{4}$/.test(String(d.new_pin))) return bad('New PIN must be 4 digits');
      const cur = await hashPin(String(d.current_pin), await getSetting(env, 'pin_salt'));
      const stored = await getSetting(env, 'pin_hash');
      if (stored && cur.hash !== stored) return bad('Current PIN incorrect', 401);
      if (!stored && d.current_pin !== '1234') return bad('Current PIN incorrect', 401);
      const { salt, hash } = await hashPin(String(d.new_pin));
      await env.DB.batch([
        env.DB.prepare("INSERT INTO settings (key,value) VALUES ('pin_salt',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(salt),
        env.DB.prepare("INSERT INTO settings (key,value) VALUES ('pin_hash',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(hash),
        env.DB.prepare('DELETE FROM sessions'),
      ]);
      return json({ ok: true, message: 'PIN updated — log in again' });
    }

    return bad('Not found: ' + m + ' /' + p.join('/'), 404);
  } catch (e) {
    return bad(e.message || 'Server error', 500);
  }
}