// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../core.js');

const { World, Bot, TILE, COLS, ROWS, EMPTY, LAND, TRAIL, NONE } = Core;
const RIGHT = { x: 1, y: 0 }, LEFT = { x: -1, y: 0 }, UP = { x: 0, y: -1 }, DOWN = { x: 0, y: 1 };

function makeWorld(over, opts) {
    const def = Object.assign({
        n: 1, sector: 0, layout: 'open', enemies: [], boss: null,
        crystals: 0, speed: 150, par: 60, reinforce: []
    }, over);
    const w = new World(Object.assign({ def }, opts));
    w.itemTimer = Infinity;
    return w;
}

function addEnemy(w, type, gx, gy, vx = 0, vy = 0) {
    const e = w.spawn(type);
    Object.assign(e, { x: (gx + 0.5) * TILE, y: (gy + 0.5) * TILE, vx, vy });
    return e;
}

function placePlayer(w, gx, gy) {
    Object.assign(w.player, { x: gx * TILE, y: gy * TILE, tx: gx * TILE, ty: gy * TILE, moving: false, dir: NONE, next: NONE });
}

// Steer through [dir, tiles] legs, one tile at a time.
function walk(w, legs) {
    for (const [dir, tiles] of legs) {
        const p = w.player;
        const tx = Math.round(p.x / TILE) + dir.x * tiles, ty = Math.round(p.y / TILE) + dir.y * tiles;
        for (let i = 0; i < 2000; i++) {
            if (w.status !== 'play') return;
            const last = Math.round(p.tx / TILE) === tx && Math.round(p.ty / TILE) === ty;
            if (last && !p.moving) break;
            w.steer(last ? NONE : dir);
            if (last) p.dir = NONE;
            w.step(1 / 240);
        }
    }
}
const types = w => w.drain().map(e => e.type);

test('every layout leaves the void in one connected piece', () => {
    for (const layout of Object.keys(Core.LAYOUTS)) {
        assert.equal(makeWorld({ layout })._regions().sizes.length, 1, layout);
    }
});

test('every level can be built, and starts with room around the player', () => {
    const defs = [];
    for (let n = 1; n <= 60; n++) defs.push(Core.campaignLevel(n));
    for (let s = 1; s <= 3; s++) for (let d = 20260101; d < 20260130; d++) defs.push(Core.dailyLevel(d, s));
    for (let n = 1; n <= 30; n++) defs.push(Core.blitzLevel(n, 7));
    for (const def of defs) {
        const w = new World({ def, seed: def.n });
        assert.equal(w.crystals.length, def.crystals);
        for (const e of w.enemies) {
            assert.ok(Math.hypot(e.x, e.y) > 8 * TILE, `${e.type} spawned on the player`);
            if (e.type !== 'crawler') assert.ok(!w._boxHitsLand(e.x, e.y, e.half));
        }
    }
});

test('the daily challenge is identical for everyone', () => {
    const snap = () => {
        const w = new World({ def: Core.dailyLevel(20261224, 2), seed: 20261224 });
        return JSON.stringify([w.enemies, w.crystals]);
    };
    assert.equal(snap(), snap());
});

test('closing a loop captures the side without enemies', () => {
    const w = makeWorld();
    addEnemy(w, 'normal', 30, 20);
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 5], [LEFT, 5]]);
    assert.equal(w.grid[2][2], LAND);
    assert.equal(w.grid[30][20], EMPTY);
    const cap = w.drain().find(e => e.type === 'capture');
    assert.equal(cap.filled, 4 * 4);
    assert.equal(w.score, 160);
});

test('a region holding an enemy is never captured', () => {
    const w = makeWorld();
    addEnemy(w, 'normal', 5, 15);
    addEnemy(w, 'normal', 30, 15);
    placePlayer(w, 20, 0);
    walk(w, [[DOWN, 29]]);
    assert.equal(w.grid[5][5], EMPTY);
    assert.equal(w.grid[30][5], EMPTY);
    assert.equal(w.grid[20][15], LAND);
});

