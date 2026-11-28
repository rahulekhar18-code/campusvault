import { Router } from 'express';
import {
  sendOtp,
  register,
  login,
  getMe,
  forgotPasswordSendOtp,
  resetPassword,
  getUserRewards
} from '../controllers/authController.js';
import { authenticateToken } from '../middleware/authMiddleware.js';
import {
  loginRateLimiter,
  otpRateLimiter,
  registerRateLimiter
} from '../middleware/rateLimiter.js';

const router = Router();

// Authentication endpoints with strict rate-limiting against brute force
router.post('/send-otp', otpRateLimiter, sendOtp);
router.post('/forgot-password-otp', otpRateLimiter, forgotPasswordSendOtp);
router.post('/login', loginRateLimiter, login);
router.post('/register', registerRateLimiter, register);
router.post('/reset-password', registerRateLimiter, resetPassword);

// Authenticated session profile endpoints
router.get('/me', authenticateToken, getMe);
router.get('/rewards', authenticateToken, getUserRewards);

export default router;
