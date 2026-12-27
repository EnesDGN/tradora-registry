import assert from 'node:assert/strict'
import { test } from 'node:test'
import { landed } from './registry.ts'

test('a refused transaction is reported with the reason of the network', () => {
  const resultXdr = { fee_charged: '3908', result: { tx_failed: [{ op_inner: { invoke_host_function: 'resource_limit_exceeded' } }] }, ext: 'v0' }
  assert.throws(() => landed({ status: 'FAILED', txHash: 'ab12', resultXdr }), /resource_limit_exceeded\) ab12/)
  assert.throws(() => landed({ status: 'FAILED' }), /no reason given/)
  landed({ status: 'SUCCESS' })
  landed(undefined)
})
