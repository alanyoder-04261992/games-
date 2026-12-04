// Rooms and game sessions.
//
// Every game, single player or online, runs inside a HostRoom. The host's browser owns the
// real game state, runs the rules engine and the computer players, and sends each player
// only their own view. Guests (GuestClient) send actions and render what they receive.
// Because this is generic, any game that follows the contract in docs/ADDING_A_GAME.md
// gets online multiplayer, computer players, reconnects and saving for free.
//
// Network: WebRTC data channels through PeerJS (https://peerjs.com). No server of our own is
// needed, so the whole Game Center can be hosted as static files.
import { Emitter, roomCode, cleanCode, store, uid } from './util.js';

const PEER_PREFIX = 'gamecenter-v1-';
const MAX_PLAYERS = 40; // people at one table, watchers included (one bad guest can't fill memory)
// The next game with the same people (see HostRoom.pickNext): how long the host has to pick
// one, and how long each guest has to answer the invite to it.
export const PICK_MS = 10 * 60e3;
export const INVITE_MS = 60e3;
const BOT_NAMES = ['Maple', 'Hank', 'Ruth', 'Otis', 'June', 'Walt', 'Ivy', 'Gus', 'Pearl', 'Abe', 'Nell', 'Clem'];
const BOT_HUES = [12, 140, 265, 45, 190, 320, 95, 225];
export const SPEEDS = {
  relaxed: { label: 'Relaxed', factor: 1.6 },
  normal: { label: 'Normal', factor: 1 },
  fast: { label: 'Fast', factor: 0.55 },
  turbo: { label: 'Turbo', factor: 0.25 },
};

// Connection help (STUN/TURN) from /api/ice (netlify/lib/ice.mjs): a relay lets players on
// networks that block direct connections (often mobile data or strict Wi-Fi) still join.
// Fetched once per page, with these public servers as the fallback.
const PUBLIC_ICE = [
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
];
let icePromise = null;
function iceServers() {
  icePromise ??= (async () => {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 3500);
      const res = await fetch(new URL('../api/ice', import.meta.url), { signal: ctl.signal, cache: 'no-store' });
      clearTimeout(t);
      const j = res.ok ? await res.json() : null;
      if (Array.isArray(j?.iceServers) && j.iceServers.length) return j.iceServers;
    } catch {
      /* offline, or a host without /api: use the public list */
    }
    return PUBLIC_ICE;
  })();
  return icePromise;
}

async function peerOptions() {
  const opts = peerServerOptions();
  if (!opts.config) opts.config = { iceServers: await iceServers() };
  return opts;
}

function peerServerOptions() {
  const params = new URLSearchParams(location.search);
  const custom = params.get('peer') || store.get('gc.peerServer');
  const opts = { debug: 1 };
  if (custom) {
    const [host, port] = custom.split(':');
    Object.assign(opts, {
      host,
      port: Number(port) || 443,
      path: '/',
      secure: Number(port) === 443 || (!port && location.protocol === 'https:'),
    });
  }
  if (params.has('noice')) opts.config = { iceServers: [] };
  return opts;
}

function loadPeer() {
  if (window.Peer) return Promise.resolve(window.Peer);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL('../vendor/peerjs.min.js', import.meta.url).href;
    s.onload = () => resolve(window.Peer);
    s.onerror = () => reject(new Error('Could not load the networking library'));
    document.head.append(s);
  });
}

// =====================================================================
// Host
// =====================================================================
export class HostRoom extends Emitter {
  #connIds = new WeakMap(); // guest connection -> player id
  constructor({ game, profile, online = false, nearby = false, options = {}, settings = {}, saved = null, code = null }) {
    super();
    this.game = game;
    this.online = online;
    // nearby play (core/nearby.js): online, but players connect by scanning QR codes over the
    // local network, with no signalling server and no internet
    this.nearby = !!(online && (nearby || saved?.nearby));
    // a code the host chose (or the one this table had before a refresh) is kept, never replaced
    this.fixedCode = !!(saved?.code || cleanCode(code));
    this.code = saved?.code || (online ? cleanCode(code) || roomCode() : null);
    this.peer = null;
    this.status = this.nearby ? 'online' : online ? 'connecting' : 'offline';
    this.players = new Map();
    this.rematchVotes = new Set(); // players who said "I'm in" for a rematch after the game ended
    this.chatLog = saved?.chat || [];
    this.timer = null;
    this.claim = null;
    this.destroyed = false;
    this.options = { ...defaultOptions(game), ...options, ...(saved?.options || {}) };
    this.settings = { speed: 'normal', autoClaim: false, botLevel: 'normal', ...settings, ...(saved?.settings || {}) };

    const me = { id: 'host', name: profile.name, hue: profile.hue, token: 'host', isHost: true, connected: true, autopilot: false };
    this.players.set('host', me);
    if (saved) {
      for (const p of saved.players || []) if (p.id !== 'host') this.players.set(p.id, { ...p, connected: false, link: null });
      this.seats = saved.seats;
      this.state = saved.state;
      this.seq = saved.seq || 0;
      this.started = true;
      this.lastEvent = null;
    } else {
      this.seats = [];
      for (let i = 0; i < seatCount(game, this.options); i++)
        this.seats.push(i === 0 ? { kind: 'human', playerId: 'host' } : online ? { kind: 'open' } : this.#newBot(i));
      this.state = null;
      this.seq = 0;
      this.started = false;
    }
    this.local = new LocalClient(this);
    if (online && !this.nearby) this.#listen();
    else if (this.nearby) this.local.lobby = this.lobby(); // open at once: nothing to wait for
    this.heartbeat = setInterval(() => {
      this.#checkAlive();
      this.#checkPeer();
    }, 3000);
  }

  // ---------- networking ----------
  async #listen(attempt = 0) {
    let Peer;
    try {
      Peer = await loadPeer();
    } catch (e) {
      this.#setStatus('error', e.message);
      return;
    }
    if (this.destroyed) return;
    const opts = await peerOptions();
    if (this.destroyed) return;
    const peer = new Peer(PEER_PREFIX + this.code, opts);
    this.peer = peer;
    peer.on('open', () => {
      this.everOpen = true;
      this.#setStatus('online');
    });
    peer.on('connection', (conn) => this.#accept(conn));
    peer.on('disconnected', () => {
      if (this.destroyed) return;
      this.#setStatus('connecting', 'Reconnecting the table…');
      this.reconnectAt = Date.now() + 1500; // #checkPeer tries then, and keeps trying
    });
    peer.on('error', (err) => {
      if (this.destroyed) return;
      if (err.type === 'unavailable-id' && this.everOpen && !peer.destroyed) {
        // Back from a network drop, but the server still holds our old registration for a
        // little while. Keep this peer (its open connections to the players survive) and
        // try again until the server lets the code go.
        this.#setStatus('connecting', 'Reconnecting the table…');
        this.reconnectAt = Date.now() + 3000;
        return;
      }
      if (err.type === 'unavailable-id') {
        peer.destroy();
        this.peer = null;
        if ((this.started || this.fixedCode) && attempt < 25) {
          // our old connection is still registered after a refresh (it expires within a
          // minute or so), or the code is open on another device or tab: keep the code, retry
          this.#setStatus('connecting', `Opening table ${this.code}… (if it stays here, the code is open somewhere else)`);
          setTimeout(() => this.#listen(attempt + 1), 3000);
        } else if (this.fixedCode) {
          this.#setStatus('error', `Table code ${this.code} is already in use. Close it on the other device or tab, or pick another code.`);
        } else if (!this.started && !this.everOpen) {
          this.code = roomCode();
          this.#listen(attempt + 1);
          this.#broadcastLobby();
        }
        return;
      }
      if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
        this.#setStatus('connecting', 'Network trouble, retrying…');
        this.reconnectAt = Math.min(this.reconnectAt || Infinity, Date.now() + 2000);
        return;
      }
      console.warn('peer error', err.type, err);
    });
  }

  // Runs every few seconds (and when the phone wakes or gets its network back): a host that
  // lost the signalling server keeps trying to get back on it, so players can reconnect.
  // PeerJS tries once by itself; on a phone that is often too soon.
  #checkPeer(now = Date.now()) {
    if (!this.online || this.destroyed) return;
    const peer = this.peer;
    if (!peer) return; // a fresh #listen is already on its way
    if (peer.destroyed) {
      this.peer = null;
      setTimeout(() => !this.destroyed && !this.peer && this.#listen(), 1000);
      return;
    }
    if (!peer.disconnected || now < (this.reconnectAt || 0)) return;
    this.reconnectAt = now + 4000;
    try {
      peer.reconnect();
    } catch {
      /* destroyed meanwhile: the next check opens a new one */
    }
  }

  // the page came back to the front, or the network came back: check straight away
  wake() {
    this.reconnectAt = 0;
    this.#checkPeer();
  }

  #setStatus(status, detail = '') {
    this.status = status;
    this.statusDetail = detail;
    this.local.emit('status', status, detail);
    this.#broadcastLobby();
  }

