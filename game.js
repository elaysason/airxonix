/*
 * game.js — everything around the simulation: the frame loop, input, menus, HUD,
 * saved profile, and turning core.js events into sound, particles and text.
 *
 * The rules live in core.js; this file never decides what a capture or a hit is.
 */
'use strict';

const { World, Bot, TILE, NONE, GOAL, CAMPAIGN_LEVELS, LEVELS_PER_SECTOR, DAILY_STAGES, BLITZ_TIME, COMBO_WINDOW } = Core;
const $ = id => document.getElementById(id);

// ---- text ----------------------------------------------------------------

const SECTOR_NAMES = ['הרשת', 'הכור', 'הקרח', 'הריק'];
const SECTOR_ACCENTS = ['#00f3ff', '#ff8a3c', '#9beeff', '#c77dff'];

const ENEMY_INFO = {
    normal:    { label: 'אויב',        desc: 'רגיל',                        color: '#ffaa00' },
    fast:      { label: 'מהיר',        desc: 'מהיר במיוחד',                 color: '#00ffff' },
    destroyer: { label: 'הורס',        desc: 'מוחק שטח',                    color: '#ff3333' },
    homing:    { label: 'נעול בפנים',  desc: 'עוקב אחריכם',                 color: '#b44dff' },
    bouncer:   { label: 'מטורף',       desc: 'בלתי צפוי',                   color: '#00ff66' },
    crawler:   { label: 'זחל',         desc: 'הולך על שטח כבוש',            color: '#ffffff' },
    boss:      { label: 'הבוס',        desc: 'הקיפו את הליבות הזהובות',     color: '#ff2a6d' }
};
const BOSS_INFO = {
    guard:    { label: 'השומר',    desc: 'יורה לכל הכיוונים. שטח כבוש הוא מחסה' },
    eroder:   { label: 'הכורסם',   desc: 'היריות שלו אוכלות שטח כבוש' },
    splitter: { label: 'המתפצל',   desc: 'כשליבות נופלות, עד שני אויבים משתחררים ממנו' },
    king:     { label: 'מלך הריק', desc: 'קורות אור חוצות את הלוח. צאו מהקו המהבהב' }
};
// The rule each sector adds to the board.
const RULE_INFO = {
    vents: 'פתחים מהבהבים מתפרצים. התרחקו, או הקיפו אותם כדי לאטום',
    ice: 'על קרח מחליקים ישר, בלי לפנות ובלי לעצור',
    gates: 'אויבים קופצים בין שני שערים. כבשו אחד כדי לסגור את שניהם'
};
const LESSON = [
    'צאו מהגבול, ציירו שובל וחזרו לגבול. מה שהקפתם הופך לשלכם.',
    'יפה! עכשיו יש אויב. הצד שבו הוא נמצא נשאר פתוח. כבשו עוד שטח.',
    'האויב זז. אם הוא נוגע בשובל לפני שחזרתם, אתם מאבדים חיים. כבשו שוב.',
    'הריבוע הירוק הוא בונוס: מגן ל-5 שניות. עברו עליו או הקיפו אותו.',
    'זהו, אתם יודעים לשחק. כבשו 80% מהלוח כדי לנצח.'
];
const MISSION_TEXT = {
    combo: n => `הגיעו למכפיל ${ltr('×' + n)}`,
    gems: () => 'אספו את כל הגבישים',
    trap: n => n === 1 ? 'לכדו אויב בכיס קטן' : `לכדו ${n} אויבים בכיסים קטנים`,
    big: n => `כבשו ${n} משבצות במכה אחת`,
    vents: n => `אטמו ${n} פתחים`,
    gates: () => 'סגרו זוג שערים',
    near: n => `התחמקו ברגע האחרון ${n} פעמים`,
    noItems: () => 'סיימו בלי לאסוף בונוסים'
};
const ITEM_INFO = {
    shield: { label: 'מגן',     desc: '5 שניות של חסינות, גם לשובל',         color: '#00ff94' },
    speed:  { label: 'מהירות',  desc: '7 שניות של תנועה מהירה',              color: '#ff5cff' },
    freeze: { label: 'הקפאה',   desc: 'האויבים קופאים ל-4 שניות ולא פוגעים', color: '#7fd4ff' },
    nova:   { label: 'פצצה',    desc: 'משמידה את האויב הקרוב',               color: '#ff8a00' },
    life:   { label: 'חיים',    desc: 'עוד ניסיון אחד',                      color: '#ff3b6b' }
};
const DEATH_REASONS = {
    trail: 'אויב פגע בשובל שלכם. חזרו לשטח כבוש לפני שהם נוגעים בו.',
    enemy: 'אויב נגע בכם. הישארו על הגבול או שמרו מרחק.',
    crawler: 'זחל תפס אתכם. הוא הולך על שטח כבוש, אז גם שם צריך לזוז.',
    shot: 'ירייה של הבוס פגעה בכם. שטח כבוש חוסם יריות.',
    vent: 'פתח התפרץ עליכם או על השובל. כשהעיגול מהבהב, מתרחקים.',
    beam: 'קורת אור חתכה אתכם או את השובל. שטח כבוש מגן עליכם.',
    time: 'נגמר הזמן!'
};
// Funny Hebrew celebration lines shown on a big capture (picked at random).
const BIG_CAPTURE_PHRASES = [
    'אלוף העולם!', 'וואו איזה כיבוש', 'חיה רעה', 'סחתן עליך', 'מלך המסך', 'כפרה עליך',
    'אין עליך בעולם', 'תותח על', 'לא יאומן כי יסופר', 'נשק לא קונבנציונלי', 'פשוט חיה'
];
const ACHIEVEMENTS = {
    first:    ['צעד ראשון', 'כבשו שטח בפעם הראשונה'],
    big:      ['נתח רציני', 'כבשו 200 משבצות במכה אחת'],
    combo:    ['על הגל', 'הגיעו למכפיל \u2066×5\u2069'],
    trap:     ['מלכודת', 'סגרו אויב בכיס קטן והשמידו אותו'],
    hunter:   ['ציידים', 'לכדו 25 אויבים'],
    near:     ['עצבי ברזל', 'התחמקו ברגע האחרון 50 פעמים'],
    gems:     ['אספנים', 'אספו 30 גבישים'],
    perfect:  ['מושלם', 'סיימו שלב עם שלושה כוכבים'],
    boss:     ['קוטלי ענקים', 'הביסו בוס'],
    flawless: ['בלי שריטה', 'הביסו בוס בלי להיפגע'],
    blitz:    ['בזק', 'צברו 10,000 נקודות בבליץ'],
    daily:    ['שגרה יומית', 'השלימו אתגר יומי'],
    missions: ['סוכנים', 'השלימו 10 משימות שלב'],
    finish:   ['סוף הדרך', `סיימו את שלב ${CAMPAIGN_LEVELS}`]
};

