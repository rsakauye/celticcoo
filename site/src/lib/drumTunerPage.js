// Browser half of the drum tuner. Audio is created on a tap, each strike is
// analysed here, and nothing is stored or uploaded. The microphone is only
// open between Start and Stop, and closes when the page is left.

import { SENSITIVITY_DEFAULT, sensitivityToRatio } from './drumPractice.js';
import {
  CAPTURE_SECONDS,
  CAPTURE_SKIP_SECONDS,
  MIC_CONSTRAINTS,
  REFRACTORY_SECONDS,
  analyzeTap,
  centsBetween,
  createLugs,
  describeCents,
  formatHz,
  headline,
  lugAdvice,
  noteFromHz,
  parseTarget,
  rangeFor,
  recordLug,
  resizeLugs,
  selectLug,
  summarizeLugs,
  tapMessage,
  tensionFor,
} from './drumTuner.js';

const ZONE_WORD = { good: 'even', close: 'close', off: 'off', none: 'not tapped yet' };

export function mountDrumTuner(root) {
  if (!root || root.dataset.ready === '1') return;
  root.dataset.ready = '1';

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const q = (sel) => root.querySelector(sel);
  const startBtn = q('[data-start]');
  const resetBtn = q('[data-reset]');
  const drumSelect = q('[data-drum]');
  const customBox = q('[data-custom]');
  const minInput = q('[data-min]');
  const maxInput = q('[data-max]');
  const rangeNote = q('[data-range-note]');
  const lugSelect = q('[data-lugs]');
  const tensionSelect = q('[data-tension]');
  const countLabel = q('[data-count-label]');
  const targetInput = q('[data-target]');
  const targetNote = q('[data-target-note]');
  const sensInput = q('[data-sens]');
  const ring = q('[data-ring]');
  const hzEl = q('[data-hz]');
  const noteEl = q('[data-note]');
  const vsEl = q('[data-vs]');
  const headEl = q('[data-headline]');
  const spreadEl = q('[data-spread]');
  const listEl = q('[data-list]');
  const levelBar = q('[data-levelbar]');
  const statusEl = q('[data-status]');
  const errorEl = q('[data-error]');
  const live = q('[data-live]');
  const worklet = root.dataset.worklet;

  const state = {
    ctx: null,
    stream: null,
    source: null,
    node: null,
    sink: null,
    running: false,
    lugs: createLugs(Number(lugSelect ? lugSelect.value : 8)),
    last: null,
    target: null,
    tension: 'modern',
  };
  let ringCount = 0;

  const noun = () => tensionFor(state.tension).part;
  const cap = (word) => word.charAt(0).toUpperCase() + word.slice(1);

  function showTension() {
    state.tension = tensionSelect ? tensionSelect.value : 'modern';
    if (countLabel) countLabel.textContent = `${cap(noun())}s on this head`;
    if (ring) ring.setAttribute('aria-label', `${cap(noun())}s, numbered clockwise from the top`);
  }

  function setError(text) {
    if (!errorEl) return;
    errorEl.textContent = text || '';
    errorEl.hidden = !text;
  }

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
  }

  function range() {
    return rangeFor(drumSelect ? drumSelect.value : '', {
      minHz: minInput ? minInput.value : 0,
      maxHz: maxInput ? maxInput.value : 0,
    });
  }

  function showRange() {
    const r = range();
    const custom = drumSelect && drumSelect.value === 'custom';
    if (customBox) customBox.hidden = !custom;
    if (rangeNote) {
      rangeNote.textContent = custom && r.label !== 'Custom range'
        ? `Custom needs a low and high between 30 and 2500 Hz, with the high at least one and a half times the low. Using ${r.label.toLowerCase()} for now.`
        : `Listening for ${r.minHz} to ${r.maxHz} Hz. If a reading jumps an octave, narrow the range.`;
    }
  }

  function readTarget() {
    const raw = targetInput ? targetInput.value : '';
    if (!raw.trim()) {
      state.target = null;
      if (targetNote) targetNote.textContent = 'Empty means every lug is matched to the average of the lugs you have tapped.';
      return;
    }
    const hz = parseTarget(raw);
    state.target = hz;
    if (targetNote) {
      targetNote.textContent = hz
        ? `Matching every lug to ${formatHz(hz)} (${noteFromHz(hz).label}).`
        : 'Not a note or pitch. Try A3, F#3, or 220.';
    }
  }

  // ---- Drawing --------------------------------------------------------------

  function buildRing(count) {
    ring.textContent = '';
    for (let i = 0; i < count; i += 1) {
      const angle = (-90 + (360 * i) / count) * (Math.PI / 180);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'lug';
      b.dataset.index = String(i);
      b.style.left = `${50 + 38 * Math.cos(angle)}%`;
      b.style.top = `${50 + 38 * Math.sin(angle)}%`;
      const n = document.createElement('span');
      n.className = 'num';
      n.textContent = String(i + 1);
      const c = document.createElement('span');
      c.className = 'dev';
      b.append(n, c);
      b.addEventListener('click', () => {
        state.lugs = selectLug(state.lugs, i);
        render();
        setStatus(`${cap(noun())} ${i + 1} selected. Tap the head beside it.`);
      });
      ring.appendChild(b);
    }
    ringCount = count;
  }

  function signed(cents) {
    const r = Math.round(cents);
    if (r === 0) return '0¢';
    return `${r > 0 ? '+' : '−'}${Math.abs(r)}¢`;
  }

  function render() {
    const summary = summarizeLugs(state.lugs, state.target);
    if (ringCount !== state.lugs.count) buildRing(state.lugs.count);

    [...ring.children].forEach((b, i) => {
      const lug = summary.lugs[i];
      b.dataset.zone = lug.zone;
      if (i === state.lugs.current) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
      b.querySelector('.dev').textContent = lug.cents == null ? (lug.hz ? '·' : '') : signed(lug.cents);
      const detail = lug.hz
        ? `${formatHz(lug.hz)}${lug.cents == null ? '' : `, ${describeCents(lug.cents)}, ${ZONE_WORD[lug.zone]}`}`
        : ZONE_WORD.none;
      b.setAttribute('aria-label', `${cap(noun())} ${lug.number}, ${detail}. Select to tap it again.`);
    });

    if (state.last) {
      const note = noteFromHz(state.last.hz);
      hzEl.textContent = formatHz(state.last.hz);
      noteEl.textContent = note ? note.label : '';
      const ref = summary.refHz;
      vsEl.textContent = ref ? `${cap(noun())} ${state.last.number}: ${describeCents(centsBetween(state.last.hz, ref))}` : `${cap(noun())} ${state.last.number}`;
    } else {
      hzEl.textContent = '— Hz';
      noteEl.textContent = '';
      vsEl.textContent = 'No tap yet';
    }

    headEl.textContent = headline(summary, state.lugs, noun());
    spreadEl.textContent = summary.spread == null
      ? ''
      : `Spread ${Math.round(summary.spread)} cents across ${summary.measured} ${noun()}s${summary.usingTarget ? '' : ', against their average'}.`;

    listEl.textContent = '';
    summary.lugs.forEach((lug) => {
      const li = document.createElement('li');
      li.dataset.zone = lug.zone;
      const parts = [`${cap(noun())} ${lug.number}`];
      if (lug.hz) {
        parts.push(formatHz(lug.hz));
        const note = noteFromHz(lug.hz);
        if (note) parts.push(note.label);
        if (lug.cents != null) parts.push(describeCents(lug.cents));
        if (lug.zone !== 'good' && lug.cents != null) parts.push(lugAdvice(lug, noun()));
      } else {
        parts.push('not tapped yet');
      }
      li.textContent = parts.join(' · ');
      listEl.appendChild(li);
    });
  }

  // ---- Taps -----------------------------------------------------------------

  function onTap(samples, sampleRate) {
    const r = range();
    const result = analyzeTap(samples, sampleRate, { minHz: r.minHz, maxHz: r.maxHz });
    if (!result.ok) {
      const message = tapMessage(result, r);
      setStatus(message);
      if (live) live.textContent = message;
      return;
    }
    const number = state.lugs.current + 1;
    state.lugs = recordLug(state.lugs, result.hz);
    state.last = { hz: result.hz, number };
    setStatus(`Heard ${noun()} ${number}.`);
    render();
    const note = noteFromHz(result.hz);
    if (live) live.textContent = `${cap(noun())} ${number}, ${result.hz.toFixed(1)} hertz, ${note ? note.label : ''}. ${headEl.textContent}`;
  }

  // ---- Microphone -----------------------------------------------------------

  async function openMic() {
    const attempts = [MIC_CONSTRAINTS, { audio: true, video: false }];
    let lastError = null;
    for (const constraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        lastError = err;
        if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) break;
      }
    }
    throw lastError;
  }

  async function teardown() {
    try {
      if (state.node) state.node.port.onmessage = null;
      if (state.source) state.source.disconnect();
      if (state.node) state.node.disconnect();
      if (state.sink) state.sink.disconnect();
    } catch (err) {
      // Already disconnected.
    }
    if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
    if (state.ctx && state.ctx.state !== 'closed') {
      try {
        await state.ctx.close();
      } catch (err) {
        // Closing twice is harmless.
      }
    }
    Object.assign(state, { ctx: null, stream: null, source: null, node: null, sink: null, running: false });
    if (levelBar) levelBar.style.width = '0%';
  }

  function syncButtons() {
    if (startBtn) startBtn.textContent = state.running ? 'Stop listening' : 'Start listening';
  }

  async function start() {
    if (!AudioCtx || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError('This browser cannot open the microphone.');
      return;
    }
    setError('');
    // resume() has to run inside the tap, before any await.
    state.ctx = new AudioCtx({ latencyHint: 'interactive' });
    state.ctx.resume();
    setStatus('Waiting for the microphone…');
    try {
      state.stream = await openMic();
      await state.ctx.audioWorklet.addModule(worklet);
      state.source = state.ctx.createMediaStreamSource(state.stream);
      state.node = new AudioWorkletNode(state.ctx, 'drum-tuner-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        processorOptions: {
          skipSeconds: CAPTURE_SKIP_SECONDS,
          windowSeconds: CAPTURE_SECONDS,
          refractorySeconds: REFRACTORY_SECONDS,
          ratio: sensitivityToRatio(sensInput ? sensInput.value : SENSITIVITY_DEFAULT),
        },
      });
      state.node.port.onmessage = (event) => {
        const m = event.data || {};
        if (m.type === 'tap') onTap(m.samples, m.sampleRate);
        else if (m.type === 'level' && levelBar) levelBar.style.width = `${Math.min(100, Math.round(m.value * 300))}%`;
      };
      // The worklet's output is silent. It is connected so browsers keep it running.
      state.sink = state.ctx.createGain();
      state.sink.gain.value = 0;
      state.source.connect(state.node).connect(state.sink).connect(state.ctx.destination);
      state.running = true;
      setStatus(`Listening. Tap the head beside ${noun()} ${state.lugs.current + 1}.`);
    } catch (err) {
      const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
      setError(denied
        ? 'The microphone is blocked. Allow it for this site in the browser settings, then try again.'
        : 'The microphone did not open. Check that no other app is using it, then try again.');
      await teardown();
      setStatus('Ready.');
    }
    syncButtons();
  }

  async function stop() {
    await teardown();
    syncButtons();
    setStatus('Stopped. The microphone is off.');
  }

  // ---- Controls -------------------------------------------------------------

  if (startBtn) startBtn.addEventListener('click', () => (state.running ? stop() : start()));
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      state.lugs = createLugs(state.lugs.count);
      state.last = null;
      render();
      setStatus(state.running ? `Cleared. Tap the head beside ${noun()} 1.` : 'Cleared.');
    });
  }
  if (drumSelect) drumSelect.addEventListener('change', showRange);
  if (tensionSelect) {
    tensionSelect.addEventListener('change', () => {
      showTension();
      render();
    });
  }
  if (minInput) minInput.addEventListener('input', showRange);
  if (maxInput) maxInput.addEventListener('input', showRange);
  if (lugSelect) {
    lugSelect.addEventListener('change', () => {
      state.lugs = resizeLugs(state.lugs, lugSelect.value);
      state.last = null;
      render();
    });
  }
  if (targetInput) {
    targetInput.addEventListener('input', () => {
      readTarget();
      render();
    });
  }
  if (sensInput) {
    sensInput.addEventListener('input', () => {
      if (state.node) state.node.port.postMessage({ ratio: sensitivityToRatio(sensInput.value) });
    });
  }
  window.addEventListener('pagehide', () => {
    if (state.running) teardown();
  });

  showTension();
  showRange();
  readTarget();
  render();
  syncButtons();
}
