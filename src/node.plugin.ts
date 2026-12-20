import type {
  HttpServerPlugin,
  IAppBuilder,
  IConfigurationService,
  IXenoApplication,
  XenoRegistry,
} from '@xeno-js/core'
import { definePlugin, HttpHelper, HttpServerModule, TOKENS } from '@xeno-js/core'

import { NodeHttpFactory } from './factories/node-http.factory'
import { NodeHttpServer } from './node-server.http'

/**
 * @description Options for the native Node HTTP server plugin.
 */
export interface NodeHttpServerOptions {
  /** @description Maximum request body size in bytes; defaults to 1 MiB. */
  maxBodyBytes?: number
}

/**
 * @description Plugin per registrare il server HTTP nativo Node.js in Xeno.JS.
 * Gestisce automaticamente il fallback se non vengono definite rotte tramite addRoutes.
 * @param options - Optional request body size limit.
 */
export const withNodeHttpServer = <TRegistry extends XenoRegistry = XenoRegistry>(
  options: NodeHttpServerOptions = {},
): HttpServerPlugin<TRegistry> => {
  const { maxBodyBytes = 1024 * 1024 } = options
  HttpHelper.assertBodySizeWithinLimit(0, maxBodyBytes)

  return definePlugin(
    'http-server',
    (
      builder: IAppBuilder<TRegistry, IXenoApplication<TRegistry>>,
      _config: IConfigurationService,
    ) => {
      builder.addModule(
        'HttpServerModule',
        async () => new HttpServerModule<TRegistry>(),
        undefined,
        9,
      )

      builder.addServices((container) => {
        container.addSingleton(TOKENS.HTTP_SERVER, (c) => {
          const routeMatcher = c.resolve(TOKENS.ROUTE_MATCHER)
          const dispatcher = c.resolve(TOKENS.HTTP_DISPATCHER)
          const adapter = c.resolve(TOKENS.HTTP_ADAPTER)
          const factory = new NodeHttpFactory(routeMatcher, dispatcher, adapter, maxBodyBytes)

          return new NodeHttpServer(factory)
        })
      }, 10)
    },
  )
}