// ---- profile -------------------------------------------------------------

const PROFILE_KEY = 'airxonix_profile';
const LEGACY_SCORE_KEY = 'airxonix_highscore';

const profile = {
    best: { score: 0, level: 1 },
    unlocked: 1,
    stars: {},
    missions: {},
    seen: {},       // enemies and board features already explained
    blitzBest: 0,
    daily: { date: 0, best: 0 },
    awards: {},
    stats: { captures: 0, tiles: 0, traps: 0, near: 0, gems: 0, deaths: 0, seconds: 0 },
    settings: {
        music: 50, sfx: 80, quality: 'auto',
        motion: !matchMedia('(prefers-reduced-motion: reduce)').matches
    }
};

// Copy saved values over the defaults, skipping anything of the wrong type, so a
// damaged profile can never break the game.
function mergeSaved(into, saved) {
    if (!saved || typeof saved !== 'object') return;
    for (const key of Object.keys(saved)) {
        const value = saved[key], base = into[key];
        if (base !== null && typeof base === 'object') mergeSaved(base, value);
        else if (typeof value === 'number' ? Number.isFinite(value) && value >= 0 : typeof value === typeof base) {
            if (base === undefined || typeof base === typeof value) into[key] = value;
        }
    }
}

function loadProfile() {
    try {
        const saved = JSON.parse(localStorage.getItem(PROFILE_KEY));
        if (saved) {
            mergeSaved(profile, saved);
            const s = profile.settings;
            s.music = Math.min(100, s.music);
            s.sfx = Math.min(100, s.sfx);
            if (!['auto', 'high', 'medium', 'low'].includes(s.quality)) s.quality = 'auto';
            profile.unlocked = Math.max(1, Math.floor(profile.unlocked));
            if (profile.stars[CAMPAIGN_LEVELS]) profile.unlocked = Math.max(profile.unlocked, CAMPAIGN_LEVELS + 1);
            for (const n in profile.stars) profile.stars[n] = Math.min(3, Math.floor(Number(profile.stars[n]) || 0));
            return;
        }
        // First run of this version: carry over the old high score.
        const old = JSON.parse(localStorage.getItem(LEGACY_SCORE_KEY));
        if (old) {
            profile.best = { score: Number(old.score) || 0, level: Number(old.level) || 1 };
            profile.unlocked = Math.max(1, Math.min(CAMPAIGN_LEVELS, Math.floor(profile.best.level)));
        }
    } catch (e) { /* storage unavailable or corrupt: start fresh */ }
}

function saveProfile() {
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(profile)); } catch (e) { /* private mode */ }
}

function award(id) {
    if (profile.awards[id]) return;
    profile.awards[id] = 1;
    saveProfile();
    GameAudio.play('achievement');
    const el = document.createElement('div');
    el.className = 'toast';
    const title = document.createElement('b');
    title.textContent = ACHIEVEMENTS[id][0];
    const desc = document.createElement('span');
    desc.textContent = ACHIEVEMENTS[id][1];
    el.append(title, desc);
    $('toasts').append(el);
    setTimeout(() => el.remove(), 4200);
}

// ---- game state ----------------------------------------------------------

// menu:   demo board behind the menus      play:   simulation running
// pause:  frozen by the player             ending: celebrating / dying, no input
// end:    results dialog is open
let state = 'menu';
let world = null;
let run = null;          // the current run: mode, level, and what carries between levels
let bot = null;          // drives the demo board
let hold = 0;            // seconds the simulation is briefly held (intro, death)
let pending = null;      // { t, fn }: next scripted step, on game time
let demoSeed = Date.now() % 100000;

function after(seconds, fn) { pending = { t: seconds, fn: fn }; }

