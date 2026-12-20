import http from 'node:http'

import type {
  IHttpDispatcher,
  NativeRouteDefinition,
  ResponseDto,
  RouteHandlerContext,
  XenoIncomingRequest,
  XenoRegistry,
  XenoRequest,
} from '@xeno-js/core'
import { Guards, HttpHelper, STATUS_CODES, XenoAppBuilder } from '@xeno-js/core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type NodeHttpServerOptions, withNodeHttpServer } from '../../node.plugin'
import { NodeHttpFactory } from '../node-http.factory'

type TestRegistry = XenoRegistry & { test: object }

const isHttpServer = (value: unknown): value is http.Server => value instanceof http.Server

const responseDto = (
  status: number,
  data: unknown,
  bodyFormat?: 'binary',
  headers: ResponseDto<unknown>['headers'] = {},
): ResponseDto<unknown> => ({
  status,
  ok: status >= 200 && status < 300,
  headers,
  bodyFormat,
  data: data as ResponseDto<unknown>['data'],
})

const createRoute = (
  handler: NativeRouteDefinition<TestRegistry>['handler'],
): NativeRouteDefinition<TestRegistry> => ({
  path: '/test',
  method: 'GET',
  handler,
})

const createMatcher = (route: NativeRouteDefinition<TestRegistry> | undefined) => {
  const match = vi.fn(() => route)
  return { matcher: { match }, match }
}

const createAdapter = () => {
  const adapt = vi.fn((incoming: XenoIncomingRequest) =>
    Object.assign(new Request(`http://localhost${incoming.url}`), {
      path: incoming.path,
      socket: incoming.socket,
    }),
  )
  return { adapter: { adapt }, adapt }
}

const createBinaryFactory = (stream: ReadableStream<Uint8Array>) => {
  const route = createRoute(
    async <TOutput>() =>
      HttpHelper.binary(stream, 'application/octet-stream') as ResponseDto<TOutput>,
  )
  const { matcher } = createMatcher(route)
  const dispatcher: IHttpDispatcher<TestRegistry> = {
    handle: async () => {
      throw new Error('Unexpected dispatcher call')
    },
  }
  return new NodeHttpFactory(matcher, dispatcher, createAdapter().adapter)
}

const createLimitedFactory = (maxBodyBytes: number) => {
  const handler = vi.fn()
  const { matcher } = createMatcher(
    createRoute(async <TOutput>() => {
      handler()
      return responseDto(200, {}) as ResponseDto<TOutput>
    }),
  )
  const dispatcher: IHttpDispatcher<TestRegistry> = {
    handle: async () => {
      throw new Error('Unexpected dispatcher call')
    },
  }
  const { adapter, adapt } = createAdapter()
  return {
    factory: new NodeHttpFactory(matcher, dispatcher, adapter, maxBodyBytes),
    adapt,
    handler,
  }
}

const startedServers: http.Server[] = []

const startServer = async (factory: NodeHttpFactory<TestRegistry>) => {
  const server = factory.create()
  startedServers.push(server)

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const address = server.address()
  if (!Guards.isDefined(address) || Guards.isString(address))
    throw new Error('Expected server to listen on a TCP port')

  return { server, url: `http://127.0.0.1:${address.port}` }
}

const startPluginServer = async (options?: NodeHttpServerOptions) => {
  const route = {
    ...createRoute(async <TOutput>() => responseDto(200, {}) as ResponseDto<TOutput>),
    method: 'POST' as const,
  }
  const createSpy = vi.spyOn(NodeHttpFactory.prototype, 'create')

  try {
    const app = await new XenoAppBuilder<TestRegistry>()
      .addRoutes([route])
      .addHttpServer(withNodeHttpServer<TestRegistry>(options))
      .build()
    await app.listen({ host: '127.0.0.1', port: 0 })
    const server: unknown = createSpy.mock.results[0].value
    if (!isHttpServer(server)) throw new Error('Expected HTTP server')
    startedServers.push(server)
    const address = server.address()
    if (!Guards.isDefined(address) || Guards.isString(address))
      throw new Error('Expected TCP address')
    return `http://127.0.0.1:${address.port}`
  } finally {
    createSpy.mockRestore()
  }
}

afterEach(async () => {
  await Promise.all(
    startedServers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error !== undefined) reject(error)
            else resolve()
          })
        }),
    ),
  )
})

