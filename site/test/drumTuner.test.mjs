import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AMBER_CENTS,
  CAPTURE_SECONDS,
  CAPTURE_SKIP_SECONDS,
  DEFAULT_LUGS,
  DEFAULT_TENSION,
  GREEN_CENTS,
  LUGS_MAX,
  LUGS_MIN,
  MIC_CONSTRAINTS,
  RANGES,
  REFRACTORY_SECONDS,
  analyzeTap,
  centsBetween,
  clampLugs,
  createLugs,
  describeCents,
  fftInPlace,
  headline,
  lugAdvice,
  noteFromHz,
  parseTarget,
  rangeFor,
  recordLug,
  resizeLugs,
  selectLug,
  summarizeLugs,
  TENSIONS,
  tapMessage,
  tensionFor,
} from '../src/lib/drumTuner.js';

const here = dirname(fileURLToPath(import.meta.url));
const site = join(here, '..');
const RATE = 48000;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A struck head: a fundamental and inharmonic overtones, each ringing down.
function head(seconds, f, { rate = RATE, from = 0, noise = 0.002, seed = 5, modes } = {}) {
  const rand = mulberry32(seed);
  const parts = modes || [[1, 0.5, 0.14], [1.59, 0.25, 0.08], [2.14, 0.15, 0.05]];
  const n = Math.floor(seconds * rate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = from + i / rate;
    let v = (rand() * 2 - 1) * noise;
    for (const [ratio, amp, tau] of parts) v += amp * Math.exp(-t / tau) * Math.sin(2 * Math.PI * f * ratio * t);
    out[i] = v;
  }
  return out;
}

const windowOf = (f, opts) => head(CAPTURE_SECONDS, f, { from: CAPTURE_SKIP_SECONDS, ...opts });
const tenor = { minHz: RANGES.tenor.minHz, maxHz: RANGES.tenor.maxHz };

test('fft puts a pure tone in the right bin', () => {
  const n = 1024;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i += 1) re[i] = Math.sin((2 * Math.PI * 64 * i) / n);
  fftInPlace(re, im);
  let best = 0;
  for (let k = 1; k < n / 2; k += 1) if (Math.hypot(re[k], im[k]) > Math.hypot(re[best], im[best])) best = k;
  assert.equal(best, 64);
});

test('a struck head reads within 3 cents across the tenor range', () => {
  for (const f of [95, 120, 163.4, 220, 287.7, 380]) {
    const r = analyzeTap(windowOf(f), RATE, tenor);
    assert.ok(r.ok, `no pitch at ${f}`);
    assert.ok(Math.abs(centsBetween(r.hz, f)) < 3, `${f} Hz read ${r.hz}`);
  }
});

test('44.1 kHz phones read as well as 48 kHz', () => {
  const r = analyzeTap(windowOf(210, { rate: 44100 }), 44100, tenor);
  assert.ok(r.ok);
  assert.ok(Math.abs(centsBetween(r.hz, 210)) < 3);
});

test('a bass drum low in the range reads', () => {
  const r = analyzeTap(windowOf(62, { modes: [[1, 0.5, 0.3], [1.59, 0.2, 0.15]] }), RATE, { minHz: 40, maxHz: 200 });
  assert.ok(r.ok);
  assert.ok(Math.abs(centsBetween(r.hz, 62)) < 6, `read ${r.hz}`);
});

test('when an overtone is the loudest mode, two lugs still keep their ratio', () => {
  const modes = (f) => [[1, 0.1, 0.1], [1.59, 0.6, 0.12]];
  const a = analyzeTap(windowOf(180, { modes: modes() }), RATE, tenor);
  const b = analyzeTap(windowOf(180 * 1.03, { modes: modes() }), RATE, tenor);
  assert.ok(a.ok && b.ok);
  const cents = centsBetween(b.hz, a.hz);
  assert.ok(Math.abs(cents - centsBetween(1.03, 1)) < 3, `diff ${cents}`);
});