function todaySeed() {
    const d = new Date();
    return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

function startDemo() {
    demoSeed++;
    const def = Core.campaignLevel([3, 7, 13, 18][demoSeed % 4]);
    world = new World({ def: def, seed: demoSeed, lives: 1e6 });
    bot = new Bot(demoSeed);
    Render3D.setWorld(world, true);
    setAccent(def.sector);
    GameAudio.setSector(def.sector);
}

function openMenu() {
    state = 'menu';
    run = pending = null;
    hold = 0;
    clearFx();
    setCoach(-1);
    startDemo();
    showScreen('menu');
}

function startRun(mode, level, lesson) {
    run = {
        mode: mode, level: level || 1, score: 0, lives: 3,
        timeLeft: mode === 'blitz' ? BLITZ_TIME : undefined,
        seed: mode === 'daily' ? todaySeed() : Date.now() % 1e9
    };
    run.lesson = !!lesson || (mode === 'campaign' && run.level === 1 && !profile.stars[1]);
    startLevel();
}

function startLevel() {
    const def = run.mode === 'campaign' ? Core.campaignLevel(run.level)
        : run.mode === 'daily' ? Core.dailyLevel(run.seed, run.level)
        : Core.blitzLevel(run.level, run.seed);
    world = new World({
        def: def, mode: run.mode, score: run.score, lives: run.lives,
        timeLeft: run.timeLeft, seed: run.seed + run.level, lesson: run.lesson && run.level === 1
    });
    bot = pending = null;
    state = 'play';
    clearInput();
    clearFx();
    showScreen(null);
    Render3D.setWorld(world);
    setAccent(def.sector);
    GameAudio.setSector(def.sector);
    GameAudio.startMusic();
    buildLegend();

    const title = run.mode === 'blitz' ? `זירה ${run.level}`
        : run.mode === 'daily' ? `אתגר יומי ${run.level}/${DAILY_STAGES}` : `שלב ${run.level}`;
    const boss = BOSS_INFO[def.boss];
    const goal = boss ? `הקיפו את הליבות הזהובות. ${boss.desc}`
        : def.rule ? RULE_INFO[def.rule] : `${SECTOR_NAMES[def.sector]} · כבשו ${GOAL}% מהשטח`;
    const news = boss || (def.rule && !profile.seen[def.rule]);
    if (def.rule) profile.seen[def.rule] = 1;
    setCoach(world.lesson);
    if (world.lesson < 0) showBanner(boss ? `${title}: ${boss.label}` : title, goal, news ? 'long' : '');
    hold = world.lesson >= 0 || (run.mode === 'blitz' && run.level > 1) ? 0.4 : news ? 2.2 : 1.1;
    const mission = $('mission');
    mission.hidden = !def.mission || world.lesson >= 0;
    if (def.mission) mission.textContent = 'משימה: ' + missionText(def);
    queueIntros();
    if (!document.hasFocus()) pauseGame(); // e.g. the next blitz arena came up in the background
}

const missionText = def => MISSION_TEXT[def.mission[0]](def.mission[1]);

function pauseGame() {
    if (state !== 'play') return;
    state = 'pause';
    clearInput();
    showScreen('pause');
}

function resumeGame() {
    if (state !== 'pause') return;
    state = 'play';
    clearInput();
    showScreen(null);
}

function finishLevel() {
    const sum = world.finish();
    Render3D.ripple(sum.cells, world.player.x, world.player.y);
    for (const e of sum.enemies) {
        Render3D.burst(e.x, e.y, ENEMY_INFO[e.type].color, 24, 200);
        Render3D.shockwave(e.x, e.y, ENEMY_INFO[e.type].color, 60);
    }
    GameAudio.play('won');
    state = 'ending';
    run.score = world.score;
    run.lives = world.lives;
    profile.stats.seconds += Math.round(world.time);

    if (run.mode === 'blitz') {
        run.timeLeft = Math.min(BLITZ_TIME, world.timeLeft + 10);
        saveProfile();
        after(1.1, nextLevel);
        return;
    }

    const mission = world.missionDone();
    setCoach(-1);
    const stars = world.stars();
    if (stars === 3) award('perfect');
    if (world.def.boss) {
        award('boss');
        if (!world.deaths) award('flawless');
    }
    if (run.mode === 'campaign') {
        profile.stars[run.level] = Math.max(profile.stars[run.level] || 0, stars);
        profile.unlocked = Math.max(profile.unlocked, run.level + 1);
        if (mission) {
            profile.missions[run.level] = 1;
            if (Object.keys(profile.missions).length >= 10) award('missions');
        }
        if (run.level === CAMPAIGN_LEVELS) award('finish');
    }
    const lastDaily = run.mode === 'daily' && run.level === DAILY_STAGES;
    if (lastDaily) award('daily');
    const record = recordScore();
    after(1.5, () => showEnd({
        win: true, stars: stars, record: record,
        title: lastDaily ? 'האתגר הושלם!' : run.level === CAMPAIGN_LEVELS && run.mode === 'campaign' ? 'ניצחתם את המשחק!' : 'השלב הושלם!',
        text: run.level === CAMPAIGN_LEVELS && run.mode === 'campaign' ? 'מכאן והלאה: שלבים אינסופיים.' : '',
        rows: [
            ['זמן', `${formatTime(world.time)} / ${formatTime(world.def.par)}`],
            ['בונוס זמן', `+${sum.timeBonus}`],
            ['ללא פגיעות', `+${sum.cleanBonus}`],
            ['ניקוד', world.score],
            ...(mission === null ? [] : [['משימה: ' + missionText(world.def), mission ? '◆' : '◇']])
        ],
        next: lastDaily ? null : nextLevel
    }));
}

function nextLevel() {
    run.level++;
    run.lives = Math.max(3, run.lives); // a bad level does not doom the next one
    startLevel();
}

function gameOver(reason) {
    state = 'ending';
    setCoach(-1);
    run.score = world.score;
    profile.stats.seconds += Math.round(world.time);
    if (run.mode === 'blitz' && run.score >= 10000) award('blitz');
    const record = recordScore();
    GameAudio.play('over');
    after(1.1, () => showEnd({
        win: false, stars: 0, record: record,
        title: reason === 'time' ? 'נגמר הזמן!' : 'המשחק נגמר',
        text: reason === 'time' ? '' : DEATH_REASONS[reason],
        rows: [['ניקוד סופי', world.score], ['שיא', bestFor(run.mode)]],
        next: null
    }));
}

function bestFor(mode) {
    if (mode === 'blitz') return profile.blitzBest;
    if (mode === 'daily') return profile.daily.date === todaySeed() ? profile.daily.best : 0;
    return profile.best.score;
}

// Store the run's score if it beats the mode's record. True on a new record.
function recordScore() {
    const better = run.score > bestFor(run.mode);
    if (better) {
        if (run.mode === 'blitz') profile.blitzBest = run.score;
        else if (run.mode === 'daily') profile.daily = { date: run.seed, best: run.score };
        else profile.best.score = run.score;
    }
    if (run.mode === 'campaign') profile.best.level = Math.max(profile.best.level, run.level);
    saveProfile();
    return better;
}

// ---- simulation events -> juice -------------------------------------------

const pickPhrase = () => BIG_CAPTURE_PHRASES[Math.floor(Math.random() * BIG_CAPTURE_PHRASES.length)];

const ON = {
    spawn() { queueIntros(); buildLegend(); },
    lesson(e) {
        GameAudio.play('lesson');
        setCoach(e.step);
        queueIntros();
        buildLegend();
    },
    vent(e) {
        if (e.state === 'warn') GameAudio.play('ventWarn');
        if (e.state === 'fire') { GameAudio.play('ventFire'); Render3D.shockwave(e.x, e.y, '#ff8a3c', Core.VENT.radius * 1.3); }
    },
    warp(e) {
        GameAudio.play('warp');
        Render3D.shockwave(e.x, e.y, '#ffffff', 26);
        Render3D.shockwave(e.toX, e.toY, '#ffffff', 40);
    },
    seal(e) {
        GameAudio.play('seal');
        Render3D.shockwave(e.x, e.y, '#ffffff', 80);
        floatText(e.x, e.y, `${e.what === 'vents' ? 'נאטם' : 'השער נסגר'} ${ltr('+' + e.points)}`, '#ffffff');
    },
    breakOut(e) {
        GameAudio.play('bossHit');
        Render3D.shockwave(e.x, e.y, Render3D.bossColor(world.def.boss), 130);
        Render3D.shake(250, 0.014);
        floatText(e.x, e.y - 20, 'הבוס פרץ החוצה! רק ליבות פוגעות בו', '#ffd84a', 'intro');
    },
    retreat(e) {
        GameAudio.play('effectEnd');
        Render3D.burst(e.x, e.y, '#ff00ff', 20, 120);
        floatText(e.x, e.y - 20, 'השובל נסגר עליכם. חזרתם לגבול', '#ff9cff', 'intro');
    },
    reopen(e) { floatText(e.x, e.y, 'הלוח נפתח מחדש להמשך ההדרכה', '#edff21', 'intro'); },
    beamWarn() { GameAudio.play('bossCharge'); },
    beam() { GameAudio.play('beam'); Render3D.shake(160, 0.008); },
    trail() { GameAudio.play('trail'); },
    capture(e) {
        const s = profile.stats;
        s.captures++;
        if (!world.practice()) s.tiles += e.filled;
        GameAudio.play('capture', e);
        if (!e.filled) return;
        award('first');
        if (e.points) floatText(e.x, e.y, ltr('+' + e.points), '#7dffb0');
        if (e.filled >= 200 && !world.practice()) award('big');
        if (e.combo >= Core.COMBO_MAX) award('combo');
        Render3D.shockwave(e.x, e.y, Render3D.landColor(), 40 + Math.min(200, e.filled));
        for (let i = 0; i < Math.min(30, e.filled); i++) {
            const c = e.cells[Math.floor(Math.random() * e.cells.length)];
            Render3D.burst((c.x + 0.5) * TILE, (c.y + 0.5) * TILE, Render3D.landColor(), 2, 70);
        }
        if (e.risk) floatText(e.x, e.y + 24, `שובל ארוך! ${ltr('+' + e.risk)}`, '#ff9cff');
        if (e.combo > 1) floatText(e.x, e.y - 26, `קומבו ${ltr('×' + e.combo)}`, '#ffd84a');
        if (e.big) {
            Render3D.flash(300, 0.015);
            Render3D.shake(100, 0.01);
            igniteObjectiveBar();
            shout(pickPhrase());
        }
    },
    kill(e) {
        const color = ENEMY_INFO[e.enemy].color;
        const boss = e.enemy === 'boss';
        GameAudio.play('kill');
        buildLegend();
        Render3D.burst(e.x, e.y, color, boss ? 160 : 45, boss ? 380 : 230);
        Render3D.shockwave(e.x, e.y, color, boss ? 320 : 100);
        Render3D.shake(boss ? 500 : 180, boss ? 0.02 : 0.012);
        floatText(e.x, e.y, (e.cause === 'trap' ? 'נלכד! ' : e.cause === 'nova' ? 'פוצץ! ' : '') + (e.points ? ltr('+' + e.points) : ''), color);
        if (e.cause === 'trap' && e.points) {
            award('trap');
            if (++profile.stats.traps >= 25) award('hunter');
        }
    },
    crystal(e) {
        GameAudio.play('crystal');
        Render3D.burst(e.x, e.y, '#ffffff', 26, 160);
        floatText(e.x, e.y, ltr('+' + e.points), '#c8fdff');
        if (++profile.stats.gems >= 30) award('gems');
    },
    near(e) {
        GameAudio.play('near');
        floatText(e.x, e.y - 14, `בשיניים! ${ltr('+' + e.points)}`, '#ffffff');
        if (++profile.stats.near >= 50) award('near');
    },
    pickup(e) {
        const info = ITEM_INFO[e.item];
        GameAudio.play('pickup');
        Render3D.burst(e.x, e.y, info.color, 30, 170);
        Render3D.shockwave(e.x, e.y, info.color, 70);
        floatText(e.x, e.y - 20, `${info.label} — ${info.desc}`, info.color, 'intro');
    },
    effectEnd() { GameAudio.play('effectEnd'); },
    bite(e) {
        GameAudio.play('bite');
        Render3D.burst(e.x, e.y, ENEMY_INFO.destroyer.color, 5, 90);
    },
    bossCharge() { GameAudio.play('bossCharge'); },
    bossShoot(e) {
        GameAudio.play('bossShoot');
        Render3D.shockwave(e.x, e.y, ENEMY_INFO.boss.color, 70);
    },
    bossHit(e) {
        GameAudio.play('bossHit');
        Render3D.shockwave(e.x, e.y, '#ffd84a', 120);
        Render3D.shake(220, 0.014);
    },
    death(e) {
        profile.stats.deaths++;
        GameAudio.play('death');
        Render3D.burst(e.x, e.y, '#ff5a2a', 70, 280);
        Render3D.shockwave(e.x, e.y, '#ff3b3b', 140);
        Render3D.shake(320, 0.02);
        if (navigator.vibrate) navigator.vibrate(120);
        clearInput();
        hold = 0.6;
        if (e.lives > 0 && world.timeLeft === null) showBanner('נפגעתם', DEATH_REASONS[e.reason], 'bad');
        else if (world.timeLeft !== null) floatText(e.x, e.y, ltr('-8') + ' שניות', '#ff6b6b');
    },
    over(e) { gameOver(e.reason); },
    won() { finishLevel(); }
};

function handleEvents() {
    for (const e of world.drain()) {
        // The demo board behind the menu only shows its captures.
        if (e.type === 'capture') Render3D.ripple(e.cells, e.x, e.y);
        if (state !== 'menu' && ON[e.type]) ON[e.type](e);
    }
}

// ---- floating text over the board ------------------------------------------

function clearFx() { $('fx').textContent = ''; itemTags.clear(); intros = []; intro = null; $('banner').className = ''; }

// Keeps the sign on the correct side of a number inside right-to-left text.
const ltr = s => `\u2066${s}\u2069`;

function floatText(x, y, text, color, kind) {
    const at = Render3D.projectToScreen(x, y);
    const el = document.createElement('div');
    el.className = 'float' + (kind ? ' float--' + kind : '');
    el.textContent = text;
    el.style.color = color;
    el.style.top = Math.max(40, Math.min(Core.H - 20, at.y)) + 'px';
    el.onanimationend = () => el.remove();
    $('fx').append(el);
    const half = el.offsetWidth / 2 + 6; // measured, so long captions stay on the board
    el.style.left = Math.max(half, Math.min(Core.W - half, at.x)) + 'px';
}

// New enemies and features are explained one at a time, by a caption that follows
// them, and only the first time a player ever meets them.
let intros = [], intro = null;
function queueIntros() {
    const add = (key, target, text, color) => {
        if (profile.seen[key] || intros.some(i => i.key === key) || (intro && intro.key === key)) return;
        intros.push({ key: key, target: target, text: text, color: color, left: 2.4 });
    };
    for (const e of world.enemies) {
        const info = ENEMY_INFO[e.type];
        if (e.type !== 'boss') add(e.type, e, `${info.label} — ${info.desc}`, info.color);
    }
    const c = world.crystals[0];
    if (c && !world.def.boss) add('crystal', c, `גביש — הקיפו אותו וקבלו ${ltr('+300')}`, '#c8fdff');
}
function updateIntros(dt) {
    const alive = o => world.enemies.includes(o) || world.crystals.includes(o);
    if (intro && ((intro.left -= dt) <= 0 || !alive(intro.target))) { intro.el.remove(); intro = null; }
    while (!intro && intros.length && hold <= 0) {
        const next = intros.shift();
        if (!alive(next.target)) continue;
        intro = next;
        profile.seen[next.key] = 1;
        intro.el = document.createElement('div');
        intro.el.className = 'intro-tag';
        intro.el.textContent = next.text;
        intro.el.style.color = next.color;
        $('fx').append(intro.el);
    }
    if (intro) placeTag(intro.el, intro.target, -40);
}

// Put a caption near a board position, kept fully inside the stage.
function placeTag(el, target, dy) {
    const at = Render3D.projectToScreen(target.x, target.y);
    const half = el.offsetWidth / 2 + 4;
    el.style.left = Math.max(half, Math.min(Core.W - half, at.x)) + 'px';
    el.style.top = Math.max(4, Math.min(Core.H - el.offsetHeight - 4, at.y + dy)) + 'px';
}

function setCoach(step) {
    const el = $('coach');
    el.hidden = step < 0;
    if (step < 0) return;
    el.querySelector('b').textContent = `${step + 1}/${LESSON.length}`;
    el.querySelector('span').textContent = LESSON[step];
    el.classList.toggle('last', step === LESSON.length - 1);
    placeCoach();
}

// Keep the instruction on the half of the board its subject is not in. The gap
// around the middle stops it from flipping back and forth.
function placeCoach() {
    const subject = world.items[0] || world.enemies[0];
    if (!subject) $('coach').classList.remove('top');
    else if (Math.abs(subject.y - Core.H / 2) > 70) $('coach').classList.toggle('top', subject.y > Core.H / 2);
}

function itemIcon(type) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'item-icon' + (Render3D.itemIcons[type].line ? ' item-icon--line' : ''));
    svg.style.color = ITEM_INFO[type].color;
    path.setAttribute('d', Render3D.itemIcons[type].d);
    svg.append(path);
    return svg;
}

