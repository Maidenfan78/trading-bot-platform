import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { StateManager } from '../src/core/StateManager';

interface State { a: number; b: number; nested: { n: number } }
const defaults = (): State => ({ a: 0, b: 0, nested: { n: 0 } });

describe('StateManager sharing one file (#11)', () => {
  let dir: string;
  let file: string;
  const open = async () => { const m = new StateManager<State>(file, defaults()); await m.load(); return m; };
  const disk = () => JSON.parse(fs.readFileSync(file, 'utf-8'));

  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'state-manager-')); file = path.join(dir, 's.json'); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('keeps both instances\' changes to different fields', async () => {
    const [one, two] = [await open(), await open()];
    await one.set('a', 1);
    await two.set('b', 2);
    expect(disk()).toEqual({ a: 1, b: 2, nested: { n: 0 } });
    expect(two.get('a')).toBe(1);
    await one.update({ nested: { n: 3 } });
    expect(disk()).toEqual({ a: 1, b: 2, nested: { n: 3 } });
  });

  it('lets the later save win when both changed the same field', async () => {
    const [one, two] = [await open(), await open()];
    await one.set('a', 1);
    await two.set('a', 2);
    expect(disk().a).toBe(2);
  });

  it('keeps a nested change made in place', async () => {
    const [one, two] = [await open(), await open()];
    one.getState().nested.n = 9;
    await two.set('a', 1);
    await one.save();
    expect(disk()).toEqual({ a: 1, b: 0, nested: { n: 9 } });
  });

  it('replaces everything on setState and reset', async () => {
    const [one, two] = [await open(), await open()];
    await one.set('a', 1);
    await two.setState({ a: 5, b: 5, nested: { n: 5 } });
    expect(disk()).toEqual({ a: 5, b: 5, nested: { n: 5 } });
    await two.reset();
    expect(disk()).toEqual(defaults());
  });

  it('leaves no temporary or lock files, and reports a save that failed', async () => {
    const one = await open();
    await one.set('a', 1);
    expect(fs.readdirSync(dir)).toEqual(['s.json']);
    const lost = new StateManager<State>(path.join(dir, 'missing', 's.json'), defaults());
    await expect(lost.save()).rejects.toThrow();
  });
});
