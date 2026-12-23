// The hand-written index.d.ts and the implementation's types must describe
// the same module: each is assignable to the other.
import serveStatic = require('..')
import type implementation = require('../src/index')
import type { IncomingMessage, ServerResponse } from 'node:http'

type Implementation = typeof implementation

const declared: typeof serveStatic = null as unknown as Implementation
const implemented: Implementation = serveStatic
void declared
void implemented

// the namespace's types and the source's are the same types
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const sameOptions: Same<serveStatic.ServeStaticOptions, implementation.ServeStaticOptions> = true
const sameHandler: Same<
  serveStatic.RequestHandler<ServerResponse>,
  implementation.RequestHandler<ServerResponse>
> = true
const sameConstructor: Same<
  serveStatic.RequestHandlerConstructor<ServerResponse>,
  implementation.RequestHandlerConstructor<ServerResponse>
> = true
void [sameOptions, sameHandler, sameConstructor]

// what users of @types/serve-static 2.2 write
declare const req: IncomingMessage
declare const res: ServerResponse

const handler = serveStatic('public', {
  dotfiles: 'ignore',
  extensions: ['html', 'htm'],
  fallthrough: false,
  index: ['index.html'],
  maxAge: '1d',
  redirect: false,
  setHeaders(response, path, stat) {
    response.setHeader('X-Path', path)
    void stat
  }
})
handler(req, res, (err) => void err?.statusCode)
const constructor: serveStatic.RequestHandlerConstructor<ServerResponse> = serveStatic
void constructor('public')

// @ts-expect-error the root is a string
serveStatic(42)
// @ts-expect-error extensions are strings, or false
serveStatic('public', { extensions: true })
