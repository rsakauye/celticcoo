// On-device drum head tuner math. A tap on the head rings for a fraction of a
// second. This file finds the strongest pitch in that ring, names the note,
// and compares the lugs around a head so they can be matched.
// Nothing in this file touches the network, the microphone, or storage.
// The browser half is drumTunerPage.js. The tap capture lives in
// public/drum-tuner-worklet.js, which cannot import from the bundle.

export { MIC_CONSTRAINTS } from './drumPractice.js';

// The page reads from the first CAPTURE_SKIP_SECONDS after the strike for
// CAPTURE_SECONDS. The first few milliseconds are the stick, not the head,
// and a head's pitch glides down a little as it settles.
export const CAPTURE_SKIP_SECONDS = 0.03;
export const CAPTURE_SECONDS = 0.34;
export const REFRACTORY_SECONDS = 0.6;

// Starting search ranges. The tuner takes the strongest pitch inside the
// range, so a tighter range stops a ringing overtone from winning.
export const RANGES = {
  snare: { label: 'Snare drum', minHz: 150, maxHz: 900 },
  tenor: { label: 'Tenor drum', minHz: 80, maxHz: 450 },
  bass: { label: 'Bass drum', minHz: 40, maxHz: 200 },
};
export const RANGE_IDS = Object.keys(RANGES);
export const DEFAULT_RANGE = 'tenor';
export const HZ_FLOOR = 30;
export const HZ_CEILING = 2500;

// How the drum is tensioned. A modern drum has rods and lugs. A rope drum has
// leather ears on the ropes. The pitch reading is the same. Only the words differ.
export const TENSIONS = {
  modern: { label: 'Modern (rods and lugs)', part: 'lug' },
  rope: { label: 'Rope tension (ears)', part: 'ear' },
};
export const TENSION_IDS = Object.keys(TENSIONS);
export const DEFAULT_TENSION = 'modern';

export function tensionFor(id) {
  return TENSIONS[id] || TENSIONS[DEFAULT_TENSION];
}

const cap = (word) => word.charAt(0).toUpperCase() + word.slice(1);

export const LUGS_MIN = 4;
export const LUGS_MAX = 12;
export const DEFAULT_LUGS = 8;

// How far a lug may sit from the target before it is called out.
export const GREEN_CENTS = 8;
export const AMBER_CENTS = 20;

const FFT_PAD = 4;
const MIN_PROMINENCE = 8;
const OUT_OF_RANGE_RATIO = 2;
const QUIET_PEAK = 0.002;
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function clampLugs(count) {
  const n = Number(count);
  if (!Number.isFinite(n)) return DEFAULT_LUGS;
  return Math.min(LUGS_MAX, Math.max(LUGS_MIN, Math.round(n)));
}

export function rangeFor(id, custom) {
  if (id === 'custom' && custom) {
    const lo = Number(custom.minHz);
    const hi = Number(custom.maxHz);
    if (Number.isFinite(lo) && Number.isFinite(hi) && lo >= HZ_FLOOR && hi <= HZ_CEILING && hi >= lo * 1.5) {
      return { label: 'Custom range', minHz: lo, maxHz: hi };
    }
  }
  return RANGES[id] || RANGES[DEFAULT_RANGE];
}

export function centsBetween(hz, refHz) {
  if (!Number.isFinite(hz) || !Number.isFinite(refHz) || hz <= 0 || refHz <= 0) return null;
  return 1200 * Math.log2(hz / refHz);
}

export function formatHz(hz) {
  return Number.isFinite(hz) ? `${hz.toFixed(1)} Hz` : '';
}

export function describeCents(cents) {
  if (!Number.isFinite(cents)) return '';
  if (Math.abs(cents) < 0.5) return 'in tune';
  const n = Math.round(Math.abs(cents));
  return `${n} ${n === 1 ? 'cent' : 'cents'} ${cents < 0 ? 'flat' : 'sharp'}`;
}

export function noteFromHz(hz, a4 = 440) {
  if (!Number.isFinite(hz) || hz <= 0) return null;
  const midi = 69 + 12 * Math.log2(hz / a4);
  const nearest = Math.round(midi);
  const name = NOTE_NAMES[((nearest % 12) + 12) % 12];
  const octave = Math.floor(nearest / 12) - 1;
  return { name, octave, label: `${name}${octave}`, cents: (midi - nearest) * 100 };
}

