import Redis from "ioredis";

export class EpoOAuthClient {
    private static instance: EpoOAuthClient;
    private redis: Redis;
    private token: string | null = null;
    private tokenExpiresAt: number = 0;

    private readonly consumerKey = process.env.EPO_KEY || "";
    private readonly consumerSecret = process.env.EPO_SECRET || "";
    private readonly authUrl = "https://ops.epo.org/3.2/auth/accesstoken";

    private constructor() {
        this.redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379");
    }

    public static getInstance(): EpoOAuthClient {
        if (!EpoOAuthClient.instance) {
            EpoOAuthClient.instance = new EpoOAuthClient();
        }
        return EpoOAuthClient.instance;
    }

    public async getAccessToken(): Promise<string> {
        const now = Date.now();
        // buffer of 1 min to prevent edge case expiration
        if (this.token && this.tokenExpiresAt > now + 60000) {
            return this.token;
        }

        const basicAuth = Buffer.from(`${this.consumerKey}:${this.consumerSecret}`).toString("base64");
        
        const response = await fetch(this.authUrl, {
            method: "POST",
            headers: {
                "Authorization": `Basic ${basicAuth}`,
                "Content-Type": "application/x-www-form-urlencoded"
            },
            body: "grant_type=client_credentials"
        });

        if (!response.ok) {
            throw new Error(`EPO OAuth failed: ${await response.text()}`);
        }

        const data: any = await response.json();
        this.token = data.access_token;
        // EPO limits it to 20 minutes (1200 seconds typically)
        const expiresInStr = data.expires_in || "1200";
        const expiresIn = parseInt(expiresInStr, 10) * 1000;
        this.tokenExpiresAt = now + expiresIn;

        return this.token!;
    }

    /**
     * PubNumber should follow EPODOC format, e.g. "US.10000000.B2"
     */
    public async fetchPatent(pubNumber: string): Promise<string> {
        const cacheKey = `flowmind:epo:${pubNumber}`;
        const cached = await this.redis.get(cacheKey);
        if (cached) {
            console.log(`[EPO Client] Cache hit for ${pubNumber}`);
            return cached;
        }

        const token = await this.getAccessToken();
        
        // 1. Fetch claims
        const claimsUrl = `https://ops.epo.org/3.2/rest-services/published-data/publication/epodoc/${pubNumber}/claims`;
        // 2. Fetch description
        const descUrl = `https://ops.epo.org/3.2/rest-services/published-data/publication/epodoc/${pubNumber}/description`;
        
        // A helper function to fetch safe xml
        const fetchXml = async (url: string) => {
            const response = await fetch(url, {
                headers: {
                    "Authorization": `Bearer ${token}`,
                    "Accept": "application/xml"
                }
            });
            if (!response.ok) {
                if (response.status === 404) return ""; // Not all patents have desc/claims in EPO
                throw new Error(`EPO Fetch failed for ${url}: ${response.status} ${await response.text()}`);
            }
            return await response.text();
        };

        const [claimsXml, descXml] = await Promise.all([
             fetchXml(claimsUrl).catch(e => { console.error(e); return ""; }),
             fetchXml(descUrl).catch(e => { console.error(e); return ""; })
        ]);

        if (!claimsXml && !descXml) {
             throw new Error("Failed to fetch both claims and description from EPO");
        }

        // We wrap them manually into a single document structure to return to the pipeline
        const combinedXml = `<patent-data pub-number="${pubNumber}">
            ${claimsXml}
            ${descXml}
        </patent-data>`;
        
        // Save to cache for 7 days
        await this.redis.set(cacheKey, combinedXml, "EX", 7 * 24 * 60 * 60);

        return combinedXml;
    }
}
