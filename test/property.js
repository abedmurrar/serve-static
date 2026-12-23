'use strict'

// The fork must behave exactly as serve-static 2.2.1 does. `reference` is
// the npm package itself, installed as serve-static-2.2.1, on the same
// `send`, `parseurl`, `encodeurl` and `escape-html`.
//
// Each case builds the middleware twice, once with each module, from the
// same root and options, and sends the same request through each on a real
// HTTP server; the two observations must be equal:
//
//   * serveStatic() itself: what it throws for the root and options, every
//     read of the options object (through a Proxy that logs each property
//     read, so the copy serveStatic() makes reads the same keys in the same
//     order), and the options it hands to send.
//   * The request: GET, HEAD or another method, a path from a list of files,
//     directories (with and without a trailing slash, with an index or
//     without), dotfiles, encoded and malformed paths, `..`, null bytes,
//     repeated slashes and a query, as mounted under a prefix or not, with
//     Range and conditional headers.
//   * The answer: the status, the headers (without Date), the body, the
//     setHeaders() calls, and how next() was called (not at all, with
//     nothing, or with an error: its class, status, message and expose).
//
// fast-check picks the cases with a fixed seed (PROPERTY_SEED to change it;
// PROPERTY_RUNS for the number of runs), so every run checks the same ones.

const { after, before, describe, it } = require('node:test')
const assert = require('node:assert')
const { Buffer } = require('node:buffer')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const fc = require('fast-check')
const fork = require('..')
const reference = require('serve-static-2.2.1')

const SEED = Number(process.env.PROPERTY_SEED) || 2021
const RUNS = Number(process.env.PROPERTY_RUNS) || 500

const fixtures = path.join(__dirname, 'fixtures')

// a fixed time for the fixtures, so Last-Modified and the ETag don't depend
// on the checkout
before(function () {
  const time = new Date('2026-01-01T00:00:00Z')
  for (const file of walk(fixtures)) fs.utimesSync(file, time, time)
})

function walk(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

// --- the servers -------------------------------------------------------------

// One server per module; each request carries the case's middleware in
// `current`, set just before it is sent.
const current = new Map()
const servers = new Map()

function startServer(lib) {
  const server = http.createServer(function (req, res) {
    const entry = current.get(lib)
    entry.handle(req, res)
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

before(async function () {
  for (const lib of [fork, reference]) servers.set(lib, await startServer(lib))
})

after(function () {
  for (const server of servers.values()) server.close()
})

function send(lib, request) {
  const { port } = servers.get(lib).address()
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: request.method, path: request.url, headers: request.headers },
      function (res) {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const headers = { ...res.headers }
          delete headers.date
          delete headers.connection
          delete headers['keep-alive']
          resolve({ status: res.statusCode, headers, body: Buffer.concat(chunks).toString('latin1') })
        })
      }
    )
    req.on('error', reject)
    req.end()
  })
}

// --- building a case ---------------------------------------------------------

// options read through a Proxy that logs each read (but not the reads send
// makes through the object serveStatic() creates from it, which come after)
function buildOptions(spec, log, reading) {
  if (spec === undefined) return undefined
  if (spec === null) return null
  const target = {}
  for (const [key, value] of spec) {
    if (key === 'setHeaders') {
      target.setHeaders =
        value === 'function'
          ? function setHeaders(res, file, stat) {
              log.push(['setHeaders', path.relative(fixtures, file), typeof stat.size, arguments.length])
              res.setHeader('X-Set-Headers', path.basename(file))
            }
          : value === 'throwing'
            ? function setHeaders() {
                log.push(['setHeaders', 'throws'])
                throw new Error('setHeaders failed')
              }
            : value
    } else {
      target[key] = value
    }
  }
  return new Proxy(target, {
    get(t, key, receiver) {
      if (reading.on) log.push(['read', String(key)])
      return Reflect.get(t, key, receiver)
    }
  })
}

