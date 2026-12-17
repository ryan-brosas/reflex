#!/usr/bin/env node
import {writeFileSync} from 'node:fs'
import {createServer} from 'node:http'

if (process.env.STUB_ENV_OUT) writeFileSync(process.env.STUB_ENV_OUT, JSON.stringify(process.env))

createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json')
  res.end(req.url === '/api/auth/grant' ? '{"grant":"stub"}' : '{"agents":[]}')
}).listen(+process.env.REFLEX_PORT, '127.0.0.1')
