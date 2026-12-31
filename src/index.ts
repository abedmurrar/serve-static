/*!
 * serve-static
 * Copyright(c) 2010 Sencha Inc.
 * Copyright(c) 2011 TJ Holowaychuk
 * Copyright(c) 2014-2016 Douglas Christopher Wilson
 * MIT Licensed
 */

'use strict'

import type { Stats } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Url } from 'node:url'
import type { HttpError } from 'http-errors'
import type { SendOptions, SendStream } from 'send'

/**
 * The options, as this module reads them: any object (or nothing), used as
 * the prototype of the object it passes to send, so send reads the rest.
 * @private
 */
interface OptionsLike {
  fallthrough?: unknown
  redirect?: unknown
  setHeaders?: unknown
  maxage?: unknown
  maxAge?: unknown
  root?: string
}

/**
 * Module dependencies.
 *
 * Loaded with `require` and typed with `typeof import(...)`, so the compiled
 * output calls them directly, with no interop helpers in between.
 *
 * 2.2.1 uses the global Buffer; NodeBuffer is the same object, from
 * node:buffer.
 * @private
 */

const { Buffer: NodeBuffer } = require('node:buffer') as typeof import('node:buffer')
const encodeUrl = require('encodeurl') as typeof import('encodeurl')
const escapeHtml = require('escape-html') as typeof import('escape-html')
const parseUrl = require('parseurl') as typeof import('parseurl')
const resolve = (require('path') as typeof import('path')).resolve
const send = require('send') as typeof import('send')
const url = require('url') as typeof import('url')

/**
 * Module exports.
 *
 * `export =` compiles to `module.exports = serveStatic` alone. A file with
 * an ES `export` (even of types only) also gets tsc's `__esModule` marker,
 * which `import` then lists as a name; 2.2.1 has none.
 * @public
 */

export = serveStatic

/**
 * @param {string} root
 * @param {object} [options]
 * @return {function}
 * @public
 */

function serveStatic<R extends ServerResponse>(
  root: string,
  options?: serveStatic.ServeStaticOptions<R>
): serveStatic.RequestHandler<R> {
  if (!root) {
    throw new TypeError('root path required')
  }

  if (typeof root !== 'string') {
    throw new TypeError('root path must be a string')
  }

  // copy options object
  const opts = Object.create(options || null) as OptionsLike

  // fall-though
  const fallthrough = opts.fallthrough !== false

  // default redirect
  const redirect = opts.redirect !== false

  // headers listener
  const setHeaders = opts.setHeaders as ((res: R, path: string, stat: Stats) => unknown) | undefined

  if (setHeaders && typeof setHeaders !== 'function') {
    throw new TypeError('option setHeaders must be function')
  }

  // setup options for send
  opts.maxage = opts.maxage || opts.maxAge || 0
  opts.root = resolve(root)

  // construct directory listener
  const onDirectory = redirect ? createRedirectDirectoryListener() : createNotFoundDirectoryListener()

  return function serveStatic(req: IncomingMessage, res: R, next: (err?: HttpError) => void): void {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (fallthrough) {
        return next()
      }

      // method not allowed
      res.statusCode = 405
      res.setHeader('Allow', 'GET, HEAD')
      // not in serve-static 2.2.1: a client refuses it next to a Transfer-Encoding
      if (!res.getHeader?.('Transfer-Encoding')) res.setHeader('Content-Length', '0')
      res.end()
      return
    }

    let forwardError = !fallthrough
    // parseurl is typed as returning undefined for a request without a URL,
    // which a request handled by a server always has
    let path = (parseUrl(req) as Url).pathname as string

    // make sure redirect occurs at mount. The original URL is parsed only
    // here, where it's read, not on every request
    if (path === '/' && ((parseUrl.original(req) as Url).pathname as string).substr(-1) !== '/') {
      path = ''
    }

    // create send stream
    const stream = send(req, path, opts as SendOptions)

    // add directory handler
    stream.on('directory', onDirectory)

    // add headers listener
    if (setHeaders) {
      stream.on('headers', setHeaders)
    }

    // add file listener for fallthrough
    if (fallthrough) {
      stream.on('file', function onFile() {
        // once file is determined, always forward error
        forwardError = true
      })
    }

    // forward errors
    stream.on('error', function error(err: HttpError) {
      if (forwardError || !(err.statusCode < 500)) {
        next(err)
        return
      }

      next()
    })

    // pipe
    stream.pipe(res)
  }
}

/**
 * Collapse all leading slashes into a single slash
 * @private
 */
function collapseLeadingSlashes(str: string): string {
  // 2.2.1's `var i` is read after the loop
  let i: number
  for (i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) !== 0x2f /* / */) {
      break
    }
  }

  return i > 1 ? '/' + str.substr(i) : str
}

/**
 * Create a minimal HTML document.
 *
 * @param {string} title
 * @param {string} body
 * @private
 */

function createHtmlDocument(title: string, body: string): string {
  return (
    '<!DOCTYPE html>\n' +
    '<html lang="en">\n' +
    '<head>\n' +
    '<meta charset="utf-8">\n' +
    '<title>' +
    title +
    '</title>\n' +
    '</head>\n' +
    '<body>\n' +
    '<pre>' +
    body +
    '</pre>\n' +
    '</body>\n' +
    '</html>\n'
  )
}

/**
 * Create a directory listener that just 404s.
 * @private
 */

function createNotFoundDirectoryListener() {
  return function notFound(this: SendStream) {
    this.error(404)
  }
}

/**
 * Create a directory listener that performs a redirect.
 * @private
 */

