import { describe, expect, it } from 'vitest';
import { classifyPushStatus, coalesce, inSendOrder, overlayOutbox, OutboxEntry } from './offline-sync.util';

const put = (kind: OutboxEntry['kind'], id: string, body: unknown, seq: number): OutboxEntry =>
  coalesce(undefined, { kind, id, method: 'PUT', path: `/data/${kind}/${id}`, body }, seq, 0);

describe('outbox', () => {
  it('coalesces a later write into the same entry, keeping its place in line', () => {
    const first = put('notes', 'n1', { id: 'n1', title: 'a' }, 1);
    const later = coalesce(first, { kind: 'notes', id: 'n1', method: 'PUT', path: '/data/notes/n1', body: { id: 'n1', title: 'b' } }, 9, 5);
    expect(later.seq).toBe(1);
    expect(later.rev).toBe(2);
    expect((later.body as { title: string }).title).toBe('b');
  });

  it('sends in first-queued order', () => {
    const order = inSendOrder([put('noteContent', 'n1', {}, 3), put('notes', 'n1', {}, 1), put('banks', 'b', {}, 2)]);
    expect(order.map((e) => e.kind)).toEqual(['notes', 'banks', 'noteContent']);
  });

  it('lays pending writes over a snapshot: upsert, delete, settings', () => {
    const data = { questions: [{ id: 'q1', stem: 'old' }, { id: 'q2', stem: 'x' }], settings: { a: 1 } };
    const del = coalesce(undefined, { kind: 'questions', id: 'q2', method: 'DELETE', path: '/data/questions/q2' }, 3, 0);
    const out = overlayOutbox(data, [put('questions', 'q1', { id: 'q1', stem: 'new' }, 1), put('questions', 'q3', { id: 'q3', stem: 'n' }, 2), del, put('settings', 'settings', { a: 2 }, 4)]);
    expect(out.questions).toEqual([{ id: 'q1', stem: 'new' }, { id: 'q3', stem: 'n' }]);
    expect(out.settings).toEqual({ a: 2 });
    expect(data.questions[0].stem).toBe('old');
  });

  it('classifies API answers', () => {
    expect(classifyPushStatus(200, 'PUT')).toBe('done');
    expect(classifyPushStatus(404, 'DELETE')).toBe('done');
    expect(classifyPushStatus(503, 'PUT')).toBe('stop');
    expect(classifyPushStatus(401, 'PUT')).toBe('stop');
    expect(classifyPushStatus(400, 'PUT')).toBe('drop');
  });
});
