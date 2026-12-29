interface D1PreparedStatement {
  bind(...values: Array<string | number | null>): D1PreparedStatement;
  run(): Promise<{ success: boolean; error?: string }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

interface AssetsFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS: AssetsFetcher;
  DB?: D1Database;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
}

interface LeadPayload {
  name?: unknown;
  company?: unknown;
  contact?: unknown;
  industry?: unknown;
  comment?: unknown;
  notes?: unknown;
  lang?: unknown;
  source_url?: unknown;
  website?: unknown;
}

const SHORT_REDIRECTS: Readonly<Record<string, string>> = {
  "/gamma": "/#/demo/model?preset=gamma-hffr&lang=ru",
  "/pg": "/#/demo/model?preset=pg-surfactant&lang=en",
  "/demo": "/#/demo/model?preset=wbm-v2&lang=ru",
  "/rubber": "/#/demo/model?preset=rubber-compounds&lang=ru",
  "/battery": "/#/demo/model?preset=liion-electrolytes&lang=ru",
  "/emulsions": "/#/demo/model?preset=oleogel-emulsions&lang=ru",
  "/coatings": "/#/demo/model?preset=lacquer-coatings&lang=ru",
};

const STATIC_ASSET_HEADERS: Readonly<
  Record<string, { contentType: string; cacheControl: string }>
> = {
  "/llms.txt": {
    contentType: "text/plain; charset=utf-8",
    cacheControl: "public, max-age=3600",
  },
  "/robots.txt": {
    contentType: "text/plain; charset=utf-8",
    cacheControl: "public, max-age=3600",
  },
  "/sitemap.xml": {
    contentType: "application/xml; charset=utf-8",
    cacheControl: "public, max-age=3600",
  },
  "/og-cover.png": {
    contentType: "image/png",
    cacheControl: "public, max-age=86400",
  },
};

const MAX_LEN = {
  name: 200,
  contact: 200,
  industry: 120,
  comment: 2000,
  lang: 16,
  sourceUrl: 500,
} as const;

function cleanString(value: unknown, maxLen: number): string {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim().slice(0, maxLen);
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function notifyTelegram(
  token: string,
  chatId: string,
  lead: {
    createdAt: string;
    name: string;
    contact: string;
    industry: string;
    comment: string;
    lang: string;
    sourceUrl: string;
  },
): Promise<boolean> {
  const lines = [
    "<b>New Insilor Lead</b>",
    `<b>Name:</b> ${escapeHtml(lead.name)}`,
    `<b>Contact:</b> ${escapeHtml(lead.contact)}`,
    `<b>Industry:</b> ${escapeHtml(lead.industry || "-")}`,
    `<b>Lang:</b> ${escapeHtml(lead.lang || "ru")}`,
  ];
  if (lead.comment) {
    lines.push(`<b>Comment:</b> ${escapeHtml(lead.comment)}`);
  }
  if (lead.sourceUrl) {
    lines.push(`<b>Source:</b> ${escapeHtml(lead.sourceUrl)}`);
  }
  lines.push(`<i>${escapeHtml(lead.createdAt)}</i>`);

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: lines.join("\n"),
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });
  return res.ok;
}

async function handleLeadPost(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  let rawBody: LeadPayload;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400);
    }
    rawBody = parsed as LeadPayload;
  } catch {
    return jsonResponse({ ok: false, error: "Malformed JSON body" }, 400);
  }

  // Silent bot trap: if hidden honeypot field is filled, return 200 without storing or notifying
  const honeypot = cleanString(rawBody.website, 120);
  if (honeypot.length > 0) {
    return jsonResponse({ ok: true }, 200);
  }

  const name =
    cleanString(rawBody.name, MAX_LEN.name) ||
    cleanString(rawBody.company, MAX_LEN.name);
  const contact = cleanString(rawBody.contact, MAX_LEN.contact);
  const industry = cleanString(rawBody.industry, MAX_LEN.industry);
  const comment =
    cleanString(rawBody.comment, MAX_LEN.comment) ||
    cleanString(rawBody.notes, MAX_LEN.comment);
  const lang = cleanString(rawBody.lang, MAX_LEN.lang) || "ru";
  const sourceUrl =
    cleanString(rawBody.source_url, MAX_LEN.sourceUrl) ||
    cleanString(request.headers.get("referer"), MAX_LEN.sourceUrl) ||
    "https://insilor.com/";

  if (!name || !contact) {
    return jsonResponse(
      { ok: false, error: "Both name and contact are required" },
      400,
    );
  }

  const createdAt = new Date().toISOString();

  let storedInD1 = false;
  if (env.DB) {
    try {
      const result = await env.DB.prepare(
        "INSERT INTO leads (created_at, name, contact, industry, comment, lang, source_url) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
        .bind(
          createdAt,
          name,
          contact,
          industry || null,
          comment || null,
          lang || null,
          sourceUrl || null,
        )
        .run();
      if (!result.success) {
        console.error(
          "Failed to insert lead into D1:",
          result.error ?? "unknown error",
        );
        return jsonResponse({ ok: false, error: "Storage error" }, 500);
      }
      storedInD1 = true;
    } catch (err) {
      console.error("Failed to insert lead into D1:", err);
      return jsonResponse({ ok: false, error: "Storage error" }, 500);
    }
  }

  let notifiedTelegram = false;
  const botToken = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.TELEGRAM_CHAT_ID?.trim();
  if (botToken && chatId) {
    try {
      notifiedTelegram = await notifyTelegram(botToken, chatId, {
        createdAt,
        name,
        contact,
        industry,
        comment,
        lang,
        sourceUrl,
      });
      if (!notifiedTelegram) {
        console.error("Telegram lead notification returned non-OK status");
      }
    } catch (err) {
      console.error("Failed to send Telegram lead notification:", err);
    }
  }

  if (!storedInD1 && !notifiedTelegram) {
    console.error(
      "Lead delivery failed: no D1 storage and Telegram notification did not succeed",
    );
    return jsonResponse(
      { ok: false, error: "Lead delivery temporarily unavailable" },
      503,
    );
  }

  return jsonResponse({ ok: true }, 200);
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const normalizedPath =
      url.pathname.length > 1 && url.pathname.endsWith("/")
        ? url.pathname.slice(0, -1)
        : url.pathname;

    if (request.method === "GET" || request.method === "HEAD") {
      const target = SHORT_REDIRECTS[normalizedPath];
      if (target) {
        return Response.redirect(new URL(target, url.origin).toString(), 302);
      }

      const staticMeta = STATIC_ASSET_HEADERS[normalizedPath];
      if (staticMeta) {
        const assetRes = await env.ASSETS.fetch(request);
        if (assetRes.ok) {
          const headers = new Headers(assetRes.headers);
          headers.set("Content-Type", staticMeta.contentType);
          headers.set("Cache-Control", staticMeta.cacheControl);
          return new Response(assetRes.body, {
            status: assetRes.status,
            statusText: assetRes.statusText,
            headers,
          });
        }
        return assetRes;
      }
    }

    if (normalizedPath === "/api/lead") {
      if (request.method === "POST") {
        return handleLeadPost(request, env);
      }
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: { Allow: "POST, OPTIONS" },
        });
      }
      return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
    }

    if (normalizedPath === "/api" || normalizedPath.startsWith("/api/")) {
      return jsonResponse({ ok: false, error: "Not found" }, 404);
    }

    return env.ASSETS.fetch(request);
  },
};
