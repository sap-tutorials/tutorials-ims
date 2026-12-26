// test/unit/approuter/xs-app-csp.test.js
//
// Issue #3616:
//   1. AppRouter CSP must enforce `object-src 'none'`, `base-uri 'self'`, and
//      avoid broad multi-tenant `*.cfapps.eu10-005.hana.ondemand.com` wildcards
//      in `connect-src`.
//   2. `srv-sage/server.js` must keep surviving `unhandledRejection` while
//      logging and performing a bounded graceful exit (`exit(1)`) on
//      synchronous `uncaughtException`.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const xsApp = JSON.parse(
  readFileSync(path.join(REPO_ROOT, 'approuter/xs-app.json'), 'utf8'),
);

function parseCspDirectives(cspString) {
  const directives = new Map();
  for (const rawPart of cspString.split(';')) {
    const part = rawPart.trim();
    if (!part) continue;
    const [name, ...sources] = part.split(/\s+/);
    directives.set(name.toLowerCase(), sources);
  }
  return directives;
}

describe('approuter/xs-app.json Content-Security-Policy (#3616)', () => {
  const cspHeader = xsApp.responseHeaders.find(
    (h) => String(h.name).toLowerCase() === 'content-security-policy',
  );

  it('defines a top-level Content-Security-Policy responseHeader', () => {
    expect(cspHeader).toBeDefined();
    expect(typeof cspHeader.value).toBe('string');
  });

  it("sets default-src 'self', object-src 'none', and base-uri 'self'", () => {
    const directives = parseCspDirectives(cspHeader.value);
    expect(directives.get('default-src')).toEqual(["'self'"]);
    expect(directives.get('object-src')).toEqual(["'none'"]);
    expect(directives.get('base-uri')).toEqual(["'self'"]);
  });

  it("scopes connect-src to 'self' + verified allowlist without *.cfapps wildcards", () => {
    const directives = parseCspDirectives(cspHeader.value);
    const connectSrc = directives.get('connect-src') || [];
    expect(connectSrc).toContain("'self'");
    expect(connectSrc).toContain('https://ui5.sap.com');
    expect(connectSrc).toContain('https://consent.trustarc.com');
    expect(connectSrc).toContain('https://user-consent-center.trustarc.com');

    for (const source of connectSrc) {
      expect(source).not.toMatch(/\*\.cfapps\./i);
      expect(source).not.toContain('cfapps.eu10-005.hana.ondemand.com');
    }
  });
});

describe('srv-sage/server.js uncaughtException & unhandledRejection lifecycle (#3616)', () => {
  const sageServerUrl = pathToFileURL(path.join(REPO_ROOT, 'srv-sage/server.js')).href;

  it('logs structured errors, skips exit in test env, drains server.close, and enforces fallback timeout', () => {
    // Run in an isolated Node subprocess so importing srv-sage/server.js does not
    // register bootstrap hooks onto a shared Vitest worker's @sap/cds singleton.
    const script = `
      const { handleUncaughtException } = await import(${JSON.stringify(sageServerUrl)});

      const logged = [];
      const mockLog = { error: (...args) => logged.push(args) };

      // 1. Test-env guard: logs error, does not exit or set exitCode
      let exitedTest = false;
      process.exitCode = 0;
      handleUncaughtException(new Error('test-only-err'), {
        log: mockLog,
        isTestEnv: true,
        exit: () => { exitedTest = true; },
      });
      if (exitedTest || process.exitCode !== 0 || logged.length !== 1) {
        throw new Error('Expected test-env guard to log without exiting');
      }

      // 2. Graceful server.close() path + re-entrancy guard while shutting down
      const exitCodes = [];
      let closeCalls = 0;
      let capturedCloseCb = null;
      const mockServer = {
        close(cb) {
          closeCalls += 1;
          capturedCloseCb = cb;
        },
      };
      handleUncaughtException('first-fatal', {
        log: mockLog,
        server: mockServer,
        isTestEnv: false,
        timeoutMs: 5000,
        exit: (code) => exitCodes.push(code),
      });
      // Second exception during shutdown logs but does not double-close
      handleUncaughtException(new Error('second-fatal'), {
        log: mockLog,
        server: mockServer,
        isTestEnv: false,
        timeoutMs: 5000,
        exit: (code) => exitCodes.push(code),
      });
      if (closeCalls !== 1 || exitCodes.length !== 0 || logged.length !== 3) {
        throw new Error('Expected single server.close and 3 logged errors');
      }
      capturedCloseCb();
      if (exitCodes.length !== 1 || exitCodes[0] !== 1) {
        throw new Error('Expected exit(1) after server.close callback');
      }

      // 3. Stalled server.close() (with an active handle keeping the event loop
      // alive, like a hung socket) still exits via bounded fallback timer
      const fallbackExits = [];
      const keepAlive = setInterval(() => {}, 1000);
      try {
        await new Promise((resolve) => {
          handleUncaughtException(new Error('stalled-close'), {
            log: mockLog,
            server: { close() { /* never calls cb */ } },
            isTestEnv: false,
            timeoutMs: 30,
            exit: (code) => {
              fallbackExits.push(code);
              resolve();
            },
          });
        });
      } finally {
        clearInterval(keepAlive);
      }
      if (fallbackExits.length !== 1 || fallbackExits[0] !== 1) {
        throw new Error('Expected fallback timer to invoke exit(1)');
      }

      // Reset exitCode so subprocess exits 0 when assertions pass
      process.exitCode = 0;
      process.stdout.write(JSON.stringify({ ok: true, loggedCount: logged.length }));
    `;

    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(res.error).toBeUndefined();
    expect(res.status, `stderr: ${res.stderr}`).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ ok: true, loggedCount: 4 });
  });

  it('exits non-zero (1) on uncaughtException in production mode while surviving unhandledRejection', () => {
    const prodEnv = { ...process.env, NODE_ENV: 'production' };
    delete prodEnv.VITEST;
    delete prodEnv.VITEST_WORKER_ID;
    delete prodEnv.VITEST_POOL_ID;

    // Case A: unhandledRejection logs and survives
    const rejectionScript = `
      await import(${JSON.stringify(sageServerUrl)});
      Promise.reject(new Error('transient-async-rejection'));
      setTimeout(() => {
        process.stdout.write('SURVIVED');
        process.exit(0);
      }, 50);
    `;
    const rejRes = spawnSync(process.execPath, ['--input-type=module', '-e', rejectionScript], {
      cwd: REPO_ROOT,
      env: prodEnv,
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(rejRes.status, `stderr: ${rejRes.stderr}`).toBe(0);
    expect(rejRes.stdout).toContain('SURVIVED');
    expect(`${rejRes.stdout}\n${rejRes.stderr}`).toContain('unhandledRejection (survived, not exiting)');

    // Case B: uncaughtException logs diagnostics and exits with status 1
    const uncaughtScript = `
      await import(${JSON.stringify(sageServerUrl)});
      setImmediate(() => {
        throw new Error('invariant-corrupted');
      });
      // Keep event loop alive briefly to prove bounded timer forces exit(1)
      setTimeout(() => {}, 10_000);
    `;
    const uncaughtRes = spawnSync(process.execPath, ['--input-type=module', '-e', uncaughtScript], {
      cwd: REPO_ROOT,
      env: prodEnv,
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(uncaughtRes.status).toBe(1);
    const combinedOutput = `${uncaughtRes.stdout}\n${uncaughtRes.stderr}`;
    expect(combinedOutput).toContain('uncaughtException (shutting down)');
    expect(combinedOutput).toContain('invariant-corrupted');
  });
});