// Every powerup on the board carries its name and a bar with the time it has left.
const itemTags = new Map();
function updateItemTags() {
    for (const [item, tag] of itemTags) {
        if (!world.items.includes(item)) { tag.el.remove(); itemTags.delete(item); }
    }
    for (const item of world.items) {
        let tag = itemTags.get(item);
        if (!tag) {
            const el = document.createElement('div');
            tag = { el: el, bar: document.createElement('i') };
            el.className = 'item-tag';
            el.style.color = ITEM_INFO[item.type].color;
            el.append(ITEM_INFO[item.type].label, tag.bar);
            $('fx').append(el);
            itemTags.set(item, tag);
        }
        placeTag(tag.el, item, 21);
        tag.bar.style.width = Math.max(0, Math.min(100, item.ttl / Core.ITEM_TTL * 100)) + '%';
    }
}

function shout(text) {
    const old = $('fx').querySelector('.shout');
    if (old) old.remove();
    const el = document.createElement('div');
    el.className = 'shout';
    el.textContent = text;
    el.onanimationend = () => el.remove();
    $('fx').append(el);
}

function showBanner(title, sub, kind) {
    const el = $('banner');
    el.querySelector('b').textContent = title;
    el.querySelector('span').textContent = sub;
    el.className = '';
    void el.offsetWidth; // restart the CSS animation
    el.className = 'show' + (kind ? ' ' + kind : '');
}

