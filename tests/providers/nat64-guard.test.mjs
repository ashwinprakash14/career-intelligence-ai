// tests/providers/nat64-guard.test.mjs — security & regression coverage for NAT64 DNS handling.
// Strictly offline: uses injectable stub resolvers and mocked HTTP responses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listenOnSafePort } from '../helpers/listen-safe-port.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const spec = (rel) => pathToFileURL(join(ROOT, rel)).href;

const { isBlockedAddress, providerFetchContext } = await import(spec('providers/_ip-guard.mjs'));
const { createCachedLookup } = await import(spec('providers/_dns-cache.mjs'));
const { fetchText, makeHttpCtx } = await import(spec('providers/_http.mjs'));

const codeOf = (err) => (err?.cause ?? err)?.code;

function lookupInProvider(fn, hostname, opts = { all: true }, hostUrl = `https://${hostname}/`) {
  return providerFetchContext.run(
    { url: hostUrl, targetHost: hostname },
    () => new Promise((resolve, reject) => {
      fn(hostname, opts, (err, ...rest) => {
        if (err) reject(err);
        else resolve(rest);
      });
    }),
  );
}

function lookupOutsideProvider(fn, hostname, opts = { all: true }) {
  return new Promise((resolve, reject) => {
    fn(hostname, opts, (err, ...rest) => {
      if (err) reject(err);
      else resolve(rest);
    });
  });
}

function staticResolver(results) {
  let index = 0;
  const calls = [];
  const fn = (hostname, opts, cb) => {
    calls.push({ hostname, opts });
    const entry = results[Math.min(index, results.length - 1)];
    index += 1;
    process.nextTick(() => cb(null, entry.map((item) => (item ? { ...item } : item))));
  };
  fn.calls = calls;
  return fn;
}

test('providers/_ip-guard.mjs keeps blocking NAT64 literals globally', () => {
  assert.equal(isBlockedAddress('64:ff9b::5db8:d822'), true);
  assert.equal(isBlockedAddress('64:ff9b::93.184.216.34'), true);
  assert.equal(isBlockedAddress('64:ff9b:1::5db8:d822'), true);
  assert.equal(isBlockedAddress('64:ff9b::7f00:1'), true);
});

test('public native IPv4 combined with public 64:ff9b::/96 NAT64 strips NAT64 in provider fetches only', async () => {
  const variants = [
    [
      { address: '93.184.216.34', family: 4 },
      { address: '64:ff9b::5db8:d822', family: 6 },
    ],
    [
      { address: '64:ff9b::5db8:d822', family: 6 },
      { address: '93.184.216.34', family: 4 },
    ],
    [
      { address: '0064:ff9b:0000:0000:0000:0000:5db8:d822', family: 6 },
      { address: '93.184.216.34', family: 4 },
    ],
    [
      { address: '64:ff9b::93.184.216.34', family: 6 },
      { address: '93.184.216.34', family: 4 },
    ],
  ];

  for (const entries of variants) {
    const resolver = staticResolver([entries]);
    const lookup = createCachedLookup(resolver, { lookupsPerMin: 0 });
    const [resolved] = await lookupInProvider(lookup, 'boards-api.greenhouse.io');
    assert.deepEqual(resolved, [{ address: '93.184.216.34', family: 4 }]);
    assert.ok(resolved.every((e) => !isBlockedAddress(e.address)));
  }

  // Non-provider callers keep receiving the raw resolver answer.
  const nonProviderLookup = createCachedLookup(staticResolver([variants[0]]), { lookupsPerMin: 0 });
  const [rawResolved] = await lookupOutsideProvider(nonProviderLookup, 'boards-api.greenhouse.io');
  assert.equal(rawResolved.length, 2);
});

test('NAT64-only DNS responses fail closed with ECAREEROPS_BLOCKED_ADDRESS', async () => {
  const nat64Only = createCachedLookup(
    staticResolver([[{ address: '64:ff9b::5db8:d822', family: 6 }]]),
    { lookupsPerMin: 0 },
  );
  await assert.rejects(
    () => lookupInProvider(nat64Only, 'nat64-only.example'),
    (err) => codeOf(err) === 'ECAREEROPS_BLOCKED_ADDRESS',
  );

  // Public IPv6 + public NAT64 without a validated native IPv4 also fails closed.
  const v6AndNat64 = createCachedLookup(
    staticResolver([[
      { address: '2606:4700::1111', family: 6 },
      { address: '64:ff9b::5db8:d822', family: 6 },
    ]]),
    { lookupsPerMin: 0 },
  );
  await assert.rejects(
    () => lookupInProvider(v6AndNat64, 'v6-nat64.example'),
    (err) => codeOf(err) === 'ECAREEROPS_BLOCKED_ADDRESS',
  );

  // Single-address lookup without { all: true } has no native IPv4 alternative.
  const singleLookup = createCachedLookup((_host, _opts, cb) => {
    process.nextTick(() => cb(null, '64:ff9b::5db8:d822', 6));
  }, { lookupsPerMin: 0 });
  await assert.rejects(
    () => lookupInProvider(singleLookup, 'single-nat64.example', { family: 0 }),
    (err) => codeOf(err) === 'ECAREEROPS_BLOCKED_ADDRESS',
  );
});