test('room noise alone has no pitch, and silence is quiet', () => {
  const noise = head(CAPTURE_SECONDS, 200, { modes: [], noise: 0.05 });
  assert.deepEqual(analyzeTap(noise, RATE, tenor), { ok: false, reason: 'no-pitch' });
  const quiet = analyzeTap(new Float32Array(16384), RATE, tenor);
  assert.equal(quiet.reason, 'quiet');
});

test('a pitch outside the range is reported with what was heard', () => {
  const r = analyzeTap(windowOf(700), RATE, tenor);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'out-of-range');
  assert.ok(Math.abs(r.heardHz - 700) < 8);
  assert.match(tapMessage(r, RANGES.tenor), /above the 80 to 450 Hz range/);
  assert.match(tapMessage({ ok: false, reason: 'quiet' }, RANGES.tenor), /too quiet/);
  assert.match(tapMessage({ ok: false, reason: 'no-pitch' }, RANGES.tenor), /No clear pitch/);
  assert.equal(tapMessage({ ok: true }, RANGES.tenor), '');
});

test('analyzeTap rejects bad input', () => {
  assert.equal(analyzeTap(null, RATE).ok, false);
  assert.equal(analyzeTap(new Float32Array(100), RATE).ok, false);
  assert.equal(analyzeTap(new Float32Array(4096), NaN).ok, false);
});

test('note names and cents', () => {
  const a4 = noteFromHz(440);
  assert.equal(a4.label, 'A4');
  assert.ok(Math.abs(a4.cents) < 1e-9);
  assert.equal(noteFromHz(261.63).label, 'C4');
  const sharp = noteFromHz(440 * 2 ** (20 / 1200));
  assert.equal(sharp.label, 'A4');
  assert.ok(Math.abs(sharp.cents - 20) < 1e-6);
  assert.equal(noteFromHz(130.81).label, 'C3');
  assert.equal(noteFromHz(-1), null);
});

test('targets parse from notes and hertz', () => {
  assert.ok(Math.abs(parseTarget('A3') - 220) < 1e-6);
  assert.ok(Math.abs(parseTarget('a3') - 220) < 1e-6);
  assert.ok(Math.abs(parseTarget('F#3') - 185) < 0.01);
  assert.ok(Math.abs(parseTarget('Bb3') - parseTarget('A#3')) < 1e-9);
  assert.equal(parseTarget('220'), 220);
  assert.equal(parseTarget('220.5 Hz'), 220.5);
  for (const bad of ['', '  ', 'H3', 'A', '5', '9000', 'hello', null, undefined]) assert.equal(parseTarget(bad), null, String(bad));
});

test('cents text reads plainly', () => {
  assert.equal(describeCents(0.2), 'in tune');
  assert.equal(describeCents(-14.4), '14 cents flat');
  assert.equal(describeCents(9.6), '10 cents sharp');
  assert.equal(describeCents(1.2), '1 cent sharp');
  assert.equal(describeCents(NaN), '');
  assert.equal(centsBetween(200, 100), 1200);
  assert.equal(centsBetween(0, 100), null);
});

test('ranges and lug counts clamp', () => {
  assert.equal(clampLugs(1), LUGS_MIN);
  assert.equal(clampLugs(40), LUGS_MAX);
  assert.equal(clampLugs('x'), DEFAULT_LUGS);
  assert.equal(rangeFor('snare').minHz, RANGES.snare.minHz);
  assert.equal(rangeFor('nope').minHz, RANGES.tenor.minHz);
  assert.deepEqual(rangeFor('custom', { minHz: 100, maxHz: 300 }), { label: 'Custom range', minHz: 100, maxHz: 300 });
  assert.equal(rangeFor('custom', { minHz: 100, maxHz: 120 }).label, RANGES.tenor.label);
  assert.equal(rangeFor('custom', { minHz: 5, maxHz: 300 }).label, RANGES.tenor.label);
});

