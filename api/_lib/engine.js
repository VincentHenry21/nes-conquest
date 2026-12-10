// NES:Conquest online engine (server side). A faithful port of the pure
// game logic in the client (index.html, Engine module): same constants,
// same state shape, same math. No DOM, no AI: online matches are human
// players only, plus neutral territories. The match advances lazily: each
// request ticks the simulation forward by the real time since the last
// request, capped at 5 seconds per request so an idle match never jumps.
const CQ = {
  COLS: 10, ROWS: 6, CELL: 64, GAP: 4,
  ENERGY_MAX: 100, ENERGY_REGEN: 2,
  GEN_RATE: 0.5, TROOP_CAP: 999,
  MARCH_LAND: 2.0, MARCH_SEA: 3.0, TANK_SPEED: 1.5,
  TANK_STEEL: 40, TANK_ENERGY: 20, CARRIER_FUEL: 30, CARRIER_ENERGY: 20, CARRIER_SECS: 60,
  AIR_GOLD: 30, AIR_ENERGY: 30, AIR_CD: 45, AIR_PCT: 0.30,
  GOLD_CAPTURE: 5, GOLD_CAPITAL: 25, GOLD_WIN: 50,
  STEEL_RATE: 0.2, FUEL_RATE: 0.2,
  TERI_RATE: 1 / 30, TERI_WF_COST: 15, TERI_CC_COST: 15,
  TANK_TERI_SIEGE: 1.60, TANK_TERI_SPEED: 1.75,
  DOM_PCT: 0.80, DOM_SECS: 15,
  HQ_MAX: 5
};

const FACTION_PERKS = {
  iron: 'tank', cobalt: 'speed', emerald: 'growth', solar: 'air', phantom: 'defense',
  crimson: 'tank', azure: 'speed', khanate: 'growth'
};
const PLAYABLE = ['iron', 'cobalt', 'emerald', 'solar', 'phantom'];

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function uid() { return 'id' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); }
function attackEnergyCost(troops) { return Math.max(2, Math.ceil(troops / 10)); }

