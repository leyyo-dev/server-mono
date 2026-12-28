// The guard first: a second copy fails before any of its code runs; it imports @leyyo/core, which
// loads the Symbol.metadata polyfill the decorators below need and the call scope the server's
// requests run in.
import './leyyo/guard.ts';
// The platform catalog: its start check (`platformCheck.check`, a lifecycle extension) warns of a
// container platform without its preset, without trusted proxies or without a reader of its
// header. Imported here, so every server package runs it and none imports it (server-34).
import '@leyyo/platform';

// The server: the http-server area, its providers' base, the router and the function platforms.
export {
  BODY_DRAIN_LIMIT_BYTES,
  BODY_LINGER_MS,
  MULTIPART_FILES_LIMIT,
  MULTIPART_PARTS_LIMIT,
  MultipartForm,
  parseForm,
  readBody,
  type BodyLimits,
  type BodySource,
  type ReadBody,
  type UploadField,
} from './server/body.ts';
export type { CorsOptions, RequestHeaders } from './server/cors.ts';
export type { SecurityHeadersOptions } from './server/security-headers.ts';
export { faasCall, type FaasCallFields } from './server/faas-call.ctx.ts';
export { httpCall, type HttpCallFields } from './server/http-call.ctx.ts';
export {
  HttpFunctionProvider,
  startFunction,
  type FunctionRequest,
  type UnreadFunctionRequest,
} from './server/function.ts';
export {
  compareRoutePaths,
  HttpRouter,
  parseQuery,
  routeParamNameOf,
  routeParamNamesOf,
  routeShapeOf,
  type RouteMatch,
} from './server/router.ts';
export { nodeRuntime, type NodeRuntime } from './server/node-runtime.ts';
export {
  abandonStream,
  bufferReply,
  byteStream,
  encodeStream,
  streamFormatOf,
  type BufferLimits,
  type HttpReplyStream,
  type StreamErrorAnswer,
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
  UPLOAD_FILE_PREFIX,
  UploadStorage,
  uploadFiles,
  type UploadedFile,
  type UploadFiles,
  type UploadPlacement,
  type UploadStorageMode,
} from './server/upload-files.ts';
export { uploadContent, type UploadContent } from './server/upload-content.ts';
export { StreamBody } from './server/stream-body.ts';
export {
  httpBodyWriters,
  type HttpBodyWriter,
  type HttpBodyWriterResolver,
  type HttpBodyWriterRoute,
  type HttpBodyWriters,
  type HttpWrittenBody,
} from './server/body-writer.ts';
export { errorReply, type ErrorReplyOptions, localizeErrorReply } from './server/errors.ts';
export { BodyTooLargeError } from './server/errors/body-too-large.error.ts';
export { RequestTooSlowError } from './server/errors/request-too-slow.error.ts';
export { StreamBufferTimeoutError } from './server/errors/stream-buffer-timeout.error.ts';
export { StreamBufferTooLargeError } from './server/errors/stream-buffer-too-large.error.ts';
export { ClientGoneError } from './server/errors/client-gone.error.ts';
export { InvalidBodyError } from './server/errors/invalid-body.error.ts';
export { InvalidPathError } from './server/errors/invalid-path.error.ts';
export { RouteNotFoundError } from './server/errors/route-not-found.error.ts';
export { TooManyFilesError } from './server/errors/too-many-files.error.ts';
export { UploadCountError } from './server/errors/upload-count.error.ts';
export { TooManyPartsError } from './server/errors/too-many-parts.error.ts';
export { UnexpectedUploadError } from './server/errors/unexpected-upload.error.ts';
export { UploadTooLargeError } from './server/errors/upload-too-large.error.ts';
export { UploadContentMismatchError } from './server/errors/upload-content-mismatch.error.ts';
export { UploadTypeError } from './server/errors/upload-type.error.ts';
export {
  httpMaintenance,
  type HttpMaintenance,
  type HttpMaintenanceCommand,
  type MaintenanceRoute,
} from './server/maintenance.ts';
export { RouteMaintenanceError } from './server/errors/route-maintenance.error.ts';
export { MaintenanceConfig } from './config/maintenance.config.ts';
export { accessLog, type AccessLog, type AccessLogRequest } from './server/access-log.ts';
export { AccessLogConfig, BaggageConfig, ServerConfig } from './config/server.config.ts';
export { httpServerMetrics, type HttpServerMetrics } from './server/metrics.ts';
export { MemoryHttpProvider, MemoryHttpSetup, type InjectedRequest } from './server/memory.ts';
export {
  HttpServerProvider,
  HttpServerSetup,
  replyHeaders,
  replyPayload,
  type FaasRequest,
  type HttpAddress,
  type HttpCloseOptions,
  type HttpProviderRoute,
  type HttpReply,
  type HttpReplyPayload,
  type HttpRequest,
  type HttpQueryMode,
  type HttpRawPath,
  type HttpServerOptions,
  type HttpServerSetupOptions,
  type HttpUpgrade,
  type NodeHttpRawPath,
  type NodeHttpUpgrade,
} from './server/provider.ts';
export { requestTarget, type RequestTarget, type TargetParts } from './server/request-target.ts';
export { functionEntry, type FunctionEntry } from './server/function-entry.ts';
export { platformPeer, type PlatformPeer } from './server/platform-peer.ts';
export { originCheck, type OriginCheck } from './server/origin-check.ts';
export {
  Controller,
  HTTP_REQUEST,
  HTTP_RESPONSE,
  type HttpServer,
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
  httpStatic,
  type HttpStatic,
  type StaticOptions,
  type StaticRequest,
} from './server/static.ts';
export { FileRangeError } from './server/errors/file-range.error.ts';
export {
  Signed,
  signedRoutes,
  type SignedRouteTarget,
  type SignedRoutes,
  type SignedOptions,
  type SignedUrlOptions,
  type SignedUrlValue,
  type VerifiedLink,
} from './server/signed-url.ts';
export {
  SIGNED_LINK_DEFAULT_NAME,
  signedLinks,
  type SignedLinkAttachOptions,
  type SignedLinks,
  type SignedLinkStore,
} from './server/signed-links.ts';
export { SignedLinkMemoryConfig } from './config/signed-link-memory.config.ts';
export { SignedUrlConfig } from './config/signed-url.config.ts';
export { UrlSignatureExpiredError } from './server/errors/url-signature-expired.error.ts';
export { UrlSignatureInvalidError } from './server/errors/url-signature-invalid.error.ts';
export { UrlSignatureMissingError } from './server/errors/url-signature-missing.error.ts';
export { UrlSignatureUsedError } from './server/errors/url-signature-used.error.ts';
export {
  replyFinisher,
  type CompressionEncoding,
  type CompressionOptions,
  type ReplyFinisher,
  type ReplyFinishSettings,
} from './server/reply-finish.ts';
export { answerLinks, type AnswerLinks } from './server/answer-links.ts';
/** Moved to `@leyyo/common-http`; kept here so imports from the server go on working. */
export { httpPrefer, type HttpPrefer } from '@leyyo/common-http';
export { linkHeader, type LinkHeader, type WebLink } from './server/link-header.ts';
export { listLinks, type ListLinks } from './server/list-links.ts';