  // a connection made some other way (nearby play: QR codes) joins like any other
  acceptLink(conn) {
    if (!this.destroyed) this.#accept(conn);
  }

  #accept(conn) {
    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      // which player this connection is (giveSeat can move it onto another player)
      let playerId = this.#connIds.get(conn) || null;
      if (msg.t === 'hello') {
        // once per connection: a second hello would add another player (and take another seat)
        if (!playerId) {
          playerId = this.#hello(conn, msg);
          if (playerId) this.#connIds.set(conn, playerId);
        }
        return;
      }
      if (!playerId) return;
      const p = this.players.get(playerId);
      if (!p || p.kicked) return;
      if (p.link !== conn) {
        // We gave up on this player (no word for 15 s: a phone switched apps or locked), but
        // their connection is still open and talking again: take them back in.
        if (p.link || !conn.open) return;
        p.link = conn;
        p.connected = true;
        p.lastSeen = Date.now();
        this.#system(`${p.name} is back`);
        this.#broadcastLobby();
        if (this.started) this.#sendState(p, null);
        this.schedule();
      }
      p.lastSeen = Date.now();
      this.handle(playerId, msg);
    });
    conn.on('close', () => {
      const playerId = this.#connIds.get(conn);
      const p = playerId && this.players.get(playerId);
      if (p && p.link === conn) this.#drop(p);
    });
    conn.on('error', () => {});
  }

  #hello(conn, msg) {
    let p = [...this.players.values()].find((x) => x.token && x.token === msg.token && x.id !== 'host');
    if (p?.kicked) {
      conn.send({ t: 'kicked' });
      setTimeout(() => conn.close(), 300);
      return null;
    }
    // Not recognised but named like someone whose seat is waiting (another browser, a
    // home-screen app restarted with its own storage, a new phone): probably the same person
    // coming back, but a name proves nothing (anyone at the table could type it and see that
    // player's hand). So they watch, and the host gets a "Give seat" button (#returningFor).
    // A device coming back with its own token, the usual case, still gets its seat at once.
    if (!p) {
      if (this.players.size >= MAX_PLAYERS) {
        conn.send({ t: 'closed', reason: 'full' });
        setTimeout(() => conn.close(), 300);
        return null;
      }
      // never reuse a token someone else holds: the host picks a fresh one
      const token = typeof msg.token === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(msg.token) ? msg.token : uid(16);
      p = { id: uid(8), token, autopilot: false };
      this.players.set(p.id, p);
    }
    if (p.link && p.link !== conn) {
      try {
        p.link.close();
      } catch {
        /* already closed */
      }
    }
    Object.assign(p, {
      voice: null, // a new connection announces its voice again right after 'welcome'
      name: String(msg.name || 'Player').slice(0, 20),
      hue: Number(msg.hue) || 0,
      connected: true,
      link: conn,
      lastSeen: Date.now(),
    });
    conn.send({ t: 'welcome', playerId: p.id, token: p.token, gameId: this.game.id, code: this.code });
    // a newcomer takes an open seat while we're in the lobby; with none left, the seat of
    // someone whose connection dropped (often the same friend, back on another phone or browser)
    if (!this.started && this.seatOf(p.id) == null && !p.invited && !this.picking) {
      const order = this.game.joinOrder || this.seats.map((_, i) => i);
      let seat = order.find((i) => this.seats[i]?.kind === 'open');
      if (seat == null) seat = this.#ghostSeat(order);
      if (seat != null) this.seats[seat] = { kind: 'human', playerId: p.id };
    }
    this.#system(`${p.name} ${this.seatOf(p.id) != null ? 'joined' : p.invited || this.picking ? 'is back' : 'is watching'}`);
    if (this.#returningFor(p)) this.#system(`If this is the same ${p.name} on a new device, the host can tap “Give seat”`);
    this.#broadcastLobby();
    // back while the host picks the next game, or before answering the invite to it
    if (this.picking) this.#send(p, { t: 'picking', host: this.players.get('host').name, until: this.picking });
    else if (p.invited) this.#send(p, this.#invite(p.invited));
    else if (this.started) this.#sendState(p, this.lastEvent);
    for (const entry of this.chatLog.slice(-30)) this.#send(p, { t: 'chat', ...entry, replay: true });
    this.schedule();
    return p.id;
  }

  #drop(p) {
    if (!p.connected) return;
    p.connected = false;
    p.droppedAt = Date.now();
    p.link = null; // voice stays listed: a phone that comes back on the same connection keeps it
    this.#system(`${p.name} disconnected`);
    this.#broadcastLobby();
    this.schedule();
  }

  #checkAlive() {
    const now = Date.now();
    for (const p of this.players.values()) {
      if (p.id === 'host' || !p.connected) continue;
      if (now - (p.lastSeen || 0) > 15000) this.#drop(p);
    }
  }

  #send(p, msg) {
    if (p.id === 'host') this.local.receive(msg);
    else if (p.connected && p.link?.open) {
      try {
        p.link.send(msg);
      } catch (e) {
        console.warn('send failed', e);
      }
    }
  }

  #sendAll(msg) {
    for (const p of this.players.values()) this.#send(p, msg);
  }

  // ---------- lobby ----------
  #newBot(seat) {
    const used = new Set(this.seats?.map((s) => s?.name).filter(Boolean));
    const pool = BOT_NAMES.filter((n) => !used.has(n));
    const name = pool[(seat * 5 + Math.floor(Math.random() * pool.length)) % pool.length];
    return { kind: 'bot', name, hue: BOT_HUES[(seat * 3 + name.length) % BOT_HUES.length], level: this.settings.botLevel };
  }

  // Lobby only: the seat of a guest who has been offline a while (longest first), for a newcomer
  // to take when the table is full. The person who left watches if they come back; the host
  // can seat them again.
  #ghostSeat(order) {
    const now = Date.now();
    const ghosts = order
      .map((i) => ({ i, p: this.seats[i]?.kind === 'human' ? this.players.get(this.seats[i].playerId) : null }))
      .filter(({ p }) => p && !p.isHost && !p.device && !p.connected && now - (p.droppedAt || 0) > 5000)
      .sort((a, b) => (a.p.droppedAt || 0) - (b.p.droppedAt || 0));
    return ghosts[0]?.i ?? null;
  }

  // Lobby only: people watching (connected, not seated) take any open seats, first come first.
  #seatWatchers() {
    if (this.started || !this.online) return;
    const order = this.game.joinOrder || this.seats.map((_, i) => i);
    for (const p of this.players.values()) {
      if (p.isHost || p.kicked || p.device || p.invited || !p.connected || this.seatOf(p.id) != null) continue;
      const open = order.find((i) => this.seats[i]?.kind === 'open');
      if (open == null) return;
      this.seats[open] = { kind: 'human', playerId: p.id };
      this.#system(`${p.name} took ${this.game.seatLabels?.[open] || `seat ${open + 1}`}`);
    }
  }

  seatOf(playerId) {
    const i = this.seats.findIndex((s) => s.kind === 'human' && s.playerId === playerId);
    return i < 0 ? null : i;
  }

  // ---------- several people on one device (pass and play) ----------
  // Extra people at a device are "companions": players with `device` set to the id of the
  // device's own player. They have no connection of their own; the device shows and plays
  // whichever of its seats has to act (see #focus), and is online when its player is.
  #device(p) {
    return p?.device ? this.players.get(p.device) : p;
  }

  #online(p) {
    return !!this.#device(p)?.connected;
  }

  // every seat played from this device (its own player's and its companions')
  deviceSeats(deviceId) {
    const out = [];
    this.seats.forEach((s, i) => {
      if (s.kind !== 'human') return;
      const p = this.players.get(s.playerId);
      if (s.playerId === deviceId || p?.device === deviceId) out.push(i);
    });
    return out;
  }

  // The seat a device shows right now: one of its seats that has to act (staying on the same
  // one while it still has moves), otherwise the seat it showed last.
  #focus(p) {
    const seats = this.deviceSeats(p.id);
    if (!seats.length) return null;
    const actors = this.state && !this.game.engine.isOver(this.state) ? this.game.engine.actors(this.state) : [];
    const acting = seats.filter((i) => actors.includes(i));
    if (acting.includes(p.focus)) return p.focus;
    if (acting.length) return (p.focus = acting[0]);
    if (seats.includes(p.focus)) return p.focus;
    return (p.focus = seats[0]);
  }

  // Seat another person at this device. Before the game: an open seat, else a computer's seat.
  addLocalPlayer(deviceId, name, seat = null) {
    if (!this.game.sameDevice || this.started) return null;
    const device = this.players.get(deviceId);
    if (!device || device.device) return null;
    if (seat == null || this.seats[seat]?.kind === 'human') {
      seat = this.seats.findIndex((x) => x.kind === 'open');
      if (seat < 0) seat = this.seats.findIndex((x) => x.kind === 'bot');
    }
    if (seat < 0 || !this.seats[seat] || this.seats[seat].kind === 'human') return null;
    const taken = new Set([...this.players.values()].map((x) => x.hue));
    const hue = [20, 140, 270, 330, 190, 50, 100, 230].find((x) => !taken.has(x)) ?? Math.floor(Math.random() * 360);
    const p = { id: uid(8), device: deviceId, name: String(name || 'Player').trim().slice(0, 20) || 'Player', hue, autopilot: false };
    this.players.set(p.id, p);
    this.seats[seat] = { kind: 'human', playerId: p.id };
    this.#system(`${p.name} is playing on ${device.name}'s device`);
    this.#broadcastLobby();
    return p.id;
  }

  removeLocalPlayer(id) {
    const p = this.players.get(id);
    if (!p?.device) return;
    const seat = this.seatOf(id);
    if (seat != null) this.seats[seat] = this.started ? this.#newBot(seat) : this.online ? { kind: 'open' } : this.#newBot(seat);
    this.players.delete(id);
    this.#seatWatchers();
    this.#broadcastLobby();
    if (this.started) {
      this.#broadcastState(this.lastEvent);
      this.schedule();
    }
    this.#persist();
  }

  seatInfo() {
    return this.seats.map((s, i) => {
      if (s.kind === 'human') {
        const p = this.players.get(s.playerId);
        return {
          seat: i,
          kind: 'human',
          playerId: s.playerId,
          name: p?.name || 'Player',
          hue: p?.hue ?? 200,
          connected: this.#online(p),
          isHost: s.playerId === 'host',
          autopilot: !!p?.autopilot,
          device: p?.device || null, // set for someone playing on another player's device
        };
      }
      if (s.kind === 'bot') return { seat: i, kind: 'bot', name: s.name, hue: s.hue, level: s.level, connected: true };
      return { seat: i, kind: 'open', name: 'Open seat', hue: 0 };
    });
  }

  lobby() {
    return {
      code: this.code,
      online: this.online,
      nearby: this.nearby,
      status: this.status,
      statusDetail: this.statusDetail || '',
      gameId: this.game.id,
      options: this.options,
      settings: this.settings,
      seats: this.seatInfo(),
      players: [...this.players.values()]
        .filter((p) => !p.kicked)
        .map((p) => ({
          id: p.id,
          name: p.name,
          hue: p.hue,
          connected: this.#online(p),
          isHost: !!p.isHost,
          device: p.device || null,
          seat: this.seatOf(p.id),
          voice: p.voice || null,
          hostMuted: !!p.hostMuted,
          invited: p.invited || null, // asked to the next game, not answered yet (until when)
          // named like a seated player who is away: the host can give them that seat (giveSeat)
          returning: this.#returningFor(p),
        })),
      started: this.started,
      picking: this.picking || null, // the host is choosing the next game (until when)
      // ids of players ready for a rematch (only after a game has ended)
      rematch: [...this.rematchVotes].filter((id) => this.players.has(id) && !this.players.get(id).kicked && this.deviceSeats(id).length),
    };
  }

  #broadcastLobby() {
    if (this.destroyed) return;
    this.#sendAll({ t: 'lobby', lobby: this.lobby() });
  }

  setOption(key, value) {
    if (this.started) return;
    this.options[key] = value;
    this.#resizeSeats();
    this.#seatWatchers();
    this.#broadcastLobby();
  }

  // Games whose player count is a table option (game.seatCount) grow or shrink the table here.
  #resizeSeats() {
    const want = seatCount(this.game, this.options);
    while (this.seats.length < want) this.seats.push(this.online ? { kind: 'open' } : this.#newBot(this.seats.length));
    while (this.seats.length > want) {
      // drop an empty or computer seat from the end first; a person left without a seat watches
      let i = this.seats.findLastIndex((s) => s.kind !== 'human');
      if (i < 0) i = this.seats.length - 1;
      this.seats.splice(i, 1);
    }
  }

  setSetting(key, value) {
    this.settings[key] = value;
    if (key === 'botLevel') for (const s of this.seats) if (s.kind === 'bot') s.level = value;
    this.#broadcastLobby();
    this.#persist();
    this.schedule();
  }

  setSeat(seat, kind, playerId) {
    const cur = this.seats[seat];
    if (!cur) return;
    if (kind === 'bot') this.seats[seat] = this.#newBot(seat);
    else if (kind === 'open') {
      if (this.started) return; // a started game never has empty chairs
      this.seats[seat] = { kind: 'open' };
    } else if (kind === 'human') {
      const p = this.players.get(playerId);
      if (!p || p.kicked) return;
      const from = this.seatOf(playerId);
      if (from === seat) return;
      if (from != null && cur.kind === 'human' && !this.started) {
        // moving onto someone else's seat before the game: the two trade places
        [this.seats[from], this.seats[seat]] = [this.seats[seat], this.seats[from]];
      } else {
        if (from != null) this.seats[from] = this.started ? this.#newBot(from) : { kind: 'open' };
        this.seats[seat] = { kind: 'human', playerId };
      }
      this.#system(`${p.name} is in ${this.game.seatLabels?.[seat] || `seat ${seat + 1}`}`);
    }
    this.#seatWatchers();
    this.#broadcastLobby();
    if (this.started) {
      this.#broadcastState(this.lastEvent);
      this.schedule();
    }
    this.#persist();
  }

  // swap two seats (lets the host arrange partners)
  swapSeats(a, b) {
    if (this.started) return;
    [this.seats[a], this.seats[b]] = [this.seats[b], this.seats[a]];
    this.#broadcastLobby();
  }

  // The seat of a seated player who is away, or null. (A phone checks in every 4 s, so one
  // silent for 8 s is gone even if its connection hasn't closed yet.)
  #awaySeat(playerId) {
    const x = this.players.get(playerId);
    if (!x || x.kicked || x.device || x.isHost) return null;
    if (this.#online(x) && Date.now() - (x.lastSeen || 0) <= 8000) return null;
    return this.seatOf(playerId);
  }

  // For someone watching: the id of a seated player who is away and has the same name, whose
  // seat the host may give them (lobby.returning), or null.
  #returningFor(p) {
    if (!p || p.isHost || p.device || p.kicked || !p.connected || this.seatOf(p.id) != null) return null;
    const name = String(p.name || '').trim().toLowerCase();
    if (!name) return null;
    const x = [...this.players.values()].find((x) => x !== p && String(x.name || '').trim().toLowerCase() === name && this.#awaySeat(x.id) != null);
    return x?.id || null;
  }

  // The host confirms that a newcomer is the same person as a player who is away (see
  // #hello): they take over that player, with their seat, score and hand.
  giveSeat(newId) {
    const p = this.players.get(newId);
    const oldId = this.#returningFor(p);
    const old = oldId && this.players.get(oldId);
    if (!old) return false;
    // the old device may still hold a connection that hasn't closed: it is replaced
    if (old.link && old.link !== p.link) {
      try {
        old.link.close();
      } catch {
        /* already closed */
      }
    }
    const mine = this.seatOf(newId);
    if (mine != null) this.seats[mine] = this.started ? this.#newBot(mine) : { kind: 'open' };
    // the old player record keeps its id (seats, companions and saves point at it); it gets
    // the newcomer's connection and token, and the newcomer's own record goes
    Object.assign(old, { token: p.token, link: p.link, connected: true, lastSeen: Date.now(), name: p.name, hue: p.hue, voice: null });
    this.players.delete(newId);
    this.rematchVotes.delete(newId);
    if (old.link) this.#connIds.set(old.link, oldId);
    this.#send(old, { t: 'welcome', playerId: oldId, token: old.token, gameId: this.game.id, code: this.code });
    this.#system(`${old.name} is back in ${this.game.seatLabels?.[this.seatOf(oldId)] || `seat ${this.seatOf(oldId) + 1}`}`);
    this.#seatWatchers();
    this.#broadcastLobby();
    if (this.started) this.#sendState(old, this.lastEvent);
    this.#persist();
    this.schedule();
    return true;
  }

  kick(playerId) {
    const p = this.players.get(playerId);
    if (!p || p.isHost) return;
    if (p.device) return this.removeLocalPlayer(playerId);
    for (const q of [...this.players.values()]) if (q.device === playerId) this.removeLocalPlayer(q.id);
    p.kicked = true;
    this.#send(p, { t: 'kicked' });
    const seat = this.seatOf(playerId);
    if (seat != null) this.seats[seat] = this.started ? this.#newBot(seat) : { kind: 'open' };
    setTimeout(() => p.link?.close(), 300);
    this.#system(`${p.name} was removed`);
    this.#seatWatchers();
    this.#broadcastLobby();
    if (this.started) this.schedule();
  }

  #system(text) {
    const entry = { from: null, name: 'Table', text, ts: Date.now(), system: true };
    this.chatLog.push(entry);
    this.chatLog = this.chatLog.slice(-80);
    this.#sendAll({ t: 'chat', ...entry });
  }

  // ---------- game ----------
  start() {
    if (this.started) return;
    for (let i = 0; i < this.seats.length; i++) if (this.seats[i].kind === 'open') this.seats[i] = this.#newBot(i);
    const again = !!this.state; // a rematch
    this.state = this.game.engine.setup({ seed: (Math.random() * 2 ** 32) >>> 0, options: this.options });
    this.started = true;
    this.rematchVotes.clear();
    // Move numbers keep counting up through a rematch: screens drop updates older than the
    // last one they drew, so starting again from 0 would hide the new game from everyone.
    this.seq = again ? this.seq + 1 : 0;
    this.due = null;
    this.lastEvent = { type: 'start' };
    this.#broadcastLobby();
    this.#broadcastState(this.lastEvent);
    this.#persist();
    this.schedule();
  }

  // Same table, same seats, same players, same room code: just a fresh deal. Anyone who
  // dropped out keeps their seat (a computer player covers it until they come back).
  rematch() {
    this.started = false;
    this.claim = null;
    this.start();
  }

  // A seated player taps Rematch after the game ended. The host's tap starts the new game
  // right away (the host's device runs the table). Anyone else's tap tells the table they are
  // in: the host sees who is ready on their Rematch button, plus a toast and a chat line.
  #rematchVote(p) {
    if (!this.started || !this.state || !this.game.engine.isOver(this.state)) return;
    if (p.isHost) return this.rematch();
    if (p.device || !this.deviceSeats(p.id).length || this.rematchVotes.has(p.id)) return; // watchers don't get a say
    this.rematchVotes.add(p.id);
    this.#system(`${p.name} is in for a rematch`);
    this.#send(this.players.get('host'), { t: 'toast', text: `${p.name} wants a rematch` });
    this.#broadcastLobby();
  }

  handle(playerId, msg) {
    const p = this.players.get(playerId);
    if (!p) return;
    switch (msg.t) {
      case 'ping':
        this.#send(p, { t: 'pong' });
        break;
      case 'action': {
        // a device plays for any of its seats (pass and play); default to the one it shows
        const mine = this.deviceSeats(playerId);
        const seat = mine.includes(msg.seat) ? msg.seat : this.#focus(p);
        if (seat == null || !this.started) return;
        if (this.claim != null) return; // the round is being played out automatically
        // moves only the host's device may make (game.hostOnly, e.g. calling the results of
        // a real-time race): a guest's copy is refused, whatever seat it names
        const hostOnly = Array.isArray(this.game.hostOnly) && this.game.hostOnly.includes(msg.action?.type) && !p.isHost;
        const err = hostOnly
          ? 'Only the host can do that'
          : this.game.engine.check
          ? this.game.engine.check(this.state, seat, msg.action)
          : this.game.engine.legal(this.state, seat).length
            ? null
            : 'Not your turn';
        if (err) {
          this.#send(p, { t: 'reject', text: err, seq: this.seq });
          this.#sendState(p, null);
          return;
        }
        this.applyAction(seat, msg.action);
        break;
      }
      case 'chat': {
        const text = String(msg.text || '').slice(0, 300).trim();
        if (!text) return;
        const entry = { from: p.id, name: p.name, hue: p.hue, text, ts: Date.now(), emote: !!msg.emote };
        this.chatLog.push(entry);
        this.chatLog = this.chatLog.slice(-80);
        this.#sendAll({ t: 'chat', ...entry });
        break;
      }
      case 'voice':
        // someone joined, left or muted themselves in voice chat (see core/voice.js)
        // A guest's voice address is the one its connection comes from, never what it claims:
        // otherwise a guest could pass off another player's address as theirs.
        {
          const peerId = p.isHost ? msg.peerId : p.link?.peer;
          p.voice = msg.on && peerId ? { on: true, peerId: String(peerId).slice(0, 80), muted: !!msg.muted, mic: msg.mic !== false } : null;
        }
        this.#broadcastLobby();
        break;
      case 'voice-force': {
        // the host mutes (or unmutes) someone for the whole table
        if (!p.isHost) return;
        const target = this.players.get(msg.playerId);
        if (!target || target.isHost) return;
        target.hostMuted = !!msg.muted;
        this.#send(target, { t: 'voice-force', muted: target.hostMuted });
        this.#system(`${p.name} ${target.hostMuted ? 'muted' : 'unmuted'} ${target.name}`);
        this.#broadcastLobby();
        break;
      }
      case 'autopilot':
        p.autopilot = !!msg.on;
        this.#broadcastLobby();
        this.#broadcastState(null);
        this.schedule();
        break;
      case 'claim': {
        // "Lay down": the leader shows they have every trick left, and the round plays out
        const mine = this.deviceSeats(playerId);
        const seat = mine.includes(msg.seat) ? msg.seat : this.#focus(p);
        if (!this.started || !mine.includes(seat) || !this.#canLayDown(seat)) return this.#sendState(p, null);
        this.claim = this.game.engine.claim(this.state);
        this.#sendAll({ t: 'toast', text: `${this.seatInfo()[seat]?.name || 'Leader'} lays down the rest` });
        this.#broadcastState(null);
        this.schedule();
        break;
      }
      case 'sync':
        this.#sendState(p, null);
        break;
      case 'rematch':
        this.#rematchVote(p);
        break;
      case 'invite': {
        // a guest's answer to the invite to the next game
        if (!p.invited) return;
        p.invited = null;
        if (msg.yes) {
          if (!this.started) {
            const order = this.game.joinOrder || this.seats.map((_, i) => i);
            const seat = order.find((i) => this.seats[i]?.kind === 'open');
            if (seat != null) this.seats[seat] = { kind: 'human', playerId: p.id };
          }
          this.#system(`${p.name} is in`);
          if (this.started) this.#sendState(p, null);
        } else this.#forget(p, `${p.name} is sitting this one out`);
        this.#broadcastLobby();
        break;
      }
      case 'sit': {
        // a guest picks an empty seat before the game starts (or moves to one)
        const seat = Number(msg.seat);
        if (this.started || p.device || this.seats[seat]?.kind !== 'open') return;
        this.setSeat(seat, 'human', p.id);
        break;
      }
      case 'local-add':
        this.addLocalPlayer(p.id, msg.name, msg.seat ?? null);
        break;
      case 'local-remove': {
        const q = this.players.get(msg.id);
        if (q?.device === p.id && !this.started) this.removeLocalPlayer(q.id);
        break;
      }
      case 'rt': {
        // Real-time channel for action games (see docs/ADDING_A_GAME.md). Relayed to everyone
        // else at the table as-is: no rules engine, no saving, no seat checks. Games that use
        // it decide for themselves what each message means.
        if (!this.started) return;
        const out = { t: 'rt', from: this.seatOf(playerId), player: playerId, data: msg.data };
        for (const other of this.players.values()) if (other.id !== playerId && !other.kicked) this.#send(other, out);
        break;
      }
    }
  }

  applyAction(seat, action) {
    const prev = this.state;
    try {
      const next = this.game.engine.apply(this.state, seat, action);
      // a state that can't be copied (a function smuggled in through a bad move) would break
      // every later view and save and freeze the table: refuse the move instead
      structuredClone(next);
      this.state = next;
    } catch (e) {
      console.warn('rejected action', action, e.message);
      return false;
    }
    this.seq++;
    this.lastEvent = { seat, action, seq: this.seq };
    this.prevState = prev;
    if (this.due) delete this.due[seat]; // real-time games: this seat starts a fresh clock
    if (this.claim != null && !this.game.engine.claimActive(this.state, this.claim)) this.claim = null;
    this.#broadcastState(this.lastEvent);
    this.#persist();
    this.emit('applied', { seat, action, state: this.state });
    this.schedule();
    return true;
  }

  #sendState(p, event) {
    if (!this.state || p.device) return; // companions see their device's screen
    const seat = this.#focus(p);
    const engine = this.game.engine;
    const view = engine.view(this.state, seat);
    let ev = null;
    if (event?.action) {
      ev = { seat: event.seat, seq: event.seq, action: engine.redact ? engine.redact(event.action, event.seat, seat) : event.action };
    } else if (event?.type === 'start') ev = { type: 'start' };
    this.#send(p, {
      t: 'state',
      seq: this.seq,
      view,
      event: ev,
      seat,
      seats: this.seatInfo(),
      speed: this.settings.speed,
      claim: this.claim != null,
      // this seat leads and is sure to take every trick left: it may lay its cards down
      canClaim: this.#canLayDown(seat),
      over: engine.isOver(this.state),
    });
  }

  #canLayDown(seat) {
    const engine = this.game.engine;
    if (this.claim != null || seat == null || !engine.claim || engine.isOver(this.state)) return false;
    return engine.actors(this.state)[0] === seat && engine.claim(this.state) != null;
  }

  #broadcastState(event) {
    for (const p of this.players.values()) this.#sendState(p, event);
  }

  // Decide whether someone should move automatically, and when.
  schedule() {
    clearTimeout(this.timer);
    if (!this.started || this.destroyed || !this.state || this.picking) return;
    const engine = this.game.engine;
    if (engine.isOver(this.state)) return;

    if (this.claim == null && this.settings.autoClaim && engine.claim) {
      const token = engine.claim(this.state);
      if (token != null) {
        this.claim = token;
        const seat = engine.actors(this.state)[0];
        const who = this.seatInfo()[seat]?.name || 'Leader';
        this.#sendAll({ t: 'toast', text: `${who} has the rest — playing it out` });
      }
    }

    const speed = SPEEDS[this.settings.speed]?.factor ?? 1;
    const actors = engine.actors(this.state);
    // pace's 4th argument says who is about to move, so a game can time each seat differently
    const pace = (seat, level) => (this.game.pace ? this.game.pace(this.state, this.lastEvent, this.prevState, { seat, level }) : 700);
    // Real-time games (manifest `realtime: true`, where several seats act at once): each seat
    // keeps its own clock from when it could first act, so one quick player doesn't keep
    // restarting the computer's reaction time.
    const now = Date.now();
    if (this.game.realtime) for (const seat of Object.keys(this.due || {})) if (!actors.includes(+seat)) delete this.due[seat];
    let pick = null;
    let wait = Infinity;
    for (const seat of actors) {
      const s = this.seats[seat];
      let delay = null;
      if (this.claim != null) delay = 380;
      else if (s.kind === 'bot') delay = pace(seat, s.level);
      else if (s.kind === 'human') {
        const p = this.players.get(s.playerId);
        if (p?.autopilot) delay = pace(seat, this.settings.botLevel);
        else if (!this.#online(p)) delay = 9000; // give a dropped player a moment, then the computer covers
      }
      if (delay == null) continue;
      delay *= this.claim != null ? Math.min(speed, 1) : speed;
      if (this.game.realtime) {
        this.due ??= {};
        this.due[seat] ??= now + delay;
        delay = Math.max(0, this.due[seat] - now);
      }
      if (delay < wait) [pick, wait] = [seat, delay];
    }
    if (pick == null) return;
    this.timer = setTimeout(() => this.#autoMove(pick), wait);
  }

  #autoMove(seat) {
    if (this.destroyed || !this.started) return;
    const engine = this.game.engine;
    if (!engine.actors(this.state).includes(seat)) return this.schedule();
    let action = null;
    if (this.claim != null && engine.claimMove) action = engine.claimMove(this.state, seat);
    if (!action) {
      const s = this.seats[seat];
      const view = engine.view(this.state, seat);
      const legal = engine.legal(this.state, seat);
      const level = s.kind === 'bot' ? s.level : this.settings.botLevel;
      action = this.game.bot.choose(view, legal, level);
    }
    if (!this.applyAction(seat, action)) {
      // should never happen; fall back to the first legal move so the table never stalls
      const legal = engine.legal(this.state, seat);
      if (legal.length) this.applyAction(seat, legal[0]);
    }
  }

  // ---------- the next game, with the same people ----------
  // The host goes off to pick another game. Everyone stays connected to this table (same
  // code), and sees "<host> is picking the next game". The table closes if nothing is picked
  // within PICK_MS.
  pickNext(ms = PICK_MS) {
    if (!this.online || this.destroyed) return;
    this.#persist(); // the game just played stays saved
    clearTimeout(this.timer);
    clearTimeout(this.inviteTimer);
    clearTimeout(this.pickTimer);
    this.picking = Date.now() + ms;
    this.pickTimer = setTimeout(() => this.picking && this.close(), ms);
    for (const p of this.#guests()) {
      p.invited = null;
      this.#send(p, { t: 'picking', host: this.players.get('host').name, until: this.picking });
    }
    this.#system(`${this.players.get('host').name} is picking the next game`);
    this.#broadcastLobby();
  }

  // The host picked: this table now plays `game`, in a fresh lobby. Each guest gets an invite
  // to answer within INVITE_MS. Yes takes an open seat; no, or no answer, leaves the table.
  switchGame(game, options = {}, settings = {}) {
    if (this.destroyed) return;
    this.#persist();
    for (const t of ['timer', 'pickTimer', 'inviteTimer']) clearTimeout(this[t]);
    this.picking = null;
    this.game = game;
    this.options = { ...defaultOptions(game), ...options };
    this.settings = { ...this.settings, ...settings };
    this.state = this.prevState = this.lastEvent = this.due = null;
    this.started = false;
    this.claim = null;
    this.seq = 0;
    this.rematchVotes.clear();
    for (const [id, p] of this.players) if (p.device) this.players.delete(id); // pass-and-play guests went with the old game
    this.seats = [];
    for (let i = 0; i < seatCount(game, this.options); i++) this.seats.push(i === 0 ? { kind: 'human', playerId: 'host' } : { kind: 'open' });
    const until = Date.now() + INVITE_MS;
    const guests = this.#guests();
    for (const p of guests) p.invited = until;
    this.inviteTimer = setTimeout(() => {
      for (const p of this.#guests()) if (p.invited) this.#forget(p, `${p.name} didn’t answer in time`);
      this.#broadcastLobby();
    }, INVITE_MS + 2000);
    this.#system(`Next game: ${game.name}`);
    this.#broadcastLobby();
    for (const p of guests) this.#send(p, this.#invite(until));
  }

  #invite(until) {
    return { t: 'invite', gameId: this.game.id, name: this.game.name, host: this.players.get('host').name, until, code: this.code };
  }

  #guests() {
    return [...this.players.values()].filter((p) => !p.isHost && !p.kicked && !p.device);
  }

  // someone who isn't playing the next game: off the table (they can join again with the code)
  #forget(p, line) {
    this.players.delete(p.id);
    this.rematchVotes.delete(p.id);
    const link = p.link;
    p.link = null;
    try {
      if (link?.open) link.send({ t: 'closed', quiet: true });
    } catch {
      /* gone */
    }
    setTimeout(() => {
      try {
        link?.close();
      } catch {
        /* gone */
      }
    }, 300);
    this.#system(line);
  }

  #persist() {
    if (!this.started) return;
    store.set(`gc.save.${this.game.id}`, {
      gameId: this.game.id,
      code: this.code,
      online: this.online,
      nearby: this.nearby,
      options: this.options,
      settings: this.settings,
      seats: this.seats,
      players: [...this.players.values()].map(({ id, name, hue, token, isHost, kicked, device }) => ({ id, name, hue, token, isHost, kicked, device })),
      state: this.state,
      seq: this.seq,
      chat: this.chatLog.slice(-30),
      savedAt: Date.now(),
      over: this.game.engine.isOver(this.state),
    });
  }

  close({ keepSave = true } = {}) {
    this.destroyed = true;
    for (const t of ['timer', 'pickTimer', 'inviteTimer']) clearTimeout(this[t]);
    clearInterval(this.heartbeat);
    if (!keepSave) store.del(`gc.save.${this.game.id}`);
    this.#sendAll({ t: 'closed' });
    setTimeout(() => this.peer?.destroy(), 200);
  }
}