function landMask(mapId, rng) {
  const land = new Array(60).fill(false);
  if (mapId === 'continental') {
    for (let i = 0; i < 60; i++) land[i] = true;
    [14, 15, 27, 33, 44, 8, 22, 38, 51, 57].forEach(i => { land[i] = false; });
  } else if (mapId === 'archipelago') {
    const blobs = [[1, 1], [6, 0], [2, 3], [7, 3], [4, 4]];
    blobs.forEach(b => {
      const cx = b[0], cy = b[1];
      for (let y = Math.max(0, cy - 1); y <= Math.min(5, cy + 1); y++)
        for (let x = Math.max(0, cx - 1); x <= Math.min(9, cx + 1); x++)
          if (rng() < 0.92) land[y * 10 + x] = true;
    });
    land[0] = true; land[9] = true; land[50] = true; land[59] = true;
  } else {
    for (let y = 0; y < 6; y++) for (let x = 0; x < 10; x++) {
      if (x <= 3 || x >= 6) land[y * 10 + x] = rng() < 0.90;
      else land[y * 10 + x] = rng() < 0.10;
    }
    land[4] = true; land[15] = true; land[46] = true; land[55] = true;
  }
  return land;
}
function genMap(mapId, seed) {
  const rng = mulberry32(seed);
  const land = landMask(mapId, rng);
  const cells = [];
  for (let y = 0; y < 6; y++) for (let x = 0; x < 10; x++) {
    const id = y * 10 + x;
    cells.push({ id: id, x: x, y: y, land: land[id], kind: 'plain', owner: null, troops: 0, capital: false });
  }
  const landCells = cells.filter(c => c.land);
  const coastal = landCells.filter(c => {
    const nb = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    return nb.some(d => { const nx = c.x + d[0], ny = c.y + d[1]; return nx < 0 || ny < 0 || nx > 9 || ny > 5 || !land[ny * 10 + nx]; });
  });
  const shuffled = landCells.slice().sort(() => rng() - 0.5);
  const industrial = new Set();
  shuffled.slice(0, Math.floor(landCells.length * 0.20)).forEach(c => industrial.add(c.id));
  const oil = new Set();
  coastal.slice().sort(() => rng() - 0.5).slice(0, Math.floor(landCells.length * 0.15)).forEach(c => { if (!industrial.has(c.id)) oil.add(c.id); });
  landCells.forEach(c => { if (industrial.has(c.id)) c.kind = 'industrial'; else if (oil.has(c.id)) c.kind = 'oil'; });
  const adj = {};
  const sea = {};
  cells.forEach(c => {
    if (!c.land) return;
    adj[c.id] = [];
    [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(d => {
      const nx = c.x + d[0], ny = c.y + d[1];
      if (nx < 0 || ny < 0 || nx > 9 || ny > 5) return;
      const nid = ny * 10 + nx;
      if (land[nid]) adj[c.id].push(nid);
      else {
        const bx = c.x + d[0] * 2, by = c.y + d[1] * 2;
        if (bx < 0 || by < 0 || bx > 9 || by > 5) return;
        const bid = by * 10 + bx;
        if (land[bid]) sea[Math.min(c.id, bid) + '-' + Math.max(c.id, bid)] = true;
      }
    });
  });
  return { mapId: mapId, seed: seed, cells: cells, adj: adj, sea: sea, landCount: landCells.length };
}
function pickCapitals(map, count, rng) {
  const landCells = map.cells.filter(c => c.land);
  const nbCount = c => (map.adj[c.id] || []).length;
  const shuffled = landCells.slice().sort(() => rng() - 0.5);
  const picked = [];
  for (const c of shuffled) {
    if (picked.length >= count) break;
    if (nbCount(c) < 3) continue; // keep at least one neutral neighbour to expand into after the 2 starting lands
    if (picked.every(p => Math.abs(p.x - c.x) + Math.abs(p.y - c.y) >= 3)) picked.push(c);
  }
  for (const c of shuffled) {
    if (picked.length >= count) break;
    if (picked.every(p => Math.abs(p.x - c.x) + Math.abs(p.y - c.y) >= 3)) picked.push(c);
  }
  for (const c of shuffled) {
    if (picked.length >= count) break;
    if (!picked.includes(c)) picked.push(c);
  }
  return picked;
}
function placeDeposits(state, rng) {
  const caps = state.cells.filter(c => c.capital);
  const cands = state.cells.filter(c => c.land && !c.capital).map(c => {
    const d = Math.min.apply(null, caps.map(cp => Math.abs(cp.x - c.x) + Math.abs(cp.y - c.y)));
    return { cell: c, dist: d };
  });
  cands.sort((a, b) => b.dist - a.dist || (rng() - 0.5));
  const n = 2 + (rng() < 0.5 ? 1 : 0);
  cands.slice(0, n).forEach(o => { o.cell.kind = 'tericium'; o.cell.troops = 25; });
  return cands.slice(0, n).length;
}

function playerObj(id, name, faction, color, hq) {
  return {
    id: id, kind: 'human', name: name, faction: faction, color: color,
    energy: CQ.ENERGY_MAX, gold: 0, steel: 0, fuel: 0, tericium: 0,
    alive: true, isPlayer: false, connection: 'waiting', leftAt: 0,
    abilities: { tankArmed: false, tankKind: 'tank', carrierUntil: 0, carrierCd: 0, airCd: 0 },
    hq: hq || { barracks: 0, factory: 0, command: 0 },
    stats: { captures: 0, elims: 0, tanks: 0, airstrikes: 0, carriers: 0, goldEarned: 0 }
  };
}
function newOnlineMatch(mapId, seed, players) {
  const rng = mulberry32(seed);
  const map = genMap(mapId, seed);
  const state = {
    mapId: mapId, seed: seed, cells: map.cells, adj: map.adj, sea: map.sea, landCount: map.landCount,
    players: players, marches: [], time: 0, status: 'playing', winner: null, loser: null,
    domination: { holder: null, t: 0 }, aiTimer: 0, events: [], deposits: 0, mode: 'online'
  };
  const caps = pickCapitals(map, players.length, rng);
  players.forEach((p, i) => {
    const cap = caps[i];
    cap.owner = p.id; cap.capital = true; cap.troops = 30 + 10 * (p.hq.command || 0);
    (state.adj[cap.id] || []).slice(0, 2).forEach(nid => {
      const c = state.cells[nid];
      if (c.land && !c.owner) { c.owner = p.id; c.troops = 10; }
    });
  });
  state.cells.forEach(c => { if (c.land && !c.owner) c.troops = 5 + Math.floor(rng() * 11); });
  state.deposits = placeDeposits(state, rng);
  return state;
}
function isFortified(state, cell) {
  if (cell.capital) return true;
  const nb = state.adj[cell.id] || [];
  return nb.some(n => { const c = state.cells[n]; return c.land && c.owner && c.owner !== cell.owner; });
}
function genMult(p) {
  let m = 1 + 0.08 * (p.hq.barracks || 0);
  if (FACTION_PERKS[p.faction] === 'growth') m *= 1.12;
  return m;
}
function defMult(state, p, cell) {
  let m = cell.capital ? 1.25 : 1;
  m *= 1 + 0.10 * (p.hq.command || 0);
  if (FACTION_PERKS[p.faction] === 'defense' && isFortified(state, cell)) m *= 1.15;
  return m;
}
function siegeMult(p, target, kind) {
  if (!target.capital) return 1;
  let m = 1;
  if (kind === 'tank') m = 1.35;
  else if (kind === 'teri-tank') m = CQ.TANK_TERI_SIEGE;
  else return 1;
  if (FACTION_PERKS[p.faction] === 'tank') m += 0.15;
  m += 0.05 * (p.hq.factory || 0);
  return m;
}
function marchDuration(p, sea, kind) {
  let d = sea ? CQ.MARCH_SEA : CQ.MARCH_LAND;
  if (kind === 'tank') d /= CQ.TANK_SPEED;
  else if (kind === 'teri-tank') d /= CQ.TANK_TERI_SPEED;
  if (FACTION_PERKS[p.faction] === 'speed') d /= 1.10;
  return d;
}
function ownedCells(state, pid) { return state.cells.filter(c => c.land && c.owner === pid); }

function send(state, playerId, fromId, toId, ratio) {
  if (state.status !== 'playing') return { error: 'notactive' };
  const p = state.players.find(x => x.id === playerId);
  if (!p || !p.alive) return { error: 'noplayer' };
  const from = state.cells[fromId], to = state.cells[toId];
  if (!from || !to || !from.land || !to.land) return { error: 'badcell' };
  if (from.owner !== playerId) return { error: 'notyours' };
  if (from.troops <= 1) return { error: 'notroops' };
  const isSea = !!state.sea[Math.min(fromId, toId) + '-' + Math.max(fromId, toId)];
  const isAdj = (state.adj[fromId] || []).includes(toId);
  if (!isAdj && !isSea) return { error: 'notadjacent' };
  if (isSea && state.time > (p.abilities.carrierUntil || 0)) return { error: 'needcarrier' };
  let sent = Math.floor(from.troops * (ratio || 0.5));
  if (sent >= from.troops) sent = from.troops - 1;
  if (sent < 1) return { error: 'notroops' };
  const cost = attackEnergyCost(sent);
  if (p.energy < cost) return { error: 'energy', cost: cost };
  let kind = 'troop';
  if (p.abilities.tankArmed) { kind = p.abilities.tankKind; p.abilities.tankArmed = false; }
  from.troops -= sent;
  p.energy -= cost;
  const march = { id: uid(), from: fromId, to: toId, owner: playerId, troops: sent, kind: kind, sea: isSea, progress: 0, duration: marchDuration(p, isSea, kind) };
  state.marches.push(march);
  return { ok: true, march: march, cost: cost };
}
function useTank(state, playerId) {
  const p = state.players.find(x => x.id === playerId);
  if (!p || !p.alive || state.status !== 'playing') return { error: 'noplayer' };
  if ((p.hq.factory || 0) < 1) return { error: 'needfactory' };
  if (p.steel < CQ.TANK_STEEL) return { error: 'steel' };
  if (p.energy < CQ.TANK_ENERGY) return { error: 'energy' };
  p.steel -= CQ.TANK_STEEL; p.energy -= CQ.TANK_ENERGY;
  p.abilities.tankArmed = true;
  p.abilities.tankKind = (p.hq.factory || 0) >= 5 ? 'teri-tank' : 'tank';
  p.stats.tanks++;
  state.events.push({ type: 'tank', player: playerId, kind: p.abilities.tankKind });
  return { ok: true, kind: p.abilities.tankKind };
}
function useCarrier(state, playerId) {
  const p = state.players.find(x => x.id === playerId);
  if (!p || !p.alive || state.status !== 'playing') return { error: 'noplayer' };
  if ((p.abilities.carrierCd || 0) > 0) return { error: 'cooldown' };
  if (p.fuel < CQ.CARRIER_FUEL) return { error: 'fuel' };
  if (p.energy < CQ.CARRIER_ENERGY) return { error: 'energy' };
  p.fuel -= CQ.CARRIER_FUEL; p.energy -= CQ.CARRIER_ENERGY;
  p.abilities.carrierUntil = state.time + CQ.CARRIER_SECS;
  p.abilities.carrierCd = CQ.CARRIER_SECS;
  p.stats.carriers++;
  state.events.push({ type: 'carrier', player: playerId });
  return { ok: true };
}
function useAirStrike(state, playerId, targetId) {
  const p = state.players.find(x => x.id === playerId);
  if (!p || !p.alive || state.status !== 'playing') return { error: 'noplayer' };
  if ((p.abilities.airCd || 0) > 0) return { error: 'cooldown' };
  if (p.gold < CQ.AIR_GOLD) return { error: 'gold' };
  if (p.energy < CQ.AIR_ENERGY) return { error: 'energy' };
  const cell = state.cells[targetId];
  if (!cell || !cell.land || !cell.owner || cell.owner === playerId) return { error: 'badtarget' };
  p.gold -= CQ.AIR_GOLD; p.energy -= CQ.AIR_ENERGY;
  let pct = CQ.AIR_PCT;
  const perk = FACTION_PERKS[p.faction];
  if (perk === 'air') pct *= 1.20;
  pct *= 1 + 0.05 * (p.hq.factory || 0);
  pct = Math.min(pct, 0.60);
  cell.troops = Math.max(1, Math.floor(cell.troops * (1 - pct)));
  let cd = CQ.AIR_CD;
  if (perk === 'air') cd *= 0.85;
  if (perk === 'tank') cd *= 0.90;
  cd *= 1 - 0.05 * (p.hq.factory || 0);
  p.abilities.airCd = Math.max(10, cd);
  p.stats.airstrikes++;
  state.events.push({ type: 'airstrike', player: playerId, target: targetId });
  return { ok: true, pct: pct };
}
function resolveArrival(state, march) {
  const target = state.cells[march.to];
  const attacker = state.players.find(x => x.id === march.owner);
  if (!target || !target.land) return;
  if (target.owner === march.owner) {
    target.troops = Math.min(CQ.TROOP_CAP, target.troops + march.troops);
    return;
  }
  const prevOwner = target.owner;
  const defPlayer = prevOwner ? state.players.find(x => x.id === prevOwner) : null;
  const attEff = march.troops * siegeMult(attacker, target, march.kind);
  const defEff = target.troops * (defPlayer ? defMult(state, defPlayer, target) : 1);
  if (attEff > defEff) {
    target.owner = march.owner;
    target.troops = Math.max(1, Math.round(attEff - defEff));
    attacker.stats.captures++;
    attacker.gold += CQ.GOLD_CAPTURE + (target.capital ? CQ.GOLD_CAPITAL : 0);
    attacker.stats.goldEarned += CQ.GOLD_CAPTURE + (target.capital ? CQ.GOLD_CAPITAL : 0);
    state.events.push({ type: 'capture', player: march.owner, cell: target.id, capital: target.capital });
    if (prevOwner) {
      const left = ownedCells(state, prevOwner).length;
      if (left === 0) {
        const prev = state.players.find(x => x.id === prevOwner);
        if (prev) prev.alive = false;
        attacker.stats.elims++;
        state.events.push({ type: 'eliminate', player: march.owner, victim: prevOwner });
      }
    }
  } else {
    target.troops = Math.max(1, Math.round((defEff - attEff) / (defPlayer ? defMult(state, defPlayer, target) : 1)));
  }
}
function tick(state, dt) {
  if (state.status !== 'playing') return;
  const step = 0.25;
  let left = dt;
  while (left > 0) {
    const d = Math.min(step, left);
    left -= d;
    state.time += d;
    state.players.forEach(p => {
      if (!p.alive) return;
      p.energy = Math.min(CQ.ENERGY_MAX, p.energy + CQ.ENERGY_REGEN * d);
      const mine = ownedCells(state, p.id);
      let ind = 0, oil = 0, teri = 0;
      mine.forEach(c => { if (c.kind === 'industrial') ind++; else if (c.kind === 'oil') oil++; else if (c.kind === 'tericium') teri++; });
      p.steel += CQ.STEEL_RATE * ind * d;
      p.fuel += CQ.FUEL_RATE * oil * d;
      p.tericium += CQ.TERI_RATE * teri * d;
      mine.forEach(c => { c.troops = Math.min(CQ.TROOP_CAP, c.troops + CQ.GEN_RATE * genMult(p) * d); });
      if (p.abilities.carrierCd > 0) p.abilities.carrierCd = Math.max(0, p.abilities.carrierCd - d);
      if (p.abilities.airCd > 0) p.abilities.airCd = Math.max(0, p.abilities.airCd - d);
    });
    const done = [];
    state.marches.forEach(m => {
      m.progress += d / m.duration;
      if (m.progress >= 1) { resolveArrival(state, m); done.push(m); }
    });
    if (done.length) state.marches = state.marches.filter(m => !done.includes(m));
    const landTotal = state.landCount;
    let holder = null;
    state.players.forEach(p => {
      if (!p.alive) return;
      const n = ownedCells(state, p.id).length;
      if (n === landTotal) { state.winner = p.id; state.status = 'finished'; state.events.push({ type: 'win', player: p.id, how: 'conquer' }); }
      else if (n / landTotal >= CQ.DOM_PCT) holder = p.id;
    });
    if (state.status === 'finished') return;
    if (holder) {
      if (state.domination.holder === holder) {
        state.domination.t += d;
        if (state.domination.t >= CQ.DOM_SECS) { state.winner = holder; state.status = 'finished'; state.events.push({ type: 'win', player: holder, how: 'domination' }); }
      } else { state.domination.holder = holder; state.domination.t = d; }
    } else { state.domination.holder = null; state.domination.t = 0; }
    state.players.forEach(p => {
      if (p.connection === 'left' && p.leftAt && state.time - p.leftAt > 30) {
        ownedCells(state, p.id).forEach(c => { c.owner = null; c.troops = Math.max(5, Math.floor(c.troops / 2)); });
        p.alive = false;
        state.events.push({ type: 'leftgone', player: p.id });
      }
    });
    if (state.events.length > 60) state.events = state.events.slice(-60);
  }
}

module.exports = { CQ, PLAYABLE, FACTION_PERKS, mulberry32, hashSeed, attackEnergyCost, genMap, pickCapitals, playerObj, newOnlineMatch, send, useTank, useCarrier, useAirStrike, tick, ownedCells };