describe('NodeHttpFactory', () => {
  it('returns a 404 response when no route matches', async () => {
    const { matcher, match } = createMatcher(undefined)
    const dispatcher: IHttpDispatcher<TestRegistry> = {
      handle: async () => {
        throw new Error('Unexpected dispatcher call')
      },
    }
    const { adapter, adapt } = createAdapter()
    const factory = new NodeHttpFactory(matcher, dispatcher, adapter)
    const { url } = await startServer(factory)

    const response = await fetch(`${url}/missing`)

    expect(match).toHaveBeenCalledWith('/missing', 'GET')
    expect(response.status).toBe(STATUS_CODES.NOT_FOUND)
    await expect(response.json()).resolves.toEqual({
      error: 'Route GET /missing not found',
    })
    expect(adapt).not.toHaveBeenCalled()
  })

  it('adapts a matched request and returns the route response', async () => {
    const routeResponse = responseDto(201, { created: true })
    const handlerSpy = vi.fn<(ctx: RouteHandlerContext<TestRegistry>) => void>()
    const handler: NativeRouteDefinition<TestRegistry>['handler'] = async <TOutput>(
      ctx: RouteHandlerContext<TestRegistry>,
    ) => {
      handlerSpy(ctx)
      return routeResponse as ResponseDto<TOutput>
    }
    const route = createRoute(handler)
    const { matcher, match } = createMatcher(route)
    const dispatcher: IHttpDispatcher<TestRegistry> = {
      handle: async <TInput, TOutput>(
        _req: XenoRequest,
        _token: keyof TestRegistry,
        _input?: TInput,
      ) => responseDto(200, {}) as ResponseDto<TOutput>,
    }
    const { adapter, adapt } = createAdapter()
    const factory = new NodeHttpFactory(matcher, dispatcher, adapter)
    const { url } = await startServer(factory)

    const response = await fetch(`${url}/test?source=unit`)

    expect(match).toHaveBeenCalledWith('/test?source=unit', 'GET')
    expect(adapt).toHaveBeenCalledOnce()
    expect(handlerSpy).toHaveBeenCalledOnce()
    expect(response.status).toBe(201)
    expect(response.headers.get('content-type')).toBe('application/json')
    await expect(response.json()).resolves.toEqual({ created: true })
  })

  it('passes a parsed request body to the adapter', async () => {
    const route = createRoute(async <TOutput>() => responseDto(200, {}) as ResponseDto<TOutput>)
    const { matcher } = createMatcher(route)
    const dispatcher: IHttpDispatcher<TestRegistry> = {
      handle: async <TInput, TOutput>(
        _req: XenoRequest,
        _token: keyof TestRegistry,
        _input?: TInput,
      ) => responseDto(200, {}) as ResponseDto<TOutput>,
    }
    const { adapter, adapt } = createAdapter()
    const factory = new NodeHttpFactory(matcher, dispatcher, adapter)
    const { url } = await startServer(factory)

    const response = await fetch(`${url}/test`, {
      method: 'POST',
      body: 'request payload',
    })

    expect(response.status).toBe(200)
    expect(adapt).toHaveBeenCalledOnce()
    expect(adapt.mock.calls[0][0].body).toEqual(Buffer.from('request payload'))
  })

  it('returns binary bytes without a JSON envelope', async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46])
    const route = createRoute(
      async <TOutput>() =>
        HttpHelper.binary(bytes, 'application/pdf', 200, {
          'Content-Disposition': [HttpHelper.contentDisposition('document.pdf', 'inline')],
        }) as ResponseDto<TOutput>,
    )
    const { matcher } = createMatcher(route)
    const dispatcher: IHttpDispatcher<TestRegistry> = {
      handle: async () => responseDto(200, {}) as never,
    }
    const { adapter } = createAdapter()
    const factory = new NodeHttpFactory(matcher, dispatcher, adapter)
    const { url } = await startServer(factory)

    const response = await fetch(`${url}/test`)

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/pdf')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-disposition')).toContain('inline;')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
  })

  it('streams a Web ReadableStream with backpressure through the Node response', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]))
        controller.enqueue(new Uint8Array([3, 4]))
        controller.close()
      },
    })
    const route = createRoute(
      async <TOutput>() =>
        responseDto(200, { success: true, data: stream, meta: {} }, 'binary', {
          'Content-Type': ['application/octet-stream'],
        }) as ResponseDto<TOutput>,
    )
    const { matcher } = createMatcher(route)
    const dispatcher: IHttpDispatcher<TestRegistry> = {
      handle: async () => responseDto(200, {}) as never,
    }
    const { adapter } = createAdapter()
    const factory = new NodeHttpFactory(matcher, dispatcher, adapter)
    const { url } = await startServer(factory)

    const response = await fetch(`${url}/test`)

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/octet-stream')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))
  })

  it('terminates the HTTP response when a stream errors after sending bytes', async () => {
    let source: ReadableStreamDefaultController<Uint8Array> | undefined
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        source = controller
        controller.enqueue(new Uint8Array([1, 2, 3]))
      },
    })
    const { url } = await startServer(createBinaryFactory(stream))
    const response = await fetch(`${url}/test`, { signal: AbortSignal.timeout(2000) })
    const reader = response.body?.getReader()
    if (!Guards.isDefined(reader) || !Guards.isDefined(source))
      throw new Error('Expected response stream')

    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2, 3]))
    source.error(new Error('source failed'))
    await expect(reader.read()).rejects.toThrow()
  })

  it('cancels the source stream when the client disconnects early', async () => {
    const cancel = vi.fn()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]))
      },
      cancel,
    })
    const { url } = await startServer(createBinaryFactory(stream))
    const response = await fetch(`${url}/test`, { signal: AbortSignal.timeout(2000) })
    const reader = response.body?.getReader()
    if (!Guards.isDefined(reader)) throw new Error('Expected response stream')

    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2, 3]))
    await reader.cancel()
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
  })

  it('rejects an oversized Content-Length before the client sends the body', async () => {
    const { factory, adapt, handler } = createLimitedFactory(4)
    const { url } = await startServer(factory)

    const result = await new Promise<{
      status: number | undefined
      body: string
      connection: string | undefined
    }>((resolve, reject) => {
      const request = http.request(
        `${url}/test`,
        {
          method: 'POST',
          headers: { 'Content-Length': '5' },
        },
        (response) => {
          let body = ''
          response.setEncoding('utf8')
          response.on('data', (chunk: string) => {
            body += chunk
          })
          response.on('end', () =>
            resolve({
              status: response.statusCode,
              body,
              connection: response.headers.connection,
            }),
          )
          response.on('error', reject)
        },
      )
      request.on('error', reject)
      request.setTimeout(2000, () => request.destroy(new Error('Timed out waiting for 413')))
      request.flushHeaders()
    })

    expect(result.status).toBe(413)
    expect(result.connection).toBe('close')
    expect(JSON.parse(result.body)).toEqual({
      error: 'Request body exceeds the configured byte limit',
    })
    expect(adapt).not.toHaveBeenCalled()
    expect(handler).not.toHaveBeenCalled()
  })

  it('rejects chunked bodies immediately when the actual byte count exceeds the limit', async () => {
    const { factory, adapt, handler } = createLimitedFactory(4)
    const { url } = await startServer(factory)

    const status = await new Promise<number | undefined>((resolve, reject) => {
      const request = http.request(`${url}/test`, { method: 'POST' }, (response) => {
        response.resume()
        response.on('end', () => resolve(response.statusCode))
        response.on('error', reject)
      })
      request.on('error', reject)
      request.setTimeout(2000, () => request.destroy(new Error('Timed out waiting for 413')))
      request.write(Buffer.from([1, 2, 3, 4]))
      request.write(Buffer.from([5]))
    })

    expect(status).toBe(413)
    expect(adapt).not.toHaveBeenCalled()
    expect(handler).not.toHaveBeenCalled()
  })

  it('accepts a body exactly at the limit, counting bytes rather than characters', async () => {
    const { factory, adapt, handler } = createLimitedFactory(4)
    const { url } = await startServer(factory)

    const response = await fetch(`${url}/test`, { method: 'POST', body: 'éé' })

    expect(response.status).toBe(200)
    expect(adapt.mock.calls[0][0].body).toEqual(Buffer.from('éé'))
    expect(handler).toHaveBeenCalledOnce()
  })

  it('allows an empty body but rejects a nonempty body when the limit is zero', async () => {
    const { factory } = createLimitedFactory(0)
    const { url } = await startServer(factory)

    expect((await fetch(`${url}/test`, { method: 'POST' })).status).toBe(200)
    expect((await fetch(`${url}/test`, { method: 'POST', body: 'x' })).status).toBe(413)
  })

  it('validates plugin limits and passes them through the application builder', async () => {
    expect(() => withNodeHttpServer({ maxBodyBytes: -1 })).toThrow(RangeError)
    expect(() => withNodeHttpServer({ maxBodyBytes: NaN })).toThrow(RangeError)

    const url = await startPluginServer({ maxBodyBytes: 2 })
    const response = await fetch(`${url}/test`, { method: 'POST', body: '123' })
    expect(response.status).toBe(413)
  })

  it('limits request bodies to 1 MiB by default', async () => {
    const url = await startPluginServer()
    const exact = await fetch(`${url}/test`, { method: 'POST', body: 'x'.repeat(1024 * 1024) })
    expect(exact.status).toBe(200)
    await exact.arrayBuffer()

    const oversized = await fetch(`${url}/test`, {
      method: 'POST',
      body: 'x'.repeat(1024 * 1024 + 1),
    })
    expect(oversized.status).toBe(413)
    await oversized.arrayBuffer()
  })

  it('allows an explicit limit greater than 1 MiB', async () => {
    const url = await startPluginServer({ maxBodyBytes: 1024 * 1024 + 1 })
    const response = await fetch(`${url}/test`, {
      method: 'POST',
      body: 'x'.repeat(1024 * 1024 + 1),
    })
    expect(response.status).toBe(200)
    await response.arrayBuffer()
  })

  it('returns a 500 response when the route handler throws', async () => {
    const route = createRoute(async () => {
      throw new Error('route failed')
    })
    const { matcher } = createMatcher(route)
    const dispatcher: IHttpDispatcher<TestRegistry> = {
      handle: async () => {
        throw new Error('Unexpected dispatcher call')
      },
    }
    const { adapter } = createAdapter()
    const factory = new NodeHttpFactory(matcher, dispatcher, adapter)
    const { url } = await startServer(factory)

    const response = await fetch(`${url}/test`)

    expect(response.status).toBe(STATUS_CODES.INTERNAL_SERVER_ERROR)
    await expect(response.json()).resolves.toEqual({ error: 'route failed' })
  })
})
