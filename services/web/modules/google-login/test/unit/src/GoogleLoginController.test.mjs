import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import path from 'node:path'

const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/GoogleLoginController.mjs'
)

const CLIENT_ID = 'client-id.apps.googleusercontent.com'

function makeIdToken(claims) {
  const encode = value =>
    Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'RS256' })}.${encode(claims)}.signature`
}

describe('GoogleLoginController', function () {
  beforeEach(async function (ctx) {
    vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', CLIENT_ID)
    vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'client-secret')
    vi.stubEnv(
      'GOOGLE_LOGIN_ALLOWED_EMAILS',
      'Owner@gmail.com, friend@example.com'
    )

    ctx.existingUser = { _id: 'user-id', email: 'owner@gmail.com' }
    ctx.newUser = { _id: 'new-user-id', email: 'friend@example.com' }
    ctx.isLoggedIn = false
    ctx.User = {
      findOne: vi.fn(({ email }) => ({
        exec: async () =>
          email === ctx.existingUser.email ? ctx.existingUser : null,
      })),
    }
    ctx.UserCreator = {
      promises: { createNewUser: vi.fn().mockResolvedValue(ctx.newUser) },
    }
    ctx.AuthenticationController = {
      setAuditInfo: vi.fn(),
      promises: { finishLogin: vi.fn().mockResolvedValue() },
    }

    vi.doMock('@overleaf/settings', () => ({
      default: { siteUrl: 'https://tex.example.com/' },
    }))
    vi.doMock('../../../../../app/src/models/User.mjs', () => ({
      User: ctx.User,
    }))
    vi.doMock('../../../../../app/src/Features/User/UserCreator.mjs', () => ({
      default: ctx.UserCreator,
    }))
    vi.doMock(
      '../../../../../app/src/Features/Authentication/AuthenticationController.mjs',
      () => ({ default: ctx.AuthenticationController })
    )
    vi.doMock(
      '../../../../../app/src/Features/Authentication/SessionManager.mjs',
      () => ({ default: { isUserLoggedIn: () => ctx.isLoggedIn } })
    )

    ctx.controller = (await import(modulePath)).default

    ctx.session = {}
    ctx.run = async (handler, query = {}) => {
      const req = { session: ctx.session, query, body: {}, params: {} }
      return await new Promise((resolve, reject) => {
        const res = { locals: {}, redirect: resolve }
        ctx.AuthenticationController.promises.finishLogin.mockImplementation(
          async () => resolve('logged in')
        )
        handler(req, res, reject)
      })
    }

    // Start a login, then answer the token request with the given claims.
    ctx.logIn = async ({ claims = {}, query = {}, tokenResponse } = {}) => {
      await ctx.run(ctx.controller.start)
      const { state, nonce } = ctx.session.googleLogin
      ctx.fetch = vi.fn().mockResolvedValue(
        tokenResponse ||
          Response.json({
            id_token: makeIdToken({
              iss: 'https://accounts.google.com',
              aud: CLIENT_ID,
              exp: Date.now() / 1000 + 3600,
              nonce,
              email: 'owner@gmail.com',
              email_verified: true,
              given_name: 'First',
              family_name: 'Last',
              ...claims,
            }),
          })
      )
      vi.stubGlobal('fetch', ctx.fetch)
      return await ctx.run(ctx.controller.callback, {
        state,
        code: 'auth-code',
        scope: 'openid email',
        ...query,
      })
    }

    ctx.expectRejected = (result, errorCode) => {
      expect(result).to.equal('/login')
      expect(ctx.session.googleLoginError).to.equal(errorCode)
      expect(ctx.UserCreator.promises.createNewUser).not.toHaveBeenCalled()
      expect(
        ctx.AuthenticationController.promises.finishLogin
      ).not.toHaveBeenCalled()
    }
  })

  afterEach(function () {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  describe('start', function () {
    it('redirects to Google with state, nonce and PKCE challenge', async function (ctx) {
      const url = new URL(await ctx.run(ctx.controller.start))
      const { state, nonce, codeVerifier } = ctx.session.googleLogin
      expect(url.origin + url.pathname).to.equal(
        'https://accounts.google.com/o/oauth2/v2/auth'
      )
      expect(url.searchParams.get('state')).to.equal(state)
      expect(url.searchParams.get('nonce')).to.equal(nonce)
      expect(url.searchParams.get('redirect_uri')).to.equal(
        'https://tex.example.com/auth/google/callback'
      )
      expect(url.searchParams.get('code_challenge')).to.equal(
        crypto.createHash('sha256').update(codeVerifier).digest('base64url')
      )
    })

    it('goes to the login page when not configured', async function (ctx) {
      vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', '')
      expect(await ctx.run(ctx.controller.start)).to.equal('/login')
      expect(ctx.session.googleLogin).to.equal(undefined)
    })

    it('goes to the projects page when already logged in', async function (ctx) {
      ctx.isLoggedIn = true
      expect(await ctx.run(ctx.controller.start)).to.equal('/project')
    })
  })

  describe('callback', function () {
    it('logs in an existing user', async function (ctx) {
      expect(await ctx.logIn()).to.equal('logged in')
      expect(
        ctx.AuthenticationController.promises.finishLogin.mock.calls[0][0]
      ).to.equal(ctx.existingUser)
      expect(ctx.UserCreator.promises.createNewUser).not.toHaveBeenCalled()
      const body = ctx.fetch.mock.calls[0][1].body
      expect(body.get('code')).to.equal('auth-code')
      expect(body.get('code_verifier')).to.have.length(43)
    })

    it('creates an account for an allowed email on first login', async function (ctx) {
      const result = await ctx.logIn({
        claims: { email: 'Friend@Example.com' },
      })
      expect(result).to.equal('logged in')
      expect(
        ctx.UserCreator.promises.createNewUser.mock.calls[0][0]
      ).toMatchObject({
        email: 'friend@example.com',
        first_name: 'First',
        last_name: 'Last',
      })
      expect(
        ctx.AuthenticationController.promises.finishLogin.mock.calls[0][0]
      ).to.equal(ctx.newUser)
    })

    it('rejects an email that is not on the list', async function (ctx) {
      const result = await ctx.logIn({ claims: { email: 'other@gmail.com' } })
      ctx.expectRejected(result, 'not_allowed')
    })

    it('rejects everyone when the list is empty', async function (ctx) {
      vi.stubEnv('GOOGLE_LOGIN_ALLOWED_EMAILS', '')
      ctx.expectRejected(await ctx.logIn(), 'not_allowed')
    })

    it('rejects an email that Google has not verified', async function (ctx) {
      const result = await ctx.logIn({ claims: { email_verified: false } })
      ctx.expectRejected(result, 'not_allowed')
    })

    it.for([
      ['issuer', { iss: 'https://evil.example.com' }],
      ['audience', { aud: 'another-client' }],
      ['nonce', { nonce: 'another-nonce' }],
      ['expiry', { exp: Date.now() / 1000 - 3600 }],
      ['missing expiry', { exp: undefined }],
    ])('rejects an id token with a bad %s', async function ([, claims], ctx) {
      ctx.expectRejected(await ctx.logIn({ claims }), 'failed')
    })

    it('rejects a wrong state without contacting Google', async function (ctx) {
      const result = await ctx.logIn({ query: { state: 'forged' } })
      ctx.expectRejected(result, 'failed')
      expect(ctx.fetch).not.toHaveBeenCalled()
    })

    it('rejects a callback that no login was started for', async function (ctx) {
      const result = await ctx.run(ctx.controller.callback, {
        state: 'state',
        code: 'code',
      })
      ctx.expectRejected(result, 'failed')
    })

    it('rejects an expired attempt', async function (ctx) {
      await ctx.run(ctx.controller.start)
      ctx.session.googleLogin.startedAt -= 11 * 60 * 1000
      const result = await ctx.run(ctx.controller.callback, {
        state: ctx.session.googleLogin.state,
        code: 'code',
      })
      ctx.expectRejected(result, 'failed')
    })

    it('does not accept the same attempt twice', async function (ctx) {
      await ctx.run(ctx.controller.start)
      const { state } = ctx.session.googleLogin
      await ctx.run(ctx.controller.callback, { state, error: 'access_denied' })
      const result = await ctx.run(ctx.controller.callback, {
        state,
        code: 'code',
      })
      ctx.expectRejected(result, 'failed')
    })

    it('handles an error from the token endpoint', async function (ctx) {
      const result = await ctx.logIn({
        tokenResponse: Response.json(
          { error: 'invalid_grant' },
          { status: 400 }
        ),
      })
      ctx.expectRejected(result, 'failed')
    })
  })

  describe('loginPageLocals', function () {
    it('shows the button and an error message once', function (ctx) {
      ctx.session.googleLoginError = 'not_allowed'
      const next = vi.fn()
      const first = { locals: {} }
      const second = { locals: {} }
      ctx.controller.loginPageLocals({ session: ctx.session }, first, next)
      ctx.controller.loginPageLocals({ session: ctx.session }, second, next)
      expect(first.locals.googleLoginEnabled).to.equal(true)
      expect(first.locals.googleLoginError).to.contain('not allowed')
      expect(second.locals.googleLoginError).to.equal(undefined)
      expect(next).toHaveBeenCalledTimes(2)
    })

    it('hides the button when not configured', function (ctx) {
      vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', '')
      const res = { locals: {} }
      ctx.controller.loginPageLocals({ session: {} }, res, () => {})
      expect(res.locals.googleLoginEnabled).to.equal(false)
    })
  })
})
