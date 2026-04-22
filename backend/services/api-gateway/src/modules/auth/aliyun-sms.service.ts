import { BadRequestException, Injectable, OnModuleInit } from "@nestjs/common";
import * as crypto from "node:crypto";
import Dysmsapi20170525, * as $Dysmsapi20170525 from '@alicloud/dysmsapi20170525';
import OpenApi, * as $OpenApi from '@alicloud/openapi-client';

// 阿里云短信服务参数直接写死
const ALIYUN_ACCESS_KEY_ID = "LTAI5t8xgmTmaoF5W7CrpV11";
const ALIYUN_ACCESS_KEY_SECRET = "wazx0vAvmvEFvnMQfX2Uii0TrCbU0S";
const ALIYUN_SMS_SIGN_NAME = "深圳流思数字科技";
const ALIYUN_SMS_TEMPLATE_CODE = "SMS_505705005";

@Injectable()
export class AliyunSmsService implements OnModuleInit {
  private readonly client: Dysmsapi20170525;
  private readonly signName: string;
  private readonly templateCode: string;

  constructor() {
    this.signName = ALIYUN_SMS_SIGN_NAME;
    this.templateCode = ALIYUN_SMS_TEMPLATE_CODE;

    // Check if credentials are configured
    if (!ALIYUN_ACCESS_KEY_ID || !ALIYUN_ACCESS_KEY_SECRET) {
      console.warn('[AliyunSmsService] 阿里云 AccessKey 未配置，短信功能将不可用');
      // Create a placeholder client (will fail at runtime)
      const config = new $OpenApi.Config({
        accessKeyId: 'placeholder',
        accessKeySecret: 'placeholder',
        endpoint: 'dysmsapi.aliyuncs.com',
      });
      this.client = new Dysmsapi20170525(config);
      return;
    }

    const config = new $OpenApi.Config({
      accessKeyId: ALIYUN_ACCESS_KEY_ID,
      accessKeySecret: ALIYUN_ACCESS_KEY_SECRET,
      endpoint: 'dysmsapi.aliyuncs.com',
    });

    this.client = new Dysmsapi20170525(config);
    console.log('[AliyunSmsService] 阿里云短信服务已初始化');
  }

  onModuleInit() {
    // Log configuration status
    if (ALIYUN_ACCESS_KEY_ID && ALIYUN_ACCESS_KEY_SECRET) {
      const maskedKey = ALIYUN_ACCESS_KEY_ID.substring(0, 4) + '****' + ALIYUN_ACCESS_KEY_ID.substring(ALIYUN_ACCESS_KEY_ID.length - 4);
      console.log(`[AliyunSmsService] AccessKey ID: ${maskedKey}`);
      console.log(`[AliyunSmsService] SignName: ${this.signName}, TemplateCode: ${this.templateCode}`);
    }
  }

  async sendSmsCode(phone: string, code: string): Promise<{ bizId: string }> {
    if (!ALIYUN_ACCESS_KEY_ID || !ALIYUN_ACCESS_KEY_SECRET) {
      throw new BadRequestException("阿里云 AccessKey 未配置");
    }

    if (!phone || !this.isValidPhone(phone)) {
      throw new BadRequestException("手机号格式不正确");
    }

    try {
      const sendSmsRequest = new $Dysmsapi20170525.SendSmsRequest({
        phoneNumbers: phone,
        signName: this.signName,
        templateCode: this.templateCode,
        templateParam: JSON.stringify({ code }),
      });

      const response = await this.client.sendSms(sendSmsRequest);

      if (response.body?.code === "OK") {
        return { bizId: response.body.bizId || "" };
      }

      throw new BadRequestException(`短信发送失败: ${response.body?.code} - ${response.body?.message}`);
    } catch (error: any) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      throw new BadRequestException(`短信发送错误: ${error.message}`);
    }
  }

  generateCode(): string {
    return crypto.randomInt(1000, 9999).toString();
  }

  hashCode(code: string): string {
    return crypto.createHash("sha256").update(code).digest("hex");
  }

  private isValidPhone(phone: string): boolean {
    const digits = phone.replace(/\s+/g, "").replace(/^\+?86/, "");
    return /^1[3-9]\d{9}$/.test(digits);
  }
}
