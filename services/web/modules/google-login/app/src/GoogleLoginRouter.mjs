import logger from '@overleaf/logger'
import GoogleLoginController from './GoogleLoginController.mjs'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'

const googleLoginRateLimiter = new RateLimiter('google-login', {
  points: 20,
  duration: 60,
})

export default {
  // This runs before the core router, which owns GET /login. It only sets
  // template variables for the button and hands over to the core handler.
  applyNonCsrfRouter(webRouter) {
    webRouter.get('/login', GoogleLoginController.loginPageLocals)
  },

  apply(webRouter) {
    logger.debug({}, 'Init google-login router')

    webRouter.get(
      '/auth/google',
      RateLimiterMiddleware.rateLimit(googleLoginRateLimiter),
      GoogleLoginController.start
    )
    webRouter.get(
      '/auth/google/callback',
      RateLimiterMiddleware.rateLimit(googleLoginRateLimiter),
      GoogleLoginController.callback
    )

    AuthenticationController.addEndpointToLoginWhitelist('/auth/google')
    AuthenticationController.addEndpointToLoginWhitelist(
      '/auth/google/callback'
    )
  },
}
