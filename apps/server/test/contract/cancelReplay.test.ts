import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { SEED_PAPER_ID } from '../../src/dev/seedFixture';
import { ControlledAdapter, startTestServer } from '../helpers/server';
import { sseEvents } from '../routes/threads.cases';

it.each(['overview', 'study-path'])('%s cancellation only attaches to an existing request', async (artifact) => {
  const adapter = new ControlledAdapter();
  const server = await startTestServer({ env: 'test', seed: true, llm: adapter });
  const clientRequestId = randomUUID();
  const generate = (attachOnly?: true) => server.req(`/api/papers/${SEED_PAPER_ID}/${artifact}/generate`, {
    method: 'POST', headers: { 'X-SP-Token': server.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientRequestId, regenerate: true, attachOnly }),
  });
  try {
    const missing = await generate(true);
    expect(missing.status).toBe(404);
    expect(adapter.calls).toHaveLength(0);
    expect(server.deps.sqlite.prepare('SELECT runId FROM llm_calls WHERE clientRequestId=?').get(clientRequestId)).toBeUndefined();

    const original = sseEvents((await generate()).text);
    const replay = sseEvents((await generate(true)).text);
    const first = original[0];
    const last = original.at(-1);
    if (first?.event !== 'run.accepted' || last?.event !== 'run.done') throw new Error('fixture did not finish');
    expect(replay[0]).toMatchObject({ event: 'run.accepted', data: { runId: first.data.runId } });
    expect(replay.at(-1)).toMatchObject({ event: 'run.done', data: { text: last.data.text } });
    expect(adapter.calls).toHaveLength(1);
  } finally { await server.close(); }
});
