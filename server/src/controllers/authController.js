import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/db.js';
import { generateOtp, sendOtpEmail } from '../utils/emailService.js';

const JWT_SECRET = process.env.JWT_SECRET || 'campusvault_super_secret_jwt_key_2026_ycce';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '24071279@ycce.in').toLowerCase();

/**
 * Retrieves list of allowed email domains from AppSettings (defaulting to ycce.in)
 */
export async function getAllowedDomains() {
  try {
    const settings = await prisma.appSettings.findUnique({ where: { id: 'global' } });
    if (settings && settings.allowedEmailDomains) {
      return settings.allowedEmailDomains
        .split(',')
        .map(d => d.trim().toLowerCase().replace(/^@/, ''))
        .filter(Boolean);
    }
  } catch (err) {
    console.error('Failed to get allowed domains from settings:', err);
  }
  return ['ycce.in'];
}

/**
 * Validates that an email belongs to configured allowed college domains
 */
export async function isCollegeEmail(email) {
  if (!email || typeof email !== 'string') return false;
  const cleanEmail = email.trim().toLowerCase();
  const allowed = await getAllowedDomains();
  return allowed.some(domain => cleanEmail.endsWith(`@${domain}`));
}

/**
 * Send OTP for registration or verification
 */
export async function sendOtp(req, res) {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'College email is required' });
    }

    const cleanEmail = email.trim().toLowerCase();

    if (!(await isCollegeEmail(cleanEmail))) {
      const allowed = await getAllowedDomains();
      return res.status(400).json({
        error: `Registration restricted: Only official college emails (${allowed.map(d => '@' + d).join(', ')}) are permitted`
      });
    }

    // Check if user is already verified
    const existing = await prisma.user.findUnique({
      where: { email: cleanEmail }
    });

    if (existing && existing.isVerified) {
      return res.status(400).json({
        error: 'An account with this email is already registered. Please login.'
      });
    }

    const otp = generateOtp();
    const otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    // Upsert unverified user record with OTP
    await prisma.user.upsert({
      where: { email: cleanEmail },
      update: {
        otp,
        otpExpiresAt
      },
      create: {
        email: cleanEmail,
        password: '', // Will be set on registration
        isVerified: false,
        otp,
        otpExpiresAt,
        role: cleanEmail === ADMIN_EMAIL ? 'ADMIN' : 'STUDENT'
      }
    });

    const sent = await sendOtpEmail(cleanEmail, otp);
    if (!sent) {
      return res.status(500).json({ error: 'Unable to deliver verification email. Please check your college email address or try again.' });
    }

    return res.json({
      success: true,
      message: `Verification code sent to ${cleanEmail}. Please check your college inbox or spam folder.`
    });
  } catch (error) {
    console.error('sendOtp error:', error);
    return res.status(500).json({ error: 'Failed to send verification code' });
  }
}

/**
 * Register a new user with verified OTP
 */
