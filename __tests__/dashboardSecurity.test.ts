import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { AddressInfo } from 'net';
import jwt from 'jsonwebtoken';
import bs58 from 'bs58';
import { Keypair } from '@solana/web3.js';
import { createDashboardApp, type DashboardApp } from '../src/dashboard/createDashboardApp';
import { SystemctlService } from '../src/dashboard/services';
import { boundedInt } from '../src/dashboard/middleware';

const mockExecFile = jest.fn();
jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  execFile: (...args: unknown[]) => mockExecFile(...args),
  exec: () => { throw new Error('a shell must never be used'); },
}));

const SECRET = 'a-test-secret-that-is-32-chars-long!';

beforeEach(() => {
  for (const method of ['log', 'error', 'warn'] as const) jest.spyOn(console, method).mockImplementation(() => {});
  mockExecFile.mockReset().mockImplementation((_file, _args, done) => done(null, 'ActiveState=active\nMainPID=42\n'));
});
afterEach(() => jest.restoreAllMocks());

describe('SystemctlService (#5)', () => {
  const service = new SystemctlService();

  it('passes the same commands as before, without a shell', async () => {
    for (const action of ['start', 'stop', 'restart', 'enable', 'disable'] as const) {
      await service[action]('bot@btc-daily');
      expect(mockExecFile.mock.calls.at(-1).slice(0, 2)).toEqual(['sudo', ['systemctl', action, 'bot@btc-daily']]);
    }
    expect(await service.getStatus('bot@tcf2')).toMatchObject({ running: true, pid: 42 });
    expect(await service.serviceExists('bot@tcf2')).toBe(true);
  });

  it.each(['x; rm -rf /', '$(id)', 'a|b', 'a b', '`id`', '--force', '', 'a\nb', undefined])(
    'never runs anything for the name %p', async name => {
      const bad = name as string;
      for (const action of ['start', 'stop', 'restart', 'enable', 'disable'] as const) {
        await expect(service[action](bad)).rejects.toThrow('Invalid service name');
      }
      expect(await service.serviceExists(bad)).toBe(false);
      expect((await service.getStatus(bad)).running).toBe(false);
      expect(mockExecFile).not.toHaveBeenCalled();
    });

  it('reports a failed command as a failure', async () => {
    mockExecFile.mockImplementation((_file, _args, done) => done(new Error('denied')));
    await expect(service.stop('bot@tcf2')).rejects.toThrow('denied');
  });
});

describe('dashboard requests', () => {
  let dir: string;
  let dashboard: DashboardApp;
  let base: string;

  const config = (jwtSecret: string) => ({ port: 0, botsFile: path.join(dir, 'bots.json'), stateDir: dir, logsDir: dir,
    csvDir: dir, jwtSecret, adminUsername: 'admin', adminPasswordHash: 'unused', corsOrigins: ['http://ui.test'] });

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-sec-'));
    fs.writeFileSync(path.join(dir, 'bots.json'), '[]');
    dashboard = createDashboardApp(config(SECRET));
    await new Promise<void>(resolve => { dashboard.httpServer.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${(dashboard.httpServer.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    dashboard.httpServer.closeAllConnections();
    await dashboard.stop();
    process.removeAllListeners('SIGTERM');
    process.removeAllListeners('SIGINT');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each(['', 'your-secret-here-your-secret-here-your', '123456', 'change-me-in-production', 'x'.repeat(31)])(
    'refuses to start with the weak secret %p (#14)', secret => {
      expect(() => createDashboardApp(config(secret))).toThrow('JWT_SECRET must be a random value');
    });

  it('bounds page sizes without rejecting a usable request (#8)', async () => {
    const query = jest.spyOn(dashboard.eventStore, 'query');
    const recent = jest.spyOn(dashboard.eventStore, 'recent');
    expect((await fetch(`${base}/api/timeline?limit=999999999&offset=-5&startTime=x`)).status).toBe(200);
    expect(query.mock.calls[0][0]).toMatchObject({ limit: 1000, offset: 0, startTime: 0 });
    await fetch(`${base}/api/timeline?limit=30&offset=60`);
    expect(query.mock.calls[1][0]).toMatchObject({ limit: 30, offset: 60 });
    await fetch(`${base}/api/timeline/recent?limit=1e9`);
    await fetch(`${base}/api/timeline/recent?limit=-1`);
    expect(recent.mock.calls.map(call => call[0])).toEqual([1, 1]);
    expect(boundedInt(['1', '2'], 50, 1, 1000)).toBe(50);
    expect(boundedInt(undefined, 50, 1, 1000)).toBe(50);
  });

  it('sends the security headers on every response (#13)', async () => {
    for (const url of ['/api/health', '/nothing-here']) {
      const { headers } = await fetch(base + url);
      expect(headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(headers.get('x-content-type-options')).toBe('nosniff');
      expect(headers.get('x-frame-options')).toBe('DENY');
    }
  });

  it('cannot be driven from another site: no cookie login and no cross-origin permission (#12)', async () => {
    const token = jwt.sign({ username: 'admin' }, SECRET);
    const forged = await fetch(`${base}/api/control/demo/stop`, { method: 'POST',
      headers: { cookie: `token=${token}; dashboard_token=${token}`, origin: 'http://evil.test' } });
    expect(forged.status).toBe(401);
    const preflight = await fetch(`${base}/api/control/demo/stop`, { method: 'OPTIONS', headers: {
      origin: 'http://evil.test', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization' } });
    expect(preflight.headers.get('access-control-allow-origin')).not.toBe('http://evil.test');
    expect(preflight.headers.get('access-control-allow-origin')).not.toBe('*');
  });

  it('survives malformed WebSocket messages from an unauthenticated client', () => {
    const handlers: Record<string, (data?: unknown) => void> = {};
    const socket = { id: 's', on: (name: string, fn: (data?: unknown) => void) => { handlers[name] = fn; }, emit: jest.fn() };
    (dashboard.io.sockets as unknown as { emit: unknown });
    dashboard.io.sockets.listeners('connection').forEach(listener => (listener as (s: unknown) => void)(socket));
    expect(handlers.subscribe).toBeDefined();
    for (const data of [undefined, null, {}, { bots: 'x' }, { bots: 5 }, { bots: [null, {}, '__proto__'] }]) {
      expect(() => handlers.subscribe(data)).not.toThrow();
    }
    expect(socket.emit).not.toHaveBeenCalled();
  });
});

describe('wallet secret length (#9)', () => {
  it('is already enforced by the Solana library', () => {
    const key = Keypair.generate().secretKey;
    expect(Keypair.fromSecretKey(bs58.decode(bs58.encode(key))).secretKey).toEqual(key);
    for (const length of [0, 32, 63]) expect(() => Keypair.fromSecretKey(key.slice(0, length))).toThrow(/size/);
    expect(() => Keypair.fromSecretKey(new Uint8Array([...key, 0]))).toThrow(/size/);
  });
});
