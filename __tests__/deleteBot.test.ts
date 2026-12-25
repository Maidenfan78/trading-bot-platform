import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { AddressInfo } from 'net';
import jwt from 'jsonwebtoken';
import { createDashboardApp, type DashboardApp } from '../src/dashboard/createDashboardApp';
import { LogTailer } from '../src/dashboard/services';

const JWT_SECRET = 'test-only-jwt-value-of-32-or-more-chars';
const leg = (status?: string) => ({ id: 'leg', type: 'TRADE', quantity: 1, entryPrice: 100, status });

describe('DELETE /api/bots/:botId', () => {
  let dir: string;
  let dashboard: DashboardApp;
  let stop: jest.SpyInstance;
  let disable: jest.SpyInstance;
  let stateFile: string;
  let logFile: string;
  let csvFile: string;
  let botsFile: string;

  const registered = () => JSON.parse(fs.readFileSync(botsFile, 'utf-8')).map((b: { id: string }) => b.id);

  async function remove(botId = 'demo', headers: Record<string, string> = {
    Authorization: `Bearer ${jwt.sign({ username: 'admin' }, JWT_SECRET)}`,
  }) {
    const { port } = dashboard.httpServer.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/bots/${botId}`, { method: 'DELETE', headers });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  }

  function expectRecordsKept(): void {
    for (const file of [stateFile, logFile, csvFile]) expect(fs.existsSync(file)).toBe(true);
  }

  beforeEach(async () => {
    for (const method of ['log', 'error', 'warn'] as const) jest.spyOn(console, method).mockImplementation(() => {});
    jest.spyOn(LogTailer.prototype, 'startTailing').mockImplementation(() => {}); // spawns `tail`
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-bot-'));
    stateFile = path.join(dir, 'state-demo.json');
    logFile = path.join(dir, 'bot-demo.log');
    csvFile = path.join(dir, 'csv', 'demo', 'trade-entries.csv');
    botsFile = path.join(dir, 'bots.json');
    fs.mkdirSync(path.dirname(csvFile), { recursive: true });
    fs.writeFileSync(logFile, 'log\n');
    fs.writeFileSync(csvFile, 'Date\n');
    fs.writeFileSync(stateFile, JSON.stringify({ assetPositions: [{ asset: 'SOL', openLegs: [leg('RETIRED')] }] }));
    const bot = (id: string) => ({ id, name: id, stateFile, logFile, serviceName: `unit-test-only@${id}`, csvDir: id });
    fs.writeFileSync(botsFile, JSON.stringify([bot('demo'), bot('other')]));

    dashboard = createDashboardApp({
      port: 0, botsFile, stateDir: dir, logsDir: dir, csvDir: path.join(dir, 'csv'),
      jwtSecret: JWT_SECRET, adminUsername: 'admin', adminPasswordHash: 'unused', corsOrigins: [],
    });
    // Never let a test reach the host's real systemctl.
    stop = jest.spyOn(dashboard.systemctl, 'stop').mockResolvedValue();
    disable = jest.spyOn(dashboard.systemctl, 'disable').mockResolvedValue();
    await new Promise<void>((resolve) => { dashboard.httpServer.listen(0, '127.0.0.1', resolve); });
  });

  afterEach(async () => {
    dashboard.httpServer.closeAllConnections();
    await dashboard.stop();
    process.removeAllListeners('SIGTERM');
    process.removeAllListeners('SIGINT');
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('stops and unregisters an idle bot but keeps its files', async () => {
    const { status, body } = await remove();
    expect(status).toBe(200);
    expect(body.retainedFiles).toEqual([stateFile, logFile, path.dirname(csvFile)]);
    expect(stop).toHaveBeenCalledWith('unit-test-only@demo');
    expect(disable).toHaveBeenCalledWith('unit-test-only@demo');
    expect(registered()).toEqual(['other']);
    expectRecordsKept();
  });

  it.each([
    ['a multi-asset state', { assetPositions: [{ asset: 'SOL', openLegs: [leg('CLOSED'), leg('OPEN')] }] }],
    ['a single-asset state', { openLegs: [leg('OPEN')] }],
    ['a legacy leg without a status', { openLegs: [leg()] }],
  ])('refuses while a leg is open in %s', async (_name, state) => {
    fs.writeFileSync(stateFile, JSON.stringify(state));
    const { status, body } = await remove();
    expect(status).toBe(409);
    expect(body.error).toMatch(/1 open position leg/);
    expect(stop).not.toHaveBeenCalled();
    expect(registered()).toEqual(['demo', 'other']);
    expectRecordsKept();
  });

  it.each(['{ not json', 'null', '{}', '{"openLegs":"?"}'])('refuses when the state is unusable: %s', async (text) => {
    fs.writeFileSync(stateFile, text);
    expect((await remove()).status).toBe(409);
    expect(stop).not.toHaveBeenCalled();
    expect(registered()).toEqual(['demo', 'other']);
    expectRecordsKept();
  });

  it('allows removing a bot that never wrote a state file', async () => {
    fs.rmSync(stateFile);
    expect((await remove()).status).toBe(200);
    expect(registered()).toEqual(['other']);
  });

  it('keeps the bot registered when its service cannot be stopped', async () => {
    stop.mockRejectedValue(new Error('systemctl failed'));
    expect((await remove()).status).toBe(500);
    expect(registered()).toEqual(['demo', 'other']);
    expectRecordsKept();
  });

  it('does not overwrite a registry change made while the service was stopping', async () => {
    stop.mockImplementation(async () => {
      const bots = JSON.parse(fs.readFileSync(botsFile, 'utf-8'));
      fs.writeFileSync(botsFile, JSON.stringify([...bots, { ...bots[1], id: 'added' }]));
    });
    expect((await remove()).status).toBe(200);
    expect(registered()).toEqual(['other', 'added']);
  });

  it('still requires a login, and reports unknown bots', async () => {
    expect((await remove('demo', {})).status).toBe(401);
    expect((await remove('nope')).status).toBe(404);
    expect(stop).not.toHaveBeenCalled();
  });
});
