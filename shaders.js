/*
 * shaders.js — sector palettes and all GLSL used by render3d.js.
 *
 * Everything is drawn procedurally: no textures or other files to load, so it
 * works offline. Colours are linear HDR; values above 1 are what bloom picks up.
 */
(function () {
    'use strict';

    // One palette per sector. Land always stays clearly apart from the magenta
    // trail and the yellow player.
    const THEMES = [
        { floor: 0x0d1b34, line: 0x2f86bd, rock: 0x00c8e8, land: 0x18c860, sky: 0x1767a8, dust: 0x6fd6ff },
        { floor: 0x2a120a, line: 0xb0582a, rock: 0xff7a1e, land: 0x1f8fff, sky: 0xff5a14, dust: 0xffa040 },
        { floor: 0x0b2734, line: 0x4aa6c4, rock: 0xbdf3ff, land: 0x12a0b4, sky: 0x2fc8b8, dust: 0xe8fbff },
        { floor: 0x1a0d30, line: 0x7f4ab4, rock: 0xa04cff, land: 0xd42a4c, sky: 0x8a36e0, dust: 0xe0b8ff }
    ];

    // smoothstep with its edges reversed is undefined in GLSL, so falling edges use this.
    const FALL = `
        float fall(float hi, float lo, float x) { return 1.0 - smoothstep(lo, hi, x); }
        float sq(float x) { return x * x; }
        float angle(vec2 q) { return dot(q, q) < 1e-8 ? 0.0 : atan(q.y, q.x); }`;

    const NOISE = FALL + `
        float hash(vec2 p) {
            p = fract(p * vec2(123.34, 456.21));
            p += dot(p, p + 45.32);
            return fract(p.x * p.y);
        }
        float noise(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                       mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        float fbm(vec2 p) {
            float v = 0.0, a = 0.5;
            for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; }
            return v;
        }
        // x: distance to the nearest seed, y: closeness to a cell border, z: cell id
        vec3 cells(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            float a = 9.0, b = 9.0, id = 0.0;
            for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
                vec2 o = vec2(float(x), float(y));
                float h = hash(i + o);
                vec2 d = o + vec2(h, hash(i + o + 31.7)) - f;
                float l = dot(d, d);
                if (l < a) { b = a; a = l; id = h; } else if (l < b) b = l;
            }
            return vec3(sqrt(a), sqrt(b) - sqrt(a), id);
        }`;

    // ---- the board --------------------------------------------------------

    const BOARD_VERTEX = `
        varying vec3 vW; varying vec3 vN; varying vec3 vTint;
        void main() {
            vec4 p = vec4(position, 1.0);
            vTint = vec3(1.0);
            #ifdef USE_INSTANCING
                p = instanceMatrix * p;
            #endif
            #ifdef USE_INSTANCING_COLOR
                vTint = instanceColor;
            #endif
            vec4 w = modelMatrix * p;
            vW = w.xyz;
            vN = normalize(mat3(modelMatrix) * normal);
            gl_Position = projectionMatrix * viewMatrix * w;
        }`;

    const BOARD_COMMON = NOISE + `
        varying vec3 vW; varying vec3 vN; varying vec3 vTint;
        uniform float uTime; uniform int uTheme; uniform float uDetail;
        uniform sampler2D uGrid; // per cell: r captured, g rock, b ice, a trail
        uniform sampler2D uSoft; // the same data, filtered
        uniform vec3 uLand, uRock, uFloor, uLine;
        uniform vec4 uActor[20]; // x, z, light radius, strength
        uniform vec3 uActorCol[20];
        uniform int uActors;

        vec4 cell(vec2 c) { return texture2D(uGrid, (c + 0.5) / vec2(40.0, 30.0)); }

        // Light every actor throws on the board, and the shadow under it.
        vec4 lights(vec2 p) {
            vec3 sum = vec3(0.0);
            float shade = 1.0;
            for (int i = 0; i < 20; i++) {
                if (i >= uActors) break;
                vec2 d = p - uActor[i].xy;
                float r = uActor[i].z, q = dot(d, d) / (r * r);
                if (q > 4.0) continue;
                sum += uActorCol[i] * uActor[i].w * exp(-q * 3.2);
                d -= vec2(0.05, 0.13) * r;
                shade *= 1.0 - 0.6 * exp(-dot(d, d) / (r * r * 0.03));
            }
            return vec4(sum, shade);
        }

        // Distance (in cells) from a point to the nearest side whose neighbour does
        // not have the given kind of block, corners included.
        float shore(vec2 p, vec4 kind) {
            vec2 c = floor(p), f = p - c;
            float d = 1.0;
            for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
                if (x == 0 && y == 0) continue;
                vec2 o = vec2(float(x), float(y));
                if (dot(cell(c + o), kind) > 0.5) continue;
                vec2 near = clamp(f, o, o + 1.0) - f;
                d = min(d, length(near));
            }
            return d;
        }
        const vec3 TRAIL = vec3(1.0, 0.0, 1.0);`;

    const OUT = `
        #include <tonemapping_fragment>
        #include <encodings_fragment>`;

    // Dark glass over the backdrop, with the sector's own energy running under it.
    const FLOOR = BOARD_COMMON + `
        uniform vec4 uWave[4]; // x, z, radius, strength
        uniform vec3 uWaveCol[4];
        void main() {
            vec2 p = vW.xz, g = p / 20.0;
            vec2 a = abs(fract(g - 0.5) - 0.5) / fwidth(g);
            vec2 lines = 1.0 - min(a, 1.0);
            float line = max(lines.x, lines.y);
            vec2 m = abs(p - vec2(400.0, 300.0)) / vec2(400.0, 300.0);
            vec3 c = uFloor * (1.15 - 0.55 * max(m.x, m.y));
            c += uLine * line * 0.16;
            float dots = lines.x * lines.y;
            c += uLine * dots * 0.5;

            if (uDetail > 0.5) {
                if (uTheme == 0) {
                    // Data packets running along the grid.
                    float row = floor(g.y + 0.5), col = floor(g.x + 0.5);
                    float x = fract(p.x / 520.0 - uTime * (0.12 + 0.2 * hash(vec2(row, 3.0))) + hash(vec2(row, 1.0)));
                    float y = fract(p.y / 520.0 + uTime * (0.1 + 0.2 * hash(vec2(col, 5.0))) + hash(vec2(col, 2.0)));
                    c += uLine * (lines.y * smoothstep(0.86, 1.0, x) * step(0.55, hash(vec2(row, 9.0)))
                               + lines.x * smoothstep(0.86, 1.0, y) * step(0.6, hash(vec2(col, 8.0)))) * 1.5;
                } else if (uTheme == 1) {
                    float heat = fbm(p * 0.011 + vec2(uTime * 0.05, -uTime * 0.03));
                    c += vec3(1.0, 0.22, 0.03) * pow(heat, 5.0) * 0.6;
                } else if (uTheme == 2) {
                    c += vec3(0.25, 0.7, 0.9) * pow(fbm(p * 0.016 + 4.0), 4.0) * 0.4;
                } else {
                    float n = fbm(p * 0.008 + vec2(uTime * 0.02, uTime * 0.03));
                    c += vec3(0.42, 0.1, 0.8) * pow(n, 4.0) * 0.9;
                }
            }

            vec4 here = cell(floor(g));
            if (here.b > 0.5) {
                float d = shore(g, vec4(0.0, 0.0, 1.0, 0.0));
                vec3 v = cells(p * 0.045);
                float crack = fall(0.05, 0.0, v.y);
                vec3 ice = vec3(0.07, 0.24, 0.36) * (0.7 + 0.6 * v.z) + vec3(0.6, 0.9, 1.0) * crack * 0.35;
                ice += vec3(0.7, 0.95, 1.0) * fall(0.12, 0.04, d) * 0.7;
                float sheen = pow(0.5 + 0.5 * sin((p.x + p.y * 0.6) * 0.035 - uTime * 0.7), 14.0);
                c = mix(c, ice + sheen * 0.16, 0.86);
            }

            if (here.a > 0.5) {
                vec2 q = fract(g) - 0.5, o = floor(g);
                float wire = 0.0;
                if (cell(o + vec2(sign(q.x), 0.0)).a > 0.5) wire = fall(0.13, 0.07, abs(q.y));
                if (cell(o + vec2(0.0, sign(q.y))).a > 0.5) wire = max(wire, fall(0.13, 0.07, abs(q.x)));
                c = mix(c, vec3(1.5, 0.7, 1.5), wire);
            }

            // Captured land and the trail spill their colour onto the glass.
            vec4 s = vec4(0.0);
            for (int i = 0; i < 8; i++) {
                float an = float(i) * 0.7854;
                s += texture2D(uSoft, (g + vec2(cos(an), sin(an)) * (i % 2 == 0 ? 0.8 : 1.7)) / vec2(40.0, 30.0));
            }
            s *= 0.125;
            c += uLand * s.r * 0.3 + uRock * s.g * 0.12 + TRAIL * s.a * 0.75;

            for (int i = 0; i < 4; i++) {
                float r = abs(length(p - uWave[i].xy) - uWave[i].z);
                c += uWaveCol[i] * uWave[i].w * exp(-r * r / 160.0) * (0.35 + 1.6 * line);
            }
            vec4 l = lights(p);
            c = c * l.a + l.rgb * (0.42 + 0.75 * line);
            gl_FragColor = vec4(c, 0.9);` + OUT + `
        }`;

    // Captured territory: one continuous plate per sector, with a burning shoreline.
    const LAND = BOARD_COMMON + `
        float circuit(vec2 g, float t) {
            vec2 id = floor(g), q = fract(g) - 0.5;
            float h = hash(id);
            // Every tile joins its neighbours at the middle of each side.
            float d;
            if (h < 0.4) d = min(abs(length(q - 0.5) - 0.5), abs(length(q + 0.5) - 0.5));
            else if (h < 0.8) { q.x = -q.x; d = min(abs(length(q - 0.5) - 0.5), abs(length(q + 0.5) - 0.5)); }
            else d = min(min(abs(q.x), abs(q.y)), abs(length(q) - 0.2));
            float flow = pow(0.5 + 0.5 * sin((g.x + g.y) * 0.9 - t * 2.4 + h * 2.0), 6.0);
            return fall(0.09, 0.04, d) * (0.32 + 0.95 * flow);
        }
        float hexes(vec2 p) {
            p.x *= 1.1547;
            p.y += mod(floor(p.x), 2.0) * 0.5;
            p = abs(fract(p) - 0.5);
            return abs(max(p.x * 1.5 + p.y, p.y * 2.0) - 1.0);
        }
        void main() {
            vec2 p = vW.xz, g = p / 20.0;
            vec3 c;
            if (vN.y > 0.5) {
                float d = shore(g, vec4(1.0, 1.0, 0.0, 0.0));
                float base = 0.42, glow = 0.0;
                if (uDetail > 0.5) {
                    if (uTheme == 0) glow = circuit(g, uTime);
                    else if (uTheme == 1) {
                        float e = hexes(g * 0.62);
                        base += 0.1 * fbm(p * 0.02);
                        glow = fall(0.1, 0.02, e) * (0.35 + 0.8 * noise(g * 0.35 + uTime * 0.5));
                    } else if (uTheme == 2) {
                        vec3 v = cells(g * 0.6);
                        base = 0.26 + 0.34 * v.z;
                        glow = fall(0.05, 0.0, v.y) * 0.55
                             + pow(0.5 + 0.5 * sin(v.z * 40.0 + uTime * 1.6), 24.0) * 0.5;
                    } else {
                        float n = fbm(g * 0.42 + vec2(uTime * 0.05, 0.0) + fbm(g * 0.5 - uTime * 0.04));
                        base = 0.24 + 0.3 * n;
                        glow = pow(1.0 - abs(n * 2.0 - 1.0), 14.0) * 0.95;
                    }
                }
                c = uLand * (base + glow * 0.75);
                c += uLand * fall(0.55, 0.0, d) * 0.35;
                c += (uLand * 1.9 + 0.12) * fall(0.15, 0.07, d);
                vec4 l = lights(p);
                c = c * l.a + l.rgb * 0.38;
            } else {
                float h = clamp(vW.y / 10.0, 0.0, 1.0);
                c = uLand * (0.1 + 0.9 * h * h) * (vN.z > 0.5 ? 1.0 : 0.6);
            }
            gl_FragColor = vec4(c * vTint, 1.0);` + OUT + `
        }`;

    // Rock: dark machined metal with a lit trim along every edge.
    const ROCK = BOARD_COMMON + `
        void main() {
            vec2 p = vW.xz, g = p / 20.0, f = fract(g);
            vec3 c;
            if (vN.y > 0.5) {
                float d = shore(g, vec4(0.0, 1.0, 0.0, 0.0));
                // The board's outer rim counts as an edge too.
                vec2 o = min(g, vec2(40.0, 30.0) - g);
                d = min(d, min(o.x, o.y));
                float seam = fall(0.05, 0.0, min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y)));
                float brushed = noise(vec2(p.x * 0.9, p.y * 0.12)) * 0.5 + 0.5;
                c = mix(vec3(0.05, 0.065, 0.085), uRock, 0.2) * (0.75 + 0.5 * brushed);
                c *= 1.0 - 0.55 * seam;
                float bolt = length(f - 0.5);
                c += uRock * fall(0.13, 0.08, bolt) * 0.22;
                float run = pow(0.5 + 0.5 * sin((p.x + p.y) * 0.018 - uTime * 1.8), 8.0);
                c += uRock * fall(0.2, 0.1, d) * (0.95 + 1.1 * run);
                vec4 l = lights(p);
                c = c * l.a + l.rgb * 0.4;
            } else {
                float h = clamp(vW.y / 13.0, 0.0, 1.0);
                c = uRock * (0.06 + 0.55 * h * h) * (vN.z > 0.5 ? 1.0 : 0.6);
            }
            gl_FragColor = vec4(c, 1.0);` + OUT + `
        }`;

    const TRAIL = BOARD_COMMON + `
        void main() {
            vec2 f = abs(fract(vW.xz / 20.0) - 0.5);
            float core = fall(0.3, 0.05, max(f.x, f.y)) * step(0.5, vN.y);
            float pulse = 0.5 + 0.5 * sin((vW.x + vW.z) * 0.09 - uTime * 9.0);
            vec3 c = TRAIL * (0.95 + 0.55 * pulse) + vec3(1.0, 0.75, 1.0) * core * (0.35 + 0.75 * pulse);
            gl_FragColor = vec4(c, 1.0);` + OUT + `
        }`;

    // The slab the board stands on; its front face shows because of the tilt.
    const SLAB = BOARD_COMMON + `
        void main() {
            float h = -vW.y / 44.0; // 0 at the top edge, 1 at the bottom
            float u = (abs(vN.z) > 0.5 ? vW.x : vW.z) / 20.0;
            float rib = fall(0.06, 0.0, abs(fract(u * 0.5) - 0.5) - 0.42);
            vec3 c = mix(vec3(0.03, 0.04, 0.06), uRock * 0.16, 1.0 - h) * (0.6 + 0.4 * rib);
            c += uRock * fall(0.05, 0.0, abs(h - 0.3)) * (0.5 + 0.7 * step(0.5, fract(u * 0.25 - uTime * 0.35)));
            c *= vN.z > 0.5 ? 1.0 : 0.5;
            gl_FragColor = vec4(c * (1.0 - 0.7 * h), 1.0);` + OUT + `
        }`;

    // ---- the world behind the board ----------------------------------------

    // Drawn at a third of the resolution and stretched, which doubles as depth of field.
    const BACKDROP = NOISE + `
        varying vec2 vUv;
        uniform float uTime, uAspect, uYaw, uDim; uniform int uTheme; uniform vec3 uSky;
        void main() {
            vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0) + vec2(uYaw * 0.35, 0.0);
            vec3 c = vec3(0.0);
            float t = uTime;
            if (uTheme == 0) {
                // A city at night seen from far above: blocks, windows and traffic.
                for (int k = 0; k < 2; k++) {
                    float near = k == 0 ? 1.0 : 0.0;
                    vec2 q = p * mix(15.0, 8.0, near) + vec2(t * 0.05, t * 0.03) * (1.0 + near) + float(k) * 7.3;
                    vec2 id = floor(q), f = fract(q), m = abs(f - 0.5);
                    float h = hash(id);
                    float block = fall(0.44, 0.38, max(m.x, m.y));
                    c += uSky * block * (0.05 + 0.16 * h * h) * (0.5 + 0.5 * near);
                    vec2 w = abs(fract(f * 13.0) - 0.5);
                    float lit = step(0.86, hash(id * 7.0 + floor(f * 13.0))) * fall(0.5, 0.2, max(w.x, w.y));
                    c += mix(vec3(0.2, 0.7, 1.0), vec3(1.0, 0.75, 0.45), step(0.7, h)) * lit * block * 0.5 * near;
                    // Cars run along the streets, one stream each way.
                    float row = floor(q.y + 0.5), col = floor(q.x + 0.5);
                    float ex = exp(-sq((q.y - row) / 0.045)), ey = exp(-sq((q.x - col) / 0.045));
                    float cx = smoothstep(0.93, 1.0, fract(q.x * 0.21 - t * (0.1 + 0.12 * hash(vec2(row, 4.0))) + hash(vec2(row, 1.0))));
                    float cy = smoothstep(0.93, 1.0, fract(q.y * 0.21 + t * (0.1 + 0.12 * hash(vec2(col, 6.0))) + hash(vec2(col, 2.0))));
                    c += vec3(0.25, 0.85, 1.0) * (ex * (0.05 + cx) + ey * (0.05 + cy)) * (0.35 + 0.55 * near);
                }
            } else if (uTheme == 1) {
                // Cracked crust over moving lava.
                vec2 q = p * 3.2 + vec2(t * 0.02, -t * 0.03);
                float w = fbm(q + fbm(q * 1.7 + t * 0.06));
                vec3 v = cells(q * 1.3 + w * 0.7);
                float crack = fall(0.16, 0.0, v.y);
                c = vec3(0.045, 0.014, 0.01) * (0.5 + w);
                c += vec3(1.0, 0.2, 0.02) * crack * (0.16 + 0.5 * w * w);
                c += vec3(1.0, 0.55, 0.12) * pow(crack, 5.0) * 0.4 * w;
                c += uSky * pow(w, 5.0) * 0.6;
            } else if (uTheme == 2) {
                // Aurora over a frozen sea.
                vec3 v = cells(p * 4.0);
                c = vec3(0.012, 0.05, 0.075) * (0.7 + 0.6 * v.z) + vec3(0.1, 0.3, 0.4) * fall(0.05, 0.0, v.y) * 0.4;
                float band = 0.0;
                for (int i = 0; i < 3; i++) {
                    float k = float(i);
                    float y = 0.32 - k * 0.34 + 0.16 * sin(p.x * 2.1 + t * 0.13 + k * 2.0) + 0.1 * (fbm(vec2(p.x * 2.5 + k * 9.0, t * 0.1)) - 0.5);
                    float d = p.y - y;
                    band += (d > 0.0 ? exp(-d * 6.0) : exp(d * 30.0)) * (0.5 + 0.7 * noise(vec2(p.x * 16.0 + t * 0.6, k)));
                }
                c += mix(vec3(0.05, 0.75, 0.5), vec3(0.3, 0.35, 0.95), clamp(p.y + 0.5, 0.0, 1.0)) * band * 0.24;
            } else {
                // Spiral nebula falling into a black hole at the upper corner.
                vec2 q = p - vec2(-0.5 * uAspect + 0.14, 0.3);
                float r = length(q), an = angle(q);
                float n = fbm(vec2(an * 1.6 + 2.6 * log(r + 0.05) + t * 0.09, r * 4.0 - t * 0.1));
                n = mix(n, fbm(q * 4.0 + t * 0.03), smoothstep(2.4, 3.14, abs(an)));
                c = mix(vec3(0.05, 0.012, 0.13), uSky, n * n) * pow(n, 2.0) * 1.0;
                c += vec3(0.9, 0.15, 0.4) * pow(n, 6.0) * 0.9;
                c *= smoothstep(0.075, 0.13, r);
                c += vec3(1.0, 0.62, 0.95) * exp(-sq((r - 0.105) / 0.012)) * 0.9;
                c += uSky * exp(-r * 7.0) * 0.35 * smoothstep(0.08, 0.12, r);
            }
            vec2 e = vUv - 0.5;
            c *= 1.0 - dot(e, e) * 1.1;
            gl_FragColor = vec4(max(c, 0.0) * uDim, 1.0);
        }`;

    // Dust, embers, snow or stars drifting past; kept faint over the board itself.
    const DUST_VERTEX = `
        attribute vec4 aSeed;
        uniform float uTime, uPx, uAspect; uniform int uTheme; uniform vec4 uStage;
        varying float vA;
        void main() {
            float t = uTime, z = 0.3 + 0.7 * aSeed.z;
            vec2 v = uTheme == 0 ? vec2(0.004, 0.012) : uTheme == 1 ? vec2(0.01, 0.055) : uTheme == 2 ? vec2(-0.012, -0.05) : vec2(-0.012, 0.004);
            vec2 p = aSeed.xy + v * t * z;
            p.x += sin(t * 0.5 + aSeed.w * 40.0) * 0.012;
            p = fract(p);
            vec2 in2 = step(uStage.xy, p) * step(p, uStage.zw);
            vA = z * (0.35 + 0.65 * abs(sin(t * 0.7 + aSeed.w * 60.0))) * (in2.x * in2.y > 0.5 ? 0.16 : 0.75);
            gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
            gl_PointSize = (1.5 + 5.0 * z * aSeed.w) * uPx;
        }`;
    const DUST = FALL + `
        varying float vA; uniform vec3 uDust;
        void main() {
            float a = fall(0.5, 0.0, length(gl_PointCoord - 0.5));
            gl_FragColor = vec4(uDust * 1.2, a * vA);` + OUT + `
        }`;

    // ---- objects ------------------------------------------------------------

    const PLAIN_VERTEX = `
        varying vec2 vUv; varying vec3 vNv; varying vec3 vTint;
        void main() {
            vUv = uv;
            vNv = normalize(normalMatrix * normal);
            vec4 p = vec4(position, 1.0);
            vTint = vec3(1.0);
            #ifdef USE_INSTANCING
                p = instanceMatrix * p;
            #endif
            #ifdef USE_INSTANCING_COLOR
                vTint = instanceColor;
            #endif
            gl_Position = projectionMatrix * modelViewMatrix * p;
        }`;

    // Soft round glow; stacked along a path it becomes a comet tail.
    const GHOST = `
        varying vec2 vUv; varying vec3 vTint;
        void main() {
            float a = max(0.0, 1.0 - length(vUv - 0.5) * 2.0);
            gl_FragColor = vec4(vTint * a * a, 1.0);` + OUT + `
        }`;

    const SHIELD = `
        varying vec2 vUv; varying vec3 vNv; uniform float uTime;
        void main() {
            float rim = pow(max(0.0, 1.0 - abs(vNv.z)), 1.6);
            vec2 q = vUv * vec2(18.0, 10.0);
            q.x += mod(floor(q.y), 2.0) * 0.5;
            vec2 f = abs(fract(q) - 0.5);
            float net = smoothstep(0.38, 0.5, max(f.x, f.y));
            float scan = pow(0.5 + 0.5 * sin(vUv.y * 9.0 - uTime * 5.0), 6.0);
            gl_FragColor = vec4(vec3(0.05, 1.0, 0.45) * (rim * 1.7 + net * 0.3 + scan * 0.35), 1.0);` + OUT + `
        }`;

    const GATE = FALL + `
        varying vec2 vUv; uniform float uTime; uniform vec3 uColor;
        void main() {
            vec2 q = vUv * 2.0 - 1.0;
            float r = length(q);
            if (r > 1.0) discard;
            float an = angle(q);
            float arms = pow(0.5 + 0.5 * sin(an * 3.0 + 9.0 * log(r + 0.08) + uTime * 5.0), 2.0);
            vec3 c = uColor * arms * smoothstep(0.15, 0.7, r) * 1.1;
            c += uColor * 2.0 * fall(0.1, 0.0, abs(r - 0.9));
            gl_FragColor = vec4(c, fall(1.0, 0.94, r));` + OUT + `
        }`;

    // Blast area of a vent. uFire 0 is the warning, 1 the eruption.
    const BLAST = NOISE + `
        varying vec2 vUv; uniform float uTime, uFire;
        void main() {
            vec2 q = vUv * 2.0 - 1.0;
            float r = length(q);
            if (r > 1.0) discard;
            float n = fbm(q * 3.5 + vec2(0.0, uTime * 2.0)) + 0.35 * noise(q * 14.0 - uTime * 6.0);
            vec3 fire = mix(vec3(1.0, 0.16, 0.02), vec3(1.0, 0.85, 0.4), clamp(n * 1.3 - r * 0.5, 0.0, 1.0)) * 1.7;
            vec3 warn = vec3(1.0, 0.13, 0.04) * (0.8 + 0.6 * step(0.5, fract(r * 4.0 - uTime * 1.5)));
            gl_FragColor = vec4(mix(warn, fire, uFire), mix(0.34, 0.95, uFire) * fall(1.0, 0.93, r));` + OUT + `
        }`;

    // vUv.y runs across the beam.
    const RAY = NOISE + `
        varying vec2 vUv; uniform float uTime, uFire, uLong;
        void main() {
            float d = abs((uLong > 0.5 ? vUv.x : vUv.y) - 0.5) * 2.0;
            float along = (uLong > 0.5 ? vUv.y : vUv.x) * 40.0;
            float n = noise(vec2(along * 1.4 - uTime * 26.0, d * 3.0));
            vec3 fire = vec3(0.6, 0.12, 1.0) * (0.75 + 0.5 * n) + vec3(0.9, 0.7, 1.0) * fall(0.4, 0.0, d) * (0.45 + 0.5 * n);
            float dash = step(0.5, fract(along * 0.5 - uTime * 2.0));
            vec3 warn = vec3(0.8, 0.45, 1.0) * (0.7 + smoothstep(0.75, 0.95, d) * 1.4 + 0.25 * dash);
            gl_FragColor = vec4(mix(warn, fire, uFire), mix(0.3 + 0.5 * smoothstep(0.75, 0.95, d), 0.85 * fall(1.0, 0.8, d), uFire));` + OUT + `
        }`;

    // ---- post-processing ------------------------------------------------------

    const SCREEN_VERTEX = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

    const BRIGHT = `
        varying vec2 vUv; uniform sampler2D tex; uniform vec2 px;
        vec3 tap(vec2 o) {
            vec3 c = min(texture2D(tex, vUv + o * px).rgb, vec3(8.0));
            return c * smoothstep(0.62, 1.25, max(c.r, max(c.g, c.b)));
        }
        void main() {
            gl_FragColor = vec4((tap(vec2(-1.0)) + tap(vec2(1.0)) + tap(vec2(-1.0, 1.0)) + tap(vec2(1.0, -1.0))) * 0.25, 1.0);
        }`;

    const BLUR = `
        varying vec2 vUv; uniform sampler2D tex; uniform vec2 dir;
        void main() {
            vec3 c = texture2D(tex, vUv).rgb * 0.227;
            c += (texture2D(tex, vUv + dir * 1.385).rgb + texture2D(tex, vUv - dir * 1.385).rgb) * 0.316;
            c += (texture2D(tex, vUv + dir * 3.231).rgb + texture2D(tex, vUv - dir * 3.231).rgb) * 0.0703;
            gl_FragColor = vec4(c, 1.0);
        }`;

    // Bloom, shockwave distortion, colour fringing, and dither against banding.
    const MIX = NOISE + `
        varying vec2 vUv; uniform sampler2D tScene, tNear, tMid, tFar;
        uniform float uPunch, uAspect, uTime; uniform vec4 uRipple[3]; // centre, radius, strength
        void main() {
            vec2 uv = vUv;
            for (int i = 0; i < 3; i++) {
                if (uRipple[i].w <= 0.0) continue;
                vec2 d = (vUv - uRipple[i].xy) * vec2(uAspect, 1.0);
                float r = length(d) + 1e-4, b = (r - uRipple[i].z) / 0.022;
                uv -= d / r * b * exp(-b * b) * uRipple[i].w / vec2(uAspect, 1.0);
            }
            vec2 o = (vUv - 0.5) * uPunch * 0.008;
            vec3 c = vec3(texture2D(tScene, uv + o).r, texture2D(tScene, uv).g, texture2D(tScene, uv - o).b);
            c += texture2D(tNear, uv).rgb * 0.42 + texture2D(tMid, uv).rgb * 0.36 + texture2D(tFar, uv).rgb * 0.3;
            gl_FragColor = vec4(c, 1.0);` + OUT + `
            gl_FragColor.rgb += (hash(gl_FragCoord.xy + fract(uTime) * 61.0) - 0.5) / 200.0;
        }`;

    window.Shaders = {
        THEMES,
        board: { vertex: BOARD_VERTEX, floor: FLOOR, land: LAND, rock: ROCK, trail: TRAIL, slab: SLAB },
        backdrop: BACKDROP,
        dust: { vertex: DUST_VERTEX, fragment: DUST },
        plain: PLAIN_VERTEX,
        ghost: GHOST, shield: SHIELD, gate: GATE, blast: BLAST, ray: RAY,
        screen: SCREEN_VERTEX, bright: BRIGHT, blur: BLUR, mix: MIX
    };
})();