test('64:ff9b:1::/48 local-use NAT64 fails closed even alongside public IPv4', async () => {
  const localNat64 = createCachedLookup(
    staticResolver([[
      { address: '93.184.216.34', family: 4 },
      { address: '64:ff9b:1::5db8:d822', family: 6 },
    ]]),
    { lookupsPerMin: 0 },
  );
  await assert.rejects(
    () => lookupInProvider(localNat64, 'local-nat64.example'),
    (err) => codeOf(err) === 'ECAREEROPS_BLOCKED_ADDRESS',
  );
});

test('NAT64 containing private or prohibited embedded IPv4 fails closed even alongside public IPv4', async () => {
  const embeddedProhibited = [
    '64:ff9b::7f00:1',          // 127.0.0.1 loopback
    '64:ff9b::127.0.0.1',       // 127.0.0.1 dotted
    '64:ff9b::a00:1',           // 10.0.0.1 RFC1918
    '64:ff9b::ac10:1',          // 172.16.0.1 RFC1918
    '64:ff9b::c0a8:101',        // 192.168.1.1 RFC1918
    '64:ff9b::a9fe:a9fe',       // 169.254.169.254 metadata
    '64:ff9b::169.254.169.254', // 169.254.169.254 dotted
    '64:ff9b::0:0',             // 0.0.0.0 unspecified
    '64:ff9b::6440:1',          // 100.64.0.1 CGNAT
    '64:ff9b::e000:1',          // 224.0.0.1 multicast
  ];

  for (const badNat64 of embeddedProhibited) {
    const lookup = createCachedLookup(
      staticResolver([[
        { address: '93.184.216.34', family: 4 },
        { address: badNat64, family: 6 },
      ]]),
      { lookupsPerMin: 0 },
    );
    await assert.rejects(
      () => lookupInProvider(lookup, 'ssrf-nat64.example'),
      (err) => codeOf(err) === 'ECAREEROPS_BLOCKED_ADDRESS',
      `${badNat64} must fail closed`,
    );
  }
});

test('public IPv4 combined with private, loopback, link-local, metadata, ULA, or malformed addresses fails closed', async () => {
  const prohibitedCoEntries = [
    { address: '10.0.0.1', family: 4 },
    { address: '192.168.1.1', family: 4 },
    { address: '172.16.0.1', family: 4 },
    { address: '127.0.0.1', family: 4 },
    { address: '169.254.169.254', family: 4 },
    { address: '::1', family: 6 },
    { address: 'fe80::1', family: 6 },
    { address: 'fe80::1%eth0', family: 6 },
    { address: 'fc00::1', family: 6 },
    { address: 'fd00::1', family: 6 },
    { address: 'fd12:3456:789a::1', family: 6 },
    { address: '64:ff9b::5db8:d822%eth0', family: 6 },
    { address: '64:ff9b::013.107.42.14', family: 6 },
    { address: 'not-an-ip', family: 4 },
    { address: '', family: 4 },
    { address: '   ', family: 4 },
    { address: null, family: 4 },
    null,
  ];

  for (const badEntry of prohibitedCoEntries) {
    const lookup = createCachedLookup(
      staticResolver([[
        { address: '93.184.216.34', family: 4 },
        badEntry,
      ]]),
      { lookupsPerMin: 0 },
    );
    await assert.rejects(
      () => lookupInProvider(lookup, 'mixed-prohibited.example'),
      (err) => codeOf(err) === 'ECAREEROPS_BLOCKED_ADDRESS',
      `co-entry ${JSON.stringify(badEntry)} must fail closed`,
    );
  }

  // Family mismatch: IPv4 address tagged as family 6 is NOT a validated native IPv4.
  const mismatchedFamily = createCachedLookup(
    staticResolver([[
      { address: '93.184.216.34', family: 6 },
      { address: '64:ff9b::5db8:d822', family: 6 },
    ]]),
    { lookupsPerMin: 0 },
  );
  await assert.rejects(
    () => lookupInProvider(mismatchedFamily, 'family-mismatch.example'),
    (err) => codeOf(err) === 'ECAREEROPS_BLOCKED_ADDRESS',
  );
});

