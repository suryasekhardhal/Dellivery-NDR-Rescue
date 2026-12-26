import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';

if (!existsSync(resolve('frontend/dist/index.html'))) {
  execFileSync(process.execPath, [
    resolve('node_modules/vite/bin/vite.js'),
    'build',
    '--config',
    'frontend/vite.config.js'
  ], { stdio: 'inherit' });
}

test('production server serves pages and JSON API 404 without evaluation hooks', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dellivery-server-test-'));
  const portProbe = createServer();
  await new Promise(resolveListen => portProbe.listen(0, '127.0.0.1', resolveListen));
  const port = portProbe.address().port;
  await new Promise(resolveClose => portProbe.close(resolveClose));

  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(port),
    DB_PATH: join(directory, 'nested', 'rescue.sqlite')
  };
  delete env.EVAL_HOOKS;
  delete env.TMS_API_KEY;
  const child = spawn(process.execPath, [resolve('src/server.js')], {
    cwd: process.cwd(),
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { output += chunk; });

  try {
    const origin = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 10_000;
    let healthy = false;
    while (Date.now() < deadline && child.exitCode === null) {
      try {
        const response = await fetch(`${origin}/health`, {
          signal: AbortSignal.timeout(250)
        });
        if (response.ok) {
          assert.deepEqual(await response.json(), { ok: true });
          healthy = true;
          break;
        }
      } catch {}
      await new Promise(resolveDelay => setTimeout(resolveDelay, 50));
    }
    assert.equal(healthy, true, `server did not start successfully: ${output}`);

    const home = await fetch(`${origin}/`);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Dellivery chat/);

    const ops = await fetch(`${origin}/ops.html`);
    assert.equal(ops.status, 200);
    assert.match(await ops.text(), /Dellivery ops console/);

    const brands = await fetch(`${origin}/api/ops/brands`);
    assert.equal(brands.status, 200);
    const brandConfig = await brands.json();
    assert.deepEqual(brandConfig.default.languages, ['en', 'hinglish', 'hi', 'ta']);
    assert.deepEqual(brandConfig.Wakefit.allowed_actions, ['reattempt', 'address', 'rto']);

    const metrics = await fetch(`${origin}/api/ops/metrics`);
    assert.equal(metrics.status, 200);
    const metricValues = await metrics.json();
    assert.equal(metricValues.total_cost_inr, 0);
    assert.equal(metricValues.rescued, 0);
    assert.equal(metricValues.cost_per_rescued_inr, null);
    assert.deepEqual(metricValues.cost_breakdown_inr, {
      outbound_messages_inr: 0,
      model_calls_inr: 0,
      tms_writes_inr: 0
    });

    const unknownApi = await fetch(`${origin}/api/not-a-route`);
    assert.equal(unknownApi.status, 404);
    assert.match(unknownApi.headers.get('content-type'), /^application\/json/);
    assert.deepEqual(await unknownApi.json(), { error: 'not found' });

    const disabledHooks = [
      fetch(`${origin}/api/eval/conversations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      }),
      fetch(`${origin}/api/dev/ndr`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      }),
      fetch(`${origin}/api/chat/conversations/missing/messages`)
    ];
    for (const response of await Promise.all(disabledHooks)) {
      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), { error: 'not found' });
    }
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
    rmSync(directory, { recursive: true, force: true });
  }
});
