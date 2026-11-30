import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
let fetchSpy;
beforeAll(() => { fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled')); });
afterAll(() => fetchSpy.mockRestore());
it('keeps the progress table/counts consistent with every formal OpenSpec task', () => {
  const tasks = readFileSync('openspec/changes/credential-coordinated-rotation/tasks.md', 'utf8');
  const progress = readFileSync('docs/developers/operations/credential-rotation-progress.md', 'utf8');
  const source = [...tasks.matchAll(/^- \[([ x])\] (\d+\.\d+) /gm)].map(match => ({ id: match[2], done: match[1] === 'x' }));
  const rows = [...progress.matchAll(/^\| (\d+\.\d+) [^|]* \| ([^|]+) \|/gm)].map(match => ({ id: match[1], done: match[2].trim() === 'Complete' }));
  expect(source.length).toBeGreaterThan(0); expect(rows).toEqual(source);
  const done = source.filter(task => task.done).length;
  expect(progress).toContain(`${done} complete tasks and ${source.length - done} open tasks`);
  expect(progress).toContain(`**${done} / ${source.length}**`);
  const sections = [...new Set(source.map(task => task.id.split('.')[0]))].map(id => {
    const items = source.filter(task => task.id.split('.')[0] === id);
    return { id, done: items.filter(task => task.done).length, total: items.length };
  });
  const counts = [...progress.matchAll(/^\| (\d+)\.[^|]* \| (\d+) \/ (\d+) \|/gm)].map(match => ({ id: match[1], done: Number(match[2]), total: Number(match[3]) }));
  expect(counts).toEqual(sections);
  const sidebar = readFileSync('docs/.vitepress/config.ts', 'utf8');
  expect(sidebar.match(/\/developers\/operations\/credential-rotation-progress'/g)).toHaveLength(1);
  expect(fetchSpy).not.toHaveBeenCalled();
});