function seatCount(game, options) {
  const n = game.seatCount ? Number(game.seatCount(options)) : game.seats;
  return Number.isInteger(n) && n > 0 ? n : game.seats;
}

function defaultOptions(game) {
  const o = {};
  for (const opt of game.options || []) o[opt.key] = opt.default;
  return o;
}

// The host's own player talks to the room directly.
class LocalClient extends Emitter {
  constructor(room) {
    super();
    this.room = room;
    this.isHost = true;
    this.playerId = 'host';
    this.status = room.status;
    this.on('status', (s) => (this.status = s));
  }
  get peer() {
    return this.room.peer;
  }
  receive(msg) {
    // real-time messages skip the microtask hop; they are frequent and order-insensitive
    if (msg.t === 'rt') return dispatch(this, msg);
    // async like a real network, so the UI code path is the same for everyone
    queueMicrotask(() => dispatch(this, msg));
  }
  send(msg) {
    this.room.handle('host', msg);
  }
  act(action) {
    this.send({ t: 'action', action, seat: this.lastState?.seat }); // the seat on screen (pass and play)
  }
  chat(text, emote = false) {
    this.send({ t: 'chat', text, emote });
  }
  setAutopilot(on) {
    this.send({ t: 'autopilot', on });
  }
  // lay down a hand that takes every trick left (when the state says canClaim)
  layDown() {
    this.send({ t: 'claim', seat: this.lastState?.seat });
  }
  leave() {
    this.room.close();
  }
}