test('sealing an enemy in a small pocket destroys it and captures the pocket', () => {
    const w = makeWorld();
    addEnemy(w, 'normal', 2, 2);
    addEnemy(w, 'normal', 30, 20);
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 5], [LEFT, 5]]);
    assert.equal(w.enemies.length, 1);
    assert.equal(w.grid[2][2], LAND);
    assert.ok(w.drain().some(e => e.type === 'kill' && e.cause === 'trap'));
});

test('stepping out one tile and straight back banks nothing', () => {
    const w = makeWorld();
    addEnemy(w, 'normal', 30, 20);
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 1]]);
    assert.equal(w.grid[5][1], TRAIL);
    w.steer(UP);
    for (let i = 0; i < 60; i++) w.step(1 / 60);
    assert.equal(w.grid[5][1], EMPTY);
    assert.equal(w.trailLen, 0);
    assert.equal(w.score, 0);
});

test('reversing or meeting our own trail stops the player instead of killing it', () => {
    const w = makeWorld();
    addEnemy(w, 'normal', 30, 20);
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 4]]);
    w.steer(UP);
    for (let i = 0; i < 60; i++) w.step(1 / 60);
    assert.equal(w.deaths, 0);
    assert.equal(w.player.y, 4 * TILE);
});

test('an enemy touching the trail costs a life and wipes the trail', () => {
    const w = makeWorld();
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 6]]);
    addEnemy(w, 'fast', 9, 3, -300, 0);
    for (let i = 0; i < 60 && !w.deaths; i++) w.step(1 / 60);
    assert.equal(w.deaths, 1);
    assert.equal(w.lives, 2);
    assert.equal(w.grid[5][3], EMPTY);
    assert.deepEqual([w.player.x, w.player.y], [5 * TILE, 0]);
    assert.equal(w.status, 'play');
});

test('no enemy can tunnel through a trail, even on slow frames', () => {
    const w = makeWorld();
    placePlayer(w, 20, 0);
    walk(w, [[DOWN, 10]]);
    addEnemy(w, 'fast', 30, 5, -900, 0);
    for (let i = 0; i < 10 && !w.deaths; i++) w.step(0.05);
    assert.equal(w.deaths, 1);
});

test('the shield protects both player and trail', () => {
    const w = makeWorld();
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 6]]);
    addEnemy(w, 'fast', 9, 3, -300, 0);
    w.effects.shield = 5;
    for (let i = 0; i < 60; i++) w.step(1 / 60);
    assert.equal(w.deaths, 0);
});

test('losing the last life ends the run exactly once', () => {
    const w = makeWorld({}, { lives: 1 });
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 6]]);
    addEnemy(w, 'fast', 9, 3, -300, 0);
    for (let i = 0; i < 120; i++) w.step(1 / 60);
    assert.equal(w.status, 'over');
    assert.equal(types(w).filter(t => t === 'over').length, 1);
});

test('enemy speed never drifts, whatever it bounces off', () => {
    const w = makeWorld({ layout: 'ring', enemies: ['normal', 'fast', 'homing', 'bouncer', 'destroyer', 'crawler'] });
    w.grace = Infinity;
    for (let i = 0; i < 60 * 30; i++) w.step(1 / 60);
    for (const e of w.enemies) {
        assert.ok(Math.abs(Math.hypot(e.vx, e.vy) - e.speed) < 1e-6, e.type);
    }
});

test('player speed does not depend on the frame rate', () => {
    const run = fps => {
        const w = makeWorld();
        addEnemy(w, 'normal', 30, 20);
        w.steer(RIGHT);
        for (let i = 0; i < fps; i++) w.step(1 / fps);
        return w.player.x;
    };
    assert.ok(Math.abs(run(60) - 240) < 1);
    assert.ok(Math.abs(run(24) - run(144)) < 1);
    assert.ok(Math.abs(run(10) - run(144)) < 1);
});