function describeError(err) {
  if (!(err instanceof Error)) return { value: String(err) }
  return {
    class: err.constructor.name,
    name: err.name,
    message: err.message,
    status: err.status,
    statusCode: err.statusCode,
    expose: err.expose,
    code: err.code
  }
}

async function observe(lib, spec) {
  const log = []
  const reading = { on: true }
  let middleware
  try {
    middleware = lib(spec.root, buildOptions(spec.options, log, reading))
  } catch (err) {
    return { threw: describeError(err), log }
  } finally {
    reading.on = false
  }
  const result = { name: middleware.name, length: middleware.length, log, next: [] }
  current.set(lib, {
    handle(req, res) {
      if (spec.mount) {
        // as a router does for a mount path: originalUrl keeps it, url drops it
        req.originalUrl = req.url
        req.url = req.url.slice(spec.mount.length) || '/'
        if (req.url[0] !== '/') req.url = '/' + req.url
      }
      middleware(req, res, function next(err) {
        result.next.push({ args: arguments.length, err: err === undefined ? 'undefined' : describeError(err) })
        if (res.headersSent) return
        res.statusCode = err ? err.status || 500 : 404
        res.end(err ? 'error ' + err.status : 'next')
      })
    }
  })
  const url = (spec.mount || '') + spec.path || '/'
  result.response = await send(lib, { method: spec.method, url, headers: spec.headers })
  return result
}

async function same(spec) {
  const ours = await observe(fork, spec)
  const theirs = await observe(reference, spec)
  assert.deepStrictEqual(ours, theirs)
}

// --- the cases ---------------------------------------------------------------

const PATHS = [
  // the mount itself (with no mount, the request is for /)
  '',
  '/',
  '/todo.txt',
  '/todo.html',
  '/todo',
  '/nums.txt',
  '/empty.txt',
  '/users',
  '/users/',
  '/users/index.html',
  '/users/tobi.txt',
  '/users/tobi.txt/',
  '/pets',
  '/pets/',
  '/pets/names.txt',
  '/.hidden',
  '/users/../todo.txt',
  '/../todo.txt',
  '/foo%20bar',
  '/snow%20%E2%98%83',
  '/snow%20%E2%98%83/',
  '/%',
  '/%zz',
  '/todo.txt%00',
  '//todo.txt',
  '//users',
  '///pets',
  '//users/',
  '//todo@txt',
  '/todo.txt?x=1',
  '/users?x=1',
  '/missing.txt',
  '/missing/',
  '/\\todo.txt'
]

const optionValue = fc.oneof(
  fc.constantFrom(true, false, undefined, null, 0, 1, '', 'yes'),
  fc.integer({ min: -1000, max: 100000 })
)

const optionsSpec = fc.oneof(
  fc.constantFrom(undefined, null),
  fc.uniqueArray(
    fc.oneof(
      fc.tuple(fc.constant('fallthrough'), optionValue),
      fc.tuple(fc.constant('redirect'), optionValue),
      fc.tuple(fc.constant('setHeaders'), fc.constantFrom('function', 'throwing', undefined, null, 0, 'yes', {})),
      fc.tuple(fc.constant('maxAge'), fc.oneof(optionValue, fc.constantFrom('1d', '2h', 'bogus'))),
      fc.tuple(fc.constant('maxage'), fc.oneof(optionValue, fc.constantFrom('1d', 'bogus'))),
      fc.tuple(
        fc.constant('index'),
        fc.constantFrom(false, 'index.html', 'tobi.txt', ['missing.html', 'index.html'], [])
      ),
      fc.tuple(fc.constant('dotfiles'), fc.constantFrom('allow', 'deny', 'ignore', undefined)),
      fc.tuple(fc.constant('extensions'), fc.constantFrom(false, ['txt'], ['html', 'txt'], [])),
      fc.tuple(fc.constant('acceptRanges'), fc.boolean()),
      fc.tuple(fc.constant('cacheControl'), fc.boolean()),
      fc.tuple(fc.constant('immutable'), fc.boolean()),
      fc.tuple(fc.constant('etag'), fc.boolean()),
      fc.tuple(fc.constant('lastModified'), fc.boolean())
    ),
    { selector: (entry) => entry[0], maxLength: 6 }
  )
)

