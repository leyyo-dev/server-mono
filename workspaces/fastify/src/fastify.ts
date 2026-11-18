import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import multipart, { type MultipartFile } from '@fastify/multipart';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import { BaseError, logger, type ProviderFactory } from '@leyyo/core';
import {
  guardStall,
  BodyTooLargeError,
  errorReply,
  HttpServerProvider,
  HttpServerSetup,
  InvalidBodyError,
  InvalidPathError,
  MULTIPART_PARTS_LIMIT,
  MultipartForm,
  parseForm,
  replyHeaders,
  replyPayload,
  requestTarget,
  RouteNotFoundError,
  TooManyPartsError,
  type HttpAddress,
  type HttpProviderRoute,
  type HttpReply,
  type BodyLimits,
  type HttpServerSetupOptions,
  type ReadBody,
} from '@leyyo/server';

/** Options a Fastify server setup collects. */
export interface FastifySetupOptions extends HttpServerSetupOptions {
  readonly fastify?: FastifyServerOptions;
}

/** The setup of `FastifyProvider`. */
export class FastifySetup extends HttpServerSetup<FastifyProvider, FastifySetupOptions> {
  /**
   * Fastify's own options; `bodyLimit` is Leyyo's (`bodyLimitBytes`) and is overridden.
   * `requestTimeout` and `keepAliveTimeout` win over the timeouts of `.http(...)`.
   */
  fastify(options: FastifyServerOptions): this {
    return this.set('fastify', options);
  }
}

function write(reply: FastifyReply, answer: HttpReply): FastifyReply {
  void reply.code(answer.status).headers(replyHeaders(answer));
  if (answer.statusText !== undefined) {
    reply.raw.statusMessage = answer.statusText;
  }
  if (answer.stream !== undefined) {
    // Fastify pipes the stream and destroys it when the client goes away (`return()`); a client
    // that reads nothing for `streamWriteStallMs` is cut, as on the other providers.
    return reply
      .type(answer.stream.contentType)
      .send(Readable.from(guardStall(answer.stream, reply.raw)));
  }
  const payload = replyPayload(answer);
  return payload === undefined
    ? reply.send()
    : reply
        .type(payload.contentType)
        .send(typeof payload.content === 'string' ? payload.content : Buffer.from(payload.content));
}

/** The status of an error Fastify raised itself (body parsing), if it has one. */
function statusOf(error: unknown): number | undefined {
  const status = (error as { statusCode?: unknown } | undefined)?.statusCode;
  return typeof status === 'number' ? status : undefined;
}

/** The code of an error Fastify or `@fastify/multipart` raised (`FST_PARTS_LIMIT`). */
function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | undefined)?.code;
}

/** The limit errors of `@fastify/multipart` that count the parts of a form. */
const PARTS_LIMITS: ReadonlySet<unknown> = new Set([
  'FST_PARTS_LIMIT',
  'FST_FILES_LIMIT',
  'FST_FIELDS_LIMIT',
]);

/**
 * Serves the routes of `@leyyo/server` with Fastify: `FastifyProvider.create().fastify({ ... })
 * .http({ port, contextPath }).attach()`. Fastify parses JSON bodies within `bodyLimitBytes`;
 * multipart forms go through `@fastify/multipart` within `uploadLimitBytes`; `native` is the
 * Fastify instance. The fields of a multipart form together stay within `bodyLimitBytes`, its
 * fields and files together within `uploadLimitBytes` (`bodyLimitBytes` on a route without
 * uploads), as `readBody` keeps them on the other providers.
 */
export class FastifyProvider extends HttpServerProvider<FastifyInstance> {
  readonly native: FastifyInstance;
  override readonly canUpgrade = true;