export async function register(req, res) {
  try {
    const { email, password, otp, ref } = req.body;

    if (!email || !password || !otp) {
      return res.status(400).json({ error: 'Email, password, and OTP are required' });
    }

    const cleanEmail = email.trim().toLowerCase();

    if (!(await isCollegeEmail(cleanEmail))) {
      const allowed = await getAllowedDomains();
      return res.status(400).json({ error: `Only official college emails (${allowed.map(d => '@' + d).join(', ')}) are allowed` });
    }

    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const user = await prisma.user.findUnique({
      where: { email: cleanEmail }
    });

    if (!user) {
      return res.status(400).json({ error: 'No OTP request found for this email. Please request OTP first.' });
    }

    if (user.isVerified) {
      return res.status(400).json({ error: 'Account already verified. Please login.' });
    }

    if (!user.otp || user.otp !== otp.toString().trim()) {
      return res.status(400).json({ error: 'Invalid verification code' });
    }

    if (new Date() > new Date(user.otpExpiresAt)) {
      return res.status(400).json({ error: 'Verification code has expired. Please request a new one.' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const assignedRole = cleanEmail === ADMIN_EMAIL ? 'ADMIN' : 'STUDENT';

    // Generate unique referral code for student
    let referralCode = user.referralCode;
    if (!referralCode) {
      referralCode = 'CV-' + crypto.randomBytes(3).toString('hex').toUpperCase();
    }

    // Process referral reward if valid ref code provided
    let initialCredits = 50;
    let referredById = null;
    if (ref && typeof ref === 'string') {
      const cleanRef = ref.trim().toUpperCase();
      try {
        const referrer = await prisma.user.findUnique({
          where: { referralCode: cleanRef }
        });
        if (referrer && referrer.id !== user.id) {
          referredById = referrer.id;
          initialCredits = 75; // 50 welcome credits + 25 referral bonus
          // Reward referrer atomically with +25 credits
          await prisma.user.update({
            where: { id: referrer.id },
            data: { credits: { increment: 25 } }
          });
        }
      } catch (refErr) {
        console.warn('Referral processing warning:', refErr.message);
      }
    }

    const updatedUser = await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashedPassword,
        isVerified: true,
        otp: null,
        otpExpiresAt: null,
        role: assignedRole,
        credits: initialCredits,
        referralCode,
        referredById
      },
      select: {
        id: true,
        email: true,
        role: true,
        isVerified: true,
        credits: true,
        referralCode: true,
        createdAt: true
      }
    });

    const token = jwt.sign(
      { id: updatedUser.id, email: updatedUser.email, role: updatedUser.role },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.status(201).json({
      success: true,
      message: referredById 
        ? 'Account created! +25 bonus study credits awarded for using a classmate invitation.' 
        : 'Account successfully registered with 50 starter study credits.',
      token,
      user: updatedUser
    });
  } catch (error) {
    console.error('register error:', error);
    return res.status(500).json({ error: 'Registration failed' });
  }
}

/**
 * Login for both students and admin through the same portal
 */
export async function login(req, res) {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const cleanEmail = email.trim().toLowerCase();

    if (!(await isCollegeEmail(cleanEmail))) {
      const allowed = await getAllowedDomains();
      return res.status(400).json({ error: `Access restricted to official college accounts (${allowed.map(d => '@' + d).join(', ')})` });
    }

    const user = await prisma.user.findUnique({
      where: { email: cleanEmail }
    });

    if (!user || !user.password) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    // Account Lockout Protection: Check if account is currently locked
    if (user.lockedUntil && new Date() < new Date(user.lockedUntil)) {
      const waitMinutes = Math.max(1, Math.ceil((new Date(user.lockedUntil) - new Date()) / (60 * 1000)));
      return res.status(423).json({
        error: `Account temporarily locked due to multiple failed login attempts. Please try again in ${waitMinutes} minute${waitMinutes > 1 ? 's' : ''} or use "Forgot Password" to unlock.`
      });
    }

    if (!user.isVerified) {
      return res.status(403).json({ error: 'Account not verified. Please register or verify with OTP.' });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      const currentAttempts = (user.failedLoginAttempts || 0) + 1;

      if (currentAttempts >= 5) {
        const lockoutDuration = 15 * 60 * 1000; // 15 minutes lockout
        const lockedUntil = new Date(Date.now() + lockoutDuration);

        await prisma.user.update({
          where: { id: user.id },
          data: {
            failedLoginAttempts: currentAttempts,
            lockedUntil
          }
        });

        return res.status(423).json({
          error: 'Account locked for 15 minutes due to 5 consecutive failed login attempts. You can wait or use "Forgot Password" to unlock immediately.'
        });
      }

      await prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginAttempts: currentAttempts
        }
      });

      const remainingAttempts = 5 - currentAttempts;
      return res.status(401).json({
        error: `Invalid email or password. (${remainingAttempts} attempt${remainingAttempts > 1 ? 's' : ''} remaining before account lock)`
      });
    }

    // Reset any previous failed attempts or expired lockouts upon successful login
    if (user.failedLoginAttempts > 0 || user.lockedUntil) {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginAttempts: 0,
          lockedUntil: null
        }
      });
    }

    // Secure backend role verification: Ensure admin role is accurate
    let currentRole = user.role;
    if (cleanEmail === ADMIN_EMAIL && user.role !== 'ADMIN') {
      await prisma.user.update({
        where: { id: user.id },
        data: { role: 'ADMIN' }
      });
      currentRole = 'ADMIN';
    }

    // Ensure existing user has a referral code generated
    let referralCode = user.referralCode;
    if (!referralCode) {
      referralCode = 'CV-' + crypto.randomBytes(3).toString('hex').toUpperCase();
      await prisma.user.update({
        where: { id: user.id },
        data: { referralCode }
      });
    }

    const token = jwt.sign(
      { id: user.id, email: user.email, role: currentRole },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.json({
      success: true,
      token,
      user: {
        id: user.id,
        email: user.email,
        role: currentRole,
        isVerified: user.isVerified,
        credits: user.credits ?? 50,
        referralCode
      }
    });
  } catch (error) {
    console.error('login error:', error);
    return res.status(500).json({ error: 'Login failed' });
  }
}