test('destroyers eat captured land but never rock or the tile under the player', () => {
    const w = makeWorld({ layout: 'cross' });
    w.grid[10][5] = w.grid[10][6] = LAND;
    w._bite(10, 5);
    assert.equal(w.grid[10][5], EMPTY);
    placePlayer(w, 10, 6);
    w._bite(10, 6);
    assert.equal(w.grid[10][6], LAND);
    w._bite(19, 14);
    assert.equal(w.grid[19][14], LAND);
});

test('freeze stops enemies and makes them harmless', () => {
    const w = makeWorld();
    const e = addEnemy(w, 'normal', 10, 10, 100, 100);
    w.effects.freeze = 4;
    placePlayer(w, 10, 0);
    walk(w, [[DOWN, 10]]);
    assert.equal(w.deaths, 0);
    assert.equal(e.x, 10.5 * TILE);
});

test('quick captures build a combo that expires', () => {
    const w = makeWorld();
    addEnemy(w, 'normal', 30, 20);
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 5], [LEFT, 5]]);
    assert.equal(w.combo, 1);
    placePlayer(w, 10, 0);
    walk(w, [[DOWN, 5], [LEFT, 5]]);
    assert.equal(w.combo, 2);
    w.comboLeft = 0.01;
    w.step(0.05);
    assert.equal(w.combo, 1);
});

test('a boss dies when its last core is captured, and that wins the level', () => {
    const w = makeWorld({ boss: 'guard', crystals: 1 });
    w.crystals = [{ x: 2.5 * TILE, y: 2.5 * TILE }];
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 5], [LEFT, 5]]);
    assert.equal(w.boss, null);
    assert.equal(w.status, 'won');
});

test('a boss level is not won by area alone', () => {
    const w = makeWorld({ boss: 'guard', crystals: 1 });
    w.crystals = [{ x: 30 * TILE, y: 15 * TILE }];
    w.capturable = 1;
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 5], [LEFT, 5]]);
    assert.equal(w.status, 'play');
});

test('nothing moves once a level is won', () => {
    const w = makeWorld();
    addEnemy(w, 'normal', 30, 20);
    w.status = 'won';
    const where = () => JSON.stringify([w.player, ...w.enemies].map(o => [o.x, o.y]));
    w.enemies[0].vx = 100;
    const before = where();
    w.steer(DOWN);
    w.step(0.05);
    assert.equal(where(), before);
});

test('blitz: death costs time, captures return it, zero ends the run', () => {
    const w = makeWorld({}, { timeLeft: 30, mode: 'blitz' });
    w._hurt('enemy');
    assert.equal(w.timeLeft, 22);
    assert.equal(w.lives, 3);
    addEnemy(w, 'normal', 30, 20);
    placePlayer(w, 5, 0);
    const t0 = w.timeLeft + w.time;
    walk(w, [[DOWN, 5], [LEFT, 5]]);
    assert.ok(w.timeLeft + w.time > t0);
    w.timeLeft = 0.01;
    w.step(0.05);
    assert.equal(w.status, 'over');
});

test('caging a boss does not kill it, win the level or collect far cores', () => {
    const w = makeWorld({ boss: 'guard', crystals: 1 });
    w.crystals = [{ x: 30.5 * TILE, y: 20.5 * TILE }];
    addEnemy(w, 'normal', 30, 10);
    Object.assign(w.boss, { x: 3 * TILE, y: 3 * TILE, vx: 0, vy: 0, speed: 0, attackTimer: Infinity });
    placePlayer(w, 6, 0);
    walk(w, [[DOWN, 6], [LEFT, 6]]);
    assert.equal(w.status, 'play');
    assert.ok(w.boss);
    assert.equal(w.crystals.length, 1);
    assert.ok(types(w).includes('breakOut'));
    assert.ok(!w._boxHitsLand(w.boss.x, w.boss.y, w.boss.half));
});

