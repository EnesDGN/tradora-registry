/**
 * Local HTTP service for a product whose users have no wallet. The product decides who may do what and calls this
 * service; the service holds the keys and talks to Stellar. It listens on this machine only.
 *   SERVICE_TOKEN=... OWNER_SEED=... OPERATOR_ADDRESS=G... node tools/service.ts <folder for the rules files> [--port 8088]
 */
import { createServer, type IncomingMessage } from 'node:http'
import { parseArgs } from 'node:util'
import { Members, Refused, sameSecret } from './members.ts'
import { reason, stamp } from './env.ts'
import { StopRange } from './seal.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { port: { type: 'string', default: '8088' }, limit: { type: 'string', default: '3' }, watch: { type: 'boolean' } },
})
const need = (name: string, long = 32) => {
  const value = process.env[name] ?? ''
  if (value.length < long) throw new Error(`Set ${name} (at least ${long} characters)`)
  return value
}
if (!positionals[0]) throw new Error('Give the folder for the rules files')
const token = need('SERVICE_TOKEN')
const members = new Members({
  seed: need('OWNER_SEED'),
  operator: need('OPERATOR_ADDRESS', 56),
  folder: positionals[0],
  limit: Number(values.limit),
})

type Body = { strategy?: unknown; days?: unknown; maxHold?: unknown; costBps?: unknown; publish?: unknown; ref?: unknown }

async function answer(method: string, path: string[], body: Body): Promise<unknown> {
  const [root, member, records, record, action] = path
  if (root === 'health') return { ok: true }
  if (root !== 'members' || !/^[\w-]{8,64}$/.test(member ?? '')) throw new Refused('NOT_FOUND', 404)
  if (method === 'DELETE' && !records) return members.forget(member)
  if (records !== 'records') throw new Refused('NOT_FOUND', 404)
  if (!record) {
    if (method === 'GET') return members.list(member)
    if (method === 'POST') {
      const { strategy, days, maxHold, costBps, publish } = body
      if (typeof strategy !== 'object' || ![days, maxHold, costBps].every((n) => Number.isInteger(n) && (n as number) > 0)) throw new Refused('BAD_REQUEST', 400)
      const ref = Object.fromEntries(Object.entries((body.ref as object) ?? {}).map(([key, value]) => [key, String(value).slice(0, 100)]))
      return members.seal(member, JSON.stringify(strategy), { days: days as number, maxHold: maxHold as number, costBps: costBps as number, publish: publish === true, ref })
    }
  }
  const id = Number(record)
  if (!Number.isInteger(id) || id < 1) throw new Refused('NOT_FOUND', 404)
  if (method === 'GET' && !action) return members.show(member, id)
  if (method === 'POST' && action === 'publish') return members.publish(member, id)
  if (method === 'POST' && action === 'stop') return members.stop(member, id)
  throw new Refused('NOT_FOUND', 404)
}

async function read(request: IncomingMessage): Promise<Body> {
  let text = ''
  for await (const part of request) if ((text += part).length > 20_000) throw new Refused('TOO_LARGE', 413)
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    throw new Refused('BAD_REQUEST', 400)
  }
}

createServer(async (request, response) => {
  const send = (status: number, value: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
  const path = new URL(request.url ?? '/', 'http://local').pathname.split('/').filter(Boolean)
  try {
    if (!sameSecret(request.headers.authorization ?? '', `Bearer ${token}`)) return send(401, { error: 'UNAUTHORIZED' })
    send(200, await answer(request.method ?? 'GET', path, await read(request)))
  } catch (error) {
    if (error instanceof Refused) return send(error.status, { error: error.message })
    if (error instanceof StopRange) return send(422, { error: 'STOP_RANGE' })
    // The member is left out of the log on purpose.
    console.error(stamp(), request.method, path[4] ?? path[2] ?? path[0], reason(error))
    send(502, { error: 'LEDGER' })
  }
}).listen(Number(values.port), '127.0.0.1', () => console.log(stamp(), `Listening on 127.0.0.1:${values.port}`))