function dispatch(client, msg) {
  switch (msg.t) {
    case 'lobby':
      client.lobby = msg.lobby;
      client.emit('lobby', msg.lobby);
      break;
    case 'state':
      client.lastState = msg;
      client.emit('state', msg);
      break;
    case 'chat':
      client.emit('chat', msg);
      break;
    case 'rt':
      client.emit('rt', msg);
      break;
    case 'voice-force':
      client.emit('voice-force', !!msg.muted);
      break;
    case 'toast':
      client.emit('toast', msg.text);
      break;
    case 'reject':
      client.emit('reject', msg.text);
      break;
    case 'kicked':
      client.emit('kicked');
      break;
    case 'closed':
      client.emit('closed', msg);
      break;
    case 'picking':
      client.emit('picking', msg);
      break;
    case 'invite':
      client.emit('invite', msg);
      break;
  }
}

// =====================================================================
// Guest
// =====================================================================
export class GuestClient extends Emitter {
  constructor({ code, profile, conn = null }) {
    super();
    this.code = code.toUpperCase();
    // nearby play: the connection was made by swapping QR codes (core/nearby.js); if it
    // drops there is no server to find the host again, so the player scans again
    this.nearby = !!conn;
    this.profile = profile;
    this.isHost = false;
    this.playerId = null;
    const saved = store.get('gc.guest');
    // the same identity at the same table code, even after leaving it on purpose
    this.token = (saved?.code === this.code ? saved.token : null) || store.get('gc.tokens', {})[this.code] || uid(16);
    this.status = 'connecting';
    this.closed = false;
    this.retries = 0;
    this.joinedAt = Date.now();
    this.lastHeard = Date.now();
    if (conn) this.#attach(conn);
    else this.#connect();
    this.ping = setInterval(() => this.#tick(), 4000);
  }

  // Every 4 s: a ping (the host answers each one), and a check that the host is still there.
  // A phone that slept or changed networks can be left holding a connection that looks open
  // but carries nothing; 20 s of silence means it is gone, so make a new one. (Not sooner: a
  // slow host device can be too busy drawing the table to answer for several seconds.)
  #tick() {
    if (this.closed) return;
    this.send({ t: 'ping' });
    if (this.peer && !this.peer.destroyed && this.peer.disconnected && Date.now() - (this.peerTry || 0) > 5000) {
      this.peerTry = Date.now();
      try {
        this.peer.reconnect();
      } catch {
        /* a new peer is made on the next connect */
      }
    }
    if (this.conn?.open && Date.now() - this.lastHeard > 20000) this.#lost();
  }

