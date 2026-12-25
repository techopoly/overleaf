import crypto from 'node:crypto'
import OError from '@overleaf/o-error'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import { expressify } from '@overleaf/promise-utils'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import EmailHelper from '../../../../app/src/Features/Helpers/EmailHelper.mjs'
import UserCreator from '../../../../app/src/Features/User/UserCreator.mjs'
import { User } from '../../../../app/src/models/User.mjs'
import { z, parseReq } from '../../../../app/src/infrastructure/Validation.mjs'

const ATTEMPT_LIFETIME_MS = 10 * 60 * 1000
const TOKEN_REQUEST_TIMEOUT_MS = 10 * 1000
const CLOCK_SKEW_SECONDS = 60
const MAX_NAME_LENGTH = 255 // limit in the User model

const ERROR_MESSAGES = {
  not_allowed: 'This Google account is not allowed to use this site.',
  failed: 'Google sign-in did not complete. Please try again.',
}

function getConfig() {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET
  return {
    enabled: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
    // The endpoints are only overridden by the smoke test in CI, which signs in
    // against a local stand-in for Google.
    authorizeUrl:
      process.env.GOOGLE_OAUTH_AUTHORIZE_URL ||
      'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl:
      process.env.GOOGLE_OAUTH_TOKEN_URL ||
      'https://oauth2.googleapis.com/token',
    redirectUri: `${Settings.siteUrl.replace(/\/+$/, '')}/auth/google/callback`,
    allowedEmails: new Set(
      (process.env.GOOGLE_LOGIN_ALLOWED_EMAILS || '')
        .split(',')
        .map(email => EmailHelper.parseEmail(email))
        .filter(Boolean)
    ),
  }
}

function loginPageLocals(req, res, next) {
  res.locals.googleLoginEnabled = getConfig().enabled
  const errorCode = req.session?.googleLoginError
  if (errorCode) {
    res.locals.googleLoginError = ERROR_MESSAGES[errorCode]
    delete req.session.googleLoginError
  }
  next()
}

function randomToken() {
  return crypto.randomBytes(32).toString('base64url')
}

async function start(req, res) {
  const config = getConfig()
  if (!config.enabled) {
    return res.redirect('/login')
  }
  if (SessionManager.isUserLoggedIn(req.session)) {
    return res.redirect('/project')
  }

  const attempt = {
    state: randomToken(),
    nonce: randomToken(),
    codeVerifier: randomToken(),
    startedAt: Date.now(),
  }
  req.session.googleLogin = attempt

  const url = new URL(config.authorizeUrl)
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge: crypto
      .createHash('sha256')
      .update(attempt.codeVerifier)
      .digest('base64url'),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString()
  res.redirect(url.toString())
}

// Google may add further parameters (scope, authuser, prompt, ...), so this is
// intentionally not a strict object.
const callbackSchema = z.object({
  query: z.object({
    state: z.string().optional(),
    code: z.string().optional(),
    error: z.string().optional(),
  }),
})

function rejectLogin(req, res, errorCode, reason, info = {}) {
  logger.warn({ ...info, reason, ip: req.ip }, 'google login rejected')
  req.session.googleLoginError = errorCode
  res.redirect('/login')
}

async function callback(req, res) {
  const config = getConfig()
  if (!config.enabled) {
    return res.redirect('/login')
  }
  const { query } = parseReq(req, callbackSchema)

  // An attempt can only be used once, whatever the outcome.
  const attempt = req.session.googleLogin
  delete req.session.googleLogin

  if (
    !attempt ||
    !query.state ||
    !safeEqual(query.state, attempt.state) ||
    Date.now() - attempt.startedAt > ATTEMPT_LIFETIME_MS
  ) {
    return rejectLogin(req, res, 'failed', 'invalid or expired state')
  }
  if (query.error || !query.code) {
    return rejectLogin(req, res, 'failed', 'no authorization code', {
      googleError: query.error,
    })
  }

  let profile
  try {
    const idToken = await fetchIdToken(config, query.code, attempt.codeVerifier)
    profile = parseIdToken(idToken, config.clientId, attempt.nonce)
  } catch (err) {
    return rejectLogin(req, res, 'failed', 'token exchange failed', { err })
  }

  if (!profile.email || !config.allowedEmails.has(profile.email)) {
    return rejectLogin(req, res, 'not_allowed', 'email not allowed', {
      email: profile.email,
    })
  }

  const user = await findOrCreateUser(profile)
  AuthenticationController.setAuditInfo(req, { method: 'Google login' })
  await AuthenticationController.promises.finishLogin(user, req, res)
}

function safeEqual(a, b) {
  const bufferA = Buffer.from(a)
  const bufferB = Buffer.from(b)
  return (
    bufferA.length === bufferB.length &&
    crypto.timingSafeEqual(bufferA, bufferB)
  )
}

async function fetchIdToken(config, code, codeVerifier) {
  const response = await fetch(config.tokenUrl, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      code_verifier: codeVerifier,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok || typeof body.id_token !== 'string') {
    throw new OError('unexpected response from google token endpoint', {
      status: response.status,
      error: body.error,
      description: body.error_description,
    })
  }
  return body.id_token
}

/**
 * Validate the claims of an ID token and extract the user's profile.
 *
 * The signature does not need checking: the token comes straight from Google's
 * token endpoint over TLS and never passes through the browser.
 * See https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation
 */
function parseIdToken(idToken, clientId, nonce) {
  const claims = JSON.parse(
    Buffer.from(idToken.split('.')[1] || '', 'base64url').toString('utf-8')
  )
  if (
    claims.iss !== 'https://accounts.google.com' &&
    claims.iss !== 'accounts.google.com'
  ) {
    throw new OError('id token has wrong issuer', { iss: claims.iss })
  }
  if (claims.aud !== clientId) {
    throw new OError('id token has wrong audience', { aud: claims.aud })
  }
  if (
    typeof claims.exp !== 'number' ||
    claims.exp + CLOCK_SKEW_SECONDS < Date.now() / 1000
  ) {
    throw new OError('id token has expired', { exp: claims.exp })
  }
  if (claims.nonce !== nonce) {
    throw new OError('id token has wrong nonce')
  }
  return {
    // Only an address that Google has verified identifies the user.
    email:
      claims.email_verified === true
        ? EmailHelper.parseEmail(claims.email)
        : null,
    firstName: (claims.given_name || '').slice(0, MAX_NAME_LENGTH),
    lastName: (claims.family_name || '').slice(0, MAX_NAME_LENGTH),
  }
}

async function findOrCreateUser({ email, firstName, lastName }) {
  const existingUser = await User.findOne({ email }).exec()
  if (existingUser) {
    return existingUser
  }
  logger.info({ email }, 'creating user on first google login')
  return await UserCreator.promises.createNewUser(
    {
      email,
      first_name: firstName,
      last_name: lastName,
      holdingAccount: false,
      analyticsId: crypto.randomUUID(),
    },
    { confirmedAt: new Date() }
  )
}

export default {
  loginPageLocals,
  start: expressify(start),
  callback: expressify(callback),
}
