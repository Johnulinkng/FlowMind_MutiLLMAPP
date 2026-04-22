import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  OnApplicationBootstrap,
  UnauthorizedException
} from "@nestjs/common";
import type { UserProfile } from "@flowmind/contracts";
import type { FastifyReply, FastifyRequest } from "fastify";
import * as crypto from "node:crypto";
import * as bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";

import { env } from "../../common/env";
import { StoreService, type StoredUser, type StoredSmsCode } from "../storage/store.service";
import { AliyunSmsService } from "./aliyun-sms.service";

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const JWT_SECRET = new TextEncoder().encode(env.SESSION_SECRET);
const SMS_CODE_EXPIRY_MS = 1000 * 60 * 5;
const MAX_SMS_ATTEMPTS = 5;

@Injectable()
export class AuthService implements OnApplicationBootstrap {
  constructor(
    private readonly store: StoreService,
    private readonly smsService: AliyunSmsService
  ) {}

  async onApplicationBootstrap() {
    if (!env.bootstrapAdmin) {
      return;
    }

    const existing = await this.store?.findUserByIdentifier({
      email: env.bootstrapAdmin.email,
      phone: null
    });

    if (existing) {
      return;
    }

    const passwordRecord = await this.hashPassword(env.bootstrapAdmin.password);
    await this.store?.createUser({
      id: createId("user"),
      email: env.bootstrapAdmin.email,
      phone: env.bootstrapAdmin.phone || undefined,
      displayName: env.bootstrapAdmin.displayName,
      role: "admin",
      orgId: "system",
      passwordSalt: passwordRecord.salt,
      passwordHash: passwordRecord.hash,
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
      hasPassword: true
    });
  }

  getAllowRegistration() {
    return env.allowRegistration;
  }

  async sendCode(body: { phone?: string; scene?: "login" | "register" | "reset" }) {
    const phone = this.normalizePhone(body.phone);
    const scene = body.scene || "register";

    if (scene === "login") {
      const existingUser = await this.store.findUserByPhone(phone);
      if (!existingUser) {
        return {
          ok: false,
          needRegister: true,
          message: "用户不存在，请先注册"
        };
      }
    } else if (scene === "register") {
      const existingUser = await this.store.findUserByPhone(phone);
      if (existingUser) {
        return {
          ok: false,
          needLogin: true,
          message: "该用户已存在，请登录"
        };
      }
    } else if (scene === "reset") {
      const existingUser = await this.store.findUserByPhone(phone);
      if (!existingUser) {
        return {
          ok: false,
          message: "该手机号未注册"
        };
      }
    }

    const recentCode = await this.store.findRecentSmsCodeForRateLimit(phone, scene);
    if (recentCode) {
      throw new BadRequestException("发送太频繁，请稍后再试");
    }

    const code = this.smsService.generateCode();
    const codeHash = this.smsService.hashCode(code);
    const expiresAt = new Date(Date.now() + SMS_CODE_EXPIRY_MS).toISOString();

    await this.smsService.sendSmsCode(phone, code);

    await this.store.createSmsCode({
      id: createId("sms"),
      phone,
      codeHash,
      scene,
      expiresAt,
      usedAt: null,
      createdAt: new Date().toISOString(),
      attempts: 0
    });

    return {
      ok: true,
      message: "验证码已发送"
    };
  }

  async verifyCode(
    body: { phone?: string; code?: string; displayName?: string; password?: string },
    reply: FastifyReply
  ) {
    const phone = this.normalizePhone(body.phone);
    const code = String(body.code || "").trim();

    if (!code || code.length !== 4) {
      throw new BadRequestException("请输入4位验证码");
    }

    // 先检查 login 场景的验证码
    let smsRecord = await this.store.findLatestSmsCode(phone, "login");
    let isNewUser = false;

    // 如果没有 login 验证码，检查 register 验证码
    if (!smsRecord) {
      smsRecord = await this.store.findLatestSmsCode(phone, "register");
      isNewUser = true;
    }

    if (!smsRecord) {
      throw new BadRequestException("验证码错误或已过期，请先获取验证码");
    }

    if (new Date(smsRecord.expiresAt) < new Date()) {
      throw new BadRequestException("验证码已过期，请重新获取");
    }

    if (smsRecord.attempts >= MAX_SMS_ATTEMPTS) {
      throw new BadRequestException("验证次数超限，请稍后再试");
    }

    const codeHash = this.smsService.hashCode(code);
    if (codeHash !== smsRecord.codeHash) {
      await this.store.incrementSmsCodeAttempts(smsRecord.id);
      throw new BadRequestException("验证码错误");
    }

    await this.store.markSmsCodeUsed(smsRecord.id, new Date().toISOString());

    // 如果是老用户（使用 login 验证码）
    if (!isNewUser) {
      const user = await this.store.findUserByPhone(phone);
      if (!user) {
        throw new UnauthorizedException("用户不存在");
      }

      await this.store.updateUser(user.id, { lastLoginAt: new Date().toISOString(), lastLoginMethod: "sms" });
      const freshUser = await this.store.findUserById(user.id);

      if (!freshUser) {
        throw new UnauthorizedException("无法加载用户信息");
      }

      const token = await this.createSessionToken(freshUser);
      this.setSessionCookie(reply, token);

      return {
        ok: true,
        user: this.sanitizeUser(freshUser)
      };
    }

    // 新用户注册流程
    const displayName = body.displayName?.trim() || phone;
    let passwordHash: string | undefined;
    let passwordSalt: string | undefined;
    let hasPassword = false;

    if (body.password) {
      const passwordRecord = await this.hashPassword(body.password);
      passwordHash = passwordRecord.hash;
      passwordSalt = passwordRecord.salt;
      hasPassword = true;
    }

    const user: StoredUser = {
      id: createId("user"),
      phone,
      displayName,
      role: "user",
      orgId: "default",
      passwordSalt,
      passwordHash,
      hasPassword,
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
      lastLoginMethod: "sms"
    };

    try {
      await this.store.createUser(user);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictException("该手机号已注册，请直接登录");
      }
      throw error;
    }