/**
 * Get current authenticated user profile
 */
export async function getMe(req, res) {
  try {
    let referralCode = req.user.referralCode;
    if (!referralCode) {
      referralCode = 'CV-' + crypto.randomBytes(3).toString('hex').toUpperCase();
      await prisma.user.update({
        where: { id: req.user.id },
        data: { referralCode }
      });
      req.user.referralCode = referralCode;
    }
    return res.json({ user: req.user });
  } catch (err) {
    return res.json({ user: req.user });
  }
}

/**
 * Get rewards, credits, and referral statistics for student
 */
export async function getUserRewards(req, res) {
  try {
    const userId = req.user.id;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        credits: true,
        referralCode: true,
        _count: {
          select: {
            referrals: true,
            unlockedFiles: true
          }
        }
      }
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    let referralCode = user.referralCode;
    if (!referralCode) {
      referralCode = 'CV-' + crypto.randomBytes(3).toString('hex').toUpperCase();
      await prisma.user.update({
        where: { id: userId },
        data: { referralCode }
      });
    }

    return res.json({
      credits: user.credits ?? 50,
      referralCode,
      referralCount: user._count.referrals || 0,
      unlockedCount: user._count.unlockedFiles || 0
    });
  } catch (error) {
    console.error('getUserRewards error:', error);
    return res.status(500).json({ error: 'Failed to retrieve rewards data' });
  }
}

/**
 * Send OTP for Password Reset (Forgot Password)
 */
export async function forgotPasswordSendOtp(req, res) {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'College email is required' });
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!(await isCollegeEmail(cleanEmail))) {
      const allowed = await getAllowedDomains();
      return res.status(400).json({ error: `Only official college emails (${allowed.map(d => '@' + d).join(', ')}) are permitted` });
    }

    const user = await prisma.user.findUnique({
      where: { email: cleanEmail }
    });

    if (!user) {
      return res.status(404).json({ error: 'No account found with this email. Please register first.' });
    }

    const otp = generateOtp();
    const otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    await prisma.user.update({
      where: { email: cleanEmail },
      data: {
        otp,
        otpExpiresAt
      }
    });

    const sent = await sendOtpEmail(cleanEmail, otp, 'reset');
    if (!sent) {
      return res.status(500).json({ error: 'Unable to deliver password reset email. Please try again.' });
    }

    return res.json({
      success: true,
      message: `Password reset code sent to ${cleanEmail}. Please check your college inbox or spam folder.`
    });
  } catch (error) {
    console.error('forgotPasswordSendOtp error:', error);
    return res.status(500).json({ error: 'Failed to send password reset code' });
  }
}

/**
 * Verify OTP and Reset Password
 */
export async function resetPassword(req, res) {
  try {
    const { email, otp, newPassword } = req.body;

    if (!email || !otp || !newPassword) {
      return res.status(400).json({ error: 'Email, verification code, and new password are required' });
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!(await isCollegeEmail(cleanEmail))) {
      const allowed = await getAllowedDomains();
      return res.status(400).json({ error: `Only official college emails (${allowed.map(d => '@' + d).join(', ')}) are allowed` });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters' });
    }

    const user = await prisma.user.findUnique({
      where: { email: cleanEmail }
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (!user.otp || user.otp !== otp.toString().trim()) {
      return res.status(400).json({ error: 'Invalid verification code' });
    }

    if (new Date() > new Date(user.otpExpiresAt)) {
      return res.status(400).json({ error: 'Verification code has expired. Please request a new one.' });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    const updatedUser = await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashedPassword,
        otp: null,
        otpExpiresAt: null,
        failedLoginAttempts: 0,
        lockedUntil: null,
        isVerified: true
      },
      select: {
        id: true,
        email: true,
        role: true,
        isVerified: true,
        credits: true,
        referralCode: true
      }
    });

    const token = jwt.sign(
      { id: updatedUser.id, email: updatedUser.email, role: updatedUser.role },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.json({
      success: true,
      message: 'Password has been reset successfully! Logging you in...',
      token,
      user: updatedUser
    });
  } catch (error) {
    console.error('resetPassword error:', error);
    return res.status(500).json({ error: 'Failed to reset password' });
  }
}
