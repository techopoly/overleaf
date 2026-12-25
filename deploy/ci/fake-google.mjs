// Minimal stand-in for Google's OAuth endpoints, for the smoke test only.
// "Signs in" as whichever address was last passed to /account?email=...
import crypto from 'node:crypto'
import http from 'node:http'

const attempts = new Map()
let email = 'nobody@example.com'

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost:9000')

    if (url.pathname === '/account') {
      email = url.searchParams.get('email')
      return res.end()
    }

    if (url.pathname === '/authorize') {
      const params = Object.fromEntries(url.searchParams)
      const code = crypto.randomUUID()
      attempts.set(code, params)
      const location = new URL(params.redirect_uri)
      location.search = new URLSearchParams({
        state: params.state,
        code,
        scope: 'email profile openid',
        authuser: '0',
        prompt: 'none',
      })
      return res.writeHead(302, { location: location.toString() }).end()
    }

    if (url.pathname === '/token' && req.method === 'POST') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const form = new URLSearchParams(Buffer.concat(chunks).toString())
      const attempt = attempts.get(form.get('code'))
      attempts.delete(form.get('code'))
      const challenge = crypto
        .createHash('sha256')
        .update(form.get('code_verifier') || '')
        .digest('base64url')
      const valid =
        attempt &&
        challenge === attempt.code_challenge &&
        form.get('client_id') === attempt.client_id &&
        form.get('redirect_uri') === attempt.redirect_uri &&
        form.get('client_secret') === 'smoke-test-secret'
      res.writeHead(valid ? 200 : 400, { 'content-type': 'application/json' })
      if (!valid) return res.end('{"error":"invalid_grant"}')
      const claims = {
        iss: 'https://accounts.google.com',
        aud: attempt.client_id,
        exp: Math.floor(Date.now() / 1000) + 3600,
        nonce: attempt.nonce,
        email,
        email_verified: true,
        given_name: 'Smoke',
        family_name: 'Test',
      }
      return res.end(
        JSON.stringify({ id_token: `${encode({})}.${encode(claims)}.` })
      )
    }

    res.writeHead(404).end()
  })
  .listen(9000)