test('lugs advance in order, wrap, and re-tap replaces', () => {
  let s = createLugs(4);
  s = recordLug(s, 200);
  s = recordLug(s, 201);
  assert.equal(s.current, 2);
  s = recordLug(s, 199);
  s = recordLug(s, 200);
  assert.equal(s.current, 0);
  s = recordLug(s, 210);
  assert.deepEqual(s.readings, [210, 201, 199, 200]);
  s = selectLug(s, 2);
  assert.equal(s.current, 2);
  assert.equal(selectLug(s, 9), s);
  assert.equal(recordLug(s, NaN), s);
  assert.equal(resizeLugs(s, 4), s);
  assert.equal(resizeLugs(s, 6).readings.length, 6);
});

test('summary compares each lug to the average, or to a target', () => {
  let s = createLugs(4);
  assert.equal(summarizeLugs(s).measured, 0);
  s = recordLug(s, 200);
  assert.equal(summarizeLugs(s).refHz, null);
  assert.equal(summarizeLugs(s).lugs[0].zone, 'none');
  s = recordLug(s, 200);
  s = recordLug(s, 200 * 2 ** (-30 / 1200));
  s = recordLug(s, 200);
  const sum = summarizeLugs(s);
  assert.equal(sum.allMeasured, true);
  assert.equal(sum.worst.number, 3);
  assert.equal(sum.lugs[2].action, 'tighten');
  assert.equal(sum.lugs[2].zone, 'off');
  assert.equal(sum.lugs[0].zone, 'good');
  assert.ok(Math.abs(sum.spread - 30) < 1e-6);
  assert.equal(sum.allEven, false);
  assert.match(lugAdvice(sum.lugs[2]), /^Tighten lug 3\.$/);

  const aimed = summarizeLugs(s, 200);
  assert.equal(aimed.usingTarget, true);
  assert.equal(aimed.refHz, 200);
  assert.ok(Math.abs(aimed.lugs[2].cents + 30) < 1e-6);
  const high = summarizeLugs(recordLug(createLugs(4), 200 * 2 ** (15 / 1200)), 200);
  assert.equal(high.lugs[0].action, 'loosen');
  assert.equal(high.lugs[0].zone, 'close');
  assert.equal(lugAdvice(high.lugs[0]), 'Loosen lug 1 a little.');
});

test('zones use the green and amber limits', () => {
  const at = (cents) => summarizeLugs(recordLug(createLugs(4), 200 * 2 ** (cents / 1200)), 200).lugs[0].zone;
  assert.equal(at(GREEN_CENTS - 0.5), 'good');
  assert.equal(at(-(GREEN_CENTS + 0.5)), 'close');
  assert.equal(at(AMBER_CENTS - 0.5), 'close');
  assert.equal(at(AMBER_CENTS + 0.5), 'off');
});

test('all lugs within the green limit reads as even', () => {
  let s = createLugs(4);
  for (const c of [0, 3, -4, 2]) s = recordLug(s, 220 * 2 ** (c / 1200));
  const sum = summarizeLugs(s);
  assert.equal(sum.allEven, true);
  assert.match(headline(sum, s), /^Even all round\. The spread is 7 cents\.$/);
});

test('the headline walks a player through the head', () => {
  let s = createLugs(4);
  assert.match(headline(summarizeLugs(s), s), /beside lug 1/);
  s = recordLug(s, 200);
  assert.match(headline(summarizeLugs(s), s), /Two taps start/);
  s = recordLug(s, 200 * 2 ** (-25 / 1200));
  s = recordLug(s, 200);
  const mid = headline(summarizeLugs(s), s);
  assert.equal(mid, 'Tighten lug 2 a little. Then tap lug 4.');
  s = recordLug(s, 200);
  assert.equal(headline(summarizeLugs(s), s), 'Tighten lug 2 a little. It is 19 cents flat. Tap it again to check.');
});