  /** The setup of a Fastify server: `.fastify(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): FastifySetup {
    const factory: ProviderFactory<FastifyProvider, FastifySetupOptions> = (o, n) =>
      new FastifyProvider(n, o);
    return new FastifySetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<FastifySetupOptions>) {
    super('fastify', name, options.http);
    if (options.fastify?.bodyLimit !== undefined) {
      logger
        .named('leyyo.http.FastifyProvider')
        .warn('fastify bodyLimit is overridden by the leyyo bodyLimitBytes option', {
          bodyLimitBytes: this.bodyLimitBytes,
        });
    }
    const { requestTimeoutMs, keepAliveTimeoutMs, headersTimeoutMs } = this.timeouts;
    this.native = Fastify({
      requestTimeout: requestTimeoutMs,
      keepAliveTimeout: keepAliveTimeoutMs,
      // A URL Fastify cannot read answers like every other failure, with the leyyo headers.
      frameworkErrors: (error, req, reply) => {
        const mapped =
          codeOf(error) === 'FST_ERR_BAD_URL'
            ? InvalidPathError.from(error)
            : BaseError.cast(error);
        void write(reply, this.finish(errorReply(mapped), req.headers.origin));
      },
      ...options.fastify,
      // `/orders/` finds `/orders`, as on the own router and Express.
      routerOptions: { ignoreTrailingSlash: true, ...options.fastify?.routerOptions },
      bodyLimit: this.bodyLimitBytes,
    });
    this.native.server.headersTimeout = headersTimeoutMs;
    this.native.server.on('upgrade', (req, socket, head) => {
      this.upgrade(req, socket, head);
    });
    void this.native.register(multipart, {
      limits: {
        fileSize: this.uploadLimitBytes,
        fieldSize: this.bodyLimitBytes,
        fields: MULTIPART_PARTS_LIMIT,
        parts: MULTIPART_PARTS_LIMIT,
      },
    });
    // Any other body (a file, gRPC-Web) comes as its bytes, as `readBody` gives it on the others.
    this.native.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: this.bodyLimitBytes },
      (_req, bytes, done) => {
        done(null, new Uint8Array(bytes as Buffer));
      },
    );
    this.native.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string', bodyLimit: this.bodyLimitBytes },
      (_req, text, done) => {
        done(null, parseForm(text as string));
      },
    );
    this.native.addHook('onRequest', async (req, reply) => {
      // Fastify reads `//`, dot segments and backslashes otherwise than node:http; refused alike.
      try {
        requestTarget.check(req.raw.url ?? '/');
      } catch (e) {
        return write(reply, this.finish(errorReply(e), req.headers.origin));
      }
      const preflight = this.preflight(req.method, req.headers);
      if (preflight !== undefined) {
        return write(reply, preflight);
      }
      return undefined;
    });
    this.native.setNotFoundHandler(async (req, reply) => {
      const path = req.url.split('?', 1)[0] ?? req.url;
      const file = await this.staticReply(req.method, path, this.headersOf(req.headers));
      return write(
        reply,
        file ??
          this.finish(
            errorReply(new RouteNotFoundError({ method: req.method, path })),
            req.headers.origin,
          ),
      );
    });
    this.native.setErrorHandler((error, req, reply) => {
      const status = statusOf(error);
      const mapped =
        status === 413
          ? BodyTooLargeError.from(error, { limitBytes: this.bodyLimitBytes })
          : status !== undefined && status >= 400 && status < 500
            ? InvalidBodyError.from(error)
            : BaseError.cast(error);
      // A header the handler set may be the failure itself (one Node refuses to write); the
      // error answer starts clean, as on node:http (`answerFailure`).
      for (const name of Object.keys(reply.getHeaders())) {
        reply.removeHeader(name);
      }
      for (const name of reply.raw.getHeaderNames()) {
        reply.raw.removeHeader(name);
      }
      return write(reply, this.finish(errorReply(mapped), req.headers.origin));
    });
  }

  /** Registers a route with the framework, after `addRoute` checked it. */
  protected mountRoute(route: HttpProviderRoute): void {
    this.native.route({
      method: route.method,
      url: route.path,
      handler: async (req, reply) => {
        let read: ReadBody;
        try {
          read = await this._read(req, this.bodyLimitsOf(route));
        } catch (e) {
          return write(reply, this.finish(errorReply(BaseError.cast(e)), req.headers.origin));
        }
        const answer = await route.handle({
          method: route.method,
          path: req.url.split('?', 1)[0] ?? req.url,
          params: req.params as Record<string, string>,
          query: req.query as Record<string, string | readonly string[]>,
          headers: this.headersOf(req.headers),
          body: read.body,
          files: read.files,
          ip: req.ip,
        });
        return write(reply, this.finish(answer, req.headers.origin));
      },
    });
  }

  /** Starts listening; the routes are registered by then. */
  async listen(): Promise<HttpAddress> {
    await this.native.listen({ port: this.port, host: this.host });
    this.watchErrors(this.native.server);
    const address = this.native.server.address() as AddressInfo;
    return { host: address.address, port: address.port };
  }

  /** Stops taking requests and waits for the running ones. */
  async close(): Promise<void> {
    await this.drain(this.native.close(), () => {
      this.native.server.closeAllConnections();
    });
  }

  /**
   * The body of a request: Fastify's parsed body, or a multipart form read through
   * `MultipartForm` within `limits`, so it is refused as on the other providers.
   * @throws {BodyTooLargeError} 413, {UploadTooLargeError} 413, {TooManyPartsError} 413,
   * {InvalidBodyError} 400.
   */
  private async _read(req: FastifyRequest, limits: BodyLimits): Promise<ReadBody> {
    if (!req.isMultipart()) {
      return { body: req.body, files: {} };
    }
    const form = new MultipartForm(limits);
    try {
      for await (const part of req.parts({ limits: { fileSize: limits.uploadLimitBytes } })) {
        if (part.type === 'file') {
          form.addFile(part.fieldname, await this._file(form, part));
        } else {
          // A JSON field comes parsed; its text is what it took.
          const text =
            typeof part.value === 'string'
              ? part.value
              : part.value === undefined
                ? ''
                : JSON.stringify(part.value);
          form.addField(part.fieldname, part.value, text, part.valueTruncated);
        }
      }
    } catch (e) {
      throw this._formError(e, form);
    }
    return form.read;
  }

  /** A file of a form, counted chunk by chunk as it is read, never buffered past the limit. */
  private async _file(form: MultipartForm, part: MultipartFile): Promise<File> {
    const chunks: Buffer[] = [];
    for await (const chunk of part.file as AsyncIterable<Buffer>) {
      form.countFile(part.fieldname, chunk.length);
      chunks.push(chunk);
    }
    if (part.file.truncated) {
      throw form.tooLarge(part.fieldname);
    }
    return new File([new Uint8Array(Buffer.concat(chunks))], part.filename, {
      type: part.mimetype,
    });
  }

  /**
   * The error of a form that could not be read: the limits' own (`MultipartForm`), the part limits
   * and the file size of `@fastify/multipart` as on the other providers, anything else (a client
   * gone mid-upload, a malformed form) 400.
   */
  private _formError(error: unknown, form: MultipartForm): BaseError {
    if (error instanceof BaseError) {
      return error;
    }
    const code = codeOf(error);
    if (PARTS_LIMITS.has(code)) {
      return TooManyPartsError.from(error, { limit: MULTIPART_PARTS_LIMIT });
    }
    if (code === 'FST_REQ_FILE_TOO_LARGE') {
      const field = (error as { part?: { fieldname?: unknown } }).part?.fieldname;
      return form.tooLarge(typeof field === 'string' ? field : '');
    }
    return InvalidBodyError.from(error);
  }
}