// Briefly turn the objective bar into fire on a big capture.
let igniteTimer = 0;
function igniteObjectiveBar() {
    $('objective-progress').classList.add('on-fire');
    clearTimeout(igniteTimer);
    igniteTimer = setTimeout(() => $('objective-progress').classList.remove('on-fire'), 1200);
}

// ---- HUD -------------------------------------------------------------------

// Only touch the DOM when a value actually changed.
const hudCache = {};
function hud(id, prop, value) {
    const key = id + prop;
    if (hudCache[key] === value) return;
    hudCache[key] = value;
    const el = $(id);
    if (prop === 'text') el.textContent = value;
    else if (prop === 'hidden') el.hidden = value;
    else if (prop === 'width') el.style.width = value + '%';
    else el.classList.toggle(prop, value);
}

function formatTime(s) {
    return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

function updateHud() {
    const w = world, boss = w.def.boss;
    hud('score-text', 'text', w.score.toLocaleString('en-US'));
    hud('level-text', 'text', run.level);

    const total = w.def.crystals, done = boss ? total - (w.boss ? w.boss.hp : 0) : 0;
    hud('objective-label', 'text', boss ? 'ליבות שהושמדו' : 'שטח שנכבש');
    hud('percent-text', 'text', boss ? done : w.percent);
    hud('goal-text', 'text', boss ? ` / ${total}` : ` / ${GOAL}%`);
    hud('objective-progress', 'width', Math.round(boss ? done / total * 100 : Math.min(100, w.percent / GOAL * 100)));

    const blitz = w.timeLeft !== null;
    hud('lives-label', 'text', blitz ? 'זמן' : 'חיים');
    hud('lives-text', 'text', blitz ? Math.ceil(w.timeLeft) : '◆'.repeat(Math.max(0, w.lives)) || '–');
    hud('lives-text', 'low', blitz ? w.timeLeft < 10 : w.lives === 1);
    hud('lives-text', 'icons', !blitz);

    hud('combo-text', 'text', `×${w.combo}`);
    hud('combo-text', 'hot', w.combo > 1);
    hud('combo-bar', 'width', Math.round(w.comboLeft / COMBO_WINDOW * 50) * 2);

    for (const k in w.effects) {
        hud(`fx-${k}`, 'hidden', w.effects[k] <= 0);
        hud(`fx-${k}-time`, 'text', Math.ceil(w.effects[k]));
        hud(`fx-${k}-time`, 'low', w.effects[k] <= 1);
    }

    if (blitz && w.timeLeft < 6 && state === 'play') {
        const s = Math.ceil(w.timeLeft);
        if (s !== updateHud.tick) { updateHud.tick = s; GameAudio.play('tick'); }
    }
}

// The strip under the board names only the enemies on it right now.
function buildLegend() {
    const box = $('legend');
    box.textContent = '';
    for (const type of new Set(world.enemies.map(e => e.type))) {
        const item = document.createElement('span');
        item.className = 'legend-item';
        const dot = document.createElement('i');
        const boss = type === 'boss';
        dot.style.color = boss ? Render3D.bossColor(world.def.boss) : ENEMY_INFO[type].color;
        item.append(dot, boss ? BOSS_INFO[world.def.boss].label : ENEMY_INFO[type].label);
        box.append(item);
    }
}

function setAccent(sector) {
    document.documentElement.style.setProperty('--accent', SECTOR_ACCENTS[sector]);
}

// ---- screens ----------------------------------------------------------------

let screenId = null;
let returnTo = 'menu'; // where the "back" button of a sub-screen leads

function showScreen(id) {
    document.querySelectorAll('.screen').forEach(el => { el.hidden = el.id !== id; });
    screenId = id;
    document.body.dataset.screen = state === 'menu' ? 'menu' : id || 'play'; // hides the HUD over the demo
    if (!id) { if (document.activeElement) document.activeElement.blur(); return; }
    if (id === 'menu' || id === 'pause') returnTo = id;
    if (id === 'menu') renderMenu();
    if (id === 'campaign') renderCampaign();
    if (id === 'awards') renderAwards();
    if (id === 'settings') renderSettings();
    if (id === 'help') $('help-lesson').hidden = state === 'pause'; // would drop the current run
    const first = $(id).querySelector('[data-focus]:not([hidden])') || $(id).querySelector('button:not([hidden]):not(:disabled)');
    if (first) first.focus({ preventScroll: true });
}

function goBack() {
    if (state === 'pause' && screenId === 'pause') resumeGame();
    else if (state === 'pause' || (state === 'menu' && screenId !== 'menu')) showScreen(returnTo);
}

function renderMenu() {
    const next = profile.unlocked;
    $('menu-campaign-sub').textContent = profile.unlocked > 1 ? `המשיכו משלב ${next}` : '20 שלבים, 4 בוסים';
    $('menu-blitz-sub').textContent = profile.blitzBest ? `שיא: ${profile.blitzBest.toLocaleString('en-US')}` : '90 שניות. כל כיבוש מוסיף זמן';
    const today = bestFor('daily');
    $('menu-daily-sub').textContent = today ? `השיא שלכם היום: ${today.toLocaleString('en-US')}` : 'אותן 3 זירות לכולם, כל יום';
    $('menu-best').textContent = profile.best.score
        ? `שיא: ${profile.best.score.toLocaleString('en-US')} · שלב ${profile.best.level}` : 'כבשו 80% מהשטח כדי לנצח';
}

function starText(n) { return '★'.repeat(n) + '☆'.repeat(3 - n); }

function renderCampaign() {
    const box = $('campaign-map');
    box.textContent = '';
    SECTOR_NAMES.forEach((name, s) => {
        const row = document.createElement('div');
        row.className = 'sector';
        row.style.setProperty('--accent', SECTOR_ACCENTS[s]);
        const h = document.createElement('h3');
        h.textContent = name;
        row.append(h);
        for (let i = 1; i <= LEVELS_PER_SECTOR; i++) {
            const n = s * LEVELS_PER_SECTOR + i;
            const open = n <= profile.unlocked;
            const b = document.createElement('button');
            b.className = 'level' + (i === LEVELS_PER_SECTOR ? ' level--boss' : '');
            b.disabled = !open;
            if (n === Math.min(profile.unlocked, CAMPAIGN_LEVELS)) b.dataset.focus = '';
            const num = document.createElement('b');
            num.textContent = n;
            const stars = document.createElement('small');
            const done = !!profile.missions[n];
            stars.textContent = open ? starText(profile.stars[n] || 0) + (done ? ' ◆' : ' ◇') : 'נעול';
            b.title = open ? 'משימה: ' + missionText(Core.campaignLevel(n)) : '';
            b.append(num, stars);
            b.setAttribute('aria-label', `שלב ${n}${i === LEVELS_PER_SECTOR ? ', בוס' : ''}, ${open ? (profile.stars[n] || 0) + ' כוכבים, משימה: ' + missionText(Core.campaignLevel(n)) + (done ? ', הושלמה' : '') : 'נעול'}`);
            b.onclick = () => startRun('campaign', n);
            row.append(b);
        }
        box.append(row);
    });
    const endless = $('campaign-endless');
    endless.hidden = profile.unlocked <= CAMPAIGN_LEVELS;
    endless.textContent = `המשיכו לאינסוף (שלב ${profile.unlocked})`;
}

function renderAwards() {
    const list = $('awards-list');
    list.textContent = '';
    for (const id in ACHIEVEMENTS) {
        const li = document.createElement('li');
        li.className = profile.awards[id] ? 'got' : '';
        const b = document.createElement('b');
        b.textContent = ACHIEVEMENTS[id][0];
        const s = document.createElement('span');
        s.textContent = ACHIEVEMENTS[id][1];
        li.append(b, s);
        list.append(li);
    }
    $('awards-count').textContent = `${Object.keys(profile.awards).length} מתוך ${Object.keys(ACHIEVEMENTS).length}`;
    const s = profile.stats;
    fillRows($('stats-rows'), [
        ['משבצות שנכבשו', s.tiles.toLocaleString('en-US')],
        ['אויבים שנלכדו', s.traps],
        ['התחמקויות', s.near],
        ['גבישים', s.gems],
        ['פגיעות', s.deaths],
        ['זמן משחק', formatTime(s.seconds)]
    ]);
}

function fillRows(dl, rows) {
    dl.textContent = '';
    for (const [k, v] of rows) {
        const dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent = k;
        dd.textContent = v;
        dl.append(dt, dd);
    }
}

function renderSettings() {
    document.querySelectorAll('[data-setting]').forEach(el => {
        const v = profile.settings[el.dataset.setting];
        if (el.type === 'checkbox') el.checked = v; else el.value = v;
    });
}

function applySettings() {
    const s = profile.settings;
    GameAudio.setVolumes(s.music / 100, s.sfx / 100);
    Render3D.setMotion(s.motion);
    Render3D.setQuality(s.quality);
    document.documentElement.classList.toggle('still', !s.motion);
}

function renderHelp() {
    const fill = (id, info) => {
        for (const k in info) {
            const li = document.createElement('li');
            let dot;
            if (info === ITEM_INFO) dot = itemIcon(k);
            else { dot = document.createElement('i'); dot.style.color = info[k].color; }
            const b = document.createElement('b');
            b.textContent = info[k].label;
            li.append(dot, b, info[k].desc);
            $(id).append(li);
        }
    };
    fill('help-enemies', ENEMY_INFO);
    fill('help-items', ITEM_INFO);
    for (const k of ['shield', 'speed', 'freeze']) $(`fx-${k}`).querySelector('.hud-label').prepend(itemIcon(k));
}

let endNext = null;
function showEnd(o) {
    state = 'end';
    const el = $('end');
    el.classList.toggle('bad', !o.win);
    $('end-title').textContent = o.title;
    $('end-text').textContent = o.text;
    $('end-text').hidden = !o.text;
    $('end-record').hidden = !o.record;
    const stars = $('end-stars');
    stars.hidden = !o.stars;
    stars.textContent = '';
    stars.setAttribute('aria-label', `${o.stars} כוכבים מתוך 3`);
    for (let i = 0; i < 3; i++) {
        const s = document.createElement('i');
        s.className = i < o.stars ? 'on' : '';
        stars.append(s);
    }
    fillRows($('end-rows'), o.rows);
    endNext = o.next;
    $('end-next').textContent = o.next ? 'לשלב הבא' : 'נסו שוב';
    showScreen('end');
}

// The end dialog's main button: the next level, or the same run again.
function endAction() {
    if (endNext) endNext();
    else runAgain();
}

function runAgain() {
    const level = run.mode === 'campaign' ? run.level : 1;
    startRun(run.mode, level, run.lesson && level === 1);
}

const ACTIONS = {
    'campaign': () => showScreen('campaign'),
    'continue': () => startRun('campaign', profile.unlocked),
    'lesson': () => startRun('campaign', 1, true),
    'endless': () => startRun('campaign', profile.unlocked),
    'blitz': () => startRun('blitz'),
    'daily': () => startRun('daily'),
    'awards': () => showScreen('awards'),
    'settings': () => showScreen('settings'),
    'help': () => showScreen('help'),
    'back': goBack,
    'pause': pauseGame,
    'resume': resumeGame,
    'restart': runAgain,
    'menu': openMenu,
    'end-next': endAction
};

// ---- input -------------------------------------------------------------------

const DIRS = {
    ArrowLeft: { x: -1, y: 0 }, KeyA: { x: -1, y: 0 },
    ArrowRight: { x: 1, y: 0 }, KeyD: { x: 1, y: 0 },
    ArrowUp: { x: 0, y: -1 }, KeyW: { x: 0, y: -1 },
    ArrowDown: { x: 0, y: 1 }, KeyS: { x: 0, y: 1 }
};

// Held directions in press order: the newest wins, and releasing it falls back
// to the one still held.
let held = [];
let swipe = NONE;
let tap = NONE, tapUntil = 0; // remembers a press shorter than one tile of travel

function clearInput() { held = []; swipe = tap = NONE; }

function press(id, dir) {
    held = held.filter(h => h.id !== id);
    held.push({ id: id, dir: dir });
    tap = dir;
    tapUntil = performance.now() + 130;
    swipe = NONE;
    if (state === 'play') world.stopOnLand = false;
    skipIntro();
}
function release(id) { held = held.filter(h => h.id !== id); }

// A direction press starts the level at once instead of waiting for the banner.
function skipIntro() { if (state === 'play' && world.time === 0) hold = 0; }

function steering() {
    if (held.length) return held[held.length - 1].dir;
    if (performance.now() < tapUntil) return tap;
    return swipe;
}

// Move focus to the closest control in a direction (keyboard and gamepad menus).
function moveFocus(dir) {
    const items = Array.from($(screenId).querySelectorAll('button, input, select'))
        .filter(el => !el.disabled && el.offsetParent);
    const now = document.activeElement;
    if (!items.includes(now)) { if (items[0]) items[0].focus(); return; }
    const mid = el => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
    const [cx, cy] = mid(now);
    let best = null, bestCost = Infinity;
    for (const el of items) {
        const [x, y] = mid(el);
        const along = (x - cx) * dir.x + (y - cy) * dir.y;
        const across = Math.abs((x - cx) * dir.y) + Math.abs((y - cy) * dir.x);
        if (el === now || along < 4) continue;
        const cost = along + across * 2.5;
        if (cost < bestCost) { best = el; bestCost = cost; }
    }
    if (best) best.focus();
}

document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    GameAudio.unlock();
    // Physical key codes, so WASD and P work with a Hebrew keyboard layout.
    const dir = DIRS[e.code];
    if (e.code === 'Escape' || e.code === 'KeyP') {
        if (e.repeat) return;
        if (state === 'play') pauseGame(); else goBack();
        return;
    }
    if (state === 'play') {
        if (dir) { e.preventDefault(); if (!e.repeat) press(e.code, dir); }
        return;
    }
    if (!screenId) return;
    const el = document.activeElement;
    if (dir) {
        const native = el && (el.type === 'range' ? dir.x : el.tagName === 'SELECT');
        if (!native) { e.preventDefault(); moveFocus(dir); }
    } else if ((e.code === 'Enter' || e.code === 'Space') && !e.repeat && (!el || el === document.body)) {
        const main = $(screenId).querySelector('[data-focus]');
        if (main) { e.preventDefault(); main.click(); }
    }
});
document.addEventListener('keyup', e => release(e.code));