    const freshUser = await this.store.findUserById(user.id);
    if (!freshUser) {
      throw new UnauthorizedException("创建用户失败");
    }

    const token = await this.createSessionToken(freshUser);
    this.setSessionCookie(reply, token);

    return {
      ok: true,
      user: this.sanitizeUser(freshUser)
    };
  }

  async login(body: { identifier?: string; phone?: string; username?: string; password?: string }, reply: FastifyReply) {
    const password = String(body.password || "");

    let user: StoredUser | null = null;

    // 先尝试用手机号查找
    if (body.phone) {
      const phone = this.normalizePhone(body.phone);
      user = await this.store.findUserByPhone(phone);
    }

    // 如果手机号没找到，尝试用标识符（email或phone）查找
    const ident = body.identifier || body.username;
    if (!user && ident) {
      const identifier = this.normalizeIdentifier(ident);
      user = await this.store.findUserByIdentifier(identifier);
    }

    if (!user) {
      return {
        ok: false,
        needRegister: true,
        message: "用户不存在，请先注册"
      };
    }

    if (!user.hasPassword) {
      throw new BadRequestException("该账号未设置密码，请使用验证码登录");
    }

    if (!(await this.verifyPassword(password, user.passwordHash!))) {
      throw new UnauthorizedException("密码错误");
    }

    const lastLoginAt = new Date().toISOString();
    await this.store.updateUser(user.id, { lastLoginAt, lastLoginMethod: "password" });
    const freshUser = await this.store.findUserById(user.id);

    if (!freshUser) {
      throw new UnauthorizedException("无法加载用户信息");
    }

    const token = await this.createSessionToken(freshUser);
    this.setSessionCookie(reply, token);

    return {
      ok: true,
      user: this.sanitizeUser(freshUser)
    };
  }

  async register(body: { displayName?: string; phone?: string; password?: string }) {
    if (!env.allowRegistration) {
      throw new ForbiddenException("Registration is disabled.");
    }

    const phone = this.normalizePhone(body.phone);
    const displayName = String(body.displayName || phone).trim();

    const existing = await this.store.findUserByPhone(phone);
    if (existing) {
      throw new ConflictException("该手机号已注册");
    }

    let passwordHash: string | undefined;
    let passwordSalt: string | undefined;
    let hasPassword = false;

    if (body.password) {
      const passwordRecord = await this.hashPassword(body.password);
      passwordHash = passwordRecord.hash;
      passwordSalt = passwordRecord.salt;
      hasPassword = true;
    }

    const user: StoredUser = {
      id: createId("user"),
      phone,
      displayName,
      role: "user",
      orgId: "default",
      passwordSalt,
      passwordHash,
      hasPassword,
      createdAt: new Date().toISOString(),
      lastLoginAt: null
    };

    try {
      await this.store.createUser(user);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictException("该手机号已注册");
      }
      throw error;
    }

    return {
      ok: true,
      message: "Registration completed."
    };
  }

  async resetPassword(body: { phone?: string; code?: string; newPassword?: string }) {
    const phone = this.normalizePhone(body.phone);
    const code = String(body.code || "").trim();
    const newPassword = String(body.newPassword || "").trim();

    if (!code || code.length !== 4) {
      throw new BadRequestException("请输入4位验证码");
    }
    if (!newPassword || newPassword.length < 4) {
      throw new BadRequestException("新密码至少4个字符");
    }

    const smsRecord = await this.store.findLatestSmsCode(phone, "reset");
    if (!smsRecord) {
      throw new BadRequestException("验证码错误或已过期，请先获取验证码");
    }
    if (new Date(smsRecord.expiresAt) < new Date()) {
      throw new BadRequestException("验证码已过期，请重新获取");
    }
    if (smsRecord.attempts >= MAX_SMS_ATTEMPTS) {
      throw new BadRequestException("验证次数超限，请稍后再试");
    }

    const codeHash = this.smsService.hashCode(code);
    if (codeHash !== smsRecord.codeHash) {
      await this.store.incrementSmsCodeAttempts(smsRecord.id);
      throw new BadRequestException("验证码错误");
    }

    await this.store.markSmsCodeUsed(smsRecord.id, new Date().toISOString());

    const user = await this.store.findUserByPhone(phone);
    if (!user) {
      throw new BadRequestException("用户不存在");
    }

    const passwordRecord = await this.hashPassword(newPassword);
    await this.store.updateUser(user.id, {
      passwordHash: passwordRecord.hash,
      passwordSalt: passwordRecord.salt,
      hasPassword: true
    });

    return { ok: true, message: "密码重置成功，请重新登录" };
  }

  logout(reply: FastifyReply) {
    const opts = this.getCookieOptions();
    // Clear current cookie
    reply.clearCookie("fm_session_v2", opts);
    // Clear legacy cookie name so ghost cookies from old deploys don't linger
    reply.clearCookie("fm_session", opts);

    return {
      ok: true
    };
  }

  async checkPhoneExists(phone: string) {
    const normalizedPhone = this.normalizePhone(phone);
    const existingUser = await this.store.findUserByPhone(normalizedPhone);
    return {
      ok: true,
      exists: !!existingUser
    };
  }



  async getSession(request: FastifyRequest) {
    const user = await this.getCurrentUser(request);

    return {
      user: this.sanitizeUser(user),
      storageMode: this.store.mode
    };
  }

  async getCurrentUser(request: FastifyRequest) {
    const token = request.cookies?.fm_session_v2;
    if (!token) {
      return null;
    }
    const payload = await this.verifySessionToken(token);

    if (!payload?.uid) {
      return null;
    }

    return this.store.findUserById(payload.uid);
  }

  async requireUser(request: FastifyRequest) {
    const user = await this.getCurrentUser(request);

    if (!user) {
      throw new UnauthorizedException("Please sign in first.");
    }

    return user;
  }

  async requireAuth(request: FastifyRequest) {
    const user = await this.requireUser(request);
    if (!user.orgId) {
      throw new ForbiddenException("Invalid tenant assignment.");
    }
    return user;
  }

  async requireAdmin(request: FastifyRequest) {
    const user = await this.requireUser(request);

    if (user.role !== "admin") {
      throw new ForbiddenException("Administrator access is required.");
    }

    return user;
  }

  sanitizeUser(user: StoredUser | null): UserProfile | null {
    if (!user) {
      return null;
    }

    return {
      id: user.id,
      displayName: user.displayName,
      email: user.email || "",
      phone: user.phone || "",
      role: user.role,
      orgId: user.orgId,
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt || null
    };
  }

  private normalizePhone(value: string | undefined) {
    const raw = String(value || "").trim();
    if (!raw) {
      throw new BadRequestException("请输入手机号");
    }

    const digits = raw.replace(/\s+/g, "").replace(/^\+?86/, "");
    if (!/^1[3-9]\d{9}$/.test(digits)) {
      throw new BadRequestException("手机号格式不正确");
    }

    return digits;
  }

  private normalizeIdentifier(value: string | undefined) {
    const raw = String(value || "").trim();
    if (!raw) {
      throw new BadRequestException("Please enter an email address or mainland China phone number.");
    }

    const email = raw.toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { email, phone: null };
    }

    const digits = raw.replace(/\s+/g, "").replace(/^\+?86/, "");
    if (/^1[3-9]\d{9}$/.test(digits)) {
      return { email: null, phone: digits };
    }

    throw new BadRequestException(
      "The account identifier must be an email address or mainland China phone number."
    );
  }

  private async hashPassword(password: string | undefined): Promise<{ salt: string, hash: string }> {
    const secret = String(password || "");
    if (secret.length > 0 && secret.length < 4) {
      throw new BadRequestException("密码至少4个字符");
    }

    if (secret.length === 0) {
      return { salt: "", hash: "" };
    }

    const salt = await bcrypt.genSalt(10);
    const hash = await bcrypt.hash(secret, salt);
    return { salt, hash };
  }

  private async verifyPassword(password: string, hash: string) {
    return bcrypt.compare(String(password || ""), hash);
  }

  private async createSessionToken(user: StoredUser) {
    const jwt = await new SignJWT({
      uid: user.id,
      role: user.role,
      orgId: user.orgId,
      name: user.displayName
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + SESSION_TTL_MS / 1000)
      .sign(JWT_SECRET);

    return jwt;
  }

  private async verifySessionToken(token: string) {
    try {
      const { payload } = await jwtVerify(token, JWT_SECRET, {
        algorithms: ["HS256"],
      });

      return payload as {
        uid?: string;
        orgId?: string;
        role?: string;
        exp?: number;
      };
    } catch {
      return null;
    }
  }

  private setSessionCookie(reply: FastifyReply, token: string) {
    reply.setCookie("fm_session_v2", token, {
      ...this.getCookieOptions(),
      maxAge: Math.floor(SESSION_TTL_MS / 1000)
    });
  }

  private getCookieOptions() {
    return {
      path: "/",
      httpOnly: true,
      secure: env.secureCookies,
      sameSite: env.FLOWMIND_COOKIE_SAME_SITE,
      domain: env.cookieDomain
    } as const;
  }
}

function createId(prefix: string) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
}

function isDuplicateKeyError(error: unknown) {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === 11000);
}
