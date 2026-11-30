// Event and shop submissions. Turnstile action "directory".
// TURNSTILE_SECRET is the existing Pages secret. Nothing is published here.

import { handleDirectoryRequest, directoryStoreFromEnv, DIRECTORY_TURNSTILE_ACTION } from '../../src/lib/directory.js';
import { verifyFromEnv } from '../../src/lib/intake.js';

export async function onRequest(context) {
  const { request, env } = context;
  return handleDirectoryRequest(request, {
    env,
    verify: verifyFromEnv(env, DIRECTORY_TURNSTILE_ACTION),
    store: await directoryStoreFromEnv(env),
  });
}