document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    GameAudio.unlock();
    GameAudio.play('click');
    if (b.dataset.action) ACTIONS[b.dataset.action]();
});

document.addEventListener('input', e => {
    const key = e.target.dataset && e.target.dataset.setting;
    if (!key) return;
    const el = e.target;
    profile.settings[key] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? Number(el.value) : el.value;
    applySettings();
    saveProfile();
});

// Touch: drag anywhere to steer. The anchor follows the finger, so one
// continuous drag can make several turns.
let touch = null;
document.addEventListener('pointerdown', e => {
    GameAudio.unlock();
    if (e.pointerType !== 'mouse' && state === 'play') touch = { id: e.pointerId, x: e.clientX, y: e.clientY };
});
document.addEventListener('pointermove', e => {
    if (!touch || e.pointerId !== touch.id || state !== 'play') return;
    const dx = e.clientX - touch.x, dy = e.clientY - touch.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < Math.max(9, TILE * shellScale)) return;
    swipe = Math.abs(dx) > Math.abs(dy) ? { x: Math.sign(dx), y: 0 } : { x: 0, y: Math.sign(dy) };
    touch.x = e.clientX;
    touch.y = e.clientY;
    world.stopOnLand = true;
    skipIntro();
});
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { touch = null; });

// Gamepad: D-pad or left stick, A to confirm, B to go back, Start to pause.
let padPrev = {};
function pollGamepad() {
    const pad = navigator.getGamepads && Array.from(navigator.getGamepads()).find(p => p && p.connected);
    if (!pad || !document.hasFocus()) {
        // Unplugged mid-turn: let go of whatever it was holding.
        for (const k in padPrev) release('pad-' + k);
        padPrev = {};
        return;
    }
    const on = i => !!(pad.buttons[i] && pad.buttons[i].pressed);
    const ax = pad.axes[0] || 0, ay = pad.axes[1] || 0;
    const wide = Math.abs(ax) > Math.abs(ay);
    const now = {
        left: on(14) || (wide && ax < -0.5), right: on(15) || (wide && ax > 0.5),
        up: on(12) || (!wide && ay < -0.5), down: on(13) || (!wide && ay > 0.5),
        ok: on(0), back: on(1), start: on(9)
    };
    const dirs = { left: DIRS.ArrowLeft, right: DIRS.ArrowRight, up: DIRS.ArrowUp, down: DIRS.ArrowDown };
    for (const k in dirs) {
        if (now[k] && !padPrev[k]) { if (state === 'play') press('pad-' + k, dirs[k]); else if (screenId) moveFocus(dirs[k]); }
        if (!now[k] && padPrev[k]) release('pad-' + k);
    }
    if (now.start && !padPrev.start) { if (state === 'play') pauseGame(); else if (state === 'pause') resumeGame(); }
    if (now.back && !padPrev.back) goBack();
    if (now.ok && !padPrev.ok && screenId && document.activeElement) document.activeElement.click();
    padPrev = now;
}