/** "A3", "F#3", "Bb2", "220" or "220 Hz" to hertz. Null for anything else. */
export function parseTarget(text, a4 = 440) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return null;
  let hz = null;
  const note = /^([A-Ga-g])([#♯b♭]?)(-?\d)$/.exec(s);
  if (note) {
    const accidental = note[2] === '#' || note[2] === '♯' ? 1 : note[2] ? -1 : 0;
    const midi = (Number(note[3]) + 1) * 12 + SEMITONES[note[1].toUpperCase()] + accidental;
    hz = a4 * 2 ** ((midi - 69) / 12);
  } else {
    const num = /^(\d+(?:\.\d+)?)\s*(?:hz)?$/i.exec(s);
    if (num) hz = Number(num[1]);
  }
  if (!Number.isFinite(hz) || hz < HZ_FLOOR || hz > HZ_CEILING) return null;
  return hz;
}

// ---- Spectrum --------------------------------------------------------------

export function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const stepR = Math.cos(ang);
    const stepI = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wr = 1;
      let wi = 0;
      for (let k = 0; k < half; k += 1) {
        const a = i + k;
        const b = a + half;
        const vr = re[b] * wr - im[b] * wi;
        const vi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - vr;
        im[b] = im[a] - vi;
        re[a] += vr;
        im[a] += vi;
        const next = wr * stepR - wi * stepI;
        wi = wr * stepI + wi * stepR;
        wr = next;
      }
    }
  }
}

function nextPow2(n) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/** Magnitude spectrum of a Hann-windowed, zero-padded copy of the samples. */
export function spectrum(samples, sampleRate) {
  const n = samples.length;
  const size = nextPow2(n * FFT_PAD);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  let mean = 0;
  for (let i = 0; i < n; i += 1) mean += samples[i];
  mean /= n;
  for (let i = 0; i < n; i += 1) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    re[i] = (samples[i] - mean) * w;
  }
  fftInPlace(re, im);
  const half = size >> 1;
  const mag = new Float64Array(half + 1);
  for (let k = 0; k <= half; k += 1) mag[k] = Math.hypot(re[k], im[k]);
  return { mag, binHz: sampleRate / size };
}

function interpolate(mag, k, binHz) {
  const a = Math.log(mag[k - 1] + 1e-12);
  const b = Math.log(mag[k] + 1e-12);
  const c = Math.log(mag[k + 1] + 1e-12);
  const denom = a - 2 * b + c;
  const delta = denom === 0 ? 0 : (0.5 * (a - c)) / denom;
  return (k + Math.max(-1, Math.min(1, delta))) * binHz;
}

function peakIn(mag, lo, hi) {
  let best = -1;
  for (let k = Math.max(1, lo); k <= Math.min(mag.length - 2, hi); k += 1) {
    if (mag[k] >= mag[k - 1] && mag[k] > mag[k + 1] && (best < 0 || mag[k] > mag[best])) best = k;
  }
  return best;
}

function median(values) {
  const sorted = Float64Array.from(values).sort();
  return sorted[sorted.length >> 1];
}

/**
 * Pitch of one tap. Returns { ok: true, hz, prominence } or
 * { ok: false, reason, heardHz? } where reason is 'quiet', 'no-pitch' or
 * 'out-of-range'.
 */
export function analyzeTap(samples, sampleRate, { minHz = 80, maxHz = 450, minProminence = MIN_PROMINENCE } = {}) {
  if (!samples || samples.length < 1024 || !Number.isFinite(sampleRate) || sampleRate < 8000) {
    return { ok: false, reason: 'no-pitch' };
  }
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) peak = Math.max(peak, Math.abs(samples[i]));
  if (peak < QUIET_PEAK) return { ok: false, reason: 'quiet' };

  const { mag, binHz } = spectrum(samples, sampleRate);
  const lo = Math.ceil(minHz / binHz);
  const hi = Math.floor(maxHz / binHz);
  const k = peakIn(mag, lo + 1, hi - 1);
  const inRange = k < 0 ? 0 : mag[k];

  const gLo = Math.ceil(HZ_FLOOR / binHz);
  const gHi = Math.floor(Math.min(HZ_CEILING, sampleRate * 0.45) / binHz);
  const g = peakIn(mag, gLo, gHi);
  if (g > 0 && (g < lo || g > hi) && mag[g] >= OUT_OF_RANGE_RATIO * inRange) {
    return { ok: false, reason: 'out-of-range', heardHz: interpolate(mag, g, binHz) };
  }
  if (k < 0) return { ok: false, reason: 'no-pitch' };

  const prominence = mag[k] / (median(mag.subarray(lo, hi + 1)) + 1e-12);
  if (prominence < minProminence) return { ok: false, reason: 'no-pitch' };
  return { ok: true, hz: interpolate(mag, k, binHz), prominence };
}

