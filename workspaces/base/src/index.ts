// @leyyo/core first: it loads the Symbol.metadata polyfill the decorators below need and the
// call scope the server's requests run in.
import '@leyyo/core';

export { isHttpFile, type HttpFile } from './contract/file.ts';
export { HttpList, HttpPagination, PAGE_LIMITS, PageQuery } from './contract/list.ts';
export type { HttpPaging } from './contract/list.ts';
export {
  contract,
  Delete,
  Get,
  HTTP_CONTEXTS,
  HttpApi,
  joinPath,
  Patch,
  Post,
  Put,
  routesOf,
  Status,
  Throws,
  type ErrorClass,
  type HttpMethod,
  type HttpRoute,
  type RouteOptions,
} from './contract/route.ts';
export {
  Body,
  declaredSourcesOf,
  Header,
  Path,
  Query,
  Upload,
  type FieldSource,
  type HttpSource,
  type UploadOptions,
} from './contract/source.ts';

// The server: the http-server area, its providers' base, the router and the function platforms.
export { readBody, type BodyLimits, type BodySource, type ReadBody } from './server/body.ts';
export { HttpFunctionProvider, startFunction, type FunctionRequest } from './server/function.ts';
export { HttpRouter, parseQuery, type RouteMatch } from './server/router.ts';
export {
  BodyTooLargeError,
  errorReply,
  InvalidBodyError,
  RouteNotFoundError,
  UploadTooLargeError,
  UploadTypeError,
} from './server/errors.ts';
export { MemoryHttpProvider, MemoryHttpSetup, type InjectedRequest } from './server/memory.ts';
export {
  HttpServerProvider,
  HttpServerSetup,
  type HttpAddress,
  type HttpProviderRoute,
  type HttpReply,
  type HttpRequest,
  type HttpServerOptions,
  type HttpServerSetupOptions,
} from './server/provider.ts';
export {
  Controller,
  HTTP_REQUEST,
  HTTP_RESPONSE,
  HttpServer,
  HttpServerHost,
  httpServer,
  type ControllerOptions,
  type HttpResponseControl,
} from './server/server.ts';
