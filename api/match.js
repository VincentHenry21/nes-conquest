// NES:Conquest online match API. One endpoint, actions in the JSON body.
// POST /api/match  { action: 'create' | 'join' | 'state' | 'start' | 'action' | 'leave' | 'rematch', ... }
// The server owns the simulation: it validates every action (ownership,
// adjacency, energy and resource costs) and ticks the match forward on
// each request, so no client can push an illegal move. No auth keys live
// in this file. Bot matches never touch this API.
const store = require('./_lib/store');
const engine = require('./_lib/engine');

const MAPS = ['archipelago', 'continental', 'world'];
const HEX = /^#[0-9a-fA-F]{6}$/;

function send(res, status, body) {
  res.status(status).json(body);
}
function cleanHq(hq) {
  const h = hq || {};
  const n = v => { const x = Math.floor(Number(v) || 0); return x < 0 ? 0 : x > 5 ? 5 : x; };
  return { barracks: n(h.barracks), factory: n(h.factory), command: n(h.command) };
}
function publicMatch(row) {
  if (!row) return null;
  return { code: row.code, status: row.status, result: row.result, state: row.state };
}
// Advance the simulation by real time since the last request (max 5s per
// request, so an idle match never jumps). Returns the ticked state.
function lazyTick(row) {
  const state = row.state;
  if (!state || state.status !== 'playing') return state;
  const now = Date.now();
  const last = state.serverUpdatedAt || now;
  const dt = Math.max(0, Math.min(5, (now - last) / 1000));
  if (dt > 0) engine.tick(state, dt);
  state.serverUpdatedAt = now;
  return state;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return send(res, 405, { error: 'method' });
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { return send(res, 400, { error: 'badjson' }); }
  }
  body = body || {};
  const action = body.action;
  try {
    if (action === 'create') {
      const map = MAPS.includes(body.map) ? body.map : 'archipelago';
      const faction = engine.PLAYABLE.includes(body.faction) ? body.faction : 'iron';
      const color = HEX.test(String(body.color || '')) ? String(body.color) : '#E63946';
      const name = String(body.name || 'Player').slice(0, 40);
      const seed = Math.floor(Math.random() * 2147483647);
      const host = engine.playerObj('p1', name, faction, color, cleanHq(body.hq));
      const state = { mapId: map, seed: seed, players: [host], status: 'waiting', serverUpdatedAt: Date.now() };
      const row = await store.createMatch('conquest', state);
      return send(res, 200, { code: row.code, me: 'p1', state: row.state });
    }
    if (action === 'join') {
      const code = String(body.code || '').toUpperCase();
      const row = await store.getMatch(code);
      if (!row) return send(res, 404, { error: 'notfound' });
      const state = row.state;
      if (row.status !== 'waiting' || !state || state.status !== 'waiting') return send(res, 409, { error: 'full' });
      if (state.players.length >= 4) return send(res, 409, { error: 'full' });
      const faction = engine.PLAYABLE.includes(body.faction) ? body.faction : 'iron';
      const color = HEX.test(String(body.color || '')) ? String(body.color) : '#2563EB';
      if (state.players.some(p => p.faction === faction)) return send(res, 409, { error: 'factiontaken' });
      if (state.players.some(p => p.color.toUpperCase() === color.toUpperCase())) return send(res, 409, { error: 'colortaken' });
      const name = String(body.name || 'Player').slice(0, 40);
      const me = 'p' + (state.players.length + 1);
      state.players.push(engine.playerObj(me, name, faction, color, cleanHq(body.hq)));
      const saved = await store.saveState(code, state, 'waiting', null);
      return send(res, 200, { code: saved.code, me: me, state: saved.state });
    }
    if (action === 'state') {
      const row = await store.getMatch(String(body.code || ''));
      if (!row) return send(res, 404, { error: 'notfound' });
      const state = lazyTick(row);
      let status = row.status, result = row.result;
      if (state && state.status === 'finished' && row.status !== 'finished') {
        status = 'finished';
        const winner = (state.players || []).find(p => p.id === state.winner);
        result = winner ? winner.name + ' wins the match' : 'Match over';
      }
      const saved = await store.saveState(row.code, state, status, result);
      return send(res, 200, publicMatch(saved));
    }
    if (action === 'start') {
      const code = String(body.code || '').toUpperCase();
      const me = String(body.me || '');
      const row = await store.getMatch(code);
      if (!row) return send(res, 404, { error: 'notfound' });
      const state = row.state;
      if (row.status !== 'waiting' || !state || state.status !== 'waiting') return send(res, 409, { error: 'notactive' });
      if (me !== 'p1') return send(res, 409, { error: 'nothost' });
      if (state.players.length < 2) return send(res, 409, { error: 'needplayers' });
      const match = engine.newOnlineMatch(state.mapId, state.seed, state.players);
      match.serverUpdatedAt = Date.now();
      const saved = await store.saveState(code, match, 'playing', null);
      return send(res, 200, { code: saved.code, state: saved.state });
    }
    if (action === 'action') {
      const code = String(body.code || '').toUpperCase();
      const me = String(body.me || '');
      const row = await store.getMatch(code);
      if (!row) return send(res, 404, { error: 'notfound' });
      let state = lazyTick(row);
      if (row.status !== 'playing' || !state || state.status !== 'playing') return send(res, 409, { error: 'notactive' });
      const player = (state.players || []).find(p => p.id === me);
      if (!player) return send(res, 409, { error: 'noplayer' });
      if (!player.alive) return send(res, 409, { error: 'eliminated' });
      let r;
      const type = body.type;
      if (type === 'send') r = engine.send(state, me, Number(body.from), Number(body.to), Number(body.ratio) || 0.5);
      else if (type === 'tank') r = engine.useTank(state, me);
      else if (type === 'carrier') r = engine.useCarrier(state, me);
      else if (type === 'airstrike') r = engine.useAirStrike(state, me, Number(body.target));
      else return send(res, 400, { error: 'badtype' });
      if (r.error) {
        const status = ['notactive', 'noplayer', 'eliminated'].includes(r.error) ? 409 : 400;
        return send(res, status, { error: r.error });
      }
      if (state.status === 'finished') {
        const winner = state.players.find(p => p.id === state.winner);
        const result = winner ? winner.name + ' wins the match' : 'Match over';
        const saved = await store.saveState(code, state, 'finished', result);
        return send(res, 200, publicMatch(saved));
      }
      const saved = await store.saveState(code, state, 'playing', null);
      return send(res, 200, publicMatch(saved));
    }
    if (action === 'leave') {
      const code = String(body.code || '').toUpperCase();
      const me = String(body.me || '');
      const row = await store.getMatch(code);
      if (!row) return send(res, 404, { error: 'notfound' });
      const state = row.state;
      const player = (state.players || []).find(p => p.id === me);
      if (player) {
        player.connection = 'left';
        if (state.status === 'playing') player.leftAt = state.time;
      }
      const allLeft = (state.players || []).every(p => p.connection === 'left');
      const status = allLeft ? 'finished' : row.status;
      const saved = await store.saveState(code, state, status, allLeft ? 'All players left' : row.result);
      return send(res, 200, publicMatch(saved));
    }
    if (action === 'rematch') {
      const code = String(body.code || '').toUpperCase();
      const row = await store.getMatch(code);
      if (!row) return send(res, 404, { error: 'notfound' });
      if (row.status !== 'finished') return send(res, 409, { error: 'notactive' });
      const old = row.state;
      const seed = Math.floor(Math.random() * 2147483647);
      const players = (old.players || []).map(p => engine.playerObj(p.id, p.name, p.faction, p.color, p.hq));
      const state = { mapId: old.mapId, seed: seed, players: players, status: 'waiting', serverUpdatedAt: Date.now() };
      const saved = await store.saveState(code, state, 'waiting', null);
      return send(res, 200, publicMatch(saved));
    }
    return send(res, 400, { error: 'badaction' });
  } catch (err) {
    console.error('nes-conquest match api error', err);
    return send(res, 500, { error: 'server' });
  }
};