export function tapMessage(result, range) {
  if (result.ok) return '';
  if (result.reason === 'quiet') return 'That tap was too quiet. Strike a little harder.';
  if (result.reason === 'out-of-range') {
    const side = result.heardHz > range.maxHz ? 'above' : 'below';
    return `The strongest pitch, about ${Math.round(result.heardHz)} Hz, is ${side} the ${range.minHz} to ${range.maxHz} Hz range. Pick another drum or set a custom range.`;
  }
  return 'No clear pitch in that tap. Strike near the lug and lift the stick off at once, and keep other noise away.';
}

// ---- Lugs ------------------------------------------------------------------

export function createLugs(count = DEFAULT_LUGS) {
  const n = clampLugs(count);
  return { count: n, current: 0, readings: new Array(n).fill(null) };
}

export function selectLug(state, index) {
  const i = Math.round(Number(index));
  if (!Number.isInteger(i) || i < 0 || i >= state.count) return state;
  return { ...state, current: i };
}

/** Store a tap on the current lug and move on to the next one. */
export function recordLug(state, hz) {
  if (!Number.isFinite(hz) || hz <= 0) return state;
  const readings = state.readings.slice();
  readings[state.current] = hz;
  return { ...state, readings, current: (state.current + 1) % state.count };
}

export function resizeLugs(state, count) {
  const n = clampLugs(count);
  if (n === state.count) return state;
  return createLugs(n);
}

export function summarizeLugs(state, targetHz = null) {
  const measured = state.readings.filter((hz) => hz != null);
  let refHz = Number.isFinite(targetHz) && targetHz > 0 ? targetHz : null;
  const usingTarget = refHz !== null;
  if (!usingTarget && measured.length >= 2) {
    refHz = 2 ** (measured.reduce((sum, hz) => sum + Math.log2(hz), 0) / measured.length);
  }
  const lugs = state.readings.map((hz, index) => {
    const base = { index, number: index + 1, hz, cents: null, zone: 'none', action: null, size: '' };
    if (hz == null || refHz == null) return base;
    const cents = centsBetween(hz, refHz);
    const abs = Math.abs(cents);
    const zone = abs <= GREEN_CENTS ? 'good' : abs <= AMBER_CENTS ? 'close' : 'off';
    const action = zone === 'good' ? 'even' : cents < 0 ? 'tighten' : 'loosen';
    return { ...base, cents, zone, action, size: zone === 'close' ? 'a little' : '' };
  });
  const scored = lugs.filter((l) => l.cents != null);
  let worst = null;
  for (const l of scored) if (!worst || Math.abs(l.cents) > Math.abs(worst.cents)) worst = l;
  const spread = scored.length >= 2 ? Math.max(...scored.map((l) => l.cents)) - Math.min(...scored.map((l) => l.cents)) : null;
  const allMeasured = measured.length === state.count;
  return {
    refHz,
    usingTarget,
    lugs,
    measured: measured.length,
    allMeasured,
    allEven: allMeasured && scored.length === state.count && scored.every((l) => l.zone === 'good'),
    spread,
    worst,
  };
}

export function lugAdvice(lug, noun = 'lug') {
  if (!lug || lug.cents == null) return '';
  if (lug.action === 'even') return `${cap(noun)} ${lug.number} is even.`;
  const verb = lug.action === 'tighten' ? 'Tighten' : 'Loosen';
  return `${verb} ${noun} ${lug.number}${lug.size ? ` ${lug.size}` : ''}.`;
}

export function headline(summary, state, noun = 'lug') {
  if (summary.measured === 0) return `Tap the head beside ${noun} 1 to start.`;
  if (!summary.usingTarget && summary.measured < 2) return `Tap the next ${noun}. Two taps start the comparison.`;
  if (summary.allEven) return `Even all round. The spread is ${Math.round(summary.spread)} cents.`;
  if (!summary.allMeasured) {
    const next = state.current + 1;
    if (summary.worst && summary.worst.zone !== 'good') {
      return `${lugAdvice(summary.worst, noun)} Then tap ${noun} ${next}.`;
    }
    return `Tap ${noun} ${next}.`;
  }
  if (summary.worst && summary.worst.zone !== 'good') {
    return `${lugAdvice(summary.worst, noun)} It is ${describeCents(summary.worst.cents)}. Tap it again to check.`;
  }
  return `Close all round. Tap any ${noun} to check it again.`;
}
