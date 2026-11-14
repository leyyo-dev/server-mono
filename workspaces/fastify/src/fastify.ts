import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import multipart from '@fastify/multipart';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import { BaseError, logger, type ProviderFactory } from '@leyyo/core';
import type { HttpFile } from '@leyyo/common-http';
import {
  BodyTooLargeError,
  errorReply,
  HttpServerProvider,
  HttpServerSetup,
  InvalidBodyError,
  parseForm,
  RouteNotFoundError,
  UploadTooLargeError,
  replyHeaders,
  replyPayload,
  type HttpAddress,
  type HttpProviderRoute,
  type HttpReply,
  type HttpServerSetupOptions,
  type ReadBody,
} from '@leyyo/server';

/** Options a Fastify server setup collects. */
export interface FastifySetupOptions extends HttpServerSetupOptions {
  readonly fastify?: FastifyServerOptions;
}

/** The setup of `FastifyProvider`. */
export class FastifySetup extends HttpServerSetup<FastifyProvider, FastifySetupOptions> {
  /** Fastify's own options; `bodyLimit` is Leyyo's (`bodyLimitBytes`) and is overridden. */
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
    // Fastify pipes the stream and destroys it when the client goes away (`return()`).
    return reply.type(answer.stream.contentType).send(Readable.from(answer.stream.chunks));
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

/**
 * Serves the routes of `@leyyo/server` with Fastify: `FastifyProvider.create().fastify({ ... })
 * .http({ port, contextPath }).attach()`. Fastify parses JSON bodies within `bodyLimitBytes`;
 * multipart forms go through `@fastify/multipart` within `uploadLimitBytes`; `native` is the
 * Fastify instance. The fields of a multipart form together stay within `bodyLimitBytes`.
 */
export class FastifyProvider extends HttpServerProvider<FastifyInstance> {
  readonly native: FastifyInstance;
  override readonly supportsUpgrade = true;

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
    this.native = Fastify({ ...options.fastify, bodyLimit: this.bodyLimitBytes });
    this.native.server.on('upgrade', (req, socket, head) => {
      this.upgrade(req, socket, head);
    });
    void this.native.register(multipart, {
      limits: { fileSize: this.uploadLimitBytes, fieldSize: this.bodyLimitBytes },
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
          read = await this._read(req);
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
    const address = this.native.server.address() as AddressInfo;
    return { host: address.address, port: address.port };
  }

  /** Stops taking requests and waits for the running ones. */
  async close(): Promise<void> {
    await this.drain(this.native.close(), () => {
      this.native.server.closeAllConnections();
    });
  }

  private async _read(req: FastifyRequest): Promise<ReadBody> {
    if (!req.isMultipart()) {
      return { body: req.body, files: {} };
    }
    const fields: Record<string, unknown> = {};
    const files: Record<string, HttpFile[]> = {};
    // The fields together stay within `bodyLimitBytes`, as `readBody` keeps them on the others.
    let fieldBytes = 0;
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        let content: Buffer;
        try {
          content = await part.toBuffer();
        } catch (e) {
          throw UploadTooLargeError.from(e, {
            field: part.fieldname,
            maxSizeBytes: this.uploadLimitBytes,
          });
        }
        (files[part.fieldname] ??= []).push(
          new File([new Uint8Array(content)], part.filename, { type: part.mimetype }),
        );
      } else {
        // A JSON field comes parsed; its text is what it took.
        const text =
          typeof part.value === 'string'
            ? part.value
            : part.value === undefined
              ? ''
              : JSON.stringify(part.value);
        fieldBytes += Buffer.byteLength(part.fieldname) + Buffer.byteLength(text);
        if (part.valueTruncated || fieldBytes > this.bodyLimitBytes) {
          throw new BodyTooLargeError({ limitBytes: this.bodyLimitBytes });
        }
        const known = fields[part.fieldname];
        fields[part.fieldname] =
          known === undefined
            ? part.value
            : [...(Array.isArray(known) ? (known as unknown[]) : [known]), part.value];
      }
    }
    return { body: fields, files };
  }
}
