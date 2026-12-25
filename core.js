/*
 * core.js — the whole AirXonix simulation, with no DOM, renderer or audio.
 *
 * World.step(dt) advances the game; everything that happened is queued as plain
 * events (World.drain()) for game.js to turn into sound, particles and UI. The
 * same file loads as a browser global (window.Core) and as a Node module, which
 * is what lets test/core.test.js exercise the real rules.
 *
 * Coordinates are board pixels (800x600). The player's x/y is the top-left of
 * its tile; everything else is centre-origin.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.Core = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const TILE = 20, COLS = 40, ROWS = 30;
    const W = COLS * TILE, H = ROWS * TILE;
    const EMPTY = 0, LAND = 1, TRAIL = 2;

    const GOAL = 80;             // percent of the capturable area
    const PLAYER_SPEED = 240;    // px/s
    const TRAP_TILES = 36;       // an enemy sealed in a pocket this small is destroyed
    const BOSS_ROOM = 45;        // a boss sealed in less than this breaks back out
    const BIG_CAPTURE = 20;      // tiles
    const COMBO_WINDOW = 8, COMBO_MIN_TILES = 8, COMBO_MAX = 5;
    const GRACE = 2.2;           // invulnerability after losing a life
    const MAX_LIVES = 5;
    const ITEM_TTL = 9;          // seconds a powerup stays on the board
    const BLITZ_TIME = 90, BLITZ_DEATH_COST = 8;
    const CAMPAIGN_LEVELS = 20, LEVELS_PER_SECTOR = 5, DAILY_STAGES = 3;
    const LONG_TRAIL = 20;       // tiles; longer trails pay a risk bonus
    const VENT = { rest: 4.2, warn: 1.5, fire: 0.7, radius: 46 };
    const BEAM = { warn: 1.4, fire: 0.6, half: 14 };
    const ICE_SPEED = 1.3;
    const NONE = Object.freeze({ x: 0, y: 0 });

    // speed is a multiplier on the level speed; r is the touch radius; half is
    // the half-size used against walls.
    const ENEMIES = {
        normal:    { speed: 1.0,  r: 10, half: 8 },
        fast:      { speed: 1.55, r: 10, half: 8 },
        destroyer: { speed: 1.0,  r: 10, half: 8 },
        homing:    { speed: 0.62, r: 10, half: 8, turn: 1.2 },
        bouncer:   { speed: 1.15, r: 10, half: 8 },
        crawler:   { speed: 0.6,  r: 9,  half: 6 },   // lives on land, not in the void
        boss:      { speed: 0.5,  r: 24, half: 19, turn: 0.35 }
    };

    const POWERUPS = {
        shield: { weight: 3, duration: 5 },
        speed:  { weight: 3, duration: 7 },
        freeze: { weight: 2, duration: 4 },
        nova:   { weight: 2 },
        life:   { weight: 0.7 }
    };

    // ---- random -----------------------------------------------------------

    function mulberry32(seed) {
        let a = seed >>> 0;
        return function () {
            a = (a + 0x6D2B79F5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }
    const pick = (rng, list) => list[Math.floor(rng() * list.length)];

    // ---- levels -----------------------------------------------------------

    // Pre-built indestructible rock, as [x, y, w, h] tile rectangles. Every
    // layout must leave the void in one connected piece (covered by a test).
    const LAYOUTS = {
        open: [],
        pillars: [[9, 7, 2, 2], [29, 7, 2, 2], [9, 21, 2, 2], [29, 21, 2, 2]],
        cross: [[19, 9, 2, 12], [13, 14, 14, 2]],
        bars: [[8, 9, 24, 1], [8, 20, 24, 1]],
        columns: [[10, 6, 1, 18], [20, 6, 1, 18], [29, 6, 1, 18]],
        ring: [[12, 8, 6, 1], [22, 8, 6, 1], [12, 21, 6, 1], [22, 21, 6, 1],
               [12, 8, 1, 5], [12, 17, 1, 5], [27, 8, 1, 5], [27, 17, 1, 5]],
        diamond: [[19, 6, 2, 2], [11, 14, 2, 2], [27, 14, 2, 2], [19, 22, 2, 2], [19, 14, 2, 2]],
        stairs: [[6, 6, 5, 1], [12, 10, 5, 1], [18, 14, 5, 1], [24, 18, 5, 1], [30, 22, 5, 1]],
        teeth: [[8, 1, 1, 9], [16, 20, 1, 9], [24, 1, 1, 9], [32, 20, 1, 9]]
    };

    const N = 'normal', F = 'fast', D = 'destroyer', O = 'homing', B = 'bouncer', C = 'crawler';
    const CAMPAIGN = [
        // Sector 1 — one new idea per level
        ['open', [N, N]],
        ['open', [N, F]],
        ['pillars', [N, F, D]],
        ['cross', [N, N, O]],
        ['open', [], { cores: 3 }],
        // Sector 2 — the land stops being safe
        ['bars', [N, F, C]],
        ['diamond', [B, N, D]],
        ['columns', [O, F, N, C]],
        ['ring', [B, O, D, N]],
        ['open', [N], { cores: 4 }],
        // Sector 3
        ['stairs', [F, N, D, C]],
        ['teeth', [B, O, N, N, C]],
        ['pillars', [D, F, B]],
        ['ring', [O, O, F, N, C]],
        ['open', [B], { cores: 4 }],
        // Sector 4
        ['cross', [F, B, O, C]],
        ['teeth', [F, O, D, C]],
        ['diamond', [B, O, F]],
        ['columns', [D, B, F, O, C]],
        ['open', [N], { cores: 5 }]
    ];

    // Every sector after the first adds one rule to the board, and has its own boss.
    const RULES = [null, 'vents', 'ice', 'gates'];
    const BOSSES = ['guard', 'eroder', 'splitter', 'king'];

    // One optional mission per campaign level: [kind, amount].
    const MISSIONS = [
        ['combo', 2], ['gems'], ['trap', 1], ['big', 150], ['combo', 3],
        ['vents', 2], ['noItems'], ['trap', 2], ['combo', 4], ['noItems'],
        ['gems'], ['big', 200], ['trap', 2], ['near', 2], ['combo', 3],
        ['gates', 1], ['gems'], ['trap', 2], ['combo', 5], ['noItems']
    ];

    function campaignLevel(n) {
        const speed = Math.min(215, 145 + 3 * (n - 1)); // always slower than the player
        if (n <= CAMPAIGN_LEVELS) {
            const [layout, enemies, boss] = CAMPAIGN[n - 1];
            const step = (n - 1) % LEVELS_PER_SECTOR;
            return {
                n: n,
                sector: Math.floor((n - 1) / LEVELS_PER_SECTOR),
                layout: layout,
                enemies: enemies.slice(),
                boss: boss ? BOSSES[Math.floor((n - 1) / LEVELS_PER_SECTOR)] : null,
                rule: boss ? null : RULES[Math.floor((n - 1) / LEVELS_PER_SECTOR)],
                hazards: step === 0 ? 2 : 3,
                mission: MISSIONS[n - 1],
                crystals: boss ? boss.cores : 1 + Math.min(2, step),
                speed: speed,
                par: boss ? 110 : 70 + enemies.length * 7,
                reinforce: boss || n < 3 ? [] : (n > 15 ? [35, 60] : [45])
            };
        }
        // Past the campaign: endless, but level N is always the same level N.
        const rng = mulberry32(n * 7919);
        const boss = n % LEVELS_PER_SECTOR === 0;
        const enemies = [];
        const count = boss ? 3 : Math.min(8, 5 + Math.floor((n - CAMPAIGN_LEVELS) / 4));
        for (let i = 0; i < count; i++) enemies.push(pick(rng, [F, D, O, B, C]));
        const sector = Math.floor((n - 1) / LEVELS_PER_SECTOR) % 4;
        return {
            n: n,
            sector: sector,
            layout: boss ? 'open' : pick(rng, Object.keys(LAYOUTS)),
            enemies: enemies,
            boss: boss ? BOSSES[sector] : null,
            rule: boss ? null : RULES[sector],
            hazards: 3,
            crystals: boss ? 6 : 3,
            speed: speed,
            par: 120,
            reinforce: boss ? [] : [30, 55]
        };
    }

    function dailyLevel(seed, stage) {
        const rng = mulberry32(seed * 31 + stage);
        const enemies = [N, F];
        for (let i = 0; i < 1 + stage; i++) enemies.push(pick(rng, [N, F, D, O, B, C]));
        const sector = Math.floor(rng() * 4);
        return {
            n: stage,
            sector: sector,
            rule: RULES[sector],
            hazards: 3,
            layout: pick(rng, Object.keys(LAYOUTS)),
            enemies: enemies,
            boss: null,
            crystals: 3,
            speed: 165 + stage * 15,
            par: 90,
            reinforce: [50]
        };
    }

    function blitzLevel(n, seed) {
        const def = dailyLevel(seed + n * 101, Math.min(4, n));
        def.n = n;
        def.reinforce = [];
        return def;
    }

    // ---- world ------------------------------------------------------------

    class World {
        constructor(opts) {
            const o = opts || {};
            this.def = o.def || campaignLevel(1);
            // The lesson starts on an empty board and adds one idea at a time.
            this.lesson = o.lesson ? 0 : -1;
            if (o.lesson) this.def = Object.assign({}, this.def, { enemies: [], crystals: 0, par: this.def.par + 45 });
            this.mode = o.mode || 'campaign';
            this.rng = mulberry32(o.seed === undefined ? 1 : o.seed);
            this.score = o.score || 0;
            this.lives = o.lives === undefined ? 3 : o.lives;
            this.timeLeft = o.timeLeft === undefined ? null : o.timeLeft;
            this.stopOnLand = !!o.stopOnLand; // touch steering: do not run on after a capture

            this.status = 'play'; // play | won | over
            this.time = 0;
            this.percent = 0;
            this.combo = 1;
            this.comboLeft = 0;
            this.deaths = 0;
            this.grace = 0;
            this.effects = { shield: 0, speed: 0, freeze: 0 };
            this.events = [];

            this.grid = [];
            this.fixed = [];
            for (let x = 0; x < COLS; x++) {
                this.grid.push(new Uint8Array(ROWS));
                this.fixed.push(new Uint8Array(ROWS));
                for (let y = 0; y < ROWS; y++) {
                    if (x === 0 || y === 0 || x === COLS - 1 || y === ROWS - 1) this._rock(x, y);
                }
            }
            for (const [rx, ry, rw, rh] of LAYOUTS[this.def.layout]) {
                for (let x = rx; x < rx + rw; x++) {
                    for (let y = ry; y < ry + rh; y++) this._rock(x, y);
                }
            }
            this.baseLand = this._innerLand();
            this.capturable = (COLS - 2) * (ROWS - 2) - this.baseLand;

            this.player = { x: 0, y: 0, tx: 0, ty: 0, moving: false, dir: NONE, next: NONE };
            this.trailStart = null; // land tile the current trail departed from
            this.trailLen = 0;

            this.enemies = [];
            this.shots = [];
            this.items = [];
            this.crystals = [];
            this.itemTimer = 8;
            this.reinforce = this.def.reinforce.slice();
            this.boss = null;

            if (this.def.boss) this.boss = this.spawn('boss');
            for (const type of this.def.enemies) this.spawn(type);
            for (let i = 0; i < this.def.crystals; i++) this._placeCrystal();
            if (o.lesson) this.itemTimer = Infinity;

            this.vents = [];
            this.gates = []; // consecutive pairs
            this.beams = [];
            this.ice = this.grid.map(() => new Uint8Array(ROWS));
            this._placeRule();
            // What the mission is judged on.
            this.tally = { trap: 0, items: 0, combo: 1, big: 0, gems: 0, near: 0, vents: 0, gates: 0 };
        }

        _placeRule() {
            const rule = this.def.rule, count = this.def.hazards;
            const clear = (x, y, d) => {
                for (let i = x - d; i <= x + d; i++) for (let j = y - d; j <= y + d; j++) if (this.tile(i, j) === LAND) return false;
                return true;
            };
            const at = t => ({ x: (t.x + 0.5) * TILE, y: (t.y + 0.5) * TILE });
            const apart = (list, x, y, d) => list.every(o => Math.hypot(o.x / TILE - x, o.y / TILE - y) > d);
            if (rule === 'vents') {
                for (let i = 0; i < count; i++) {
                    const t = this._voidTile(9, (x, y) => clear(x, y, 1) && apart(this.vents, x, y, 9) && apart(this.crystals, x, y, 2.5));
                    // Staggered, so there is always somewhere to go.
                    if (t) this.vents.push(Object.assign(at(t), { state: 'rest', timer: 2 + i * VENT.rest / count }));
                }
            } else if (rule === 'gates') {
                for (let i = 0; i < 2 * (count - 1); i++) {
                    const t = this._voidTile(8, (x, y) => clear(x, y, 1) && apart(this.gates, x, y, 9) && apart(this.crystals, x, y, 2.5));
                    if (t) this.gates.push(at(t));
                }
                if (this.gates.length % 2) this.gates.pop();
            } else if (rule === 'ice') {
                for (let i = 0; i < count + 1; i++) {
                    const t = this._voidTile(6, (x, y) => x < COLS - 9 && y < ROWS - 7);
                    if (!t) continue;
                    for (let x = t.x; x < t.x + 8; x++) {
                        for (let y = t.y; y < t.y + 6; y++) if (this.grid[x][y] === EMPTY) this.ice[x][y] = 1;
                    }
                }
            }
        }

        // ---- queries ----

        emit(type, data) { this.events.push(Object.assign({ type: type }, data)); }
        drain() { const e = this.events; this.events = []; return e; }

        tile(x, y) { return x < 0 || y < 0 || x >= COLS || y >= ROWS ? LAND : this.grid[x][y]; }
        safe() { return this.grace > 0 || this.effects.shield > 0; }
        // The lesson hands its board back, so nothing in it counts until its last step.
        practice() { return this.lesson >= 0 && this.lesson < 4; }
        onTrail() { return this.trailLen > 0; }
        playerSpeed() { return PLAYER_SPEED * (this.effects.speed > 0 ? 1.7 : 1) * (this._onIce() ? ICE_SPEED : 1); }

        _playerTile() {
            const p = this.player;
            return { x: Math.floor((p.x + TILE / 2) / TILE), y: Math.floor((p.y + TILE / 2) / TILE) };
        }
        _onIce() {
            const t = this._playerTile();
            return this.ice[t.x][t.y] === 1 && this.grid[t.x][t.y] !== LAND;
        }
        // Out in the void, within r of a point: what blasts and beams can reach.
        _exposed(x, y, r) {
            const t = this._playerTile(), p = this.player;
            return this.grid[t.x][t.y] !== LAND && Math.hypot(p.x + TILE / 2 - x, p.y + TILE / 2 - y) < r;
        }

        // True, false, or null when the level has no mission.
        missionDone() {
            if (!this.def.mission) return null;
            const [kind, n] = this.def.mission;
            if (kind === 'noItems') return this.tally.items === 0;
            return this.tally[kind] >= (kind === 'gems' ? this.def.crystals : n);
        }

        _rock(x, y) { this.grid[x][y] = LAND; this.fixed[x][y] = 1; }

        _innerLand() {
            let n = 0;
            for (let x = 1; x < COLS - 1; x++) {
                for (let y = 1; y < ROWS - 1; y++) if (this.grid[x][y] === LAND) n++;
            }
            return n;
        }

        _updatePercent() {
            this.percent = Math.floor((this._innerLand() - this.baseLand) / this.capturable * 100);
        }

        // Breadth-first search from a tile to the nearest one matching `want`.
        _nearest(gx, gy, want, through) {
            const seen = new Uint8Array(COLS * ROWS);
            const queue = [[gx, gy]];
            seen[gx * ROWS + gy] = 1;
            for (let i = 0; i < queue.length; i++) {
                const [x, y] = queue[i];
                if (want(x, y)) return { x: x, y: y };
                for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
                    if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS || seen[nx * ROWS + ny]) continue;
                    if (through && !through(nx, ny)) continue;
                    seen[nx * ROWS + ny] = 1;
                    queue.push([nx, ny]);
                }
            }
            return null;
        }

        _boxHitsLand(x, y, half) {
            const x1 = Math.floor((x + half) / TILE), y1 = Math.floor((y + half) / TILE);
            for (let gx = Math.floor((x - half) / TILE); gx <= x1; gx++) {
                for (let gy = Math.floor((y - half) / TILE); gy <= y1; gy++) {
                    if (this.tile(gx, gy) === LAND) return true;
                }
            }
            return false;
        }

        _touchesTrail(x, y, r) {
            if (!this.trailLen) return false;
            const x1 = Math.min(COLS - 1, Math.floor((x + r) / TILE));
            const y1 = Math.min(ROWS - 1, Math.floor((y + r) / TILE));
            for (let gx = Math.max(0, Math.floor((x - r) / TILE)); gx <= x1; gx++) {
                for (let gy = Math.max(0, Math.floor((y - r) / TILE)); gy <= y1; gy++) {
                    if (this.grid[gx][gy] !== TRAIL) continue;
                    const cx = Math.max(gx * TILE, Math.min(x, gx * TILE + TILE));
                    const cy = Math.max(gy * TILE, Math.min(y, gy * TILE + TILE));
                    if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r) return true;
                }
            }
            return false;
        }

        // ---- spawning ----

        // Random void tile at least minDist tiles away from the player, or null.
        _voidTile(minDist, fits) {
            const px = this.player.x / TILE, py = this.player.y / TILE;
            const near = [], far = [];
            for (let x = 1; x < COLS - 1; x++) {
                for (let y = 1; y < ROWS - 1; y++) {
                    if (this.grid[x][y] !== EMPTY || (fits && !fits(x, y))) continue;
                    (Math.hypot(x - px, y - py) >= minDist ? far : near).push({ x: x, y: y });
                }
            }
            const list = far.length ? far : near;
            return list.length ? pick(this.rng, list) : null;
        }

        spawn(type) {
            const kind = ENEMIES[type];
            let x, y;
            if (type === 'crawler') {
                // The far half of the border, so it never starts next to the player.
                x = (Math.floor(COLS * (0.4 + this.rng() * 0.5)) + 0.5) * TILE;
                y = H - TILE / 2;
            } else if (type === 'boss') {
                x = W / 2; y = H / 2;
            } else {
                const t = this._voidTile(10);
                if (!t) return null;
                x = (t.x + 0.5) * TILE; y = (t.y + 0.5) * TILE;
            }
            // Near-diagonal, with enough jitter that no enemy settles into a
            // short repeating path.
            const angle = Math.PI / 4 + Math.floor(this.rng() * 4) * Math.PI / 2 + (this.rng() - 0.5) * 0.5;
            const speed = this.def.speed * kind.speed;
            const e = {
                type: type, x: x, y: y, r: kind.r, half: kind.half, speed: speed,
                vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
                turnTimer: 1 + this.rng(), near: false
            };
            if (type === 'boss') {
                e.hp = e.maxHp = this.def.crystals;
                e.kind = this.def.boss;
                e.attackTimer = 4;
                e.attacks = 0;
                e.charging = false;
            }
            this.enemies.push(e);
            this.emit('spawn', { enemy: type, x: x, y: y });
            return e;
        }

        _placeCrystal() {
            // Keep them apart so one lucky loop cannot collect the whole set.
            const apart = (x, y) => this.crystals.every(
                c => Math.hypot(c.x / TILE - x, c.y / TILE - y) > 7);
            const t = this._voidTile(8, apart);
            if (t) this.crystals.push({ x: (t.x + 0.5) * TILE, y: (t.y + 0.5) * TILE });
        }

        _spawnItem(forced) {
            const taken = [].concat(this.crystals, this.vents, this.gates);
            const t = this._voidTile(10, (x, y) => taken.every(o => Math.hypot(o.x / TILE - x - 0.5, o.y / TILE - y - 0.5) > 2.5));
            if (!t) return;
            const types = Object.keys(POWERUPS).filter(k => {
                if (k === 'life') return this.timeLeft === null && this.lives < MAX_LIVES;
                if (k === 'nova') return this.enemies.filter(e => e.type !== 'boss').length > 1;
                return true;
            });
            let roll = this.rng() * types.reduce((sum, k) => sum + POWERUPS[k].weight, 0);
            const type = forced || types.find(k => (roll -= POWERUPS[k].weight) < 0) || types[0];
            this.items.push({ type: type, x: (t.x + 0.5) * TILE, y: (t.y + 0.5) * TILE, ttl: ITEM_TTL });
            this.emit('item', { item: type });
        }

        // ---- time ----

        steer(dir) { this.player.next = dir || NONE; }

        step(dt) {
            if (this.status !== 'play') return;
            // Long frames (tab switches) are clamped, then cut into slices short
            // enough that nothing can cross a tile between two collision checks.
            dt = Math.min(dt, 0.1);
            const n = Math.max(1, Math.ceil(dt * 120));
            for (let i = 0; i < n && this.status === 'play'; i++) this._tick(dt / n);
        }

        _tick(h) {
            this.time += h;
            this.grace = Math.max(0, this.grace - h);
            for (const k in this.effects) {
                if (this.effects[k] > 0 && (this.effects[k] -= h) <= 0) {
                    this.effects[k] = 0;
                    this.emit('effectEnd', { effect: k });
                }
            }
            if (this.comboLeft > 0 && (this.comboLeft -= h) <= 0) { this.comboLeft = 0; this.combo = 1; }
            if (this.timeLeft !== null && (this.timeLeft -= h) <= 0) {
                this.timeLeft = 0;
                this.status = 'over';
                this.emit('over', { reason: 'time' });
                return;
            }
            if ((this.itemTimer -= h) <= 0) {
                this.itemTimer = 12;
                if (!this.items.length) this._spawnItem();
            }

            const deaths = this.deaths;
            this._movePlayer(h);
            if (this.status !== 'play') return;
            this._moveEnemies(h);
            if (this.deaths !== deaths) return;
            this._moveShots(h);
            if (this.deaths !== deaths) return;
            this._updateHazards(h);
            if (this.deaths !== deaths) return;
            this._updateItems(h);
        }

        // ---- player ----

        _movePlayer(h) {
            const p = this.player;
            let left = this.playerSpeed() * h;
            // Leftover distance carries into the next tile, so speed does not
            // depend on the frame rate.
            for (let guard = 0; left > 0 && guard < 4; guard++) {
                if (p.moving) {
                    const dx = p.tx - p.x, dy = p.ty - p.y;
                    const d = Math.abs(dx) + Math.abs(dy);
                    if (left < d) {
                        p.x += Math.sign(dx) * left;
                        p.y += Math.sign(dy) * left;
                        return;
                    }
                    p.x = p.tx; p.y = p.ty;
                    left -= d;
                    p.moving = false;
                }
                if (!this._decide()) return;
            }
        }

        // Standing exactly on a tile: choose the next one. True if a slide began.
        _decide() {
            const p = this.player;
            const gx = Math.round(p.x / TILE), gy = Math.round(p.y / TILE);
            const here = this.grid[gx][gy];
            const want = p.next;
            // No turning or stopping on ice until something stops the slide.
            const sliding = here !== LAND && this.ice[gx][gy] === 1 && (p.dir.x || p.dir.y);

            if (!sliding && (want.x || want.y)) {
                const reversing = (want.x && want.x === -p.dir.x) || (want.y && want.y === -p.dir.y);
                if (here !== LAND && reversing) {
                    // Off land, reverse means stop: going back would hit our own trail.
                    p.dir = NONE;
                    return false;
                }
                p.dir = want;
            }
            if (!p.dir.x && !p.dir.y) return false;

            const nx = gx + p.dir.x, ny = gy + p.dir.y;
            if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS || this.grid[nx][ny] === TRAIL) {
                p.dir = NONE; // the board edge and our own trail both act as walls
                const shut = [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([x, y]) => this.tile(gx + x, gy + y) === TRAIL);
                if (shut) this._retreat();
                return false;
            }
            const next = this.grid[nx][ny];

            if (next === LAND && here === TRAIL) {
                const s = this.trailStart;
                if (s && s.x === nx && s.y === ny && this.trailLen <= 1) {
                    // One tile out and straight back encloses nothing: cancel it.
                    this._clearTrail();
                    p.x = p.tx = nx * TILE; p.y = p.ty = ny * TILE;
                    p.dir = NONE;
                    return false;
                }
                this._capture(nx, ny);
                // The lesson may have cleared the board and moved the player.
                if (this.status !== 'play' || p.x !== gx * TILE || p.y !== gy * TILE) return false;
                if (this.stopOnLand) { p.dir = p.next = NONE; return false; }
            }

            if (next === EMPTY) {
                if (here === LAND) { this.trailStart = { x: gx, y: gy }; this.emit('trail'); }
                this.grid[nx][ny] = TRAIL; // dangerous from the moment we head for it
                this.trailLen++;
            }
            p.tx = nx * TILE; p.ty = ny * TILE;
            p.moving = true;
            return true;
        }

        _clearTrail() {
            for (let x = 0; x < COLS; x++) {
                for (let y = 0; y < ROWS; y++) if (this.grid[x][y] === TRAIL) this.grid[x][y] = EMPTY;
            }
            this.trailLen = 0;
            this.trailStart = null;
        }

        // Put the player back on the land the trail left from.
        _goHome() {
            const p = this.player;
            const from = this.trailStart || { x: Math.round(p.x / TILE), y: Math.round(p.y / TILE) };
            this._clearTrail();
            const home = this._nearest(from.x, from.y, (x, y) => this.grid[x][y] === LAND);
            p.x = p.tx = home.x * TILE; p.y = p.ty = home.y * TILE;
            p.moving = false;
            p.dir = p.next = NONE;
            for (const e of this.enemies) e.near = false;
        }

        // Walled in by our own trail with nowhere to go: give the trail up for free.
        _retreat() {
            this.emit('retreat', { x: this.player.x + TILE / 2, y: this.player.y + TILE / 2 });
            this._goHome();
            this.grace = Math.max(this.grace, 1.2); // home may have a crawler on it
            this.combo = 1;
            this.comboLeft = 0;
        }

        _hurt(reason) {
            if (this.safe() || this.status !== 'play') return false;
            const p = this.player;
            const at = { x: p.x + TILE / 2, y: p.y + TILE / 2 };
            this._goHome();

            this.deaths++;
            this.combo = 1;
            this.comboLeft = 0;
            this.grace = GRACE;
            this.shots = [];
            this.beams = [];
            if (this.timeLeft !== null) this.timeLeft = Math.max(0.01, this.timeLeft - BLITZ_DEATH_COST);
            else this.lives--;
            this.emit('death', { reason: reason, x: at.x, y: at.y, lives: this.lives });
            if (this.timeLeft === null && this.lives <= 0) {
                this.status = 'over';
                this.emit('over', { reason: reason });
            }
            return true;
        }

        // ---- capture ----

        // Label every connected void region. Returns { comp, sizes }.
        _regions() {
            const comp = new Int16Array(COLS * ROWS).fill(-1);
            const sizes = [];
            for (let sx = 0; sx < COLS; sx++) {
                for (let sy = 0; sy < ROWS; sy++) {
                    if (this.grid[sx][sy] !== EMPTY || comp[sx * ROWS + sy] >= 0) continue;
                    const id = sizes.length;
                    const stack = [sx * ROWS + sy];
                    comp[stack[0]] = id;
                    let size = 0;
                    while (stack.length) {
                        const i = stack.pop(), x = Math.floor(i / ROWS), y = i % ROWS;
                        size++;
                        for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
                            const j = nx * ROWS + ny;
                            if (this.tile(nx, ny) === EMPTY && comp[j] < 0) { comp[j] = id; stack.push(j); }
                        }
                    }
                    sizes.push(size);
                }
            }
            return { comp: comp, sizes: sizes };
        }

        // Regions an enemy occupies. Every live enemy must claim at least one, or
        // its home would be captured from under it; if its body covers no void at
        // all right now, the nearest void tile counts.
        _regionsOf(e, comp) {
            const ids = new Set();
            for (let gx = Math.floor((e.x - e.half) / TILE); gx <= Math.floor((e.x + e.half) / TILE); gx++) {
                for (let gy = Math.floor((e.y - e.half) / TILE); gy <= Math.floor((e.y + e.half) / TILE); gy++) {
                    if (this.tile(gx, gy) === EMPTY) ids.add(comp[gx * ROWS + gy]);
                }
            }
            if (!ids.size) {
                const t = this._nearest(Math.floor(e.x / TILE), Math.floor(e.y / TILE),
                    (x, y) => this.grid[x][y] === EMPTY);
                if (t) ids.add(comp[t.x * ROWS + t.y]);
            }
            return ids;
        }

        _capture(landX, landY) {
            const cells = [];
            const drawn = this.trailLen;
            this.landing = { x: landX, y: landY }; // must stay land, whatever happens below
            for (let x = 0; x < COLS; x++) {
                for (let y = 0; y < ROWS; y++) {
                    if (this.grid[x][y] === TRAIL) { this.grid[x][y] = LAND; cells.push({ x: x, y: y }); }
                }
            }
            this.trailLen = 0;
            this.trailStart = null;

            const { comp, sizes } = this._regions();
            const held = new Set();
            const trapped = [];
            let cramped = false;
            for (const e of this.enemies) {
                if (e.type === 'crawler') continue;
                const ids = this._regionsOf(e, comp);
                let room = 0;
                ids.forEach(id => { room += sizes[id]; });
                // A boss only dies to its cores, so its region always stays open.
                if (e.type === 'boss') cramped = room <= BOSS_ROOM;
                if (e.type !== 'boss' && room <= TRAP_TILES) trapped.push(e);
                else ids.forEach(id => held.add(id));
            }
            // The lesson starts without enemies; the bigger side stays open instead.
            if (this.lesson >= 0 && !held.size && sizes.length) held.add(sizes.indexOf(Math.max(...sizes)));

            let filled = 0;
            for (let x = 0; x < COLS; x++) {
                for (let y = 0; y < ROWS; y++) {
                    if (this.grid[x][y] === EMPTY && !held.has(comp[x * ROWS + y])) {
                        this.grid[x][y] = LAND;
                        cells.push({ x: x, y: y });
                        filled++;
                    }
                }
            }

            if (filled >= COMBO_MIN_TILES && !this.practice()) {
                this.combo = this.comboLeft > 0 ? Math.min(COMBO_MAX, this.combo + 1) : 1;
                this.comboLeft = COMBO_WINDOW;
            }
            const risk = filled && drawn >= LONG_TRAIL ? drawn * 5 * this.combo : 0;
            const points = this.practice() ? 0 : filled * 10 * this.combo + risk;
            this.tally.combo = Math.max(this.tally.combo, this.combo);
            this.tally.big = Math.max(this.tally.big, filled);
            this.score += points;
            if (this.timeLeft !== null) this.timeLeft = Math.min(BLITZ_TIME, this.timeLeft + Math.min(8, filled * 0.04));
            const p = this.player;
            this.emit('capture', {
                cells: cells, filled: filled, points: points, combo: this.combo,
                risk: points ? risk : 0, big: filled >= BIG_CAPTURE, x: p.x + TILE / 2, y: p.y + TILE / 2
            });

            for (const e of trapped) this._destroyEnemy(e, 'trap', 250 * this.combo);
            if (cramped) this._breakOut(this.boss);
            for (const e of this.enemies) {
                if (e.type !== 'crawler' && this._boxHitsLand(e.x, e.y, e.half)) this._unstick(e);
            }

            const enclosed = o => this.grid[Math.floor(o.x / TILE)][Math.floor(o.y / TILE)] === LAND;
            for (const c of this.crystals.filter(enclosed)) this._takeCrystal(c);
            for (const item of this.items.filter(enclosed)) this._take(item);
            for (const v of this.vents.filter(enclosed)) {
                this.vents.splice(this.vents.indexOf(v), 1);
                this._seal('vents', v);
            }
            for (let i = this.gates.length - 2; i >= 0; i -= 2) {
                const shut = [this.gates[i], this.gates[i + 1]].find(enclosed);
                if (shut) { this.gates.splice(i, 2); this._seal('gates', shut); }
            }

            this._updatePercent();
            while (this.reinforce.length && this.percent >= this.reinforce[0] && this.percent < GOAL) {
                this.reinforce.shift();
                this.spawn(this.rng() < 0.5 ? 'fast' : 'normal');
            }
            this.landing = null;
            // The lesson needs room for its next step, and cannot be won before the end.
            const learning = this.practice();
            if (learning && this.percent >= 50) this._reopen();
            const won = !learning && (this.def.boss ? !this.boss : this.percent >= GOAL);
            if (won && this.status === 'play') {
                this.status = 'won';
                this.emit('won', {});
            } else if (this.lesson >= 0 && this.lesson < 3 && filled >= 4) this._teach();
        }

        _seal(what, at) {
            this.tally[what]++;
            this.score += 150;
            this.emit('seal', { what: what, x: at.x, y: at.y, points: 150 });
        }

        // Give all captured land back, and stand the player on the nearest rock.
        _reopen() {
            const p = this.player;
            for (let x = 0; x < COLS; x++) for (let y = 0; y < ROWS; y++) if (!this.fixed[x][y]) this.grid[x][y] = EMPTY;
            const home = this._nearest(Math.round(p.x / TILE), Math.round(p.y / TILE), (x, y) => this.grid[x][y] === LAND);
            p.x = p.tx = home.x * TILE; p.y = p.ty = home.y * TILE;
            p.moving = false;
            p.dir = p.next = NONE;
            this._updatePercent();
            this.emit('reopen', { x: W / 2, y: H / 2 });
        }

        // Next step of the playable lesson: 0 capture, 1 a still enemy, 2 it moves,
        // 3 a powerup, 4 the rest of the level.
        _teach() {
            this.lesson++;
            if (this.lesson < 3 && !this.enemies.length) this.spawn('normal');
            const e = this.enemies[0];
            if (this.lesson === 1) e.vx = e.vy = 0;
            if (this.lesson === 2) e.vx = e.vy = e.speed * Math.SQRT1_2;
            if (this.lesson === 3) {
                this._spawnItem('shield');
                if (this.items.length) this.items[0].ttl = Infinity;
                else this.lesson = 4;
            }
            if (this.lesson === 4) {
                this.itemTimer = 8;
                this.spawn('normal');
                this._placeCrystal();
            }
            this.emit('lesson', { step: this.lesson });
        }

        // A caged boss blasts the captured land around it open again.
        _breakOut(e) {
            const cx = Math.floor(e.x / TILE), cy = Math.floor(e.y / TILE), p = this.player;
            const cells = [];
            for (let x = Math.max(1, cx - 5); x <= Math.min(COLS - 2, cx + 5); x++) {
                for (let y = Math.max(1, cy - 5); y <= Math.min(ROWS - 2, cy + 5); y++) {
                    const mine = (Math.abs(x * TILE - p.x) < TILE && Math.abs(y * TILE - p.y) < TILE) ||
                        (this.landing && this.landing.x === x && this.landing.y === y);
                    if (this.fixed[x][y] || mine || this.grid[x][y] !== LAND || Math.hypot(x - cx, y - cy) > 5) continue;
                    this.grid[x][y] = EMPTY;
                    cells.push({ x: x, y: y });
                }
            }
            this.emit('breakOut', { x: e.x, y: e.y });
        }

        _takeCrystal(c) {
            this.crystals.splice(this.crystals.indexOf(c), 1);
            this.tally.gems++;
            this.score += 300;
            this.emit('crystal', { x: c.x, y: c.y, points: 300 });
            const boss = this.boss;
            if (!boss) return;
            boss.hp--;
            this.emit('bossHit', { x: boss.x, y: boss.y, hp: boss.hp });
            if (boss.hp <= 0) this._destroyEnemy(boss, 'cores', 2000);
            else if (boss.kind === 'splitter' && this.enemies.filter(e => e.shard).length < 2) {
                const shard = this.spawn('normal');
                if (shard) Object.assign(shard, { x: boss.x, y: boss.y, shard: true });
            }
        }

        _destroyEnemy(e, cause, points) {
            const i = this.enemies.indexOf(e);
            if (i < 0) return;
            this.enemies.splice(i, 1);
            if (this.practice()) points = 0;
            this.score += points;
            if (cause === 'trap') this.tally.trap++;
            this.emit('kill', { enemy: e.type, cause: cause, x: e.x, y: e.y, points: points });
            if (e === this.boss) { this.boss = null; this.shots = []; this.beams = []; }
        }

        // ---- enemies ----

        // Land can appear under an enemy (a shielded player may draw through one).
        // Slide it to the closest spot in its own region where it fits.
        _unstick(e, retried) {
            const fits = (x, y) => !this._boxHitsLand((x + 0.5) * TILE, (y + 0.5) * TILE, e.half);
            const start = this._nearest(Math.floor(e.x / TILE), Math.floor(e.y / TILE),
                (x, y) => this.grid[x][y] !== LAND);
            const t = start && this._nearest(start.x, start.y, fits, (x, y) => this.grid[x][y] !== LAND);
            if (t) { e.x = (t.x + 0.5) * TILE; e.y = (t.y + 0.5) * TILE; }
            else if (e.type !== 'boss') this._destroyEnemy(e, 'trap', 250);
            else if (!retried) { this._breakOut(e); this._unstick(e, true); } // too narrow for it: make room
        }

        _turnToward(e, rate, h) {
            const p = this.player;
            const want = Math.atan2(p.y + TILE / 2 - e.y, p.x + TILE / 2 - e.x);
            const now = Math.atan2(e.vy, e.vx);
            let diff = want - now;
            diff = Math.atan2(Math.sin(diff), Math.cos(diff));
            const a = now + Math.max(-rate * h, Math.min(rate * h, diff));
            e.vx = Math.cos(a) * e.speed;
            e.vy = Math.sin(a) * e.speed;
        }

        // A destroyer bites the one captured tile it bounced off.
        _bite(gx, gy) {
            const p = this.player;
            const under = (x, y) => Math.round(x / TILE) === gx && Math.round(y / TILE) === gy;
            if (this.tile(gx, gy) !== LAND || gx < 0 || gy < 0 || gx >= COLS || gy >= ROWS) return;
            if (this.fixed[gx][gy] || under(p.x, p.y) || under(p.tx, p.ty)) return;
            this.grid[gx][gy] = EMPTY;
            this.score = Math.max(0, this.score - 10);
            this._updatePercent();
            this.emit('bite', { x: (gx + 0.5) * TILE, y: (gy + 0.5) * TILE });
        }

        _moveInVoid(e, h) {
            const nx = e.x + e.vx * h;
            if (this._boxHitsLand(nx, e.y, e.half)) {
                if (e.type === 'destroyer') {
                    this._bite(Math.floor((nx + Math.sign(e.vx) * e.half) / TILE), Math.floor(e.y / TILE));
                }
                e.vx = -e.vx;
            } else e.x = nx;
            const ny = e.y + e.vy * h;
            if (this._boxHitsLand(e.x, ny, e.half)) {
                if (e.type === 'destroyer') {
                    this._bite(Math.floor(e.x / TILE), Math.floor((ny + Math.sign(e.vy) * e.half) / TILE));
                }
                e.vy = -e.vy;
            } else e.y = ny;
        }

        _moveOnLand(e, h) {
            const land = (x, y) => x >= 0 && y >= 0 && x < W && y < H &&
                this.grid[Math.floor(x / TILE)][Math.floor(y / TILE)] === LAND;
            if (!land(e.x, e.y)) { // the ground under it was bitten away
                const t = this._nearest(Math.floor(e.x / TILE), Math.floor(e.y / TILE),
                    (x, y) => this.grid[x][y] === LAND);
                e.x = (t.x + 0.5) * TILE; e.y = (t.y + 0.5) * TILE;
            }
            const nx = e.x + e.vx * h;
            if (land(nx + Math.sign(e.vx) * e.half, e.y)) e.x = nx; else e.vx = -e.vx;
            const ny = e.y + e.vy * h;
            if (land(e.x, ny + Math.sign(e.vy) * e.half)) e.y = ny; else e.vy = -e.vy;
        }

        _moveEnemies(h) {
            if (this.effects.freeze > 0) return; // frozen enemies are also harmless
            const px = this.player.x + TILE / 2, py = this.player.y + TILE / 2;
            for (const e of this.enemies) {
                const turn = ENEMIES[e.type].turn;
                if (turn) this._turnToward(e, turn, h);
                if (e.type === 'bouncer' && (e.turnTimer -= h) <= 0) {
                    e.turnTimer = 1 + this.rng();
                    const a = this.rng() * Math.PI * 2;
                    e.vx = Math.cos(a) * e.speed;
                    e.vy = Math.sin(a) * e.speed;
                }
                if (e.type === 'boss') this._bossAttack(e, h);

                if (e.type === 'crawler') this._moveOnLand(e, h);
                else {
                    this._moveInVoid(e, h);
                    if (this.gates.length && e.type !== 'boss') this._warp(e, h);
                    if (this._touchesTrail(e.x, e.y, e.r) && this._hurt('trail')) return;
                }

                const d = Math.hypot(e.x - px, e.y - py);
                if (d < e.r + 5 && this._hurt(e.type === 'crawler' ? 'crawler' : 'enemy')) return;

                // A near miss is a moving enemy coming close and the player getting
                // away from it; sitting still while it passes does not count.
                if (this.safe() || (!e.vx && !e.vy) || this.practice()) e.near = false;
                else if (d < e.r + 22 && this.onTrail()) e.near = e.near || { x: px, y: py };
                else if (e.near && d > e.r + 40) {
                    const dodged = Math.hypot(px - e.near.x, py - e.near.y) >= TILE;
                    e.near = false;
                    if (!dodged) continue;
                    this.score += 50;
                    this.tally.near++;
                    this.emit('near', { x: px, y: py, points: 50 });
                }
            }
        }

        // Enemies that touch a gate come out of its twin, heading the same way.
        _warp(e, h) {
            if ((e.warpTimer = (e.warpTimer || 0) - h) > 0) return;
            const i = this.gates.findIndex(g => Math.hypot(g.x - e.x, g.y - e.y) < 18);
            if (i < 0) return;
            const out = this.gates[i ^ 1];
            if (this._boxHitsLand(out.x, out.y, e.half)) return;
            this.emit('warp', { x: e.x, y: e.y, toX: out.x, toY: out.y });
            e.x = out.x; e.y = out.y;
            e.warpTimer = 1.5;
        }

        // Each boss attacks in its own way; all of them telegraph for 0.8 seconds.
        _bossAttack(e, h) {
            e.attackTimer -= h;
            if (!e.charging && e.attackTimer <= 0.8) { e.charging = true; this.emit('bossCharge', { x: e.x, y: e.y }); }
            if (e.attackTimer > 0) return;
            const lost = e.maxHp - e.hp;
            const aim = Math.atan2(this.player.y + TILE / 2 - e.y, this.player.x + TILE / 2 - e.x);
            const shoot = (angle, speed, eats) => this.shots.push({
                x: e.x, y: e.y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, r: 5, eats: !!eats
            });
            const ring = (count, from) => { for (let i = 0; i < count; i++) shoot(from + i / count * Math.PI * 2, 170); };
            e.charging = false;
            e.attackTimer = Math.max(2.4, 3.8 - lost * 0.25);
            e.attacks++;

            if (e.kind === 'eroder') {
                // A fan of shots that chew through captured land.
                for (let i = -1; i <= 1; i++) shoot(aim + i * 0.3, 165, true);
            } else if (e.kind === 'splitter') {
                ring(5, aim + (e.attacks % 2) * Math.PI / 5);
            } else if (e.kind === 'king' && e.attacks % 2) {
                // Two full-length beams crossing where it stands.
                const snap = v => (Math.floor(v / TILE) + 0.5) * TILE;
                this.beams = [
                    { vertical: true, at: snap(e.x), state: 'warn', timer: BEAM.warn },
                    { vertical: false, at: snap(e.y), state: 'warn', timer: BEAM.warn }
                ];
                this.emit('beamWarn', {});
                return;
            } else ring(Math.min(9, 4 + this.def.sector + lost), aim);
            this.emit('bossShoot', { x: e.x, y: e.y });
        }

        // Vents and beams share one cycle: rest, a visible warning, then a blast.
        // Land always protects the player; an unfinished trail is never safe.
        _updateHazards(h) {
            if (this.effects.freeze > 0) return;
            for (const v of this.vents) {
                if ((v.timer -= h) <= 0) {
                    v.state = v.state === 'rest' ? 'warn' : v.state === 'warn' ? 'fire' : 'rest';
                    v.timer = VENT[v.state];
                    this.emit('vent', { state: v.state, x: v.x, y: v.y });
                }
                if (v.state === 'fire' && (this._touchesTrail(v.x, v.y, VENT.radius) || this._exposed(v.x, v.y, VENT.radius))) {
                    if (this._hurt('vent')) return;
                }
            }
            for (const b of this.beams.slice()) {
                if ((b.timer -= h) <= 0) {
                    if (b.state === 'fire') { this.beams.splice(this.beams.indexOf(b), 1); continue; }
                    b.state = 'fire';
                    b.timer = BEAM.fire;
                    this.emit('beam', {});
                }
                if (b.state === 'fire' && this._beamHits(b) && this._hurt('beam')) return;
            }
        }

        _beamHits(b) {
            const p = this.player, line = Math.floor(b.at / TILE);
            const c = (b.vertical ? p.x : p.y) + TILE / 2;
            const t = this._playerTile();
            if (this.grid[t.x][t.y] !== LAND && Math.abs(c - b.at) < BEAM.half) return true;
            for (let i = 0; i < (b.vertical ? ROWS : COLS); i++) {
                if (this.grid[b.vertical ? line : i][b.vertical ? i : line] === TRAIL) return true;
            }
            return false;
        }

        _moveShots(h) {
            if (this.effects.freeze > 0) return;
            const px = this.player.x + TILE / 2, py = this.player.y + TILE / 2;
            for (let i = this.shots.length - 1; i >= 0; i--) {
                const s = this.shots[i];
                s.x += s.vx * h;
                s.y += s.vy * h;
                const gx = Math.floor(s.x / TILE), gy = Math.floor(s.y / TILE);
                if (this.tile(gx, gy) === LAND) {
                    this.shots.splice(i, 1); // land is cover
                    if (s.eats) this._bite(gx, gy);
                    continue;
                }
                if (this._touchesTrail(s.x, s.y, s.r) || Math.hypot(s.x - px, s.y - py) < s.r + 7) {
                    if (this._hurt('shot')) return;
                }
            }
        }

        // ---- powerups ----

        _updateItems(h) {
            const px = this.player.x + TILE / 2, py = this.player.y + TILE / 2;
            for (const item of this.items.slice()) {
                item.ttl -= h;
                if (Math.hypot(item.x - px, item.y - py) < 18) this._take(item);
                else if (item.ttl <= 0) this.items.splice(this.items.indexOf(item), 1);
            }
        }

        _take(item) {
            this.items.splice(this.items.indexOf(item), 1);
            this.tally.items++;
            this.emit('pickup', { item: item.type, x: item.x, y: item.y });
            if (this.lesson === 3) this._teach();
            const kind = POWERUPS[item.type];
            if (kind.duration) this.effects[item.type] = kind.duration;
            else if (item.type === 'life') this.lives = Math.min(MAX_LIVES, this.lives + 1);
            else if (item.type === 'nova') {
                // Destroys the closest ordinary enemy.
                const target = this.enemies.filter(e => e.type !== 'boss')
                    .sort((a, b) => Math.hypot(a.x - item.x, a.y - item.y) - Math.hypot(b.x - item.x, b.y - item.y))[0];
                if (target) this._destroyEnemy(target, 'nova', 150);
            }
        }

        // After a win: bank the bonuses, claim what is left of the board and clear it.
        finish() {
            const timeBonus = Math.max(0, Math.round(this.def.par - this.time)) * 10;
            const cleanBonus = this.deaths === 0 ? 500 : 0;
            this.score += timeBonus + cleanBonus;
            const cells = [];
            for (let x = 0; x < COLS; x++) {
                for (let y = 0; y < ROWS; y++) {
                    if (this.grid[x][y] !== LAND) { this.grid[x][y] = LAND; cells.push({ x: x, y: y }); }
                }
            }
            const enemies = this.enemies;
            this.enemies = []; this.shots = []; this.items = []; this.crystals = [];
            this.vents = []; this.gates = []; this.beams = [];
            return { timeBonus: timeBonus, cleanBonus: cleanBonus, cells: cells, enemies: enemies };
        }

        // 1 star for finishing, +1 without losing a life, +1 for beating par.
        stars() { return 1 + (this.deaths === 0 ? 1 : 0) + (this.time <= this.def.par ? 1 : 0); }
    }

    // ---- bot --------------------------------------------------------------

    // Walks along land to a shore, cuts a random rectangle and returns. Plays the
    // demo board behind the menu and drives the fuzz test.
    class Bot {
        constructor(seed) { this.rng = mulberry32(seed); this.reset(); }

        reset() { this.plan = []; this.last = -1; this.idle = 0; }

        drive(world, dt) {
            const p = world.player;
            const gx = Math.round(p.tx / TILE), gy = Math.round(p.ty / TILE);
            const here = gx * ROWS + gy;
            if (here === this.last) {
                if ((this.idle += dt) > 0.4) { this.plan = []; this.idle = 0; }
                else if (this.plan.length) return;
            } else {
                this.idle = 0;
                this.last = here;
                this.plan.shift();
            }
            if (!this.plan.length) {
                this.plan = world.grid[gx][gy] === LAND ? this._outing(world, gx, gy) : this._escape(world, gx, gy);
            }
            world.steer(this.plan[0]);
        }

        _outing(world, gx, gy) {
            const dirs = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }];
            // Breadth-first over land, collecting shores with the path to each.
            const from = new Map([[gx * ROWS + gy, null]]);
            const queue = [[gx, gy]];
            const shores = [];
            for (let i = 0; i < queue.length && shores.length < 60; i++) {
                const [x, y] = queue[i];
                for (const d of dirs) {
                    const nx = x + d.x, ny = y + d.y, k = nx * ROWS + ny;
                    if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
                    if (world.grid[nx][ny] === EMPTY) shores.push({ x: x, y: y, d: d });
                    else if (world.grid[nx][ny] === LAND && !from.has(k)) {
                        from.set(k, { x: x, y: y, d: d });
                        queue.push([nx, ny]);
                    }
                }
            }
            if (!shores.length) return [pick(this.rng, dirs)];
            const s = pick(this.rng, shores);
            const path = [];
            for (let c = from.get(s.x * ROWS + s.y); c; c = from.get(c.x * ROWS + c.y)) path.unshift(c.d);
            const out = 3 + Math.floor(this.rng() * 8), across = 4 + Math.floor(this.rng() * 12);
            const flip = this.rng() < 0.5 ? 1 : -1;
            const side = { x: s.d.y * flip, y: s.d.x * flip };
            const back = { x: -s.d.x, y: -s.d.y };
            for (let i = 0; i < out; i++) path.push(s.d);
            for (let i = 0; i < across; i++) path.push(side);
            for (let i = 0; i < out + 2; i++) path.push(back);
            return path;
        }

        // Stranded on the trail: head along the longest clear line to land.
        _escape(world, gx, gy) {
            const open = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }]
                .filter(d => world.tile(gx + d.x, gy + d.y) !== TRAIL);
            return open.length ? new Array(6).fill(pick(this.rng, open)) : [NONE];
        }
    }

    return {
        TILE, COLS, ROWS, W, H, EMPTY, LAND, TRAIL, NONE,
        GOAL, TRAP_TILES, COMBO_MAX, COMBO_WINDOW, MAX_LIVES, ITEM_TTL, BLITZ_TIME,
        CAMPAIGN_LEVELS, LEVELS_PER_SECTOR, DAILY_STAGES,
        ENEMIES, POWERUPS, LAYOUTS, VENT, BEAM,
        mulberry32, campaignLevel, dailyLevel, blitzLevel, World, Bot
    };
});
