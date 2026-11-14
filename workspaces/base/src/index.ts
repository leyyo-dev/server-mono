// The guard first: a second copy fails before any of its code runs; it imports @leyyo/core, which
// loads the Symbol.metadata polyfill the decorators below need and the call scope the server's
// requests run in.
import './guard.ts';

// The server: the http-server area, its providers' base, the router and the function platforms.
export {
  MULTIPART_PARTS_LIMIT,
  parseForm,
  readBody,
  type BodyLimits,
  type BodySource,
  type ReadBody,
} from './server/body.ts';
export type { CorsOptions, RequestHeaders } from './server/cors.ts';
export type { SecurityHeadersOptions } from './server/security-headers.ts';
export { faasCall, type FaasCallFields } from './server/faas-call.ctx.ts';
export { httpCall, type HttpCallFields } from './server/http-call.ctx.ts';
export { HttpFunctionProvider, startFunction, type FunctionRequest } from './server/function.ts';
export { HttpRouter, parseQuery, type RouteMatch } from './server/router.ts';
export {
  bufferReply,
  encodeStream,
  pipeStream,
  streamFormatOf,
  type HttpReplyStream,
  type StreamFormat,
} from './server/stream.ts';
export {
  ErrorFilter,
  httpErrorFilters,
  problemJsonFilter,
  type HttpErrorCase,
  type HttpErrorFilter,
  type HttpErrorFilters,
} from './server/error-filters.ts';
export {
  httpBodyWriters,
  type HttpBodyWriter,
  type HttpBodyWriterResolver,
  type HttpBodyWriterRoute,
  type HttpBodyWriters,
  type HttpWrittenBody,
} from './server/body-writer.ts';
export {
  BodyTooLargeError,
  errorReply,
  type ErrorReplyOptions,
  localizeErrorReply,
  InvalidBodyError,
  InvalidPathError,
  RouteNotFoundError,
  TooManyPartsError,
  UploadTooLargeError,
  UploadTypeError,
} from './server/errors.ts';
export {
  httpMaintenance,
  MaintenanceConfig,
  RouteMaintenanceError,
  type HttpMaintenance,
  type HttpMaintenanceCommand,
  type MaintenanceRoute,
} from './server/maintenance.ts';
export { accessLog, AccessLogConfig, type AccessLog } from './server/access-log.ts';
export { BaggageConfig } from './server/baggage.ts';
export { httpServerMetrics, type HttpServerMetrics, type MetricFactory } from './server/metrics.ts';
export { MemoryHttpProvider, MemoryHttpSetup, type InjectedRequest } from './server/memory.ts';
export {
  HttpServerProvider,
  HttpServerSetup,
  replyHeaders,
  replyPayload,
  type FaasRequest,
  type HttpAddress,
  type HttpProviderRoute,
  type HttpReply,
  type HttpReplyPayload,
  type HttpRequest,
  type HttpQueryMode,
  type HttpServerOptions,
  type HttpServerSetupOptions,
  type HttpUpgrade,
} from './server/provider.ts';
export {
  Controller,
  HTTP_REQUEST,
  HTTP_RESPONSE,
  HttpServer,
  HttpServerHost,
  httpServer,
  type ControllerOptions,
  type CookieOptions,
  type HttpResponseControl,
} from './server/server.ts';
export {
  Download,
  httpDownload,
  type DownloadDecoratorOptions,
  type DownloadOptions,
  type HttpDownload,
} from './server/download.ts';
export {
  httpRedirect,
  Redirect,
  type HttpRedirect,
  type RedirectLocation,
  type RedirectOptions,
  type RedirectStatus,
} from './server/redirect.ts';
export {
  FileRangeError,
  httpStatic,
  type HttpStatic,
  type StaticOptions,
  type StaticRequest,
} from './server/static.ts';
export {
  replyFinisher,
  type CompressionEncoding,
  type CompressionOptions,
  type ReplyFinisher,
  type ReplyFinishSettings,
} from './server/reply-finish.ts';