test('each boss attacks in its own way', () => {
    const attack = (kind, times) => {
        const w = makeWorld({ boss: kind, crystals: 2 });
        for (let i = 0; i < times; i++) { w.shots = []; w.boss.attackTimer = 0; w._bossAttack(w.boss, 0.001); }
        return w;
    };
    assert.ok(attack('guard', 1).shots.length >= 4);
    assert.ok(attack('eroder', 1).shots.every(s => s.eats));
    assert.equal(attack('king', 1).beams.length, 2);
    const w = attack('splitter', 1), before = w.enemies.length;
    w._takeCrystal(w.crystals[0]);
    assert.equal(w.enemies.length, before + 1);
});

test('a beam warns first, then breaks a trail that crosses it, and spares land', () => {
    const w = makeWorld();
    placePlayer(w, 5, 0);
    w.beams = [{ vertical: false, at: 3.5 * TILE, state: 'warn', timer: 0.5 }];
    walk(w, [[DOWN, 5]]);
    assert.equal(w.deaths, 0);
    w.beams[0].timer = 0;
    w.step(1 / 60);
    assert.equal(w.deaths, 1);
    w.grace = 0;
    w.beams = [{ vertical: false, at: 0.5 * TILE, state: 'fire', timer: 0.5 }];
    w.step(1 / 60);
    assert.equal(w.deaths, 1);
});

test('a vent warns before it fires, and enclosing it seals it', () => {
    const w = makeWorld();
    addEnemy(w, 'normal', 30, 20);
    w.vents = [{ x: 2.5 * TILE, y: 2.5 * TILE, state: 'rest', timer: 0.01 }];
    w.step(1 / 60);
    assert.equal(w.vents[0].state, 'warn');
    w.vents[0].timer = 99;
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 5], [LEFT, 5]]);
    assert.equal(w.vents.length, 0);
    assert.equal(w.tally.vents, 1);
});

test('on ice the player keeps sliding, and never gets stuck there', () => {
    const w = makeWorld();
    addEnemy(w, 'normal', 30, 20);
    for (let y = 2; y < 6; y++) w.ice[5][y] = 1;
    placePlayer(w, 5, 0);
    w.steer(DOWN);
    while (w.player.y < 3 * TILE) w.step(1 / 60);
    w.steer(RIGHT);
    while (w.player.y < 5 * TILE) w.step(1 / 60);
    assert.equal(w.player.x, 5 * TILE);
    for (let i = 0; i < 20; i++) w.step(1 / 60);
    assert.ok(w.player.x > 5 * TILE);
});

test('gates move enemies to their twin until one side is captured', () => {
    const w = makeWorld();
    const e = addEnemy(w, 'normal', 10, 10, 100, 0);
    addEnemy(w, 'normal', 20, 25);
    w.gates = [{ x: 10.5 * TILE, y: 10.5 * TILE }, { x: 30.5 * TILE, y: 20.5 * TILE }];
    w.step(1 / 60);
    assert.ok(e.x > 29 * TILE);
    w.gates[0] = { x: 2.5 * TILE, y: 2.5 * TILE };
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 5], [LEFT, 5]]);
    assert.equal(w.gates.length, 0);
});

test('the lesson goes capture, still enemy, moving enemy, powerup, full level', () => {
    const w = new World({ def: Core.campaignLevel(1), lesson: true });
    assert.equal(w.enemies.length, 0);
    const loop = x => { placePlayer(w, x, 0); walk(w, [[DOWN, 4], [LEFT, 4], [UP, 4]]); };
    loop(6);
    assert.equal(w.lesson, 1);
    assert.equal(w.status, 'play');
    Object.assign(w.enemies[0], { x: 610, y: 410 });
    for (let i = 0; i < 30; i++) w.step(1 / 60);
    assert.equal(w.enemies[0].x, 610);
    loop(14);
    assert.equal(w.lesson, 2);
    assert.ok(Math.abs(Math.hypot(w.enemies[0].vx, w.enemies[0].vy) - w.enemies[0].speed) < 1e-6);
    Object.assign(w.enemies[0], { x: 610, y: 410 });
    loop(22);
    assert.equal(w.lesson, 3);
    w._take(w.items[0]);
    assert.equal(w.lesson, 4);
    assert.equal(w.enemies.length, 2);
});

