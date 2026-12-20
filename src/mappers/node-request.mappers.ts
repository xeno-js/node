import type http from 'node:http'
import type { IncomingMessage, OutgoingHttpHeaders } from 'node:http'
import { Readable } from 'node:stream'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'

import {
  type BinaryResponseBody,
  Guards,
  HttpHelper,
  StringHelper,
  type XenoIncomingRequest,
} from '@xeno-js/core'

export class NodeRequestMapper {
  /**
   * @description Maps the body of a Node.js IncomingMessage to the body of a XenoIncomingRequest.
   * @param req - The Node.js IncomingMessage to map.
   * @param maxBodyBytes - Optional maximum number of request body bytes.
   * @returns The mapped body of the XenoIncomingRequest.
   */
  public static parseBody(
    req: IncomingMessage,
    maxBodyBytes?: number,
  ): Promise<Buffer | undefined> {
    return new Promise((resolve, reject) => {
      const method = req.method?.toUpperCase()

      if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
        return resolve(undefined)
      }

      req.once('error', reject)
      req.once('aborted', () => reject(new Error('Request body was aborted')))

      if (Guards.isDefined(maxBodyBytes) && Guards.isDefined(req.headers['content-length'])) {
        try {
          HttpHelper.assertBodySizeWithinLimit(req.headers['content-length'], maxBodyBytes)
        } catch (error) {
          req.pause()
          return reject(
            error instanceof Error
              ? error
              : new Error('Invalid request body size', { cause: error }),
          )
        }
      }

      const chunks: Buffer[] = []
      let totalBytes = 0

      const onData = (chunk: Buffer) => {
        if (Guards.isDefined(maxBodyBytes)) {
          totalBytes += chunk.byteLength
          try {
            HttpHelper.assertBodySizeWithinLimit(totalBytes, maxBodyBytes)
          } catch (error) {
            chunks.length = 0
            req.pause()
            req.off('data', onData)
            reject(
              error instanceof Error
                ? error
                : new Error('Invalid request body size', { cause: error }),
            )
            return
          }
        }
        chunks.push(chunk)
      }

      req.on('data', onData)

      req.once('end', () => {
        if (chunks.length === 0) return resolve(undefined)
        resolve(Buffer.concat(chunks))
      })
    })
  }
  /**
   * @description Maps a Node.js IncomingMessage object to a XenoIncomingRequest object.
   *
   * @param {IncomingMessage} req - The Node.js IncomingMessage object to be mapped.
   * @returns {XenoIncomingRequest} - The mapped XenoIncomingRequest object.
   */
  public static mapRequest(req: IncomingMessage, rawBody?: unknown): XenoIncomingRequest {
    const normalizedHeaders = HttpHelper.normalizeHeaders(req.headers)

    const url = req.url ?? '/'
    const path = url.split('?')[0]

    return {
      url,
      path,
      method: req.method ?? 'GET',
      headers: new Headers(normalizedHeaders as HeadersInit),
      body: rawBody,
      query: undefined,
      signal: undefined,
      socket: {
        remoteAddress: req.socket?.remoteAddress,
        remotePort: req.socket?.remotePort,
      },
    }
  }

  /**
   * @description Maps a Node.js ServerResponse object to a XenoResponse object.
   *
   * @param {http.ServerResponse} res - The Node.js ServerResponse object to be mapped.
   * @param {number} status - The HTTP status code to be set in the response.
   * @param {unknown} body - The response body to be sent.
   * @param {OutgoingHttpHeaders} [headers] - Optional headers to be set in the response.
   * @returns {void} - This function does not return a value.
   */
  public static mapResponse(
    res: http.ServerResponse,
    status: number,
    body: unknown,
    headers?: OutgoingHttpHeaders,
    bodyFormat?: 'binary',
  ): void {
    if (res.writableEnded) return

    if (bodyFormat === 'binary') {
      const binaryBody = NodeRequestMapper.unwrapBinaryBody(body)

      if (!Guards.isDefined(binaryBody)) {
        res.writeHead(status, headers)
        res.destroy(new Error('Binary response body is missing'))
        return
      }

      res.writeHead(status, headers)

      if (binaryBody instanceof Uint8Array) {
        res.end(binaryBody)
        return
      }

      const readable = Readable.fromWeb(binaryBody as WebReadableStream<Uint8Array>)
      const cancelResponse = () => readable.destroy()

      res.once('close', cancelResponse)
      readable.once('close', () => res.off('close', cancelResponse))
      readable.once('error', (error) => {
        readable.unpipe(res)
        if (!res.writableEnded) res.destroy(error)
      })
      readable.pipe(res)
      return
    }

    const defaultHeaders = { 'Content-Type': 'application/json', ...headers }
    res.writeHead(status, defaultHeaders)

    const payload = Guards.isString(body) ? body : StringHelper.safeStringify(body)

    res.end(payload)
  }

  public static unwrapBinaryBody(body: unknown): BinaryResponseBody | undefined {
    if (body instanceof Uint8Array) return body
    if (body instanceof ReadableStream) return body

    if (Guards.isObjectRecord(body) && Guards.isDefined(body.data)) {
      if (body.data instanceof Uint8Array) return body.data
      if (body.data instanceof ReadableStream) return body.data
    }

    return undefined
  }
}
