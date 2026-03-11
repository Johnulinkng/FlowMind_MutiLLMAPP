import type { AppMeta } from "@flowmind/contracts";
import { Controller, Get } from "@nestjs/common";

import { env } from "../../common/env";
import { publicModelCatalog } from "./model-catalog";

@Controller("api")
export class CatalogController {
  @Get("meta")
  getMeta(): AppMeta {
    return {
      name: env.FLOWMIND_APP_TITLE,
      stage: env.FLOWMIND_STAGE,
      frontendApp: "frontend/web",
      backendApp: "backend/services/api-gateway",
      deploymentTarget: "Vercel + private Node services",
      storageMode: "mongodb",
      allowRegistration: env.allowRegistration,
      proxyBaseUrlConfigured: Boolean(env.LITELLM_PROXY_BASE_URL)
    };
  }

  @Get("models")
  getModels() {
    return {
      models: publicModelCatalog
    };
  }
}