test('curling up inside our own trail sends the player home instead of trapping them', () => {
    const w = new World({ def: Core.campaignLevel(1), lesson: true });
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 6], [RIGHT, 2], [UP, 2], [LEFT, 1], [DOWN, 1]]);
    const out = () => w.events.some(e => e.type === 'retreat');
    for (const dir of [UP, DOWN, LEFT, RIGHT]) for (let i = 0; i < 20 && !out(); i++) { w.steer(dir); w.step(1 / 240); }
    assert.ok(out());
    assert.equal(w.deaths, 0);
    assert.equal(w.trailLen, 0);
    assert.equal(w.tile(Math.round(w.player.x / TILE), Math.round(w.player.y / TILE)), LAND);
});

test('a boss breaking out never removes the tile the player is landing on', () => {
    const w = makeWorld({ boss: 'guard', crystals: 1 });
    w.crystals = [{ x: 30.5 * TILE, y: 20.5 * TILE }];
    for (let x = 1; x < 8; x++) for (let y = 1; y < 3; y++) w.grid[x][y] = LAND;
    Object.assign(w.boss, { x: 3 * TILE, y: 5 * TILE, vx: 0, vy: 0, speed: 0, attackTimer: Infinity });
    placePlayer(w, 0, 8);
    walk(w, [[RIGHT, 6], [UP, 5]]);
    w.steer(UP);
    for (let i = 0; i < 30 && !w.events.some(e => e.type === 'breakOut'); i++) w.step(1 / 240);
    assert.ok(types(w).includes('breakOut'));
    const p = w.player;
    assert.equal(w.grid[p.tx / TILE][p.ty / TILE], LAND);
});

test('a near miss needs an approach and an escape, and pays once', () => {
    const w = makeWorld();
    placePlayer(w, 5, 0);
    walk(w, [[DOWN, 3]]);
    const e = addEnemy(w, 'normal', 7, 4);
    Object.assign(e, { x: 5.5 * TILE + 26, y: 3.5 * TILE });
    for (let i = 0; i < 600; i++) w.step(1 / 60);
    assert.equal(w.tally.near, 0, 'standing next to a still enemy');
    e.vx = 120;
    w.step(1 / 60);
    assert.equal(w.tally.near, 0, 'still close');
    for (let i = 0; i < 30; i++) w.step(1 / 60);
    assert.equal(w.tally.near, 0, 'it passed by without the player doing anything');
    Object.assign(e, { x: 5.5 * TILE + 26, y: 3.5 * TILE, vx: 0, vy: -1 });
    w.step(1 / 60);
    e.vy = -120;
    w.steer(DOWN);
    for (let i = 0; i < 40; i++) w.step(1 / 60);
    assert.equal(w.deaths, 0);
    assert.equal(w.tally.near, 1);
});

test('huge captures cannot end the lesson before every step was shown', () => {
    const w = new World({ def: Core.campaignLevel(1), lesson: true, seed: 7 });
    for (const step of [1, 2, 3]) {
        const e = w.enemies[0];
        if (e) Object.assign(e, { x: 30, y: 15 * TILE, vx: 0, vy: 0 });
        placePlayer(w, e ? 4 : 35, 0);
        walk(w, [[DOWN, 29]]);
        assert.equal(w.lesson, step);
        assert.equal(w.status, 'play');
        assert.ok(w.percent < 50);
        const p = w.player;
        assert.equal(w.tile(Math.round(p.x / TILE), Math.round(p.y / TILE)), LAND);
    }
});

test('crystals, hazards and powerups never share a spot', () => {
    for (let n = 1; n <= 40; n++) for (let seed = 0; seed < 40; seed++) {
        const w = new World({ def: Core.campaignLevel(n), seed });
        w._spawnItem();
        const all = [...w.crystals, ...w.vents, ...w.gates, ...w.items];
        all.forEach((a, i) => all.slice(i + 1).forEach(b =>
            assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 1.5 * TILE, `level ${n} seed ${seed}`)));
    }
});

