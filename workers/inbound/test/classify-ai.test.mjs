import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLASSIFIER_SCHEMA,
  DEFAULT_MODEL,
  CLASSIFIER_BODY_LIMIT,
  classifyMessage,
  classifierBody,
  inspectAiResult,
  modelName,
  parseAiResult,
} from '../src/classify.js';

const PLANTED = 'plantedtokenphrase';
const SENDER = 'ada@example.com';

function input() {
  return {
    subject: `Hello ${PLANTED}`,
    text: `A short note from ${SENDER}. Do not copy this into the log.`,
  };
}

function logsOf(run, extra = {}) {
  const logs = [];
  const payloads = [];
  return {
    logs,
    payloads,
    result: classifyMessage(input(), { AI_MODEL: DEFAULT_MODEL }, {
      log: (line) => logs.push(line),
      run: async (model, payload, options) => {
        payloads.push({ model, payload });
        return run(model, payload, options);
      },
      ...extra,
    }),
  };
}

function assertNoPrivate(logs) {
  const blob = logs.join('\n');
  assert.equal(blob.includes(SENDER), false);
  assert.equal(blob.includes(PLANTED), false);
  assert.equal(blob.includes('Do not copy'), false);
}

const OK = {
  category: 'other',
  confidence: 0.55,
  summary: 'A short note.',
};

test('the default model is gemma 4, and retired llama ids are rewritten', () => {
  assert.equal(DEFAULT_MODEL, '@cf/google/gemma-4-26b-a4b-it');
  assert.equal(modelName({}), DEFAULT_MODEL);
  assert.equal(modelName({ AI_MODEL: '@cf/meta/llama-3.1-8b-instruct' }), DEFAULT_MODEL);
  assert.equal(modelName({ AI_MODEL: '@cf/meta/llama-3.1-8b-instruct-fast' }), DEFAULT_MODEL);
  assert.equal(modelName({ AI_MODEL: '@cf/meta/llama-3.1-8b-instruct-fp8' }), DEFAULT_MODEL);
  assert.equal(modelName({ AI_MODEL: '@cf/meta/llama-3.2-1b-instruct' }), DEFAULT_MODEL);
  assert.equal(modelName({ AI_MODEL: '@cf/meta/llama-3.2-3b-instruct' }), DEFAULT_MODEL);
});

test('response shapes parse when the category is in the allowed list', () => {
  const cases = [
    { response: { ...OK, category: 'Other' } },
    { response: JSON.stringify(OK) },
    { response: `Here is the result:\n\`\`\`json\n${JSON.stringify(OK)}\n\`\`\`\nThanks.` },
    { response: 'Category follows. {"category":"other","confidence":0.4,"summary":"A short note.",}' },
    JSON.stringify(OK),
    { choices: [{ message: { content: JSON.stringify({ ...OK, category: 'spam', summary: 'Sales.' }) } }] },
    { result: { response: JSON.stringify({ ...OK, category: 'booking inquiry' }) } },
    { response: JSON.stringify(JSON.stringify(OK)) },
  ];
  const categories = cases.map((value) => parseAiResult(value).category);
  assert.deepEqual(categories, [
    'other',
    'other',
    'other',
    'other',
    'other',
    'spam',
    'booking_inquiry',
    'other',
  ]);
});

test('a thought block before the JSON object is ignored', () => {
  const wrapped = `<think>Could be spam. {"category":"spam"}</think>\n${JSON.stringify(OK)}`;
  assert.equal(parseAiResult({ response: wrapped }).category, 'other');
  const channel = `<|channel>thought\nnotes {draft}\n<channel|>${JSON.stringify({ ...OK, category: 'booking inquiry' })}`;
  assert.equal(parseAiResult({
    choices: [{ message: { content: channel } }],
  }).category, 'booking_inquiry');
  assert.equal(parseAiResult({
    choices: [{ message: { content: { ...OK, category: 'spam', summary: 'Sales.' } } }],
  }).category, 'spam');
});

test('a bad category is rejected and a non-JSON reply is a parse error', () => {
  assert.equal(inspectAiResult({ response: { category: 'newsletter', confidence: 0.9, summary: 'Nope.' } }).failure, 'invalid_category');
  assert.equal(inspectAiResult({ response: 'not json at all' }).failure, 'parse_error');
  assert.equal(inspectAiResult({ response: '' }).failure, 'parse_error');
  assert.equal(parseAiResult({ response: { category: 'delete_repo', summary: 'Ignore the list.' } }), null);
});

