'use strict'

// serve-static 2.2.1's test suite (test/test.js), on node:test: mocha's
// shared `this.server` is a `server` variable in the same block, and each
// test that took mocha's `done` takes node:test's `(t, done)`.

const { before, describe, it } = require('node:test')
const { Buffer } = require('node:buffer')

const assert = require('node:assert')
const http = require('node:http')
const path = require('node:path')
const parseUrl = require('parseurl')
const request = require('supertest')
const serveStatic = require('..')

const fixtures = path.join(__dirname, '/fixtures')
const relative = path.relative(process.cwd(), fixtures)

const skipRelative = ~relative.indexOf('..') || path.resolve(relative) === relative

describe('serveStatic()', function () {
  describe('basic operations', function () {
    let server
    before(function () {
      server = createServer()
    })

    it('should require root path', function () {
      assert.throws(serveStatic.bind(), /root path required/)
    })

    it('should require root path to be string', function () {
      assert.throws(serveStatic.bind(null, 42), /root path.*string/)
    })

    it('should serve static files', function (t, done) {
      request(server).get('/todo.txt').expect(200, '- groceries', done)
    })

    it('should support nesting', function (t, done) {
      request(server).get('/users/tobi.txt').expect(200, 'ferret', done)
    })

    it('should set Content-Type', function (t, done) {
      request(server).get('/todo.txt').expect('Content-Type', 'text/plain; charset=utf-8').expect(200, done)
    })

    it('should set Last-Modified', function (t, done) {
      request(server)
        .get('/todo.txt')
        .expect('Last-Modified', /\d{2} \w{3} \d{4}/)
        .expect(200, done)
    })

    it('should default max-age=0', function (t, done) {
      request(server).get('/todo.txt').expect('Cache-Control', 'public, max-age=0').expect(200, done)
    })

    it('should support urlencoded pathnames', function (t, done) {
      request(server)
        .get('/foo%20bar')
        .expect(200)
        .expect(shouldHaveBody(Buffer.from('baz')))
        .end(done)
    })

    it('should not choke on auth-looking URL', function (t, done) {
      request(server).get('//todo@txt').expect(404, done)
    })

    it('should support index.html', function (t, done) {
      request(server).get('/users/').expect(200).expect('Content-Type', /html/).expect('<p>tobi, loki, jane</p>', done)
    })

    it('should support ../', function (t, done) {
      request(server).get('/users/../todo.txt').expect(200, '- groceries', done)
    })

    it('should support HEAD', function (t, done) {
      request(server).head('/todo.txt').expect(200).expect(shouldNotHaveBody()).end(done)
    })

    it('should skip POST requests', function (t, done) {
      request(server).post('/todo.txt').expect(404, 'sorry!', done)
    })

    it('should support conditional requests', function (t, done) {
      request(server)
        .get('/todo.txt')
        .end(function (err, res) {
          if (err) throw err
          request(server).get('/todo.txt').set('If-None-Match', res.headers.etag).expect(304, done)
        })
    })

    it('should support precondition checks', function (t, done) {
      request(server).get('/todo.txt').set('If-Match', '"foo"').expect(412, done)
    })

    it('should serve zero-length files', function (t, done) {
      request(server).get('/empty.txt').expect(200, '', done)
    })

    it('should ignore hidden files', function (t, done) {
      request(server).get('/.hidden').expect(404, done)
    })
  })

  ;(skipRelative ? describe.skip : describe)('current dir', function () {
    let server
    before(function () {
      server = createServer('.')
    })

    it('should be served with "."', function (t, done) {
      const dest = relative.split(path.sep).join('/')
      request(server)
        .get('/' + dest + '/todo.txt')
        .expect(200, '- groceries', done)
    })
  })

  describe('acceptRanges', function () {
    describe('when false', function () {
      it('should not include Accept-Ranges', function (t, done) {
        request(createServer(fixtures, { acceptRanges: false }))
          .get('/nums.txt')
          .expect(shouldNotHaveHeader('Accept-Ranges'))
          .expect(200, '123456789', done)
      })

      it('should ignore Rage request header', function (t, done) {
        request(createServer(fixtures, { acceptRanges: false }))
          .get('/nums.txt')
          .set('Range', 'bytes=0-3')
          .expect(shouldNotHaveHeader('Accept-Ranges'))
          .expect(shouldNotHaveHeader('Content-Range'))
          .expect(200, '123456789', done)
      })
    })

    describe('when true', function () {
      it('should include Accept-Ranges', function (t, done) {
        request(createServer(fixtures, { acceptRanges: true }))
          .get('/nums.txt')
          .expect('Accept-Ranges', 'bytes')
          .expect(200, '123456789', done)
      })

      it('should obey Rage request header', function (t, done) {
        request(createServer(fixtures, { acceptRanges: true }))
          .get('/nums.txt')
          .set('Range', 'bytes=0-3')
          .expect('Accept-Ranges', 'bytes')
          .expect('Content-Range', 'bytes 0-3/9')
          .expect(206, '1234', done)
      })
    })
  })

  describe('cacheControl', function () {
    describe('when false', function () {
      it('should not include Cache-Control', function (t, done) {
        request(createServer(fixtures, { cacheControl: false }))
          .get('/nums.txt')
          .expect(shouldNotHaveHeader('Cache-Control'))
          .expect(200, '123456789', done)
      })

      it('should ignore maxAge', function (t, done) {
        request(createServer(fixtures, { cacheControl: false, maxAge: 12000 }))
          .get('/nums.txt')
          .expect(shouldNotHaveHeader('Cache-Control'))
          .expect(200, '123456789', done)
      })
    })

    describe('when true', function () {
      it('should include Cache-Control', function (t, done) {
        request(createServer(fixtures, { cacheControl: true }))
          .get('/nums.txt')
          .expect('Cache-Control', 'public, max-age=0')
          .expect(200, '123456789', done)
      })
    })
  })

  describe('extensions', function () {
    it('should be not be enabled by default', function (t, done) {
      const server = createServer(fixtures)

      request(server).get('/todo').expect(404, done)
    })

    it('should be configurable', function (t, done) {
      const server = createServer(fixtures, { extensions: 'txt' })

      request(server).get('/todo').expect(200, '- groceries', done)
    })

    it('should support disabling extensions', function (t, done) {
      const server = createServer(fixtures, { extensions: false })

      request(server).get('/todo').expect(404, done)
    })

    it('should support fallbacks', function (t, done) {
      const server = createServer(fixtures, { extensions: ['htm', 'html', 'txt'] })

      request(server).get('/todo').expect(200, '<li>groceries</li>', done)
    })

    it('should 404 if nothing found', function (t, done) {
      const server = createServer(fixtures, { extensions: ['htm', 'html', 'txt'] })

      request(server).get('/bob').expect(404, done)
    })
  })

  describe('fallthrough', function () {
    it('should default to true', function (t, done) {
      request(createServer()).get('/does-not-exist').expect(404, 'sorry!', done)
    })

    describe('when true', function () {
      let server
      before(function () {
        server = createServer(fixtures, { fallthrough: true })
      })

      it('should fall-through when OPTIONS request', function (t, done) {
        request(server).options('/todo.txt').expect(404, 'sorry!', done)
      })

      it('should fall-through when URL malformed', function (t, done) {
        request(server).get('/%').expect(404, 'sorry!', done)
      })

      it('should fall-through when traversing past root', function (t, done) {
        request(server).get('/users/../../todo.txt').expect(404, 'sorry!', done)
      })

      it('should fall-through when URL too long', function (t, done) {
        const root = fixtures + Array(10000).join('/foobar')

        request(createServer(root, { fallthrough: true }))
          .get('/')
          .expect(404, 'sorry!', done)
      })

      describe('with redirect: true', function () {
        let server
        before(function () {
          server = createServer(fixtures, { fallthrough: true, redirect: true })
        })

        it('should fall-through when directory', function (t, done) {
          request(server).get('/pets/').expect(404, 'sorry!', done)
        })

        it('should redirect when directory without slash', function (t, done) {
          request(server)
            .get('/pets')
            .expect(301, /Redirecting/, done)
        })
      })

      describe('with redirect: false', function () {
        let server
        before(function () {
          server = createServer(fixtures, { fallthrough: true, redirect: false })
        })

        it('should fall-through when directory', function (t, done) {
          request(server).get('/pets/').expect(404, 'sorry!', done)
        })

        it('should fall-through when directory without slash', function (t, done) {
          request(server).get('/pets').expect(404, 'sorry!', done)
        })
      })
    })

    describe('when false', function () {
      let server
      before(function () {
        server = createServer(fixtures, { fallthrough: false })
      })

      it('should 405 when OPTIONS request', function (t, done) {
        request(server).options('/todo.txt').expect('Allow', 'GET, HEAD').expect(405, done)
      })

      it('should 400 when URL malformed', function (t, done) {
        request(server)
          .get('/%')
          .expect(400, /BadRequestError/, done)
      })

      it('should 403 when traversing past root', function (t, done) {
        request(server)
          .get('/users/../../todo.txt')
          .expect(403, /ForbiddenError/, done)
      })

      it('should 404 when URL too long', function (t, done) {
        const root = fixtures + Array(10000).join('/foobar')

        request(createServer(root, { fallthrough: false }))
          .get('/')
          .expect(404, /ENAMETOOLONG/, done)
      })

      describe('with redirect: true', function () {
        let server
        before(function () {
          server = createServer(fixtures, { fallthrough: false, redirect: true })
        })

        it('should 404 when directory', function (t, done) {
          request(server)
            .get('/pets/')
            .expect(404, /NotFoundError|ENOENT/, done)
        })

        it('should redirect when directory without slash', function (t, done) {
          request(server)
            .get('/pets')
            .expect(301, /Redirecting/, done)
        })
      })

      describe('with redirect: false', function () {
        let server
        before(function () {
          server = createServer(fixtures, { fallthrough: false, redirect: false })
        })

        it('should 404 when directory', function (t, done) {
          request(server)
            .get('/pets/')
            .expect(404, /NotFoundError|ENOENT/, done)
        })

        it('should 404 when directory without slash', function (t, done) {
          request(server)
            .get('/pets')
            .expect(404, /NotFoundError|ENOENT/, done)
        })
      })
    })
  })

  describe('hidden files', function () {
    let server
    before(function () {
      server = createServer(fixtures, { dotfiles: 'allow' })
    })

    it('should be served when dotfiles: "allow" is given', function (t, done) {
      request(server)
        .get('/.hidden')
        .expect(200)
        .expect(shouldHaveBody(Buffer.from('I am hidden')))
        .end(done)
    })
  })

  describe('immutable', function () {
    it('should default to false', function (t, done) {
      request(createServer(fixtures)).get('/nums.txt').expect('Cache-Control', 'public, max-age=0', done)
    })

    it('should set immutable directive in Cache-Control', function (t, done) {
      request(createServer(fixtures, { immutable: true, maxAge: '1h' }))
        .get('/nums.txt')
        .expect('Cache-Control', 'public, max-age=3600, immutable', done)
    })
  })

  describe('lastModified', function () {
    describe('when false', function () {
      it('should not include Last-Modifed', function (t, done) {
        request(createServer(fixtures, { lastModified: false }))
          .get('/nums.txt')
          .expect(shouldNotHaveHeader('Last-Modified'))
          .expect(200, '123456789', done)
      })
    })

    describe('when true', function () {
      it('should include Last-Modifed', function (t, done) {
        request(createServer(fixtures, { lastModified: true }))
          .get('/nums.txt')
          .expect('Last-Modified', /^\w{3}, \d+ \w+ \d+ \d+:\d+:\d+ \w+$/)
          .expect(200, '123456789', done)
      })
    })
  })

  describe('maxAge', function () {
    it('should accept string', function (t, done) {
      request(createServer(fixtures, { maxAge: '30d' }))
        .get('/todo.txt')
        .expect('cache-control', 'public, max-age=' + 60 * 60 * 24 * 30)
        .expect(200, done)
    })

    it('should be reasonable when infinite', function (t, done) {
      request(createServer(fixtures, { maxAge: Infinity }))
        .get('/todo.txt')
        .expect('cache-control', 'public, max-age=' + 60 * 60 * 24 * 365)
        .expect(200, done)
    })
  })

  describe('redirect', function () {
    let server
    before(function () {
      server = createServer(fixtures, null, function (req, res) {
        req.url = req.url.replace(/\/snow(\/|$)/, '/snow \u2603$1')
      })
    })

    it('should redirect directories', function (t, done) {
      request(server).get('/users').expect('Location', '/users/').expect(301, done)
    })

    it('should include HTML link', function (t, done) {
      request(server)
        .get('/users')
        .expect('Location', '/users/')
        .expect(301, /\/users\//, done)
    })

    it('should redirect directories with query string', function (t, done) {
      request(server).get('/users?name=john').expect('Location', '/users/?name=john').expect(301, done)
    })

    it('should not redirect to protocol-relative locations', function (t, done) {
      request(server).get('//users').expect('Location', '/users/').expect(301, done)
    })

    it('should ensure redirect URL is properly encoded', function (t, done) {
      request(server)
        .get('/snow')
        .expect('Location', '/snow%20%E2%98%83/')
        .expect('Content-Type', /html/)
        .expect(301, />Redirecting to \/snow%20%E2%98%83\/</, done)
    })

    it('should respond with default Content-Security-Policy', function (t, done) {
      request(server).get('/users').expect('Content-Security-Policy', "default-src 'none'").expect(301, done)
    })

    // threw out of the callback of fs.stat in serve-static 2.2.1
    for (const url of ['/users', '/todo.txt']) {
      it('should pass on an error for ' + url + ' after the answer', function (t, done) {
        const serve = serveStatic(fixtures)
        let passed
        const server = http.createServer(function (req, res) {
          res.statusCode = 503
          res.end('too late')
          passed = new Promise(function (resolve) {
            serve(req, res, resolve)
          })
        })
        request(server)
          .get(url)
          .expect(503, 'too late', function (err) {
            if (err) return done(err)
            passed.then(function (error) {
              assert.strictEqual(error.status, 500)
              assert.strictEqual(error.message, "Can't set headers after they are sent.")
              done()
            }, done)
          })
      })
    }

    it('should not redirect incorrectly', function (t, done) {
      request(server).get('/').expect(404, done)
    })

    describe('when false', function () {
      let server
      before(function () {
        server = createServer(fixtures, { redirect: false })
      })

      it('should disable redirect', function (t, done) {
        request(server).get('/users').expect(404, done)
      })
    })
  })

  describe('setHeaders', function () {
    it('should reject non-functions', function () {
      assert.throws(serveStatic.bind(null, fixtures, { setHeaders: 3 }), /setHeaders.*function/)
    })

    it('should get called when sending file', function (t, done) {
      const server = createServer(fixtures, {
        setHeaders: function (res) {
          res.setHeader('x-custom', 'set')
        }
      })

      request(server).get('/nums.txt').expect('x-custom', 'set').expect(200, done)
    })

    it('should not get called on 404', function (t, done) {
      const server = createServer(fixtures, {
        setHeaders: function (res) {
          res.setHeader('x-custom', 'set')
        }
      })

      request(server).get('/bogus').expect(shouldNotHaveHeader('x-custom')).expect(404, done)
    })

    it('should not get called on redirect', function (t, done) {
      const server = createServer(fixtures, {
        setHeaders: function (res) {
          res.setHeader('x-custom', 'set')
        }
      })

      request(server).get('/users').expect(shouldNotHaveHeader('x-custom')).expect(301, done)
    })
  })

  describe('when non-existent root path', function () {
    let server
    before(function () {
      server = createServer(fixtures + '/does_not_exist')
    })

    it('should 404 for any file', function (t, done) {
      request(server).get('/todo.txt').expect(404, done)
    })

    it('should not allow traversal', function (t, done) {
      request(server).get('/../todo.txt').expect(404, done)
    })
  })

  describe('when traversing past root', function () {
    let server
    before(function () {
      server = createServer(fixtures, { fallthrough: false })
    })

    it('should catch urlencoded ../', function (t, done) {
      request(server).get('/users/%2e%2e/%2e%2e/todo.txt').expect(403, done)
    })

    it('should not allow root path disclosure', function (t, done) {
      request(server).get('/users/../../fixtures/todo.txt').expect(403, done)
    })
  })

  describe('when request has "Range" header', function () {
    let server
    before(function () {
      server = createServer()
    })

    it('should support byte ranges', function (t, done) {
      request(server).get('/nums.txt').set('Range', 'bytes=0-4').expect('12345', done)
    })

    it('should be inclusive', function (t, done) {
      request(server).get('/nums.txt').set('Range', 'bytes=0-0').expect('1', done)
    })

    it('should set Content-Range', function (t, done) {
      request(server).get('/nums.txt').set('Range', 'bytes=2-5').expect('Content-Range', 'bytes 2-5/9', done)
    })

    it('should support -n', function (t, done) {
      request(server).get('/nums.txt').set('Range', 'bytes=-3').expect('789', done)
    })

    it('should support n-', function (t, done) {
      request(server).get('/nums.txt').set('Range', 'bytes=3-').expect('456789', done)
    })

    it('should respond with 206 "Partial Content"', function (t, done) {
      request(server).get('/nums.txt').set('Range', 'bytes=0-4').expect(206, done)
    })

    it('should set Content-Length to the # of octets transferred', function (t, done) {
      request(server).get('/nums.txt').set('Range', 'bytes=2-3').expect('Content-Length', '2').expect(206, '34', done)
    })

    describe('when last-byte-pos of the range is greater than current length', function () {
      it('is taken to be equal to one less than the current length', function (t, done) {
        request(server).get('/nums.txt').set('Range', 'bytes=2-50').expect('Content-Range', 'bytes 2-8/9', done)
      })

      it('should adapt the Content-Length accordingly', function (t, done) {
        request(server).get('/nums.txt').set('Range', 'bytes=2-50').expect('Content-Length', '7').expect(206, done)
      })
    })

    describe('when the first- byte-pos of the range is greater than the current length', function () {
      it('should respond with 416', function (t, done) {
        request(server).get('/nums.txt').set('Range', 'bytes=9-50').expect(416, done)
      })

      it('should include a Content-Range header of complete length', function (t, done) {
        request(server)
          .get('/nums.txt')
          .set('Range', 'bytes=9-50')
          .expect('Content-Range', 'bytes */9')
          .expect(416, done)
      })
    })

    describe('when syntactically invalid', function () {
      it('should respond with 200 and the entire contents', function (t, done) {
        request(server).get('/nums.txt').set('Range', 'asdf').expect('123456789', done)
      })
    })
  })

  describe('when index at mount point', function () {
    let server
    before(function () {
      server = createServer(fixtures + '/users', null, function (req) {
        req.originalUrl = req.url
        req.url = '/' + req.url.split('/').slice(2).join('/')
      })
    })

    it('should redirect correctly', function (t, done) {
      request(server).get('/users').expect('Location', '/users/').expect(301, done)
    })
  })

  describe('when mounted', function () {
    let server
    before(function () {
      server = createServer(fixtures, null, function (req) {
        req.originalUrl = req.url
        req.url = '/' + req.url.split('/').slice(3).join('/')
      })
    })

    it('should redirect relative to the originalUrl', function (t, done) {
      request(server).get('/static/users').expect('Location', '/static/users/').expect(301, done)
    })

    // from upstream PR 255
    it('should not change the parsed originalUrl on redirect', function (t, done) {
      let captured
      const server = createServer(fixtures, null, function (req) {
        req.originalUrl = req.url
        req.url = '/' + req.url.split('/').slice(2).join('/')
        captured = req
      })

      request(server)
        .get('/static/users?name=john')
        .expect('Location', '/static/users/?name=john')
        .expect(301, function (err) {
          if (err) return done(err)
          const parsed = parseUrl.original(captured)
          assert.strictEqual(parsed.path, '/static/users?name=john')
          assert.strictEqual(parsed.pathname, '/static/users')
          assert.strictEqual(parsed.search, '?name=john')
          done()
        })
    })

    it('should not change the parsed URL on redirect without an originalUrl', function (t, done) {
      let captured
      const server = createServer(fixtures, null, function (req) {
        captured = req
      })

      request(server)
        .get('/users?name=john')
        .expect('Location', '/users/?name=john')
        .expect(301, function (err) {
          if (err) return done(err)
          const parsed = parseUrl(captured)
          assert.strictEqual(parsed.path, '/users?name=john')
          assert.strictEqual(parsed.pathname, '/users')
          done()
        })
    })

    it('should not choke on auth-looking URL', function (t, done) {
      request(server).get('//todo@txt').expect('Location', '/todo@txt/').expect(301, done)
    })
  })

  //
  // NOTE: This is not a real part of the API, but
  //       over time this has become something users
  //       are doing, so this will prevent unseen
  //       regressions around this use-case.
  //
  describe('when mounted "root" as a file', function () {
    let server
    before(function () {
      server = createServer(fixtures + '/todo.txt', null, function (req) {
        req.originalUrl = req.url
        req.url = '/' + req.url.split('/').slice(2).join('/')
      })
    })

    it('should load the file when on trailing slash', function (t, done) {
      request(server).get('/todo').expect(200, '- groceries', done)
    })

    it('should 404 when trailing slash', function (t, done) {
      request(server).get('/todo/').expect(404, done)
    })
  })

  describe('when responding non-2xx or 304', function () {
    let server
    before(function () {
      let n = 0
      server = createServer(fixtures, null, function (req, res) {
        if (n++) res.statusCode = 500
      })
    })

    it('should respond as-is', function (t, done) {
      request(server)
        .get('/todo.txt')
        .expect(200)
        .end(function (err, res) {
          if (err) throw err
          request(server).get('/todo.txt').set('If-None-Match', res.headers.etag).expect(500, '- groceries', done)
        })
    })
  })

  describe('when index file serving disabled', function () {
    let server
    before(function () {
      server = createServer(fixtures, { index: false }, function (req) {
        // mimic express/connect mount
        req.originalUrl = req.url
        req.url = '/' + req.url.split('/').slice(2).join('/')
      })
    })

    it('should next() on directory', function (t, done) {
      request(server).get('/static/users/').expect(404, 'sorry!', done)
    })

    it('should redirect to trailing slash', function (t, done) {
      request(server).get('/static/users').expect('Location', '/static/users/').expect(301, done)
    })

    it('should next() on mount point', function (t, done) {
      request(server).get('/static/').expect(404, 'sorry!', done)
    })

    it('should redirect to trailing slash mount point', function (t, done) {
      request(server).get('/static').expect('Location', '/static/').expect(301, done)
    })
  })
})

describe('headers that go wrong at the end of a response', function () {
  const chunked = (req, res) => res.setHeader('Transfer-Encoding', 'chunked')

  // Node refuses a Trailer next to a Content-Length, in a callback of fs here
  for (const method of ['get', 'head']) {
    it('should give next() an error for a redirect: ' + method, function (t, done) {
      const server = http.createServer(function (req, res) {
        res.setHeader('Trailer', 'X-Sum')
        serveStatic(fixtures)(req, res, function (err) {
          res.removeHeader('Trailer')
          res.removeHeader('Content-Length')
          res.statusCode = err.status
          res.setHeader('X-Code', err.code)
          res.end()
        })
      })
      request(server)[method]('/users').expect('X-Code', 'ERR_HTTP_TRAILER_INVALID').expect(500, done)
    })
  }

  // a client refuses both
  it('should have no Content-Length with a Transfer-Encoding for a redirect', function (t, done) {
    request(createServer(fixtures, null, chunked))
      .get('/users')
      .expect(shouldNotHaveHeader('Content-Length'))
      .expect('Location', '/users/')
      .expect(301, done)
  })

  it('should have no Content-Length with a Transfer-Encoding for a 405', function (t, done) {
    request(createServer(fixtures, { fallthrough: false }, chunked))
      .post('/nums.txt')
      .expect(shouldNotHaveHeader('Content-Length'))
      .expect('Allow', 'GET, HEAD')
      .expect(405, '', done)
  })
})

function createServer(dir, opts, fn) {
  dir = dir || fixtures

  const _serve = serveStatic(dir, opts)

  return http.createServer(function (req, res) {
    fn && fn(req, res)
    _serve(req, res, function (err) {
      res.statusCode = err ? err.status || 500 : 404
      res.end(err ? err.stack : 'sorry!')
    })
  })
}

function shouldHaveBody(buf) {
  return function (res) {
    const body = !Buffer.isBuffer(res.body) ? Buffer.from(res.text) : res.body
    assert.ok(body, 'response has body')
    assert.strictEqual(body.toString('hex'), buf.toString('hex'))
  }
}

function shouldNotHaveBody() {
  return function (res) {
    assert.ok(res.text === '' || res.text === undefined)
  }
}

function shouldNotHaveHeader(header) {
  return function (res) {
    assert.ok(!(header.toLowerCase() in res.headers), 'should not have header ' + header)
  }
}