test('rope drums say ear and modern drums say lug', () => {
  assert.equal(DEFAULT_TENSION, 'modern');
  assert.equal(tensionFor('rope').part, 'ear');
  assert.equal(tensionFor('modern').part, 'lug');
  assert.equal(tensionFor('nope').part, 'lug');
  for (const t of Object.values(TENSIONS)) assert.ok(t.label && t.part);
  let s = createLugs(4);
  assert.equal(headline(summarizeLugs(s), s, 'ear'), 'Tap the head beside ear 1 to start.');
  for (const c of [0, -25, 0]) s = recordLug(s, 200 * 2 ** (c / 1200));
  const sum = summarizeLugs(s);
  assert.equal(lugAdvice(sum.lugs[1], 'ear'), 'Tighten ear 2 a little.');
  assert.equal(headline(sum, s, 'ear'), 'Tighten ear 2 a little. Then tap ear 4.');
  assert.equal(lugAdvice({ ...sum.lugs[0], action: 'even' }, 'ear'), 'Ear 1 is even.');
  assert.equal(lugAdvice(sum.lugs[1]), 'Tighten lug 2 a little.');
});

test('the worklet captures one window after a strike and then waits', () => {
  const posted = [];
  let frame = 0;
  let Registered = null;
  const context = {
    AudioWorkletProcessor: class {
      constructor() {
        this.port = { postMessage: (m) => posted.push(m), onmessage: null };
      }
    },
    registerProcessor: (name, cls) => {
      Registered = { name, cls };
    },
    sampleRate: RATE,
    Float32Array,
    Math,
    Number,
  };
  Object.defineProperty(context, 'currentFrame', { get: () => frame });
  vm.runInNewContext(readFileSync(join(site, 'public/drum-tuner-worklet.js'), 'utf8'), context);
  assert.equal(Registered.name, 'drum-tuner-capture');
  const node = new Registered.cls({ processorOptions: { skipSeconds: CAPTURE_SKIP_SECONDS, windowSeconds: CAPTURE_SECONDS, refractorySeconds: REFRACTORY_SECONDS } });

  // Quiet room, a strike at 1.0 s, a second strike 0.2 s later that must be ignored.
  const strike = head(CAPTURE_SECONDS + 0.2, 200, { from: 0 });
  const total = Math.floor(RATE * 2.5);
  const signal = head(2.5, 0, { modes: [], noise: 0.002 });
  const at = Math.floor(RATE * 1.0);
  const second = Math.floor(RATE * 1.2);
  for (let i = 0; i < strike.length && at + i < total; i += 1) signal[at + i] += strike[i];
  for (let i = 0; i < strike.length && second + i < total; i += 1) signal[second + i] += strike[i];
  for (let i = 0; i + 128 <= total; i += 128) {
    frame = i;
    node.process([[signal.subarray(i, i + 128)]]);
  }
  const taps = posted.filter((m) => m.type === 'tap');
  assert.equal(taps.length, 1);
  assert.equal(taps[0].sampleRate, RATE);
  assert.equal(taps[0].samples.length, Math.round(CAPTURE_SECONDS * RATE));
  assert.ok(posted.some((m) => m.type === 'level'));
  const r = analyzeTap(taps[0].samples, RATE, tenor);
  assert.ok(r.ok, 'captured window has a pitch');
  assert.ok(Math.abs(centsBetween(r.hz, 200)) < 8, `read ${r.hz}`);
});

test('microphone stays raw and the tuner never records or sends', () => {
  assert.equal(MIC_CONSTRAINTS.audio.echoCancellation, false);
  assert.equal(MIC_CONSTRAINTS.audio.noiseSuppression, false);
  assert.equal(MIC_CONSTRAINTS.audio.autoGainControl, false);
  for (const file of ['src/lib/drumTuner.js', 'src/lib/drumTunerPage.js', 'public/drum-tuner-worklet.js']) {
    const text = readFileSync(join(site, file), 'utf8');
    assert.doesNotMatch(text, /MediaRecorder|fetch\(|XMLHttpRequest|sendBeacon|WebSocket|localStorage|sessionStorage|indexedDB|document\.cookie/, file);
  }
});