  #lost() {
    if (this.nearby) {
      try {
        this.conn?.close();
      } catch {
        /* gone */
      }
      return this.#gone();
    }
    const conn = this.conn;
    this.conn = null;
    try {
      conn?.close();
    } catch {
      /* already closed */
    }
    this.#status('connecting', 'Lost connection, reconnecting…');
    this.#retry();
  }

  // nearby play: the connection is gone for good; a new one takes a new pair of QR codes
  #gone() {
    this.conn = null;
    this.#status('lost', 'Lost the connection to the host. Tap here, then scan the host’s join code again.');
  }

  // the page came back to the front or the network came back: is the host still answering?
  wake() {
    if (this.closed) return;
    if (!this.conn?.open && this.nearby) return;
    if (!this.conn?.open) {
      // waiting to try again: try now (with no timer set, a try is already under way)
      if (!this.retryTimer) return;
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
      return this.#connect();
    }
    const heard = this.lastHeard;
    this.send({ t: 'ping' });
    clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(() => !this.closed && this.lastHeard === heard && this.conn?.open && this.#lost(), 6000);
  }

  async #connect() {
    let Peer;
    try {
      Peer = await loadPeer();
    } catch (e) {
      this.#status('error', e.message);
      return;
    }
    if (this.closed) return;
    if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
      // lost the signalling server too: a new peer is quicker than waiting on the old one
      // (the host knows us by our token, not by our peer id)
      try {
        this.peer.destroy();
      } catch {
        /* gone */
      }
      this.peer = null;
    }
    if (!this.peer || this.peer.destroyed) {
      const opts = await peerOptions();
      if (this.closed) return;
      this.peer = new Peer(undefined, opts);
      this.peer.on('error', (err) => {
        if (this.closed) return;
        if (err.type === 'peer-unavailable') {
          if (!this.playerId && this.retries > 2) this.#status('notfound', 'No game found with that code');
          else this.#retry();
        } else if (['network', 'server-error', 'socket-error', 'socket-closed', 'disconnected'].includes(err.type)) {
          this.#status('connecting', 'Network trouble, retrying…');
          this.#retry();
        }
      });
      const peer = this.peer;
      peer.on('disconnected', () => !this.closed && setTimeout(() => !peer.destroyed && peer.disconnected && peer.reconnect(), 1500));
      const opened = await new Promise((resolve) => {
        if (peer.open) return resolve(true);
        peer.once('open', () => resolve(true));
        peer.once('close', () => resolve(false));
        setTimeout(() => resolve(peer.open), 10000);
      });
      if (this.closed) return;
      if (!opened || this.peer !== peer) {
        if (this.peer === peer) {
          try {
            peer.destroy();
          } catch {
            /* gone */
          }
          this.peer = null;
        }
        return this.#retry();
      }
    }
    if (this.closed) return;
    const conn = this.peer.connect(PEER_PREFIX + this.code, { reliable: true, serialization: 'json' });
    this.#attach(conn);
  }

  #attach(conn) {
    this.conn = conn;
    // a nearby connection waits for the host to scan our code: no time limit on that
    const timeout = this.nearby
      ? null
      : setTimeout(() => {
          if (!conn.open && this.conn === conn) this.#retry();
        }, 9000);
    conn.on('open', () => {
      clearTimeout(timeout);
      this.retries = 0;
      this.lastHeard = Date.now();
      conn.send({ t: 'hello', token: this.token, name: this.profile.name, hue: this.profile.hue });
    });
    conn.on('data', (msg) => {
      if (this.conn === conn) this.lastHeard = Date.now();
      this.#receive(msg);
    });
    conn.on('close', () => {
      if (this.conn === conn && !this.closed) {
        if (this.nearby) return this.#gone();
        this.#status('connecting', 'Lost connection, reconnecting…');
        this.#retry();
      }
    });
    conn.on('error', () => {});
  }

  #retry() {
    if (this.closed || this.retryTimer) return;
    if (this.nearby) return this.#gone();
    this.retries++;
    // still never reached the host after a while: this network probably blocks the direct
    // connection. Say so (the app offers Try again) but keep trying in the background.
    if (!this.playerId && Date.now() - this.joinedAt > 25000 && !this.warned) {
      this.warned = true;
      this.#status('unreachable', 'Can’t reach the host from this network.');
    }
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = null;
        this.#connect();
      },
      Math.min(1000 * this.retries, 5000),
    );
  }

  #status(s, detail = '') {
    this.status = s;
    this.emit('status', s, detail);
  }

  // the player tapped Try again: count the wait from now, and try straight away
  retryNow() {
    this.joinedAt = Date.now();
    this.warned = false;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    try {
      this.peer?.destroy();
    } catch {
      /* already gone */
    }
    this.peer = null;
    this.#connect();
  }

  #receive(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'welcome') {
      this.playerId = msg.playerId;
      this.token = msg.token;
      this.gameId = msg.gameId;
      store.set('gc.guest', { code: this.code, token: this.token, gameId: msg.gameId, at: Date.now() });
      const tokens = Object.entries(store.get('gc.tokens', {})).filter(([c]) => c !== this.code).slice(-9);
      store.set('gc.tokens', Object.fromEntries([...tokens, [this.code, this.token]]));
      this.#status('online');
      this.emit('welcome', msg);
      return;
    }
    if (msg.t === 'pong') return;
    if (msg.t === 'kicked' || msg.t === 'closed') store.del('gc.guest');
    dispatch(this, msg);
  }

  send(msg) {
    if (this.conn?.open) {
      try {
        this.conn.send(msg);
      } catch {
        /* reconnect will resync */
      }
    }
  }
  act(action) {
    this.send({ t: 'action', action, seat: this.lastState?.seat }); // the seat on screen (pass and play)
  }
  chat(text, emote = false) {
    this.send({ t: 'chat', text, emote });
  }
  setAutopilot(on) {
    this.send({ t: 'autopilot', on });
  }
  // lay down a hand that takes every trick left (when the state says canClaim)
  layDown() {
    this.send({ t: 'claim', seat: this.lastState?.seat });
  }
  leave() {
    this.closed = true;
    clearInterval(this.ping);
    clearTimeout(this.retryTimer);
    clearTimeout(this.wakeTimer);
    store.del('gc.guest');
    try {
      this.conn?.close();
    } catch {
      /* ignore */
    }
    setTimeout(() => this.peer?.destroy(), 200);
  }
}
