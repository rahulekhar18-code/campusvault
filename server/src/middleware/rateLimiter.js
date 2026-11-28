import rateLimit from 'express-rate-limit';

/**
 * Strict Rate Limiter for Login Endpoint
 * - Prevents automated brute-force password guessing
 * - Allows max 5 failed attempts per 15-minute window per IP
 * - Successful logins do NOT consume the limit (skipSuccessfulRequests)
 */
export const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // 5 failed attempts allowed
  skipSuccessfulRequests: true, // Legitimate logins are not penalized
  standardHeaders: true, // Return RateLimit-* headers
  legacyHeaders: false, // Disable X-RateLimit-* headers
  handler: (req, res) => {
    return res.status(429).json({
      error: 'Security Alert: Too many failed login attempts from your network. For account safety, please wait 15 minutes before trying again.'
    });
  }
});

/**
 * Anti-Spam / Anti-Bombing Limiter for OTP Generation
 * - Prevents malicious attackers from triggering email spam / exhaustion
 * - Max 4 OTP code generation requests per 10 minutes per IP
 */
export const otpRateLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 minutes
  max: 4, // Max 4 OTP requests
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    return res.status(429).json({
      error: 'Too many verification code requests from this network. Please wait 10 minutes before requesting a new code.'
    });
  }
});

/**
 * Rate Limiter for Account Registration & Password Reset
 * - Prevents automated brute-force 6-digit OTP guessing
 * - Max 10 attempts per 15 minutes per IP
 */
export const registerRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    return res.status(429).json({
      error: 'Too many verification attempts. Please wait 15 minutes before trying again.'
    });
  }
});