function createRedirectDirectoryListener() {
  return function redirect(this: SendStream & { req: IncomingMessage }, res: ServerResponse) {
    if (this.hasTrailingSlash()) {
      this.error(404)
      return
    }

    // Not in serve-static 2.2.1, where setHeader threw, out of the callback of
    // fs.stat, and ended the process: a timeout's answer, for example, is sent
    // while the disk is still looking. As send does for a file
    if (res.headersSent) {
      this.headersAlreadySent()
      return
    }

    // get original URL
    const originalUrl = parseUrl.original(this.req) as Url

    // append trailing slash, on a copy: parseurl keeps this object on the
    // request, for whoever parses the same URL next
    const redirectUrl = { ...originalUrl, pathname: collapseLeadingSlashes(originalUrl.pathname + '/') }

    // reformat the URL
    const loc = encodeUrl(url.format(redirectUrl))
    const doc = createHtmlDocument('Redirecting', 'Redirecting to ' + escapeHtml(loc))

    // send redirect response
    res.statusCode = 301
    res.setHeader('Content-Type', 'text/html; charset=UTF-8')
    if (!res.getHeader?.('Transfer-Encoding')) res.setHeader('Content-Length', NodeBuffer.byteLength(doc))
    res.setHeader('Content-Security-Policy', "default-src 'none'")
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Location', loc)

    // Not in serve-static 2.2.1: Node refuses some headers only now, such as a
    // `Trailer` next to a Content-Length, and out of the callback of fs.stat that
    // ended the process
    try {
      res.end(doc)
    } catch (err) {
      this.error(500, err as Error)
    }
  }
}

/**
 * The types this module exports, merged with the function (types only, so
 * nothing is emitted). They are @types/serve-static 2.2's (DefinitelyTyped,
 * MIT), so code typed against it compiles unchanged.
 * @public
 */

declare namespace serveStatic {
  /** The options serveStatic() takes; the ones it doesn't read itself are send's. */
  export interface ServeStaticOptions<R extends ServerResponse = ServerResponse> {
    /**
     * Enable or disable accepting ranged requests, defaults to true.
     * Disabling this will not send Accept-Ranges and ignore the contents of the Range request header.
     */
    acceptRanges?: boolean | undefined

    /**
     * Enable or disable setting Cache-Control response header, defaults to true.
     * Disabling this will ignore the immutable and maxAge options.
     */
    cacheControl?: boolean | undefined

    /**
     * Set how "dotfiles" are treated when encountered. A dotfile is a file or directory that begins with a dot (".").
     * Note this check is done on the path itself without checking if the path actually exists on the disk.
     * If root is specified, only the dotfiles above the root are checked (i.e. the root itself can be within a dotfile when when set to "deny").
     * The default value is 'ignore'.
     * 'allow' No special treatment for dotfiles
     * 'deny' Send a 403 for any request for a dotfile
     * 'ignore' Pretend like the dotfile does not exist and call next()
     */
    dotfiles?: string | undefined

    /**
     * Enable or disable etag generation, defaults to true.
     */
    etag?: boolean | undefined

    /**
     * Set file extension fallbacks. When set, if a file is not found, the given extensions will be added to the file name and search for.
     * The first that exists will be served. Example: ['html', 'htm'].
     * The default value is false.
     */
    extensions?: string[] | false | undefined

    /**
     * Set the middleware to have client errors fall-through as just unhandled requests,
     * otherwise forward a client error.
     * The difference is that client errors like a bad request or a request to a non-existent file
     * will cause this middleware to simply next() to your next middleware when this value is true.
     * When this value is false, these errors (even 404s), will invoke next(err).
     *
     * Typically true is desired such that multiple physical directories can be mapped to the same web address
     * or for routes to fill in non-existent files.
     *
     * The value false can be used if this middleware is mounted at a path that is designed to be strictly
     * a single file system directory, which allows for short-circuiting 404s for less overhead.
     * This middleware will also reply to all methods.
     *
     * The default value is true.
     */
    fallthrough?: boolean | undefined

    /**
     * Enable or disable the immutable directive in the Cache-Control response header.
     * If enabled, the maxAge option should also be specified to enable caching. The immutable directive will prevent supported clients from making conditional requests during the life of the maxAge option to check if the file has changed.
     */
    immutable?: boolean | undefined

    /**
     * By default this module will send "index.html" files in response to a request on a directory.
     * To disable this set false or to supply a new index pass a string or an array in preferred order.
     */
    index?: boolean | string | string[] | undefined

    /**
     * Enable or disable Last-Modified header, defaults to true. Uses the file system's last modified value.
     */
    lastModified?: boolean | undefined

    /**
     * Provide a max-age in milliseconds for http caching, defaults to 0. This can also be a string accepted by the ms module.
     */
    maxAge?: number | string | undefined

    /**
     * Redirect to trailing "/" when the pathname is a dir. Defaults to true.
     */
    redirect?: boolean | undefined

    /**
     * Function to set custom headers on response. Alterations to the headers need to occur synchronously.
     * The function is called as fn(res, path, stat), where the arguments are:
     * res the response object
     * path the file path that is being sent
     * stat the stat object of the file that is being sent
     */
    setHeaders?: ((res: R, path: string, stat: any) => any) | undefined
  }

  /** The middleware serveStatic() returns. */
  export interface RequestHandler<R extends ServerResponse> {
    (request: IncomingMessage, response: R, next: (err?: HttpError) => void): any
  }

  /** serveStatic() itself. */
  export interface RequestHandlerConstructor<R extends ServerResponse> {
    (root: string, options?: ServeStaticOptions<R>): RequestHandler<R>
  }
}