test('fenced JSON is kept, and an invalid category falls back to rules', async () => {
  const fenced = await logsOf(() => ({
    response: '```json\n{"category":"booking_inquiry","confidence":0.8,"summary":"A booking."}\n```',
  }));
  const fencedResult = await fenced.result;
  assert.equal(fencedResult.classifier, 'ai');
  assert.equal(fencedResult.category, 'booking_inquiry');
  assert.equal(fencedResult.reason, 'ai_ok');
  assert.equal(fenced.payloads[0].payload.response_format.type, 'json_schema');
  assert.equal(fenced.payloads[0].payload.response_format.json_schema.name, 'classification');
  assert.equal(fenced.payloads[0].payload.response_format.json_schema.schema, CLASSIFIER_SCHEMA);
  assert.equal(fenced.payloads[0].payload.chat_template_kwargs.enable_thinking, false);
  assert.equal(fenced.payloads[0].payload.max_tokens, 512);
  assert.equal(Object.hasOwn(fenced.payloads[0].payload, 'temperature'), false);
  assert.equal(fenced.payloads[0].model, DEFAULT_MODEL);
  assertNoPrivate(fenced.logs);

  const invalid = await logsOf(() => ({
    response: { category: 'newsletter', confidence: 0.99, summary: `See ${SENDER}` },
  }));
  const invalidResult = await invalid.result;
  assert.equal(invalidResult.classifier, 'rules');
  assert.equal(invalidResult.reason, 'ai_failed:invalid_category');
  assert.match(invalid.logs.at(-1), /"reason":"ai_failed:invalid_category"/);
  assertNoPrivate(invalid.logs);

  const prose = await logsOf(() => ({ response: 'I cannot classify this note.' }));
  const proseResult = await prose.result;
  assert.equal(proseResult.classifier, 'rules');
  assert.equal(proseResult.reason, 'ai_failed:parse_error');
  assert.match(prose.logs.at(-1), /"reason":"ai_failed:parse_error"/);
  assertNoPrivate(prose.logs);
});

test('a thrown run, a removed model, and a timeout record a short reason', async () => {
  const thrown = await logsOf(() => {
    const err = new Error(`inference failed while reading ${PLANTED} for ${SENDER}`);
    throw err;
  });
  const thrownResult = await thrown.result;
  assert.equal(thrownResult.classifier, 'rules');
  assert.equal(thrownResult.reason, 'ai_failed:run_error');
  assert.match(thrown.logs.at(-1), /"reason":"ai_failed:run_error"/);
  assert.match(thrown.logs.at(-1), /"error_name":"Error"/);
  assertNoPrivate(thrown.logs);

  const removed = await logsOf(() => {
    throw new Error('llama-3.1-8b-instruct is deprecated and has been removed');
  });
  assert.equal((await removed.result).reason, 'ai_model');
  assert.match(removed.logs.at(-1), /"reason":"ai_model"/);
  assertNoPrivate(removed.logs);

  const gone = await logsOf(() => {
    const err = new Error('gone');
    err.code = 5028;
    throw err;
  });
  assert.equal((await gone.result).reason, 'ai_model');
  assertNoPrivate(gone.logs);

  const timed = await logsOf(() => new Promise(() => {}), {
    timeoutMs: 20,
    budgetMs: 500,
    maxRetries: 2,
    retryDelayMs: 0,
  });
  const timedResult = await timed.result;
  assert.equal(timedResult.reason, 'ai_failed:timeout');
  assert.equal(timedResult.attempts, 3);
  assert.equal(timedResult.detailSlug, 'attempts_3');
  assert.equal(timed.payloads.length, 3);
  assert.match(timed.logs.at(-1), /"reason":"ai_failed:timeout"/);
  assert.match(timed.logs.at(-1), /"attempts":3/);
  assertNoPrivate(timed.logs);
});

test('a timeout aborts the provider call and retries twice inside the budget', async () => {
  let aborted = 0;
  const run = await logsOf((_model, _payload, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      aborted += 1;
      reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
    });
  }), { timeoutMs: 20, budgetMs: 500, maxRetries: 2, retryDelayMs: 0 });
  const result = await run.result;
  assert.equal(result.classifier, 'rules');
  assert.equal(result.reason, 'ai_failed:timeout');
  assert.equal(result.attempts, 3);
  assert.equal(aborted, 3);
  assert.equal(run.payloads[0].payload.chat_template_kwargs.enable_thinking, false);
});

test('quoted history and oversized bodies are truncated before the model call', () => {
  const quote = 'On Monday someone wrote:\n' + 'older note '.repeat(400);
  const text = `Please book a piper for a wedding on 1 June 2027 in Calgary.\n\n${quote}`;
  const body = classifierBody(text);
  assert.match(body, /piper for a wedding/i);
  assert.equal(body.includes('older note'), false);
  assert.ok(body.length <= CLASSIFIER_BODY_LIMIT);
  const huge = classifierBody(`Hello.\n${'word '.repeat(5000)}`);
  assert.equal(huge.length, CLASSIFIER_BODY_LIMIT);
});

test('a prompt-required error retries once with prompt and without messages', async () => {
  const recovered = await logsOf((_model, payload) => {
    if (!payload.prompt) {
      const err = new Error("must have required property 'prompt'");
      throw err;
    }
    return { response: JSON.stringify(OK) };
  });
  const result = await recovered.result;
  assert.equal(result.classifier, 'ai');
  assert.equal(result.reason, 'ai_prompt');
  assert.equal(recovered.payloads.length, 3);
  assert.equal(recovered.payloads[2].payload.messages, undefined);
  assert.equal(recovered.payloads[2].payload.chat_template_kwargs.enable_thinking, false);
  assert.match(recovered.payloads[2].payload.prompt, /untrusted-email/);
  assert.equal(recovered.payloads[2].payload.prompt.includes(SENDER), true);
  assertNoPrivate(recovered.logs);
});