const headersSpec = fc.record(
  {
    range: fc.constantFrom('bytes=0-0', 'bytes=1-', 'bytes=-1', 'bytes=5-1', 'bytes=0-0,2-2', 'items=0-1'),
    'if-modified-since': fc.constantFrom('Thu, 01 Jan 2026 00:00:00 GMT', 'Wed, 01 Jan 2025 00:00:00 GMT', 'bogus'),
    'if-none-match': fc.constantFrom('*', '"nope"', 'W/"x"'),
    'if-match': fc.constantFrom('*', '"nope"'),
    'if-unmodified-since': fc.constantFrom('Thu, 01 Jan 2026 00:00:00 GMT', 'Wed, 01 Jan 2025 00:00:00 GMT')
  },
  { requiredKeys: [] }
)

const caseSpec = fc.record({
  root: fc.constantFrom(
    fixtures,
    fixtures,
    fixtures,
    path.join(fixtures, 'users'),
    path.relative(process.cwd(), fixtures)
  ),
  options: optionsSpec,
  method: fc.constantFrom('GET', 'GET', 'HEAD', 'POST', 'OPTIONS'),
  path: fc.constantFrom(...PATHS),
  mount: fc.constantFrom(undefined, undefined, '/static', '/static/'),
  headers: headersSpec
})

// --- the properties ----------------------------------------------------------

describe('property: the same as serve-static 2.2.1', function () {
  it('serveStatic() and its middleware, on random roots, options and requests', async function () {
    await fc.assert(fc.asyncProperty(caseSpec, same), { numRuns: RUNS, seed: SEED })
  })

  it('every path, with each method and mount, with the default options', async function () {
    for (const p of PATHS) {
      for (const method of ['GET', 'HEAD', 'POST']) {
        for (const mount of [undefined, '/static']) {
          await same({ root: fixtures, options: undefined, method, path: p, mount, headers: {} })
        }
      }
    }
  })

  it('roots and options serveStatic() throws for', async function () {
    const roots = [undefined, null, '', 0, 42, true, {}, [], fixtures]
    const options = [undefined, null, [['setHeaders', 0]], [['setHeaders', 'yes']], [['setHeaders', {}]]]
    for (const root of roots) {
      for (const opts of options) {
        await same({ root, options: opts, method: 'GET', path: '/todo.txt', headers: {} })
      }
    }
  })

  it('the export: a function of the same name, length and own properties', function () {
    const describeFn = (fn) => ({
      type: typeof fn,
      name: fn.name,
      length: fn.length,
      keys: Reflect.ownKeys(fn).map(String).sort(),
      prototype: Object.getOwnPropertyNames(fn.prototype).sort()
    })
    assert.deepStrictEqual(describeFn(fork), describeFn(reference))
  })
})

describe('property: what `import` sees, as serve-static 2.2.1', function () {
  // Node's own import, in a child process: the names it lists come from
  // cjs-module-lexer reading the compiled file, so an `__esModule` marker or
  // an export it can't see changes them
  it('the same names, and default is module.exports', function () {
    const script = [
      "import { createRequire } from 'node:module'",
      "import { pathToFileURL } from 'node:url'",
      'const require = createRequire(import.meta.url)',
      'const [ours, theirs] = process.argv.slice(1)',
      'const a = await import(pathToFileURL(ours).href)',
      'const b = await import(pathToFileURL(theirs).href)',
      'console.log(JSON.stringify({ ours: Object.keys(a), theirs: Object.keys(b), same: a.default === require(ours) }))'
    ].join('\n')
    const out = JSON.parse(
      execFileSync(
        process.execPath,
        ['--input-type=module', '-e', script, require.resolve('..'), require.resolve('serve-static-2.2.1')],
        { encoding: 'utf8' }
      )
    )
    assert.deepStrictEqual(out.ours, out.theirs)
    assert.strictEqual(out.same, true)
  })
})