// In the background the game is paused and silent.
function updateFocus() {
    const here = !document.hidden && document.hasFocus();
    GameAudio.setActive(here);
    if (!here) { clearInput(); pauseGame(); }
}
document.addEventListener('visibilitychange', updateFocus);
window.addEventListener('blur', updateFocus);
window.addEventListener('focus', updateFocus);

// ---- frame loop ----------------------------------------------------------------

let last = performance.now();
let mood = 0, moodTime = 0;

// Music follows the danger, but drops back only after two calm seconds.
function updateMood(dt) {
    const want = state !== 'play' ? 0 : world.boss || world.combo > 1 ? 2 : world.onTrail() ? 1 : 0;
    moodTime = want >= mood ? 0 : moodTime + dt;
    if (want > mood || moodTime > 2) { mood = want; moodTime = 0; GameAudio.setIntensity(mood); }
}

function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.max(0, (now - last) / 1000);
    last = now;
    if (Render3D.isLost()) { pauseGame(); return; } // nothing can be seen: hold everything
    pollGamepad();

    let sim = 0;
    if (state === 'menu' && profile.settings.motion) {
        sim = dt;
        bot.drive(world, dt);
        if (world.status !== 'play') startDemo();
    } else if (state === 'play') {
        if (hold > 0) hold -= dt;
        else { sim = dt; world.steer(steering()); }
    } else if (state === 'ending' && pending && (pending.t -= Math.min(dt, 0.05)) <= 0) {
        const fn = pending.fn;
        pending = null;
        fn();
    }
    if (sim) {
        const captures = profile.stats.captures;
        world.step(sim);
        handleEvents();
        if (profile.stats.captures !== captures) swipe = NONE; // touch: stop on landing
    }
    updateMood(dt);
    Render3D.render(dt, sim);
    // After drawing, so captions follow this frame's camera.
    if (state !== 'menu') {
        updateHud();
        updateItemTags();
        if (state === 'play') { updateIntros(dt); if (world.practice()) placeCoach(); }
    }
}

