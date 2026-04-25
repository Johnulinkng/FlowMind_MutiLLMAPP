declare module "@alicloud/dysmsapi20170525" {
  export default class Dysmsapi20170525 {
    constructor(config?: any);
    sendSms(request: any): Promise<any>;
  }
  export class SendSmsRequest {
    constructor(init?: Record<string, any>);
  }
}

declare module "@alicloud/openapi-client" {
  const OpenApi: any;
  export default OpenApi;
  export class Config {
    [key: string]: any;
    constructor(init?: Record<string, any>);
  }
}
