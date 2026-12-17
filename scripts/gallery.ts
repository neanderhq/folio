import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';
import { galleryContact, galleryEmail, galleryTimezone } from './support/gallery-capture';
import captures from './support/gallery-captures.json';
import { withNativeFixtures } from './support/runtime-fixtures';

const host = '127.0.0.1';
const signal = AbortSignal.any([
  AbortSignal.timeout(420_000),
  ...(['SIGINT', 'SIGTERM'] as const).map(event => {
    const controller = new AbortController();
    process.once(event, () => controller.abort(new Error(`Gallery interrupted by ${event}`)));
    return controller.signal;
  }),
]);

const docker = (...args: string[]) => execFileSync('docker', args, {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
  timeout: 90_000,
}).trim();

function start(command: string, args: string[]) {
  signal.throwIfAborted();
  const child = spawn(command, args, { stdio: 'inherit' });
  const result = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  }).then(code => {
    if (code !== 0) throw new Error(`${args.join(' ')} stopped (exit ${code})`);
  });
  const stop = () => {
    if (child.killed || child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const terminate = setTimeout(() => child.kill('SIGKILL'), 5_000);
    terminate.unref();
    child.once('exit', () => clearTimeout(terminate));
    child.once('error', () => clearTimeout(terminate));
  };
  signal.addEventListener('abort', stop, { once: true });
  void result.finally(() => signal.removeEventListener('abort', stop)).catch(() => {});
  return { child, result, stop };
}

async function ready(name: string, check: () => Promise<boolean>) {
  const deadline = Date.now() + 45_000;
  do {
    signal.throwIfAborted();
    if (await check()) return;
    await delay(200, undefined, { signal });
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${name}`);
}

async function freePort(): Promise<number> {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      assert(address && typeof address !== 'string');
      server.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

async function prepareDatabase(databaseUrl: string) {
  await ready('disposable PostgreSQL', async () => {
    const db = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 1_000 });
    try {
      await db.connect();
      return true;
    } catch {
      return false;
    } finally {
      await db.end();
    }
  });
  await start(process.execPath, ['.neander/migrate.mjs']).result;
  const db = new Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    await db.query(await readFile('scripts/support/gallery-dates.sql', 'utf8'));
  } finally {
    await db.end();
  }
}

async function publishFrames(directory: string) {
  const names = captures.map(frame => frame.file);
  assert.deepEqual((await readdir(directory)).sort(), [...names].sort(), 'Unexpected gallery files');
  const hashes = new Set<string>();
  for (const { file, width, height } of captures) {
    const png = await readFile(join(directory, file));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', file);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [width, height], file);
    const hash = createHash('sha256').update(png).digest('hex');
    assert(!hashes.has(hash), `Duplicate gallery frame: ${file}`);
    hashes.add(hash);
    console.log(`${file} ${width}×${height} ${hash}`);
  }
  const output = '.neander/screenshots';
  await mkdir(output, { recursive: true });
  for (const name of names) await copyFile(join(directory, name), join(output, name));
}

async function main() {
  // Next loads local dotenv files by default. Render from a clean checkout.
  const entries = await readdir('.');
  assert(!entries.some(name => /^\.env(?:$|\.(?:local|production(?:\.local)?))$/.test(name)),
    'Run the gallery from a clean checkout without local or production dotenv files.');

  const childEnvironment: NodeJS.ProcessEnv = { NODE_ENV: 'production', TZ: galleryTimezone, NEXT_TELEMETRY_DISABLED: '1' };
  for (const key of ['PATH', 'HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'CI', 'PLAYWRIGHT_BROWSERS_PATH']) {
    if (process.env[key] !== undefined) childEnvironment[key] = process.env[key];
  }
  process.env = childEnvironment;

  // Fail early when the host cannot start the same disposable Postgres used by CI.
  docker('info', '--format', '{{.ServerVersion}}');
  const directory = await mkdtemp(join(tmpdir(), 'folio-gallery-'));
  const postgres = `folio-gallery-${randomUUID()}`;
  let databaseStarted = false;
  try {
    const port = await freePort();
    const origin = `http://${host}:${port}`;
    const password = randomBytes(24).toString('hex');
    docker('run', '--detach', '--rm', '--name', postgres,
      '--publish', `${host}::5432`, '--env', 'POSTGRES_USER=folio_gallery',
      '--env', `POSTGRES_PASSWORD=${password}`, '--env', 'POSTGRES_DB=folio_gallery', 'postgres:16-alpine');
    databaseStarted = true;
    const address = docker('port', postgres, '5432/tcp');
    assert(/^127\.0\.0\.1:\d+$/.test(address), 'PostgreSQL must be published on loopback');
    const databaseUrl = `postgresql://folio_gallery:${password}@${address}/folio_gallery`;
    Object.assign(process.env, {
      DATABASE_URL: databaseUrl,
      NEANDER_TEMPLATE_TEST_DATABASE_URL: databaseUrl,
      NEANDER_TEMPLATE_TEST_ORIGIN: origin,
      NEANDER_TEMPLATE_UI_ORIGIN: origin,
      NEANDER_TEMPLATE_UI_EVIDENCE: directory,
      FOLIO_REQUIRE_CONFIGURED_MAIL_UI: '1',
      FOLIO_GOOGLE_CLIENT_ID: 'fictional-gallery-client',
      FOLIO_GOOGLE_CLIENT_SECRET: 'fictional-gallery-secret',
      FOLIO_GOOGLE_REDIRECT_URI: origin + '/api/mail/callback',
      FOLIO_MAIL_CONTROLLED_PROVIDER: '1',
      FOLIO_MAIL_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      HOSTNAME: host,
      PORT: String(port),
    });
    await prepareDatabase(databaseUrl);
    await start('pnpm', ['--config.verify-deps-before-run=error', 'run', 'build']).result;
    await access('.next/standalone/server.js');

    await withNativeFixtures(async () => {
      const gmail = process.env.FOLIO_UI_TEST_GMAIL_ORIGIN!;
      const provider = await fetch(gmail + '/control', {
        method: 'POST',
        signal,
        body: JSON.stringify({
          mailbox: galleryEmail,
          contact: galleryContact,
          // The app uses record IDs to break equal timestamp ties.
          messageOverrides: {
            m1: { subject: 'Cedar review notes', internalDate: '1795600000000' },
            m2: { subject: 'Cedar follow-up m2', internalDate: '1795600001000' },
          },
        }),
      });
      assert(provider.ok, 'Fictional Gmail provider setup failed');
      await provider.body?.cancel();
      Object.assign(process.env, {
        FOLIO_MAIL_TEST_TRANSPORT_ORIGIN: gmail,
        FOLIO_MAIL_TEST_AUTH_ORIGIN: gmail,
      });
      const app = start(process.execPath, ['.next/standalone/server.js']);
      try {
        await Promise.race([app.result, ready('built Folio app', async () => {
          try {
            const response = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(1_000) });
            await response.body?.cancel();
            return response.ok;
          } catch {
            return false;
          }
        })]);
        await start(process.execPath, ['--import', 'tsx', 'scripts/check-selected-features-ui.ts', '--gallery']).result;
      } finally {
        app.stop();
        await app.result.catch(() => {});
      }
    }, host);
    await publishFrames(directory);
  } finally {
    try {
      if (databaseStarted) docker('rm', '--force', '--volumes', postgres);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

void main().catch(error => {
  // Docker errors can contain the full argument list. Log only the failed command.
  if (error?.cmd?.startsWith('docker ')) console.error(`Docker ${error.cmd.split(' ')[1]} failed (exit ${error.status ?? 'unknown'})`);
  else console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
