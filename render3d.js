/*
 * render3d.js — Three.js render layer for AirXonix.
 *
 * DESIGN: this file is a READ-ONLY MIRROR of a Core.World. It never changes the
 * grid, player, enemies or score: every frame it reads the world handed to
 * setWorld() and draws it. Effects (particles, shake, ripple...) are triggered by
 * game.js in response to simulation events and never feed back into gameplay.
 *
 * The canvas fills the window. The board is placed exactly over the #stage element,
 * whatever its position and scale, so DOM text can sit on top of it;
 * projectToScreen() maps a board position to a pixel inside #stage.
 *
 * Coordinate mapping: board pixel (x, y) -> world (x, height, y).
 * The board plane is y = 0, spanning x 0..800 and z 0..600.
 * All GLSL and the sector palettes live in shaders.js.
 */
(function () {
    'use strict';

    const { TILE, COLS, ROWS, W: BOARD_W, H: BOARD_H, LAND, TRAIL, VENT, BEAM } = window.Core;
    const S = window.Shaders;
    const MAX_CELLS = COLS * ROWS;

    // r149 still defaults to reading hex colours as linear light, which lifts every
    // dark tone and turns emerald into mint. Treat them as the sRGB values they are.
    THREE.ColorManagement.legacyMode = false;

    const LAND_H = 10, ROCK_H = 13, TRAIL_H = 7, SLAB_H = 44;

    const COLOR_PLAYER = 0xedff21;
    const COLOR_TRAIL = 0xff00ff;
    const COLOR_FROZEN = 0x9fe8ff;
    const ENEMY_COLORS = {
        normal: 0xffaa00, destroyer: 0xff3333, homing: 0x9900ff, fast: 0x00ffff,
        bouncer: 0x00ff66, crawler: 0xffffff, boss: 0xff2a6d
    };
    const BOSS_COLORS = { guard: 0xff2a6d, eroder: 0xff6a1a, splitter: 0x5ad8ff, king: 0xc65cff };
    const GATE_COLORS = [0x9dffb0, 0xffe08a];
    const ITEM_COLORS = {
        shield: 0x00ff94, speed: 0xff5cff, freeze: 0x7fd4ff, nova: 0xff8a00, life: 0xff3b6b
    };

    // Powerup icons on a 24x24 grid, shared by the board, the HUD and the help
    // screen. line icons are stroked, the rest are filled.
    const ITEM_ICONS = {
        shield: { d: 'M12 2L20 5V11C20 16.5 16.5 20.5 12 22C7.5 20.5 4 16.5 4 11V5Z' },
        speed: { d: 'M13.5 2L5 13.5H11L9.5 22L19 9.5H12.5Z' },
        freeze: { line: true, d: 'M12 2V22M3.3 7L20.7 17M20.7 7L3.3 17M9 3.5L12 6.5L15 3.5M9 20.5L12 17.5L15 20.5' },
        nova: { d: 'M10.5 7.5A7 7 0 1 0 10.5 21.5A7 7 0 1 0 10.5 7.5ZM13 6.5L17 10.5L18.5 9L14.5 5ZM18 5.5L20 3.5L21.5 5L19.5 7Z' },
        life: { d: 'M12 21C5 15.5 2 12 2 8A5 5 0 0 1 12 6.5A5 5 0 0 1 22 8C22 12 19 15.5 12 21Z' }
    };

    // Quality tiers: device pixel ratio cap, total pixel budget, MSAA samples, bloom.
    const TIERS = [
        { ratio: 1, pixels: 1.1e6, samples: 0, bloom: false },
        { ratio: 1.5, pixels: 1.9e6, samples: 0, bloom: true },
        { ratio: 2, pixels: 3.6e6, samples: 4, bloom: true }
    ];

    let renderer, scene, camera, stage;
    let landMesh, trailMesh, rockMesh;
    let playerMesh, shieldMesh, flashOverlay;
    let ready = false;
    let lost = false;      // the GPU dropped our context; nothing can be drawn until it returns
    let hdr = true;        // half-float render targets are optional in WebGL 2
    let hdrSamples = 0;
    let world = null;
    let theme = S.THEMES[0];
    let time = 0;
    let motion = true;     // off for reduced motion: decorative movement stands still

    // Per-cell capture animation clock, in seconds: negative while waiting for
    // the ripple to arrive, then rising, then cooling from white to land colour.
    const RISE = 0.28, SETTLED = 0.85;
    let landAnim = [];
    // Cheap allocation-free change detector for the 40x30 grid, so untouched
    // frames skip 1,200 matrix writes and the GPU buffer uploads.
    let lastGridHash = -1;
    let landAnimating = true;

    let frameId = 0; // marks pooled meshes as "seen this frame"
    let shakeTime = 0, shakeDuration = 0, shakeIntensity = 0;
    let flashAlpha = 0, flashDecay = 0;
    let punch = 0; // chromatic aberration kick
    let lastDead = null, lastFrozen = null;

    // Reusable scratch objects — avoids allocating per frame.
    const _m4 = new THREE.Matrix4();
    const _quat = new THREE.Quaternion();
    const _pos = new THREE.Vector3();
    const _scale = new THREE.Vector3();
    const _color = new THREE.Color();

    // Uniforms shared by every board material: written once per frame.
    const MAX_ACTORS = 20;
    const U = {
        uTime: { value: 0 }, uTheme: { value: 0 }, uDetail: { value: 1 },
        uGrid: { value: null }, uSoft: { value: null },
        uLand: { value: new THREE.Color() }, uRock: { value: new THREE.Color() },
        uFloor: { value: new THREE.Color() }, uLine: { value: new THREE.Color() },
        uActor: { value: Array.from({ length: MAX_ACTORS }, () => new THREE.Vector4()) },
        uActorCol: { value: Array.from({ length: MAX_ACTORS }, () => new THREE.Color()) },
        uActors: { value: 0 },
        uWave: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
        uWaveCol: { value: Array.from({ length: 4 }, () => new THREE.Color()) }
    };
    // The grid as a texture, so shaders know every cell's neighbours.
    const gridData = new Uint8Array(MAX_CELLS * 4);

    // ---- camera -----------------------------------------------------------

    // Orthographic projection keeps every board corner square and every grid cell
    // the same size while the tilt still exposes 3D height.
    const PLAY_VIEW = { tilt: 66, yaw: 0, zoom: 1, shift: 0 };
    const CAMERA_FIT = 0.94; // fraction of #stage the board should span
    const FLIGHT = 1.1;      // seconds from the menu view down to the board
    const TARGET = new THREE.Vector3(BOARD_W / 2, 0, BOARD_H / 2);
    const cameraBase = new THREE.Vector3();
    const restView = new THREE.Matrix4(); // board to screen, without the shake
    const view = Object.assign({}, PLAY_VIEW);
    let viewFrom = null, flight = 0;
    let menu = false;
    let bounds = { left: -400, right: 400, top: 300, bottom: -300 }; // of the window, in world units
    let rect = { left: 0, top: 0, width: BOARD_W, vw: BOARD_W, vh: BOARD_H };

    function applyView() {
        const tilt = THREE.MathUtils.degToRad(view.tilt);
        camera.position.set(
            TARGET.x + Math.sin(view.yaw) * Math.cos(tilt) * 1400,
            Math.sin(tilt) * 1400,
            TARGET.z + Math.cos(view.yaw) * Math.cos(tilt) * 1400);
        camera.lookAt(TARGET);
        cameraBase.copy(camera.position);
        const move = (bounds.right - bounds.left) * view.shift;
        camera.left = (bounds.left + move) / view.zoom;
        camera.right = (bounds.right + move) / view.zoom;
        camera.top = bounds.top / view.zoom;
        camera.bottom = bounds.bottom / view.zoom;
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld();
        restView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    }

    // The menu looks at the board from the side while it slowly turns, off centre so
    // the buttons do not cover it.
    function menuView(t) {
        const wide = rect.vw > rect.vh * 1.15;
        return {
            tilt: 44 + 4 * Math.sin(t * 0.11), yaw: 0.55 + 0.35 * Math.sin(t * 0.07),
            zoom: wide ? 0.86 : 0.8, shift: wide ? 0.14 : 0
        };
    }

    function updateCamera(dt) {
        if (menu) {
            Object.assign(view, menuView(motion ? time : 0));
            applyView();
        } else if (flight > 0) {
            flight = Math.max(0, flight - dt);
            const k = Math.pow(flight / FLIGHT, 3);
            for (const key in view) view[key] = PLAY_VIEW[key] + (viewFrom[key] - PLAY_VIEW[key]) * k;
            applyView();
        } else if (shakeTime > 0) {
            shakeTime = Math.max(0, shakeTime - dt);
            const amp = shakeIntensity * shakeTime / shakeDuration;
            camera.position.copy(cameraBase);
            camera.position.x += (Math.random() - 0.5) * amp;
            camera.position.y += (Math.random() - 0.5) * amp;
            camera.position.z += (Math.random() - 0.5) * amp;
            camera.updateMatrixWorld(); // effects are projected before the scene is drawn
        }
        if (flashAlpha > 0) {
            flashAlpha = Math.max(0, flashAlpha - flashDecay * dt);
            flashOverlay.material.opacity = flashAlpha;
            flashOverlay.visible = flashAlpha > 0;
        }
        punch = Math.max(0, punch - dt * 2.5);
    }

    // ---- setup ------------------------------------------------------------

    function init() {
        stage = document.getElementById('stage');
        scene = new THREE.Scene();
        camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 6000);
        try {
            renderer = new THREE.WebGLRenderer({
                antialias: window.devicePixelRatio < 1.5,
                alpha: false,
                powerPreference: 'high-performance',
                stencil: false
            });
        } catch (e) {
            return; // no WebGL: game.js shows a message
        }
        if (!renderer.capabilities.isWebGL2) return; // the shaders need it
        checkHdr();
        renderer.outputEncoding = THREE.sRGBEncoding;
        // Linear, not ACES: the filmic curve bleaches saturated neon toward white.
        renderer.toneMapping = THREE.LinearToneMapping;
        renderer.domElement.id = 'three-canvas';
        document.body.prepend(renderer.domElement);
        // Three.js restores its own state; what we rendered into textures is ours to redo.
        renderer.domElement.addEventListener('webglcontextlost', () => { lost = true; });
        renderer.domElement.addEventListener('webglcontextrestored', () => {
            // The old textures died with the old context: forget them, do not free them.
            scene.environment = scene.background = post.targets = post.sky = null;
            checkHdr();
            buildEnvironment();
            lost = false;
            resize();
        });

        buildLights();
        buildBoard();
        buildPlayer();
        buildFlashOverlay();
        buildParticles();
        buildWaves();
        buildGhosts();
        buildDust();
        buildPost();
        resetAnim();
        ready = true;
        resize();
    }

    function checkHdr() {
        const gl = renderer.getContext();
        hdr = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
        const format = hdr ? gl.RGBA16F : gl.RGBA8;
        const counts = gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES) || [];
        hdrSamples = Math.max(0, ...Array.from(counts).filter(n => n <= 4));
    }

    function buildLights() {
        // The board lights itself in its shaders; these are for the actors only.
        scene.add(new THREE.HemisphereLight(0x7fa8d8, 0x101828, 0.7));
        const key = new THREE.DirectionalLight(0xdcefff, 0.9);
        key.position.set(200, 900, -260);
        key.target.position.copy(TARGET);
        scene.add(key, key.target);
        buildEnvironment();
    }

    function buildEnvironment() {
        if (scene.environment) scene.environment.dispose();
        scene.environment = null;
        if (!hdr) return;
        // A dark studio with a few bright strips: what the metal parts reflect.
        const room = new THREE.Scene();
        const box = new THREE.BoxGeometry(1, 1, 1);
        const glow = (color, power, x, y, z, sx, sy, sz) => {
            const mesh = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power) }));
            mesh.position.set(x, y, z);
            mesh.scale.set(sx, sy, sz);
            room.add(mesh);
        };
        room.background = new THREE.Color(0x0a1220);
        glow(0xffffff, 9, 0, 6, -2, 5, 0.2, 1.4);
        glow(0x59d8ff, 6, -6, 2, 0, 0.2, 2.5, 5);
        glow(0xff5ad0, 5, 6, 1, 2, 0.2, 2, 4);
        glow(0xffffff, 4, 1, 2, 6, 6, 0.5, 0.2);
        const pmrem = new THREE.PMREMGenerator(renderer);
        scene.environment = pmrem.fromScene(room, 0.03).texture;
        pmrem.dispose();
        box.dispose();
        room.children.forEach(mesh => mesh.material.dispose());
    }

    function boardMaterial(fragment, options) {
        return new THREE.ShaderMaterial(Object.assign(
            { uniforms: U, vertexShader: S.board.vertex, fragmentShader: fragment }, options));
    }

    function instanced(size, height, material) {
        const mesh = new THREE.InstancedMesh(
            new THREE.BoxGeometry(TILE * size, height, TILE * size), material, MAX_CELLS);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.frustumCulled = false;
        mesh.count = 0;
        scene.add(mesh);
        return mesh;
    }

    function buildBoard() {
        const texture = filter => {
            const t = new THREE.DataTexture(gridData, COLS, ROWS);
            t.minFilter = t.magFilter = filter;
            return t;
        };
        U.uGrid.value = texture(THREE.NearestFilter);
        U.uSoft.value = texture(THREE.LinearFilter);

        const floor = new THREE.Mesh(new THREE.PlaneGeometry(BOARD_W, BOARD_H),
            boardMaterial(S.board.floor, { transparent: true, depthWrite: false }));
        floor.rotation.x = -Math.PI / 2;
        floor.position.copy(TARGET);
        floor.renderOrder = -2;
        scene.add(floor);

        // Only the sides: the glass floor must show the world below it.
        const side = boardMaterial(S.board.slab);
        const slab = new THREE.Mesh(new THREE.BoxGeometry(BOARD_W, SLAB_H, BOARD_H), [side, side, null, null, side, side]);
        slab.position.set(TARGET.x, -SLAB_H / 2, TARGET.z);
        scene.add(slab);

        landMesh = instanced(1, LAND_H, boardMaterial(S.board.land));
        // Per-instance colour lets fresh blocks burn white and cool down one by one.
        for (let i = 0; i < MAX_CELLS; i++) landMesh.setColorAt(i, _color.setRGB(1, 1, 1));
        landMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
        rockMesh = instanced(1, ROCK_H, boardMaterial(S.board.rock));
        trailMesh = instanced(0.66, TRAIL_H, boardMaterial(S.board.trail));
    }

    function buildFlashOverlay() {
        // A camera-locked white quad for the soft big-capture sheen. Hidden while
        // idle: blending a full screen costs the same at opacity 0.
        flashOverlay = new THREE.Mesh(
            new THREE.PlaneGeometry(9000, 9000),
            new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthTest: false, depthWrite: false })
        );
        flashOverlay.frustumCulled = false;
        flashOverlay.renderOrder = 999;
        flashOverlay.visible = false;
        flashOverlay.position.set(0, 0, -100);
        camera.add(flashOverlay);
        scene.add(camera);
    }

    // ---- particles ------------------------------------------------------

    // One additive point cloud. Live particles are kept packed at the front of
    // the buffers, so an idle cloud draws and uploads nothing.
    const MAX_P = 700;
    const P = {
        n: 0, points: null,
        pos: new Float32Array(MAX_P * 3), col: new Float32Array(MAX_P * 3), look: new Float32Array(MAX_P * 2),
        vel: new Float32Array(MAX_P * 3), life: new Float32Array(MAX_P), max: new Float32Array(MAX_P), size: new Float32Array(MAX_P)
    };

    function buildParticles() {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(P.pos, 3).setUsage(THREE.DynamicDrawUsage));
        geo.setAttribute('aColor', new THREE.BufferAttribute(P.col, 3).setUsage(THREE.DynamicDrawUsage));
        geo.setAttribute('aLook', new THREE.BufferAttribute(P.look, 2).setUsage(THREE.DynamicDrawUsage));
        P.points = new THREE.Points(geo, new THREE.ShaderMaterial({
            uniforms: { uScale: { value: 1 } },
            transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
            vertexShader: `
                attribute vec3 aColor; attribute vec2 aLook; uniform float uScale;
                varying vec4 vC;
                void main() {
                    vC = vec4(aColor, aLook.y);
                    gl_PointSize = aLook.x * uScale;
                    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                }`,
            fragmentShader: `
                varying vec4 vC;
                void main() {
                    vec2 d = abs(gl_PointCoord - 0.5);
                    float a = (1.0 - smoothstep(0.1, 0.5, max(d.x, d.y))) * vC.a;
                    gl_FragColor = vec4(vC.rgb * 1.8, a);
                    #include <tonemapping_fragment>
                    #include <encodings_fragment>
                }`
        }));
        P.points.frustumCulled = false;
        P.points.visible = false;
        scene.add(P.points);
    }

    function addParticle(x, y, z, vx, vy, vz, life, size) {
        if (P.n >= MAX_P) return;
        const i = P.n++;
        P.pos.set([x, y, z], i * 3);
        P.vel.set([vx, vy, vz], i * 3);
        P.col.set([_color.r, _color.g, _color.b], i * 3);
        P.life[i] = P.max[i] = life;
        P.size[i] = size;
    }

    function burst(x, y, color, count, speed) {
        if (!ready || !motion) return;
        _color.set(color);
        for (let i = 0; i < count; i++) {
            const a = Math.random() * Math.PI * 2, s = speed * (0.3 + Math.random() * 0.7);
            addParticle(x, LAND_H + 6, y, Math.cos(a) * s, 40 + Math.random() * speed * 0.7, Math.sin(a) * s,
                0.4 + Math.random() * 0.5, 4 + Math.random() * 7);
        }
    }

    function updateParticles(dt) {
        for (let i = P.n - 1; i >= 0; i--) {
            if ((P.life[i] -= dt) <= 0) {
                const j = --P.n; // swap the last live particle into the hole
                if (i !== j) {
                    P.pos.copyWithin(i * 3, j * 3, j * 3 + 3);
                    P.vel.copyWithin(i * 3, j * 3, j * 3 + 3);
                    P.col.copyWithin(i * 3, j * 3, j * 3 + 3);
                    P.life[i] = P.life[j]; P.max[i] = P.max[j]; P.size[i] = P.size[j];
                }
                continue;
            }
            const drag = Math.exp(-2.2 * dt);
            P.vel[i * 3] *= drag;
            P.vel[i * 3 + 1] = P.vel[i * 3 + 1] * drag - 160 * dt;
            P.vel[i * 3 + 2] *= drag;
            P.pos[i * 3] += P.vel[i * 3] * dt;
            P.pos[i * 3 + 1] = Math.max(2, P.pos[i * 3 + 1] + P.vel[i * 3 + 1] * dt);
            P.pos[i * 3 + 2] += P.vel[i * 3 + 2] * dt;
        }
        P.points.visible = P.n > 0;
        if (!P.n) return;
        for (let i = 0; i < P.n; i++) {
            const k = P.life[i] / P.max[i];
            P.look[i * 2] = P.size[i] * (0.4 + 0.6 * k);
            P.look[i * 2 + 1] = k;
        }
        const geo = P.points.geometry;
        geo.setDrawRange(0, P.n);
        for (const name of ['position', 'aColor', 'aLook']) {
            const attr = geo.attributes[name];
            attr.updateRange.count = P.n * attr.itemSize;
            attr.needsUpdate = true;
        }
    }

    // Expanding rings on the board: a small round-robin pool. The newest ones also
    // light up the floor, and big ones bend the picture (see draw()).
    const waves = [];
    let waveNext = 0;
    function buildWaves() {
        const geo = new THREE.RingGeometry(0.93, 1, 64);
        geo.rotateX(-Math.PI / 2);
        for (let i = 0; i < 8; i++) {
            const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
                transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
            }));
            mesh.visible = false;
            scene.add(mesh);
            waves.push({ mesh: mesh, t: 1, size: 1, len: 1, r: 0, born: 0 });
        }
    }
    function shockwave(x, y, color, size) {
        if (!ready || !motion) return;
        const w = waves[waveNext++ % waves.length];
        w.t = 0; w.size = size; w.len = 0.35 + size / 700; w.born = waveNext;
        w.mesh.material.color.set(color);
        w.mesh.position.set(x, LAND_H + 5, y);
        w.mesh.visible = true;
    }
    function updateWaves(dt) {
        for (const w of waves) {
            if (!w.mesh.visible) continue;
            w.t += dt / w.len;
            if (w.t >= 1) { w.mesh.visible = false; continue; }
            w.r = Math.max(0.01, w.size * (1 - Math.pow(1 - w.t, 3)));
            w.mesh.scale.setScalar(w.r);
            w.mesh.material.opacity = (1 - w.t) * 0.9;
        }
        const live = waves.filter(w => w.mesh.visible).sort((a, b) => b.born - a.born);
        for (let i = 0; i < 4; i++) {
            const w = live[i];
            if (!w) { U.uWave.value[i].w = 0; continue; }
            U.uWave.value[i].set(w.mesh.position.x, w.mesh.position.z, w.r * 1.5, (1 - w.t) * 0.9);
            U.uWaveCol.value[i].copy(w.mesh.material.color);
        }
        const bent = live.filter(w => w.size >= 80);
        for (let i = 0; i < 3; i++) {
            const w = bent[i], u = post.mix.uniforms.uRipple.value[i];
            if (!w) { u.w = 0; continue; }
            _pos.copy(w.mesh.position).project(camera);
            u.set(_pos.x * 0.5 + 0.5, _pos.y * 0.5 + 0.5, w.r * 1.25 / (camera.top - camera.bottom),
                (1 - w.t) * Math.min(0.022, w.size * 0.00012));
        }
    }

    // ---- comet tails --------------------------------------------------------

    // Soft glows left along each actor's recent path, all in one instanced draw.
    const TAIL = 14, MAX_GHOSTS = 320;
    const tails = new Map();
    let ghosts, ghostN = 0;
    function buildGhosts() {
        const geo = new THREE.PlaneGeometry(1, 1);
        geo.rotateX(-Math.PI / 2);
        ghosts = new THREE.InstancedMesh(geo, new THREE.ShaderMaterial({
            vertexShader: S.plain, fragmentShader: S.ghost,
            transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
        }), MAX_GHOSTS);
        for (let i = 0; i < MAX_GHOSTS; i++) ghosts.setColorAt(i, _color.setRGB(0, 0, 0));
        ghosts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        ghosts.instanceColor.setUsage(THREE.DynamicDrawUsage);
        ghosts.frustumCulled = false;
        ghosts.renderOrder = 1;
        scene.add(ghosts);
    }
    function ghost(x, h, y, size, color, power) {
        if (ghostN >= MAX_GHOSTS) return;
        _m4.compose(_pos.set(x, h, y), _quat, _scale.set(size, 1, size));
        ghosts.setMatrixAt(ghostN, _m4);
        ghosts.setColorAt(ghostN++, _color.set(color).multiplyScalar(power));
    }
    function tail(actor, x, y, size, color, power, dt) {
        let q = tails.get(actor);
        if (!q) tails.set(actor, q = { points: [], wait: 0, seen: 0 });
        q.seen = frameId;
        const head = q.points[0];
        // A jump (gate, respawn) must not draw a line across the board.
        if (head && Math.hypot(head.x - x, head.y - y) > 45) q.points.length = 0;
        if (dt > 0 && (q.wait -= dt) <= 0) {
            q.wait = 0.024;
            q.points.unshift({ x: x, y: y });
            if (q.points.length > TAIL) q.points.pop();
        }
        q.points.forEach((p, i) => {
            if (i < 3) return;
            const k = 1 - (i + 1) / (TAIL + 1);
            ghost(p.x, LAND_H + 4, p.y, size * (0.35 + 0.65 * k), color, power * k * k);
        });
    }
    function flushGhosts() {
        ghosts.count = ghostN;
        ghosts.instanceMatrix.needsUpdate = true;
        ghosts.instanceColor.needsUpdate = true;
        tails.forEach((q, actor) => { if (q.seen !== frameId) tails.delete(actor); });
    }

    // Tell the board shaders about something that glows.
    function light(x, y, radius, power, color) {
        const n = U.uActors.value;
        if (n >= MAX_ACTORS) return;
        U.uActor.value[n].set(x, y, radius, power);
        U.uActorCol.value[n].set(color);
        U.uActors.value = n + 1;
    }

    // ---- the world around the board -------------------------------------------

    let dust;
    function buildDust() {
        const N = 150, seeds = new Float32Array(N * 4), geo = new THREE.BufferGeometry();
        for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
        geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
        dust = new THREE.Points(geo, new THREE.ShaderMaterial({
            uniforms: {
                uTime: U.uTime, uTheme: U.uTheme, uPx: { value: 1 }, uAspect: { value: 1 },
                uStage: { value: new THREE.Vector4() }, uDust: { value: new THREE.Color() }
            },
            vertexShader: S.dust.vertex, fragmentShader: S.dust.fragment,
            transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending
        }));
        dust.frustumCulled = false;
        dust.renderOrder = 5;
        scene.add(dust);
    }

    // ---- post-processing --------------------------------------------------------

    // Hand-rolled, because EffectComposer is not part of three.min.js: render the
    // scene in HDR, keep the bright parts, blur them at 1/4, 1/8 and 1/16 size, add back.
    const post = { on: false, targets: null, sky: null };
    let tierSetting = 'auto', tier = 2;
    let skyDirty = true;

    function buildPost() {
        post.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        post.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
        post.quad.frustumCulled = false;
        post.scene = new THREE.Scene();
        post.scene.add(post.quad);
        const pass = (fragmentShader, uniforms) => new THREE.ShaderMaterial({
            uniforms: uniforms, vertexShader: S.screen, fragmentShader: fragmentShader,
            depthTest: false, depthWrite: false
        });
        const tex = () => ({ value: null });
        post.back = pass(S.backdrop, {
            uTime: U.uTime, uTheme: U.uTheme, uAspect: { value: 1 }, uYaw: { value: 0 }, uDim: { value: 1 }, uSky: { value: new THREE.Color() }
        });
        post.bright = pass(S.bright, { tex: tex(), px: { value: new THREE.Vector2() } });
        post.blur = pass(S.blur, { tex: tex(), dir: { value: new THREE.Vector2() } });
        post.mix = pass(S.mix, {
            tScene: tex(), tNear: tex(), tMid: tex(), tFar: tex(),
            uPunch: { value: 0 }, uAspect: { value: 1 }, uTime: U.uTime,
            uRipple: { value: Array.from({ length: 3 }, () => new THREE.Vector4()) }
        });
    }

    /** Fit the canvas to the window and the camera to #stage. */
    function resize() {
        if (!ready || lost) return;
        const r = stage.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
        if (!r.width || !vw || !vh) return;
        rect = { left: r.left, top: r.top, width: r.width, vw: vw, vh: vh };
        const unit = BOARD_W / CAMERA_FIT / r.width; // world units per CSS pixel
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        bounds = { left: -cx * unit, right: (vw - cx) * unit, top: cy * unit, bottom: (cy - vh) * unit };
        applyView();

        const T = TIERS[tier];
        const ratio = Math.max(0.5, Math.min(T.ratio, window.devicePixelRatio, Math.sqrt(T.pixels / (vw * vh))));
        renderer.setPixelRatio(ratio);
        renderer.setSize(vw, vh);
        P.points.material.uniforms.uScale.value = ratio / unit;
        const d = dust.material.uniforms;
        d.uPx.value = ratio;
        d.uAspect.value = post.back.uniforms.uAspect.value = post.mix.uniforms.uAspect.value = vw / vh;
        d.uStage.value.set(r.left / vw, 1 - r.bottom / vh, r.right / vw, 1 - r.top / vh);
        U.uDetail.value = tier > 0 ? 1 : 0;

        if (post.targets) post.targets.forEach(t => t.dispose());
        if (post.sky) post.sky.dispose();
        const w = Math.round(vw * ratio), h = Math.round(vh * ratio);
        const target = (div, opts) => new THREE.WebGLRenderTarget(Math.ceil(w / div), Math.ceil(h / div),
            Object.assign({ type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: false }, opts));
        post.sky = target(3);
        scene.background = post.sky.texture;
        skyDirty = true;
        post.on = T.bloom;
        post.targets = T.bloom ? [target(1, { samples: Math.min(T.samples, hdrSamples), depthBuffer: true }),
            target(4), target(4), target(8), target(8), target(16), target(16)] : null;
    }

    function drawPass(material, to) {
        post.quad.material = material;
        renderer.setRenderTarget(to);
        renderer.render(post.scene, post.cam);
    }

    function blurInto(source, a, b) {
        const u = post.blur.uniforms;
        u.tex.value = source.texture; u.dir.value.set(1 / a.width, 0); drawPass(post.blur, b);
        u.tex.value = b.texture; u.dir.value.set(0, 1 / a.height); drawPass(post.blur, a);
    }

    function draw() {
        // On the lowest tier the backdrop is painted once and stays still.
        if (skyDirty || (tier > 0 && motion)) {
            post.back.uniforms.uYaw.value = view.yaw;
            post.back.uniforms.uDim.value = menu ? 0.6 : 0.34;
            drawPass(post.back, post.sky);
            skyDirty = false;
        }
        if (!post.on) {
            renderer.setRenderTarget(null);
            renderer.render(scene, camera);
            return;
        }
        const [full, a, b, c, d, e, f] = post.targets;
        renderer.setRenderTarget(full);
        renderer.render(scene, camera);
        post.bright.uniforms.tex.value = full.texture;
        post.bright.uniforms.px.value.set(1 / full.width, 1 / full.height);
        drawPass(post.bright, a);
        blurInto(a, a, b);
        blurInto(a, c, d);
        blurInto(c, e, f);
        blurInto(e, e, f);
        const u = post.mix.uniforms;
        u.tScene.value = full.texture; u.tNear.value = a.texture; u.tMid.value = c.texture; u.tFar.value = e.texture;
        u.uPunch.value = punch;
        drawPass(post.mix, null);
    }

    // In auto mode, step down a tier when most frames of a 1.5 second window are slow.
    // Counting frames, not time, keeps a single long hitch from triggering it.
    let watched = 0, frames = 0, slow = 0, skipFrame = false;
    function resetWatch() { watched = frames = slow = 0; }
    document.addEventListener('visibilitychange', () => { skipFrame = true; resetWatch(); });
    function watchSpeed(rawDt) {
        if (skipFrame) { skipFrame = false; return; } // the gap while the tab was hidden
        if (tierSetting !== 'auto' || tier === 0) return;
        watched += Math.min(rawDt, 0.25);
        frames++;
        if (rawDt > 0.022) slow++;
        if (watched < 1.5) return;
        if (slow > frames / 2) { tier--; resize(); }
        resetWatch();
    }

    // ---- models -----------------------------------------------------------------

    // Everything of one type shares geometry and material: spawning one is only a
    // couple of Object3D allocations.
    const cache = new Map();
    function shared(key, make) {
        if (!cache.has(key)) cache.set(key, make());
        return cache.get(key);
    }
    const glowMat = (key, color, strength) => shared('mat:' + key, () => new THREE.MeshStandardMaterial({
        color: color, emissive: color, emissiveIntensity: strength, roughness: 0.25, metalness: 0.2
    }));
    // Polished metal tinted with the type's colour; it mostly shows reflections.
    const metalMat = (key, color) => shared('metal:' + key, () => new THREE.MeshStandardMaterial({
        color: new THREE.Color(color).lerp(new THREE.Color(0x8090a8), 0.35), roughness: 0.22, envMapIntensity: 1.3,
        metalness: scene.environment ? 1 : 0.3 // bare metal is black with nothing to reflect
    }));

    // Joins geometries into one, so a detailed model still costs one draw call.
    function merge(parts) {
        const pos = [], nor = [];
        for (const part of parts) {
            const g = part.index ? part.toNonIndexed() : part;
            pos.push(...g.attributes.position.array);
            nor.push(...g.attributes.normal.array);
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
        return geo;
    }
    // Cones standing on a sphere of radius r, pointing out along each direction.
    function spikes(directions, r, size, length) {
        const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion();
        return merge(directions.map(d => {
            const v = new THREE.Vector3(...d).normalize();
            const g = new THREE.ConeGeometry(size, length, 5);
            g.applyQuaternion(q.setFromUnitVectors(up, v));
            return g.translate(v.x * r, v.y * r, v.z * r);
        }));
    }
    const around = (n, y) => Array.from({ length: n }, (_, i) =>
        [Math.cos(i / n * Math.PI * 2), y || 0, Math.sin(i / n * Math.PI * 2)]);

    const part = (key, make, material) => new THREE.Mesh(shared('geo:' + key, make), material);

    // Each builder returns { spin, face }: spin tumbles, face turns to where the enemy
    // is heading. The glowing part always carries the type's colour.
    const MODELS = {
        // A lit core between two turning half-shells.
        normal: (glow, metal) => {
            const spin = new THREE.Group();
            const shell = () => merge([-1, 1].map(s => {
                const g = new THREE.SphereGeometry(TILE * 0.54, 22, 8, 0, Math.PI * 2, 0, Math.PI * 0.24);
                return g.rotateX(s * Math.PI / 2);
            }));
            spin.add(part('orb', () => new THREE.SphereGeometry(TILE * 0.47, 20, 14), glow), part('orbShell', shell, metal));
            return { spin: spin };
        },
        // A dart that points where it flies.
        fast: (glow, metal) => {
            const face = new THREE.Group();
            face.add(
                part('dart', () => new THREE.ConeGeometry(TILE * 0.36, TILE * 1.35, 4).rotateX(Math.PI / 2).scale(1, 0.7, 1), glow),
                part('dartFins', () => merge([-1, 1].map(s =>
                    new THREE.ConeGeometry(TILE * 0.2, TILE * 0.9, 3).rotateX(Math.PI / 2).scale(1.4, 0.4, 1).translate(s * TILE * 0.42, 0, -TILE * 0.3))), metal));
            return { face: face };
        },
        // A tumbling mine.
        destroyer: (glow, metal) => {
            const spin = new THREE.Group();
            const all = around(6).concat(around(4, 1), around(4, -1));
            spin.add(part('mine', () => new THREE.DodecahedronGeometry(TILE * 0.42), glow),
                part('mineSpikes', () => spikes(all, TILE * 0.5, TILE * 0.13, TILE * 0.42), metal));
            return { spin: spin };
        },
        // An eye that never stops looking at the player.
        homing: (glow, metal) => {
            const eye = new THREE.Group();
            eye.rotation.order = 'YXZ';
            const pupil = part('pupil', () => new THREE.SphereGeometry(TILE * 0.17, 12, 10), shared('mat:pupil', () => new THREE.MeshBasicMaterial({ color: 0x05000a })));
            const iris = part('iris', () => new THREE.SphereGeometry(TILE * 0.34, 18, 12), shared('mat:iris', () => new THREE.MeshBasicMaterial({ color: 0xe2b8ff })));
            iris.position.z = TILE * 0.26;
            pupil.position.z = TILE * 0.48;
            eye.add(part('eyeball', () => new THREE.SphereGeometry(TILE * 0.5, 22, 16), glow), iris, pupil,
                part('eyeRim', () => new THREE.TorusGeometry(TILE * 0.4, 1.6, 8, 28).translate(0, 0, TILE * 0.3), metal));
            return { eye: eye };
        },
        // A cube rattling inside a cage.
        bouncer: (glow, metal) => {
            const spin = new THREE.Group();
            const cage = () => {
                const s = TILE * 0.44, bars = [];
                for (const a of [-s, s]) for (const b of [-s, s]) {
                    bars.push(new THREE.BoxGeometry(2 * s + 2, 2, 2).translate(0, a, b));
                    bars.push(new THREE.BoxGeometry(2, 2 * s + 2, 2).translate(a, 0, b));
                    bars.push(new THREE.BoxGeometry(2, 2, 2 * s + 2).translate(a, b, 0));
                }
                return merge(bars);
            };
            spin.add(part('cube', () => new THREE.BoxGeometry(TILE * 0.56, TILE * 0.56, TILE * 0.56), glow), part('cage', cage, metal));
            return { spin: spin };
        },
        // A low six-legged walker.
        crawler: (glow, metal) => {
            const face = new THREE.Group();
            face.add(
                part('bug', () => new THREE.SphereGeometry(TILE * 0.36, 16, 10).scale(0.85, 0.55, 1.25), glow),
                part('bugPlate', () => new THREE.SphereGeometry(TILE * 0.4, 16, 6, 0, Math.PI * 2, 0, Math.PI * 0.32).scale(0.8, 0.7, 1.2), metal),
                part('bugLegs', () => merge([-1, 1].flatMap(s => [-1, 0, 1].map(i =>
                    new THREE.BoxGeometry(TILE * 0.5, 1.6, 1.6).rotateZ(s * -0.5).rotateY(-s * i * 0.5).translate(s * TILE * 0.45, -1.5, i * TILE * 0.32)))), metal));
            return { face: face, walk: face.children[2] };
        }
    };

    // The thin ring every enemy shares makes them one family at a glance.
    function makeRing(radius, tube, color, opacity) {
        const ring = new THREE.Mesh(
            shared('ring:' + radius + ':' + tube, () => new THREE.TorusGeometry(radius, tube, 6, 36)),
            shared('ringmat:' + color, () => new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: opacity }))
        );
        ring.rotation.x = Math.PI / 2;
        return ring;
    }

    // A dark shell drawn inside out: keeps silhouettes readable against glow and bloom.
    function outline(mesh, grow) {
        const shell = new THREE.Mesh(mesh.geometry, shared('mat:outline', () => new THREE.MeshBasicMaterial({ color: 0x02040a, side: THREE.BackSide })));
        shell.scale.setScalar(grow || 1.22);
        mesh.add(shell);
    }

    function makeEnemy(type) {
        const color = ENEMY_COLORS[type];
        const model = MODELS[type](glowMat(type, color, 0.9), metalMat(type, color));
        const group = new THREE.Group();
        for (const k of ['spin', 'face', 'eye']) if (model[k]) group.add(model[k]);
        for (const child of group.children) { child.scale.setScalar(1.18); outline(child.children[0]); }
        group.add(makeRing(TILE * 0.8, 0.8, color, 0.55));
        group.userData = model;
        return group;
    }

    function buildPlayer() {
        playerMesh = new THREE.Group();
        const hull = new THREE.Group();
        const shape = new THREE.Shape();
        [[0, 13], [4, 3], [10, -8], [4, -5], [0, -8], [-4, -5], [-10, -8], [-4, 3]].forEach(([x, y], i) =>
            i ? shape.lineTo(x, y) : shape.moveTo(x, y));
        const body = new THREE.ExtrudeGeometry(shape, { depth: 2.5, bevelThickness: 1.6, bevelSize: 1, bevelSegments: 2 });
        body.rotateX(Math.PI / 2).translate(0, 2.5, 0);
        const glow = new THREE.MeshStandardMaterial({ color: COLOR_PLAYER, emissive: COLOR_PLAYER, emissiveIntensity: 0.72, roughness: 0.25, metalness: 0.3 });
        const jet = new THREE.Mesh(new THREE.SphereGeometry(2.4, 10, 8).scale(1.8, 0.8, 1).translate(0, 1, -7),
            new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.5, 1) }));
        const canopy = new THREE.Mesh(new THREE.SphereGeometry(3, 14, 10).scale(0.8, 0.8, 1.7).translate(0, 3.6, 1.5),
            new THREE.MeshStandardMaterial({ color: 0x0a1020, roughness: 0.05, metalness: 1 }));
        hull.add(new THREE.Mesh(body, glow), jet, canopy);
        hull.scale.setScalar(1.25);
        outline(hull.children[0], 1.2);
        const ring = new THREE.Mesh(new THREE.TorusGeometry(TILE * 0.95, 0.8, 8, 48),
            new THREE.MeshBasicMaterial({ color: COLOR_PLAYER, transparent: true, opacity: 0.5 }));
        ring.rotation.x = Math.PI / 2;
        playerMesh.add(hull, ring);
        playerMesh.userData = { hull: hull, glow: glow, jet: jet, ring: ring, heading: 0 };
        scene.add(playerMesh);

        shieldMesh = new THREE.Mesh(new THREE.SphereGeometry(TILE * 1.05, 32, 20), new THREE.ShaderMaterial({
            uniforms: { uTime: U.uTime }, vertexShader: S.plain, fragmentShader: S.shield,
            transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
        }));
        shieldMesh.visible = false;
        scene.add(shieldMesh);
    }

    // Powerups are flat square tiles facing the camera with an icon on them, so they
    // can never be mistaken for the round, spinning enemies.
    function makeItem(type) {
        return new THREE.Sprite(shared('mat:item:' + type, () => {
            const c = document.createElement('canvas');
            c.width = c.height = 128;
            const g = c.getContext('2d');
            const color = '#' + new THREE.Color(ITEM_COLORS[type]).getHexString();
            g.fillStyle = color;
            g.fillRect(0, 0, 128, 128);
            g.fillStyle = '#050b16';
            g.fillRect(9, 9, 110, 110);
            g.translate(19, 19);
            g.scale(3.75, 3.75);
            const path = new Path2D(ITEM_ICONS[type].d);
            g.fillStyle = g.strokeStyle = color;
            g.lineWidth = 2.4;
            g.lineCap = 'round';
            if (ITEM_ICONS[type].line) g.stroke(path); else g.fill(path);
            const map = new THREE.CanvasTexture(c);
            map.encoding = THREE.sRGBEncoding;
            return new THREE.SpriteMaterial({ map: map, depthTest: false });
        }));
    }

    // What makes each boss recognisable: its core and the metal around it.
    const BOSSES = {
        guard: {
            core: () => new THREE.IcosahedronGeometry(16, 1),
            armor: () => merge([0, 1, 2].map(i => new THREE.TorusGeometry(25, 2.6, 8, 18, 1.5).rotateX(Math.PI / 2).rotateY(i * 2.094))
                .concat(spikes(around(6), 26, 3.4, 12)))
        },
        eroder: {
            core: () => new THREE.OctahedronGeometry(18, 0),
            armor: () => merge([new THREE.TorusGeometry(22, 3, 8, 30).rotateX(Math.PI / 2), spikes(around(12), 27, 4, 13),
                spikes(around(8, 0.9), 20, 3, 9)])
        },
        splitter: {
            core: () => merge(around(3).map(d => new THREE.OctahedronGeometry(12).scale(0.75, 1.1, 0.75).translate(d[0] * 9, 0, d[2] * 9))),
            armor: () => merge(around(6).map(d => new THREE.OctahedronGeometry(6).scale(0.8, 1.9, 0.8).translate(d[0] * 26, 0, d[2] * 26))
                .concat(new THREE.TorusGeometry(26, 1.4, 6, 40).rotateX(Math.PI / 2)))
        },
        king: {
            core: () => new THREE.DodecahedronGeometry(16, 0),
            armor: () => merge([new THREE.TorusGeometry(24, 2.2, 8, 40).rotateX(Math.PI / 2),
                merge(around(8).map((d, i) => new THREE.ConeGeometry(3, i % 2 ? 14 : 22, 5).translate(d[0] * 24, i % 2 ? 7 : 11, d[2] * 24)))])
        }
    };

    function makeBoss(e) {
        const color = BOSS_COLORS[e.kind], kind = BOSSES[e.kind];
        const group = new THREE.Group();
        const core = part('boss' + e.kind, kind.core, shared('mat:boss' + e.kind, () => new THREE.MeshStandardMaterial({
            color: e.kind === 'king' ? 0xffffff : 0x1c1420, emissive: color, emissiveIntensity: 0.6, roughness: 0.3, metalness: 0.6, flatShading: true
        })));
        const metal = metalMat('boss' + e.kind, color);
        metal.emissive.set(color).multiplyScalar(0.22); // never lost against the dark floor
        const armor = part('armor' + e.kind, kind.armor, metal);
        outline(core, 1.14);
        // Remaining health orbits the boss, one gold pip per core left on the board.
        const pips = new THREE.Group();
        for (let i = 0; i < e.maxHp; i++) {
            const pip = part('pip', () => new THREE.OctahedronGeometry(4.5), shared('mat:pip', () => new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.15, 0.3) })));
            const a = i / e.maxHp * Math.PI * 2;
            pip.position.set(Math.cos(a) * 40, 0, Math.sin(a) * 40);
            pips.add(pip);
        }
        group.add(core, armor, pips);
        group.userData = { core: core, armor: armor, pips: pips };
        return group;
    }

    function makeCrystal() {
        const boss = world.def.boss;
        const color = boss ? 0xffd84a : 0xb8fbff;
        const key = boss ? 'coreCrystal' : 'gem';
        const group = new THREE.Group();
        const gem = part('gem', () => merge([new THREE.OctahedronGeometry(TILE * 0.46).scale(1, 1.5, 1)]
            .concat(new THREE.TorusGeometry(TILE * 0.62, 0.9, 6, 32).rotateX(Math.PI / 2))),
            shared('mat:' + key, () => new THREE.MeshStandardMaterial({
                color: color, emissive: color, emissiveIntensity: 0.55, roughness: 0.05, metalness: 0.5, flatShading: true, envMapIntensity: 1.6
            })));
        const beam = part('beam', () => new THREE.CylinderGeometry(1.4, 3, 70, 8, 1, true), shared('mat:beam' + key, () => new THREE.MeshBasicMaterial({
            color: color, transparent: true, opacity: 0.26, depthWrite: false, blending: THREE.AdditiveBlending
        })));
        beam.position.y = 38;
        group.add(gem, beam);
        group.userData = { core: gem };
        return group;
    }

    const flatPlane = (w, h) => new THREE.PlaneGeometry(w, h).rotateX(-Math.PI / 2);
    const effectMat = (key, fragment, uniforms) => shared('fx:' + key, () => new THREE.ShaderMaterial({
        uniforms: Object.assign({ uTime: U.uTime }, uniforms), vertexShader: S.plain, fragmentShader: fragment,
        transparent: true, depthWrite: false
    }));

    // Vent: a core that is always visible and the full blast area, drawn from the
    // warning on so its reach is never a guess.
    const blastMat = fire => effectMat('blast' + fire, S.blast, { uFire: { value: fire } });
    const edgeMat = (key, color, opacity) => shared('mat:edge' + key, () => new THREE.MeshBasicMaterial({
        color: color, transparent: true, opacity: opacity, depthWrite: false
    }));
    function makeVent() {
        const group = new THREE.Group();
        const core = part('ventCore', () => merge([new THREE.TorusGeometry(9, 2.4, 6, 6).rotateX(Math.PI / 2), spikes(around(6), 12, 2, 5)]), metalMat('vent', 0xffa040));
        const heart = part('ventHeart', () => new THREE.CircleGeometry(7, 20).rotateX(-Math.PI / 2), edgeMat('Heart', 0xff7a20, 0.9));
        const area = part('ventArea', () => flatPlane(VENT.radius * 2, VENT.radius * 2), blastMat(0));
        const edge = part('ventEdge', () => new THREE.RingGeometry(VENT.radius - 2, VENT.radius, 48).rotateX(-Math.PI / 2), edgeMat('Cold', 0xffa040, 0.4));
        area.position.y = -0.8;
        group.add(core, heart, area, edge);
        group.userData = { core: core, area: area, edge: edge };
        return group;
    }

    function makeGate(g) {
        const color = GATE_COLORS[Math.floor(world.gates.indexOf(g) / 2) % 2];
        const group = new THREE.Group();
        group.add(part('gate', () => flatPlane(40, 40), effectMat('gate' + color, S.gate, { uColor: { value: new THREE.Color(color) } })),
            part('gateRim', () => new THREE.TorusGeometry(19, 1.8, 8, 40).rotateX(Math.PI / 2), metalMat('gate' + color, color)));
        group.userData = { color: color };
        return group;
    }

    const rayMat = (vertical, fire) => effectMat('ray' + vertical + fire, S.ray, { uFire: { value: fire }, uLong: { value: vertical ? 1 : 0 } });
    function makeBeam(b) {
        const mesh = part('ray' + b.vertical, () => flatPlane(b.vertical ? BEAM.half * 2 : BOARD_W, b.vertical ? BOARD_H : BEAM.half * 2), rayMat(b.vertical, 0));
        mesh.position.set(b.vertical ? b.at : BOARD_W / 2, LAND_H + 4, b.vertical ? BOARD_H / 2 : b.at);
        return mesh;
    }

    const makeShot = () => part('shot', () => new THREE.SphereGeometry(5, 12, 10),
        shared('mat:shot', () => new THREE.MeshBasicMaterial({ color: new THREE.Color(1.7, 0.35, 0.5) })));

    // ---- per-frame sync -------------------------------------------------

    function resetAnim() {
        landAnim = [];
        for (let x = 0; x < COLS; x++) landAnim.push(new Float32Array(ROWS));
        lastGridHash = -1;
        landAnimating = true;
    }

    function buildRock() {
        let n = 0;
        for (let x = 0; x < COLS; x++) {
            for (let y = 0; y < ROWS; y++) {
                if (!world.fixed[x][y]) continue;
                _m4.makeTranslation(x * TILE + TILE / 2, ROCK_H / 2, y * TILE + TILE / 2);
                rockMesh.setMatrixAt(n++, _m4);
            }
        }
        rockMesh.count = n;
        rockMesh.instanceMatrix.needsUpdate = true;
    }

    function syncTiles(dt) {
        const grid = world.grid;
        let hash = 2166136261;
        for (let x = 0; x < COLS; x++) {
            const col = grid[x];
            for (let y = 0; y < ROWS; y++) {
                hash ^= col[y] + x;
                hash = (hash * 16777619) | 0;
            }
        }
        if (hash === lastGridHash && !landAnimating) return;
        lastGridHash = hash;

        let landCount = 0, trailCount = 0;
        landAnimating = false;
        for (let x = 0; x < COLS; x++) {
            for (let y = 0; y < ROWS; y++) {
                const v = grid[x][y], i = (y * COLS + x) * 4;
                gridData[i] = 0;
                gridData[i + 1] = world.fixed[x][y] ? 255 : 0;
                gridData[i + 2] = world.ice[x][y] ? 255 : 0;
                gridData[i + 3] = v === TRAIL ? 255 : 0;
                if (v !== LAND) {
                    landAnim[x][y] = 0; // re-animates if captured again
                    if (v === TRAIL) {
                        _m4.makeTranslation(x * TILE + TILE / 2, TRAIL_H / 2, y * TILE + TILE / 2);
                        trailMesh.setMatrixAt(trailCount++, _m4);
                    }
                    continue;
                }
                if (world.fixed[x][y]) continue;
                let a = landAnim[x][y];
                if (a < SETTLED) {
                    a = landAnim[x][y] = motion ? Math.min(SETTLED, a + dt) : SETTLED;
                    landAnimating = true;
                }
                if (a <= 0) continue; // the ripple has not reached this block yet
                gridData[i] = 255;
                // Rise with a slight overshoot, then cool from white-hot.
                const k = Math.min(1, a / RISE) - 1;
                const h = Math.max(0.02, 1 + 2.7 * k * k * k + 1.7 * k * k);
                _pos.set(x * TILE + TILE / 2, LAND_H * h / 2, y * TILE + TILE / 2);
                _scale.set(1, h, 1);
                landMesh.setMatrixAt(landCount, _m4.compose(_pos, _quat, _scale));
                const hot = 1 - a / SETTLED;
                landMesh.setColorAt(landCount++, _color.setRGB(1 + hot * 3.5, 1 + hot * 2, 1 + hot * 3.5));
            }
        }
        landMesh.count = landCount;
        trailMesh.count = trailCount;
        landMesh.instanceMatrix.needsUpdate = true;
        landMesh.instanceColor.needsUpdate = true;
        trailMesh.instanceMatrix.needsUpdate = true;
        U.uGrid.value.needsUpdate = U.uSoft.value.needsUpdate = true;
    }

    // Shortest way round from one angle to another.
    const turn = (from, to, k) => from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * k;

    function syncPlayer(t, dt) {
        const p = world.player, u = playerMesh.userData;
        const cx = p.x + TILE / 2, cz = p.y + TILE / 2;
        const hover = LAND_H + TILE * 0.5 + Math.sin(t * 4) * 1.4;
        const dead = world.status === 'over';

        // Blink while invulnerable after losing a life.
        playerMesh.visible = dead || world.grace <= 0 || Math.floor(t * 12) % 2 === 0;
        playerMesh.position.set(cx, hover, cz);
        if (p.dir.x || p.dir.y) {
            const want = Math.atan2(p.dir.x, p.dir.y), next = turn(u.heading, want, Math.min(1, dt * 16));
            // Bank into turns.
            u.hull.rotation.z = -Math.max(-0.5, Math.min(0.5, Math.atan2(Math.sin(want - next), Math.cos(want - next))));
            u.heading = next;
        } else u.hull.rotation.z = 0;
        u.hull.rotation.y = u.heading;
        u.jet.scale.setScalar(p.moving ? 1.1 + Math.sin(t * 40) * 0.25 : 0.6);
        u.ring.scale.setScalar(1 + Math.sin(t * 5) * 0.04);

        if (dead !== lastDead) {
            lastDead = dead;
            const hex = dead ? 0xff4500 : COLOR_PLAYER;
            u.glow.color.setHex(hex);
            u.glow.emissive.setHex(hex);
            u.ring.material.color.setHex(hex);
        }
        const color = dead ? 0xff4500 : world.effects.speed > 0 ? COLOR_TRAIL : COLOR_PLAYER;
        light(cx, cz, 95, 0.75, color);
        if (motion) tail(p, cx, cz, 28, color, 0.6, world.status === 'play' ? dt : 0);

        const shield = world.effects.shield;
        // The bubble flickers during its last second.
        shieldMesh.visible = shield > 1 || (shield > 0 && Math.floor(t * 10) % 2 === 0) ||
            (!motion && world.grace > 0); // stands in for the blinking
        if (shieldMesh.visible) {
            shieldMesh.position.set(cx, hover, cz);
            shieldMesh.rotation.y = -t * 1.1;
            shieldMesh.scale.setScalar(1 + Math.sin(t * 6) * 0.04);
        }

        // Sparks behind the player while it is exposed or boosted.
        if (motion && p.moving && world.status === 'play' && (world.trailLen || world.effects.speed > 0) && Math.random() < 0.6) {
            _color.setHex(world.effects.speed > 0 ? COLOR_TRAIL : COLOR_PLAYER);
            addParticle(cx, hover, cz, (Math.random() - 0.5) * 50, 20, (Math.random() - 0.5) * 50, 0.4, 5);
        }
    }

    // Pool sync: adds meshes for new objects, removes them for dead ones. Shared
    // geometry and materials are deliberately not disposed.
    const pools = { enemies: new Map(), items: new Map(), crystals: new Map(), shots: new Map(), vents: new Map(), gates: new Map(), beams: new Map() };
    function syncPool(pool, list, make, place) {
        for (const obj of list) {
            let mesh = pool.get(obj);
            if (!mesh) {
                mesh = make(obj);
                pool.set(obj, mesh);
                scene.add(mesh);
            }
            mesh.userData.seen = frameId;
            place(mesh, obj);
        }
        pool.forEach((mesh, obj) => {
            if (mesh.userData.seen === frameId) return;
            scene.remove(mesh);
            pool.delete(obj);
        });
    }

    function placeEnemy(mesh, e, t, dt, frozen) {
        const u = mesh.userData;
        const spin = frozen ? 0 : dt * 60;
        if (e.type === 'boss') {
            mesh.position.set(e.x, LAND_H + 20, e.y);
            u.core.rotation.y += 0.02 * spin;
            u.core.rotation.x += 0.008 * spin;
            u.armor.rotation.y -= 0.018 * spin;
            u.pips.rotation.y += 0.03 * spin;
            u.pips.children.forEach((pip, i) => { pip.visible = i < e.hp; });
            // Swells and burns while charging a volley: the cue to find cover.
            const charge = e.charging ? 1 + Math.sin(t * 30) * 0.3 : 0;
            u.core.material.emissiveIntensity = 0.7 + charge * 2;
            u.armor.scale.setScalar(1 + charge * 0.14);
            light(e.x, e.y, 190, 0.6 + charge * 0.5, BOSS_COLORS[e.kind]);
            if (motion && !frozen) tail(e, e.x, e.y, 80, BOSS_COLORS[e.kind], 0.22 + charge * 0.2, dt);
            return;
        }
        const color = frozen ? COLOR_FROZEN : ENEMY_COLORS[e.type];
        mesh.position.set(e.x, LAND_H + TILE * (e.type === 'crawler' ? 0.28 : 0.45), e.y);
        if (u.spin) {
            u.spin.rotation.x += 0.045 * spin;
            u.spin.rotation.y += 0.035 * spin;
        }
        if (u.face && (e.vx || e.vy)) u.face.rotation.y = Math.atan2(e.vx, e.vy);
        if (u.walk) u.walk.rotation.y = Math.sin(t * 22) * (frozen ? 0 : 0.16);
        if (u.eye) u.eye.rotation.set(-0.7, Math.atan2(world.player.x + TILE / 2 - e.x, world.player.y + TILE / 2 - e.y), 0);
        light(e.x, e.y, 72, 0.62, color);
        if (motion && !frozen) tail(e, e.x, e.y, 24, color, 0.75, dt);
    }

    function syncActors(t, dt) {
        const frozen = world.effects.freeze > 0;
        syncPool(pools.enemies, world.enemies,
            e => e.type === 'boss' ? makeBoss(e) : makeEnemy(e.type),
            (mesh, e) => placeEnemy(mesh, e, t, dt, frozen));
        if (frozen !== lastFrozen) {
            lastFrozen = frozen;
            for (const type in ENEMY_COLORS) {
                const glow = type !== 'boss' && cache.get('mat:' + type);
                if (!glow) continue;
                const hex = frozen ? COLOR_FROZEN : ENEMY_COLORS[type];
                glow.color.setHex(hex);
                glow.emissive.setHex(hex);
                glow.emissiveIntensity = frozen ? 0.25 : 0.9;
            }
        }
        syncPool(pools.items, world.items,
            item => makeItem(item.type),
            (mesh, item) => {
                mesh.visible = item.ttl > 2 || Math.floor(t * 8) % 2 === 0; // about to vanish
                mesh.position.set(item.x, LAND_H + TILE * 0.5, item.y);
                mesh.scale.setScalar(36 + Math.sin(t * 5) * 2);
                light(item.x, item.y, 80, 0.7, ITEM_COLORS[item.type]);
            });
        syncPool(pools.crystals, world.crystals, makeCrystal, (mesh, c) => {
            mesh.position.set(c.x, LAND_H + 6 + Math.sin(t * 2 + c.x) * 2, c.y);
            mesh.userData.core.rotation.y = t * 1.2;
            light(c.x, c.y, 60, 0.45, world.def.boss ? 0xffd84a : 0x9ff4ff);
        });
        syncPool(pools.vents, world.vents, makeVent, (mesh, v) => {
            const { core, area, edge } = mesh.userData;
            const fire = v.state === 'fire', hot = v.state !== 'rest';
            mesh.position.set(v.x, 2, v.y);
            area.visible = fire || (hot && Math.floor(t * 8) % 2 === 0);
            area.material = blastMat(fire ? 1 : 0);
            edge.material = hot ? edgeMat('Hot', new THREE.Color(1.6, 0.4, 0.15), 1) : edgeMat('Cold', 0xffa040, 0.4);
            core.rotation.y = t * (hot ? 4 : 0.6);
            if (fire) light(v.x, v.y, 170, 1.2, 0xff8a30);
        });
        syncPool(pools.gates, world.gates, makeGate, (mesh, g) => {
            mesh.position.set(g.x, 3, g.y);
            light(g.x, g.y, 70, 0.5, mesh.userData.color);
        });
        syncPool(pools.beams, world.beams, makeBeam, (mesh, b) => {
            const fire = b.state === 'fire';
            mesh.material = rayMat(b.vertical, fire ? 1 : 0);
            mesh.visible = fire || !motion || Math.floor(t * 8) % 3 !== 0;
        });
        syncPool(pools.shots, world.shots, makeShot, (mesh, s) => {
            mesh.position.set(s.x, LAND_H + 6, s.y);
            light(s.x, s.y, 40, 0.6, 0xff4a70);
            if (motion && !frozen) tail(s, s.x, s.y, 17, 0xff4a70, 0.6, dt);
        });
    }

    // ---- public API used by game.js -------------------------------------

    window.Render3D = {
        init: init,
        isReady: () => ready,
        isLost: () => lost,

        /** Switch to a new world, dropping every mesh of the previous one. */
        setWorld: function (next, isMenu) {
            world = next;
            if (!ready) return;
            for (const k in pools) {
                pools[k].forEach(mesh => scene.remove(mesh));
                pools[k].clear();
            }
            tails.clear();
            theme = S.THEMES[world.def.sector];
            U.uTheme.value = world.def.sector;
            U.uLand.value.setHex(theme.land);
            U.uRock.value.setHex(theme.rock);
            U.uFloor.value.setHex(theme.floor);
            U.uLine.value.setHex(theme.line);
            post.back.uniforms.uSky.value.setHex(theme.sky);
            dust.material.uniforms.uDust.value.setHex(theme.dust);
            skyDirty = true;
            P.n = 0;
            for (const w of waves) w.mesh.visible = false;
            flashAlpha = 0;
            flashOverlay.visible = false;
            shakeTime = punch = 0;
            lastDead = lastFrozen = null;
            playerMesh.userData.heading = 0;

            // From the menu, fly down to the board; between levels, a shorter dip.
            viewFrom = menu ? Object.assign({}, view) : { tilt: 46, yaw: 0.3, zoom: 0.82, shift: 0 };
            menu = !!isMenu;
            flight = !menu && motion ? FLIGHT : 0;
            Object.assign(view, menu ? menuView(motion ? time : 0) : flight ? viewFrom : PLAY_VIEW);
            applyView();
            resetAnim();
            buildRock();
        },

        /** Draw one frame. simDt is 0 while paused, which stills the actors. */
        render: function (rawDt, simDt) {
            if (!ready || lost || !world) return;
            const dt = Math.min(rawDt, 0.05);
            time += dt;
            frameId++;
            watchSpeed(rawDt);
            syncTiles(dt);
            // Reduced motion: decorative spinning, blinking and pulsing stand still.
            const t = motion ? time : 0;
            const step = Math.min(simDt, 0.05);
            U.uTime.value = t;
            U.uActors.value = 0;
            ghostN = 0;
            syncPlayer(t, motion ? step : 1);
            syncActors(t, motion ? step : 0);
            flushGhosts();
            updateParticles(dt);
            updateCamera(dt);
            updateWaves(dt);
            draw();
        },

        /** Map a board position to a pixel on the 800x600 stage. */
        projectToScreen: function (x, y) {
            if (!ready) return { x: x, y: y };
            _pos.set(x, LAND_H + TILE * 0.5, y).applyMatrix4(restView);
            const scale = BOARD_W / rect.width;
            return {
                x: ((_pos.x * 0.5 + 0.5) * rect.vw - rect.left) * scale,
                y: ((-_pos.y * 0.5 + 0.5) * rect.vh - rect.top) * scale
            };
        },

        /** Make captured cells pop up in a wave spreading from (x, y). */
        ripple: function (cells, x, y) {
            for (const c of cells) {
                const d = Math.hypot(c.x * TILE + TILE / 2 - x, c.y * TILE + TILE / 2 - y);
                landAnim[c.x][c.y] = motion ? -Math.min(0.7, d * 0.0012) : 0;
            }
            landAnimating = true;
        },

        burst: burst,
        shockwave: shockwave,

        flash: function (durationMs, peak) {
            if (!ready || !motion) return;
            flashAlpha = peak;
            flashDecay = peak / (durationMs / 1000);
        },

        shake: function (durationMs, intensity) {
            if (!motion) return;
            shakeDuration = shakeTime = durationMs / 1000;
            shakeIntensity = intensity * 2400;
            punch = Math.min(1, intensity * 40);
        },

        itemIcons: ITEM_ICONS,
        landColor: () => theme.land,
        bossColor: kind => '#' + new THREE.Color(BOSS_COLORS[kind]).getHexString(),
        setMotion: on => { if (on !== motion) { motion = on; skyDirty = true; } },
        resize: resize,
        /** 'auto' starts at the top and steps down if frames are slow. */
        setQuality: function (q) {
            if (q === tierSetting) return; // other settings changed: keep the current tier
            tierSetting = q;
            tier = q === 'low' ? 0 : q === 'medium' ? 1 : 2;
            resetWatch();
            resize();
        },
        tier: () => tier
    };
})();