test('literal NAT64 URLs are refused immediately without connecting', async () => {
  for (const host of ['[64:ff9b::5db8:d822]', '[64:ff9b::7f00:1]', '[64:ff9b::a9fe:a9fe]']) {
    const started = Date.now();
    await assert.rejects(
      () => fetchText(`http://${host}/careers`, { timeoutMs: 4000 }),
      (err) => codeOf(err) === 'ECAREEROPS_BLOCKED_ADDRESS',
      `literal http://${host}/ must be blocked`,
    );
    assert.ok(Date.now() - started < 1000, `${host} failed by guard immediately`);
  }
});

test('DNS caching serves repeated dual-stack lookups without leaking NAT64 and protects against rebinding', async () => {
  let clock = 10_000;
  const resolver = staticResolver([
    [
      { address: '93.184.216.34', family: 4 },
      { address: '64:ff9b::5db8:d822', family: 6 },
    ],
    // Rebinding after TTL expiration: resolver pivots to loopback / NAT64-metadata.
    [
      { address: '93.184.216.34', family: 4 },
      { address: '64:ff9b::a9fe:a9fe', family: 6 },
    ],
  ]);
  const lookup = createCachedLookup(resolver, { ttlMs: 5_000, now: () => clock, lookupsPerMin: 0 });

  // 1st lookup inside provider context -> strips NAT64 and caches raw result.
  const [first] = await lookupInProvider(lookup, 'rebind.example');
  assert.deepEqual(first, [{ address: '93.184.216.34', family: 4 }]);
  assert.equal(resolver.calls.length, 1);

  // 2nd lookup within TTL -> cache hit, 0 resolver calls, STILL strips NAT64.
  const [cached] = await lookupInProvider(lookup, 'rebind.example');
  assert.deepEqual(cached, [{ address: '93.184.216.34', family: 4 }]);
  assert.equal(resolver.calls.length, 1);

  // Advance past TTL -> rebinding response with metadata NAT64 must fail closed.
  clock += 5_001;
  await assert.rejects(
    () => lookupInProvider(lookup, 'rebind.example'),
    (err) => codeOf(err) === 'ECAREEROPS_BLOCKED_ADDRESS',
  );
  assert.equal(resolver.calls.length, 2);

  // Pre-warmed non-provider cache carrying NAT64-only cannot bypass guard later.
  const prewarmLookup = createCachedLookup(
    staticResolver([[{ address: '64:ff9b::5db8:d822', family: 6 }]]),
    { lookupsPerMin: 0 },
  );
  const [nonProv] = await lookupOutsideProvider(prewarmLookup, 'prewarm.example');
  assert.equal(nonProv[0].address, '64:ff9b::5db8:d822');
  await assert.rejects(
    () => lookupInProvider(prewarmLookup, 'prewarm.example'),
    (err) => codeOf(err) === 'ECAREEROPS_BLOCKED_ADDRESS',
  );
});

test('redirect validation stays enforced and refuses hopping to loopback or NAT64', async () => {
  // Default fetchText uses redirect: 'error' — 3xx responses to internal/NAT64 targets are rejected.
  const srv = http.createServer((_req, res) => {
    res.writeHead(302, { Location: 'http://[64:ff9b::a9fe:a9fe]/latest/meta-data/' });
    res.end();
  });
  await listenOnSafePort(srv);

  const realFetch = globalThis.fetch;
  try {
    // 1. Default provider fetch rejects any 3xx redirect (redirect: 'error').
    let capturedOpts = null;
    globalThis.fetch = async (_url, init) => {
      capturedOpts = init;
      if (init?.redirect === 'error') {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: { message: 'unexpected redirect' },
        });
      }
      return new Response('', { status: 302, headers: { location: 'http://[64:ff9b::a9fe:a9fe]/' } });
    };
    await assert.rejects(
      () => fetchText('https://careers.example/jobs'),
      (err) => err instanceof TypeError && err.cause?.message === 'unexpected redirect',
    );
    assert.equal(capturedOpts?.redirect, 'error');

    // 2. Manual redirect hop targeting literal NAT64 or loopback is refused by address guard.
    globalThis.fetch = realFetch;
    const directRes = await realFetch(`http://127.0.0.1:${srv.address().port}/`, { redirect: 'manual' });
    const redirectTarget = directRes.headers.get('location');
    assert.ok(redirectTarget);
    const hopHost = new URL(redirectTarget).hostname.replace(/^\[|\]$/g, '');
    assert.equal(isBlockedAddress(hopHost), true);
    await assert.rejects(
      () => makeHttpCtx().fetchText(redirectTarget),
      (err) => codeOf(err) === 'ECAREEROPS_BLOCKED_ADDRESS',
    );
  } finally {
    globalThis.fetch = realFetch;
    srv.close();
  }
});
