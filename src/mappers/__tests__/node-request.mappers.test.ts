import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'

import { PayloadTooLargeError } from '@xeno-js/core'
import { expect, it } from 'vitest'

import { NodeRequestMapper } from '../node-request.mappers'

it('counts received bytes independently of a smaller declared Content-Length', async () => {
  const socket = new Socket()
  const request = new IncomingMessage(socket)
  request.method = 'POST'
  request.headers = { 'content-length': '1' }

  const body = NodeRequestMapper.parseBody(request, 4)
  request.push(Buffer.from([1, 2, 3]))
  request.push(Buffer.from([4, 5]))

  await expect(body).rejects.toBeInstanceOf(PayloadTooLargeError)
  expect(request.isPaused()).toBe(true)
  expect(request.listenerCount('data')).toBe(0)
  socket.destroy()
})