// ---- boot ------------------------------------------------------------------------

// The logo is built from board tiles, revealed like a capture.
function drawLogo() {
    const FONT = {
        A: ['01110', '10001', '11111', '10001', '10001'], I: ['111', '010', '010', '010', '111'],
        R: ['11110', '10001', '11110', '10010', '10001'], X: ['10001', '01010', '00100', '01010', '10001'],
        O: ['01110', '10001', '10001', '10001', '01110'], N: ['10001', '11001', '10101', '10011', '10001']
    };
    const svg = $('logo');
    ['AIR', 'XONIX'].forEach((word, line) => {
        let left = 0;
        for (const ch of word) {
            FONT[ch].forEach((row, y) => Array.from(row).forEach((bit, x) => {
                if (bit === '0') return;
                const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
                r.setAttribute('x', (left + x) * 10 + 0.4);
                r.setAttribute('y', (line * 6.4 + y) * 10 + 0.4);
                r.setAttribute('width', 9.2);
                r.setAttribute('height', 9.2);
                r.setAttribute('class', line ? 'land' : 'rock');
                r.style.animationDelay = (Math.hypot(left + x, line * 6.4 + y) * 28) + 'ms';
                svg.append(r);
            }));
            left += FONT[ch][0].length + 1;
        }
    });
}

// Scale the shell (HUD + board + legend) as one unit to fit the window.
let shellScale = 1;
function fit() {
    const view = document.documentElement;
    const css = getComputedStyle(view);
    const w = parseFloat(css.getPropertyValue('--shell-w')), h = parseFloat(css.getPropertyValue('--shell-h'));
    const margin = Math.min(20, view.clientWidth * 0.02);
    const s = Math.max(0.2, Math.min(1.8, (view.clientWidth - margin) / w, (view.clientHeight - margin) / h));
    shellScale = s;
    view.style.setProperty('--shell-scale', s);
    Render3D.resize();
}

loadProfile();
Render3D.init();
if (!Render3D.isReady()) {
    $('no-webgl').hidden = false;
} else {
    drawLogo();
    renderHelp();
    applySettings();
    fit();
    window.addEventListener('resize', fit);
    openMenu();
    updateFocus();
    GameAudio.startMusic(); // becomes audible after the first click or key press
    requestAnimationFrame(frame);
}
