import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useState } from 'react';
import type { OverviewDto } from '@study-paper/shared/contracts/api';
import { OverviewPanel } from '../../src/panel/OverviewPanel';
import { ev } from './sseFake';
import { PAPER, renderWithApi } from './panelHarness';

afterEach(cleanup);
const requestId = '7688eabc-d820-4033-9899-0e4b052a294c';
function show(dto: OverviewDto, uploaded = false) {
  return renderWithApi(<OverviewPanel paperId={PAPER} uploaded={uploaded} />, ({ method, url }) => {
    if (method === 'GET' && url.endsWith('/overview')) return { status: 200, json: dto };
  });
}

it('opening an empty overview only reads the paper; generation is an explicit request', async () => {
  const { server } = show({ result: null, pending: null }, true);
  const create = await screen.findByRole('button', { name: '요약 만들기' });
  expect(screen.getByTestId('pn-overview-upload').textContent).toContain('업로드 PDF에서는 식 번호를 대조하지 않습니다');
  expect(server.calls.map(c => c.method)).toEqual(['GET']);
  fireEvent.click(create);
  await waitFor(() => expect(server.streamCount()).toBe(1));
  expect(server.calls.find(c => c.method === 'POST')?.body).toEqual({ regenerate: false, clientRequestId: expect.any(String) });
});

it('reopening a pending replacement attaches with the original identity exactly once', async () => {
  const { server } = show({ result: null, pending: { clientRequestId: requestId, runId: 'run2', regenerate: true } });
  await waitFor(() => expect(server.streamCount()).toBe(1));
  expect(server.calls.filter(c => c.method === 'POST').map(c => c.body)).toEqual([{ regenerate: true, clientRequestId: requestId }]);
  expect(screen.getByRole('status').textContent).toContain('요약');
});

it('an unconfirmed cancellation can be checked again with the same ID even when GET has no pending entry', async () => {
  let cancelCalls = 0;
  const { server } = renderWithApi(<OverviewPanel paperId={PAPER} uploaded={false} />, c => {
    if (c.url.endsWith('/cancel') && ++cancelCalls <= 2) throw new TypeError('connection closed');
    if (c.method === 'GET' && c.url.endsWith('/overview')) return { status: 200, json: { result: null, pending: null } };
  });
  fireEvent.click(await screen.findByRole('button', { name: '요약 만들기' }));
  fireEvent.click(await screen.findByRole('button', { name: '취소' }));
  const accepted = ev.acceptedRun({ task: 'paper_overview', runId: 'r-summary' });
  await act(async () => server.push(accepted));
  await waitFor(() => expect(server.streamCount()).toBe(2));
  await act(async () => server.push(accepted));
  const retry = await screen.findByRole('button', { name: '취소 상태 다시 확인' });
  await waitFor(() => expect((retry as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(retry);
  await waitFor(() => expect(server.streamCount()).toBe(3));
  const requests = server.calls.filter(c => c.url.endsWith('/overview/generate'));
  const replay = { ...requests[0], body: { ...requests[0]!.body, attachOnly: true } };
  expect(requests.slice(1)).toEqual([replay, replay]);
  await act(async () => { server.push(accepted, ev.error('cancelled')); server.end(); });
  expect((await screen.findByRole('alert')).textContent).toContain('취소했습니다');
});

it.each([false, true])('remounting a pending overview only reissues cancellation if explicitly requested (%s)', async (cancel) => {
  function Tabs() {
    const [open, setOpen] = useState(true);
    return <><button onClick={() => setOpen(v => !v)}>탭 전환</button>{open && <OverviewPanel paperId={PAPER} uploaded={false} />}</>;
  }
  let pending: OverviewDto['pending'] = null;
  let cancelCalls = 0;
  const { server } = renderWithApi(<Tabs />, c => {
    if (c.url.endsWith('/generate') && !pending)
      pending = { clientRequestId: String(c.body!.clientRequestId), runId: 'r-summary', regenerate: false };
    if (c.url.endsWith('/cancel') && ++cancelCalls <= 2) throw new TypeError('connection closed');
    if (c.method === 'GET' && c.url.endsWith('/overview')) return { status: 200, json: { result: null, pending } };
  });
  fireEvent.click(await screen.findByRole('button', { name: '요약 만들기' }));
  await waitFor(() => expect(server.streamCount()).toBe(1));
  const accepted = ev.acceptedRun({ task: 'paper_overview', runId: 'r-summary' });
  if (cancel) {
    fireEvent.click(await screen.findByRole('button', { name: '취소' }));
    await act(async () => server.push(accepted));
    await waitFor(() => expect(server.streamCount()).toBe(2));
    await act(async () => server.push(accepted));
    await screen.findByRole('button', { name: '취소 상태 다시 확인' });
  }
  fireEvent.click(screen.getByRole('button', { name: '탭 전환' }));
  fireEvent.click(screen.getByRole('button', { name: '탭 전환' }));
  await waitFor(() => expect(server.streamCount()).toBe(cancel ? 3 : 2));
  await act(async () => server.push(accepted));
  expect(cancelCalls).toBe(cancel ? 3 : 0);
  const requests = server.calls.filter(c => c.url.endsWith('/overview/generate'));
  expect(requests.at(-1)?.body).toEqual({ ...requests[0]!.body, ...(cancel ? { attachOnly: true } : {}) });
  pending = null;
  await act(async () => { server.push(cancel ? ev.error('cancelled') : ev.done('완료')); server.end(); });
});
