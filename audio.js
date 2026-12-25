/*
 * audio.js — every sound in the game, synthesized with WebAudio.
 *
 * No audio files and no network, so it works on an air-gapped host. The music is
 * a 16-step sequencer whose layers follow setIntensity(): calm on land, drums and
 * arpeggio while drawing a trail, everything during a combo or a boss fight.
 */
(function () {
    'use strict';

    let ctx = null, master, sfxBus, musicBus, noise;
    let musicVol = 0.5, sfxVol = 0.8;
    let playing = false, timer = null, step = 0, nextTime = 0;
    let intensity = 0, sector = 0;
    let active = true; // false while the window is in the background

    // One key, tempo and four-bar progression (semitones from the root) per sector.
    const SONGS = [
        { root: 45, bpm: 112, chords: [[0, 3, 7], [-4, 0, 3], [-9, -5, -2], [-2, 2, 5]], wave: 'sawtooth' },
        { root: 40, bpm: 120, chords: [[0, 3, 7], [1, 5, 8], [0, 3, 7], [-2, 1, 5]], wave: 'square' },
        { root: 47, bpm: 104, chords: [[0, 4, 7], [-3, 0, 4], [5, 9, 12], [-5, -1, 2]], wave: 'triangle' },
        { root: 38, bpm: 128, chords: [[0, 3, 7], [3, 7, 10], [-4, 0, 3], [-5, -1, 2]], wave: 'sawtooth' }
    ];
    const hz = midi => 440 * Math.pow(2, (midi - 69) / 12);

    function gain(value, to) {
        const g = ctx.createGain();
        g.gain.value = value;
        g.connect(to);
        return g;
    }

    /** Browsers only allow audio after a gesture, so game.js calls this on input. */
    function unlock() {
        if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        ctx = new AC();
        const comp = ctx.createDynamicsCompressor();
        comp.connect(ctx.destination);
        master = gain(active ? 0.8 : 0, comp);
        sfxBus = gain(sfxVol, master);
        musicBus = gain(musicVol * 0.5, master);
        noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
        const data = noise.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        if (playing) startMusic();
    }

    // ---- voices -----------------------------------------------------------

    function tone(o) {
        const t = o.at || ctx.currentTime;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = o.wave || 'sine';
        osc.frequency.setValueAtTime(o.from, t);
        if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + o.len);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(o.vol, t + (o.attack || 0.005));
        g.gain.exponentialRampToValueAtTime(0.0001, t + o.len);
        let out = g;
        if (o.cutoff) {
            const f = ctx.createBiquadFilter();
            f.type = 'lowpass';
            f.frequency.value = o.cutoff;
            f.Q.value = o.q || 1;
            g.connect(f);
            out = f;
        }
        osc.connect(g);
        out.connect(o.bus || sfxBus);
        osc.start(t);
        osc.stop(t + o.len + 0.02);
    }

    function hiss(o) {
        const t = o.at || ctx.currentTime;
        const src = ctx.createBufferSource();
        const f = ctx.createBiquadFilter();
        const g = ctx.createGain();
        src.buffer = noise;
        f.type = o.type || 'highpass';
        f.frequency.setValueAtTime(o.from, t);
        if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, t + o.len);
        g.gain.setValueAtTime(o.vol, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + o.len);
        src.connect(f); f.connect(g); g.connect(o.bus || sfxBus);
        src.start(t, Math.random() * 0.5, o.len + 0.02);
    }

    function run(notes, gap, o) {
        notes.forEach((n, i) => tone(Object.assign({ at: ctx.currentTime + i * gap, from: hz(n) }, o)));
    }

    // ---- effects ----------------------------------------------------------

    const SFX = {
        click: () => tone({ from: 880, to: 1320, len: 0.06, vol: 0.12, wave: 'square' }),
        trail: () => tone({ from: 220, to: 440, len: 0.09, vol: 0.1, wave: 'triangle' }),
        capture: o => {
            // Bigger captures climb further; combos start higher.
            const root = 57 + ((o.combo || 1) - 1) * 2;
            const n = Math.min(8, 3 + Math.floor((o.filled || 0) / 25));
            run([0, 3, 7, 12, 15, 19, 24, 27].slice(0, n).map(s => root + s), 0.045,
                { len: 0.22, vol: 0.16, wave: 'triangle' });
            if (o.big) {
                hiss({ from: 300, to: 6000, len: 0.5, vol: 0.2, type: 'bandpass' });
                tone({ from: 110, to: 40, len: 0.5, vol: 0.5 });
            }
        },
        near: () => tone({ from: 1500, to: 700, len: 0.12, vol: 0.12, wave: 'sawtooth', cutoff: 3000 }),
        crystal: () => run([76, 83, 88, 95], 0.05, { len: 0.35, vol: 0.12 }),
        pickup: () => run([64, 71, 76], 0.06, { len: 0.2, vol: 0.16, wave: 'square', cutoff: 2600 }),
        effectEnd: () => tone({ from: 520, to: 200, len: 0.2, vol: 0.12, wave: 'triangle' }),
        kill: () => {
            tone({ from: 700, to: 50, len: 0.4, vol: 0.28, wave: 'sawtooth', cutoff: 1800 });
            hiss({ from: 4000, to: 200, len: 0.4, vol: 0.3, type: 'lowpass' });
        },
        bite: () => tone({ from: 160, to: 80, len: 0.08, vol: 0.12, wave: 'square', cutoff: 900 }),
        death: () => {
            tone({ from: 420, to: 35, len: 0.8, vol: 0.4, wave: 'sawtooth', cutoff: 1400 });
            hiss({ from: 2500, to: 80, len: 0.7, vol: 0.45, type: 'lowpass' });
        },
        bossCharge: () => tone({ from: 70, to: 420, len: 0.8, vol: 0.25, wave: 'sawtooth', cutoff: 1200, attack: 0.5 }),
        bossShoot: () => { hiss({ from: 1800, to: 300, len: 0.25, vol: 0.3, type: 'bandpass' }); tone({ from: 300, to: 60, len: 0.25, vol: 0.3 }); },
        bossHit: () => tone({ from: 90, to: 30, len: 0.6, vol: 0.55, wave: 'square', cutoff: 500 }),
        ventWarn: () => tone({ from: 180, to: 520, len: 0.5, vol: 0.07, wave: 'sawtooth', cutoff: 1500, attack: 0.3 }),
        ventFire: () => hiss({ from: 900, to: 200, len: 0.45, vol: 0.16, type: 'bandpass' }),
        warp: () => tone({ from: 900, to: 300, len: 0.18, vol: 0.06, wave: 'triangle' }),
        seal: () => run([69, 76, 81], 0.05, { len: 0.25, vol: 0.13, wave: 'triangle' }),
        beam: () => { tone({ from: 1600, to: 200, len: 0.5, vol: 0.2, wave: 'sawtooth', cutoff: 2600 }); hiss({ from: 3000, to: 600, len: 0.5, vol: 0.2, type: 'bandpass' }); },
        lesson: () => run([72, 79], 0.09, { len: 0.3, vol: 0.13, wave: 'triangle' }),
        won: () => run([57, 61, 64, 69, 73, 76, 81], 0.08, { len: 0.5, vol: 0.16, wave: 'triangle' }),
        over: () => run([57, 53, 50, 45], 0.18, { len: 0.6, vol: 0.2, wave: 'sawtooth', cutoff: 1200 }),
        achievement: () => run([72, 76, 79, 84], 0.07, { len: 0.4, vol: 0.12 }),
        tick: () => tone({ from: 1000, len: 0.05, vol: 0.12, wave: 'square' })
    };

    function play(name, opts) {
        if (!ctx || !active || ctx.state !== 'running' || sfxVol <= 0 || !SFX[name]) return;
        SFX[name](opts || {});
    }

    // ---- music ------------------------------------------------------------

    function scheduleStep(t) {
        const song = SONGS[sector % SONGS.length];
        const s16 = 60 / song.bpm / 4;
        const s = step % 16;
        const chord = song.chords[Math.floor(step / 16) % 4];
        const bus = musicBus;

        if (s === 0) {
            for (const n of chord) {
                tone({ at: t, from: hz(song.root + 12 + n), len: s16 * 16, vol: 0.09, wave: song.wave, cutoff: 700, attack: 0.3, bus });
            }
        }
        if (s % 4 === 0 || (intensity > 1 && s % 4 === 3)) {
            tone({ at: t, from: hz(song.root - 12 + chord[0]), len: s16 * 2, vol: 0.32, wave: 'triangle', bus });
        }
        if (intensity > 0) {
            if (s % 4 === 0) tone({ at: t, from: 130, to: 42, len: 0.16, vol: 0.5, bus });
            if (s % 2 === 0) {
                const n = chord[(s / 2) % 3] + (s % 8 > 3 ? 12 : 0);
                tone({ at: t, from: hz(song.root + 24 + n), len: s16 * 1.6, vol: 0.08, wave: 'square', cutoff: 1800, bus });
            }
        }
        if (intensity > 1) {
            if (s % 4 === 2) hiss({ at: t, from: 7000, len: 0.05, vol: 0.14, bus });
            if (s % 8 === 4) hiss({ at: t, from: 1400, len: 0.14, vol: 0.24, type: 'bandpass', bus });
        }
        step++;
        nextTime = t + s16;
    }

    function startMusic() {
        playing = true;
        if (!ctx || timer) return;
        nextTime = ctx.currentTime + 0.05;
        timer = setInterval(() => {
            if (!active || ctx.state !== 'running') return;
            // After a throttled tab, skip ahead instead of replaying the backlog.
            if (nextTime < ctx.currentTime) nextTime = ctx.currentTime + 0.05;
            while (nextTime < ctx.currentTime + 0.15) scheduleStep(nextTime);
        }, 30);
    }

    // Mutes everything at once, including notes that are already scheduled.
    function setActive(on) {
        active = on;
        if (ctx) master.gain.setTargetAtTime(on ? 0.8 : 0, ctx.currentTime, 0.02);
    }

    window.GameAudio = {
        unlock, play, startMusic, setActive,
        setIntensity: v => { intensity = v; },
        setSector: v => { if (v !== sector) { sector = v; step = 0; } },
        setVolumes: (music, sfx) => {
            musicVol = music; sfxVol = sfx;
            if (!ctx) return;
            musicBus.gain.setTargetAtTime(music * 0.5, ctx.currentTime, 0.05);
            sfxBus.gain.setTargetAtTime(sfx, ctx.currentTime, 0.05);
        }
    };
})();