function play(w, legs) {
    for (const [dir, ticks] of legs) for (let i = 0; i < ticks; i++) { w.steer(dir); w.step(1 / 120); }
}

test('repeating the lesson cannot be used to farm points', () => {
    const w = new World({ def: Core.campaignLevel(1), seed: 8, lesson: true, stopOnLand: true });
    play(w, [[RIGHT, 181], [DOWN, 9]]);
    for (let i = 0; i < 6; i++) play(w, [[i % 2 ? UP : DOWN, 280]]);
    assert.ok(w.practice());
    assert.equal(w.score, 0);
    assert.equal(w.combo, 1);
});

test('giving up a closed trail never costs a life on arrival', () => {
    const w = new World({ def: Core.campaignLevel(6), seed: 52 });
    play(w, [[DOWN, 281], [RIGHT, 200], [UP, 50], [RIGHT, 20], [DOWN, 20], [LEFT, 10], [UP, 19]]);
    const seen = types(w);
    assert.ok(seen.includes('retreat'));
    assert.ok(!seen.includes('death'));
    assert.ok(w.grace > 0);
});

test('near misses cannot be collected by waiting on a short trail', () => {
    const w = new World({ def: Core.campaignLevel(14), seed: 124 });
    play(w, [[RIGHT, 181], [DOWN, 10], [UP, 9], [NONE, 120 * 60]]);
    assert.equal(w.tally.near, 0);
});

test('missions are judged on what happened in the level', () => {
    for (let n = 1; n <= Core.CAMPAIGN_LEVELS; n++) {
        const w = new World({ def: Core.campaignLevel(n), seed: n });
        const [kind, amount] = w.def.mission;
        assert.equal(w.missionDone(), kind === 'noItems', 'level ' + n);
        if (kind === 'noItems') w.tally.items = 1; else w.tally[kind] = amount || w.def.crystals;
        assert.equal(w.missionDone(), kind !== 'noItems', 'level ' + n);
        if (kind === 'vents') assert.ok(w.vents.length >= amount);
        if (kind === 'gates') assert.ok(w.gates.length >= amount * 2);
        if (kind === 'trap') assert.ok(w.enemies.filter(e => e.type !== 'crawler').length > amount);
    }
});

test('fuzz: bots play every level without breaking an invariant', () => {
    let captures = 0, wins = 0;
    for (let n = 1; n <= 40; n++) {
        const w = new World({ def: Core.campaignLevel(n), seed: n, lives: 1e9 });
        const bot = new Bot(n);
        for (let i = 0; i < 60 * 120 && w.status === 'play'; i++) {
            bot.drive(w, 1 / 60);
            w.step(1 / 60);
            for (const ev of w.drain()) {
                if (ev.type === 'capture') captures++;
                if (ev.type === 'won') wins++;
            }
            const gx = Math.round(w.player.x / TILE), gy = Math.round(w.player.y / TILE);
            assert.ok(gx >= 0 && gy >= 0 && gx < COLS && gy < ROWS);
            const p = w.player;
            if (p.moving) assert.notEqual(w.grid[p.tx / TILE][p.ty / TILE], EMPTY, `level ${n}: moving into the void without a trail`);
            for (const e of w.enemies) {
                assert.ok(Number.isFinite(e.x + e.y), `level ${n}: ${e.type} is NaN`);
                const t = w.tile(Math.floor(e.x / TILE), Math.floor(e.y / TILE));
                if (e.type === 'crawler') continue;
                assert.notEqual(t, LAND, `level ${n}: ${e.type} is inside land`);
            }
            assert.ok(w.percent >= 0 && w.percent <= 100);
            let trail = 0;
            for (const col of w.grid) for (const v of col) if (v === TRAIL) trail++;
            assert.equal(trail, w.trailLen, `level ${n}: trail count drifted`);
        }
    }
    assert.ok(captures > 200, `bots only made ${captures} captures`);
    assert.ok(wins > 5, `bots only won ${wins} levels`);
});
