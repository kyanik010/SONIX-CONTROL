import { createClient } from "npm:@supabase/supabase-js@2.119.0";

const allowedOrigin = "https://kyanik010.github.io";
const corsHeaders = {
  "Access-Control-Allow-Origin": allowedOrigin,
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
  "Vary": "Origin",
  "Content-Type": "application/json",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: corsHeaders });
const fail = (error: string, status = 400, detail?: string) =>
  reply({ error, ...(detail ? { detail } : {}) }, status);


const SONIX_ADDON_ROW_ID = "sonix_addons";
const DEFAULT_SONIX_ADDON_MANIFEST_URL = "https://sonix-addons-docker.baby-beamup.club/manifest.json";

function normalizeSonixManifestUrl(raw: unknown): string | null {
  let trimmed = String(raw ?? "").trim();
  if (!trimmed) return null;
  if (/^stremio:\/\//i.test(trimmed)) {
    trimmed = "https://" + trimmed.slice("stremio://".length);
  }
  if (!/^https?:\/\//i.test(trimmed) || trimmed.length < 10 || trimmed.length > 2048) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname) return null;
  if (!/\/manifest\.json$/i.test(parsed.pathname)) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, "") + "/manifest.json";
  }
  const normalized = parsed.toString();
  return normalized.length <= 2048 ? normalized : null;
}

function isSafePublicAddonUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
    if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;
    if (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) return false;
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      if (a === 0 || a === 10 || a === 127) return false;
      if (a === 169 && b === 254) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 192 && b === 168) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function normalizeAddonText(value: unknown): string {
  return String(value ?? "")
    .trim()
    .replace(/[ً-ٰٟ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .toLowerCase()
    .replace(/[^a-z0-9؀-ۿ]+/g, " ")
    .trim();
}

function hasPhraseWords(words: string[], phrase: string[]): boolean {
  if (!phrase.length || words.length < phrase.length) return false;
  for (let i = 0; i <= words.length - phrase.length; i++) {
    let ok = true;
    for (let j = 0; j < phrase.length; j++) {
      if (words[i + j] !== phrase[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

const ADDON_NON_SPORTS_PHRASES = [
  "movie", "movies", "film", "films", "cinema", "box office", "boxoffice",
  "news", "اخبار", "الاخبار", "إخبارية", "اخبارية",
  "kids", "kid", "child", "children", "baraem", "براعم", "jeem", "جيم",
  "boomerang", "dreamworks", "junior", "cartoon", "اطفال", "أطفال",
  "drama", "دراما", "series", "serial", "episode", "episodes", "season", "vod",
  "مسلسل", "مسلسلات", "فيلم", "افلام", "أفلام", "حلقة", "حلقات",
  "documentary", "doc", "وثائقي", "وثائقية",
  "cooking", "gourmet", "food", "kitchen", "طبخ",
  "entertainment", "music", "lifestyle", "travel", "outdoor",
  "amc", "fox", "dtx", "crime", "life",
].map((p) => normalizeAddonText(p).split(/\s+/).filter(Boolean));

const ADDON_EXCLUDED_GENRES = new Set([
  "movie", "movies", "film", "films", "news", "kids", "kid", "children", "family",
  "drama", "series", "serial", "documentary", "doc", "cooking", "food", "lifestyle",
  "entertainment", "music", "comedy", "action", "horror", "thriller",
]);

const ADDON_BEIN_IDENTITY = ["bein", "be in", "بي ان", "بين", "بيان"].map((p) =>
  normalizeAddonText(p).split(/\s+/).filter(Boolean)
);
const ADDON_BEIN_SPORTS_SIGNALS = [
  "sports", "sport", "beinsports", "beinsport",
  "سبورت", "سبورتس", "رياضة", "الرياضية",
  "afc", "premium", "premuim", "max", "xtra", "extra", "nba",
].map((p) => normalizeAddonText(p).split(/\s+/).filter(Boolean));
const ADDON_ALWAN_IDENTITY = ["alwan", "al wan", "elwan", "الوان"].map((p) =>
  normalizeAddonText(p).split(/\s+/).filter(Boolean)
);
const EPISODE_PATTERN = /(^| )(s[0-9]{1,2}e[0-9]{1,3}|season [0-9]+ episode [0-9]+|episode [0-9]+)( |$)/;

function classifySonixAddonAudioBrand(name: string, genres: string[] = []): "bein_sports" | "alwan" | null {
  const normName = normalizeAddonText(name);
  if (!normName) return null;
  const words = normName.split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  if (EPISODE_PATTERN.test(normName)) return null;
  if (ADDON_NON_SPORTS_PHRASES.some((p) => hasPhraseWords(words, p))) return null;

  const normGenres = genres.map(normalizeAddonText).filter(Boolean);
  if (normGenres.some((g) => g.split(/\s+/).some((w) => ADDON_EXCLUDED_GENRES.has(w)))) {
    return null;
  }

  const hasBein = ADDON_BEIN_IDENTITY.some((p) => hasPhraseWords(words, p)) ||
    words.includes("beinsports") || words.includes("beinsport");
  if (hasBein) {
    const hasSportGenre = normGenres.some((g) =>
      g.split(/\s+/).some((w) => w === "sport" || w === "sports" || w === "رياضه" || w === "الرياضيه")
    );
    if (hasSportGenre) return "bein_sports";
    const hasSignal = ADDON_BEIN_SPORTS_SIGNALS.some((p) =>
      hasPhraseWords(words, p) ||
      (p.length === 1 && words.some((w) => w.replace(/\d+$/, "") === p[0]))
    );
    return hasSignal ? "bein_sports" : null;
  }

  if (ADDON_ALWAN_IDENTITY.some((p) => hasPhraseWords(words, p))) {
    return "alwan";
  }
  return null;
}

function sanitizeChannelOrderList(rawList: unknown): { ok: boolean; list: string[]; invalid?: string } {
  if (!Array.isArray(rawList)) return { ok: false, list: [], invalid: "invalid_channel_order_array" };
  if (rawList.length > 250) return { ok: false, list: [], invalid: "too_many_ordered_channels" };
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of rawList) {
    const name = String(item ?? "").trim().slice(0, 120);
    if (!name) continue;
    const brand = classifySonixAddonAudioBrand(name, []);
    if (!brand) {
      return { ok: false, list: [], invalid: `unsupported_audio_addon_channel:${name}` };
    }
    const key = normalizeAddonText(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    cleaned.push(name);
  }
  return { ok: true, list: cleaned };
}

function formatSonixAddonRow(row: Record<string, unknown>) {
  const isCleared = Boolean(row.is_cleared);
  return {
    id: String(row.id ?? SONIX_ADDON_ROW_ID),
    manifest_url: isCleared ? null : (row.manifest_url ? String(row.manifest_url) : null),
    is_enabled: isCleared ? false : Boolean(row.is_enabled),
    is_cleared: isCleared,
    channel_order: Array.isArray(row.channel_order) ? row.channel_order.map(String) : [],
    revision: Number(row.revision ?? 1),
    updated_at: row.updated_at ?? null,
    updated_by: row.updated_by ?? null,
  };
}

async function ensureSonixAddonRow(db: ReturnType<typeof createClient>) {
  const { data: existing, error: fetchError } = await db
    .from("sonix_addon_settings")
    .select("*")
    .eq("id", SONIX_ADDON_ROW_ID)
    .maybeSingle();
  if (fetchError) throw new Error(fetchError.message);
  if (existing) return existing;
  const { data: created, error: insertError } = await db
    .from("sonix_addon_settings")
    .insert({
      id: SONIX_ADDON_ROW_ID,
      manifest_url: DEFAULT_SONIX_ADDON_MANIFEST_URL,
      is_enabled: true,
      is_cleared: false,
      channel_order: [],
      revision: 1,
    })
    .select("*")
    .single();
  if (insertError) throw new Error(insertError.message);
  return created;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (!["GET", "POST", "PATCH"].includes(req.method)) return fail("method_not_allowed", 405);
  const origin = req.headers.get("origin");
  if (origin && origin !== allowedOrigin) return fail("origin_not_allowed", 403);

  const authHeader = req.headers.get("authorization") ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token) return fail("missing_session", 401);

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return fail("server_configuration_error", 500);

  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const db = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser(token);
  const user = authData?.user;
  if (authError || !user) return fail("invalid_session", 401);

  const { data: admin, error: adminError } = await db
    .from("admin_users").select("role,is_active").eq("user_id", user.id).maybeSingle();
  if (adminError) return fail("admin_lookup_failed", 500, adminError.message);
  if (!admin || !admin.is_active) return fail("admin_access_denied", 403);
  const role = admin.role as string;
  const canWrite = role === "owner" || role === "admin" || role === "operator";

  let body: Record<string, unknown> = {};
  if (req.method !== "GET") {
    try { body = await req.json(); } catch { return fail("invalid_json", 400); }
  }
  const urlParams = new URL(req.url).searchParams;
  const action = String(body.action ?? urlParams.get("action") ?? "");
  const payload = (body.payload && typeof body.payload === "object" ? body.payload : body) as Record<string, unknown>;
  const requireWrite = () => canWrite ? null : fail("read_only_role", 403);

  const audit = async (actionName: string, entityType: string, entityId?: string, details: Record<string, unknown> = {}) => {
    const { error } = await db.from("audit_logs").insert({
      actor_user_id: user.id, action: actionName, entity_type: entityType,
      entity_id: entityId ?? null, details,
    });
    if (error) console.error("audit_write_failed", error.message);
  };

  try {
    switch (action) {
      case "dashboard.summary": {
        const [devices, activeDevices, blockedDevices, subscriptions, expiredSubscriptions, servers, recentLogs] = await Promise.all([
          db.from("devices").select("id", { count: "exact", head: true }),
          db.from("devices").select("id", { count: "exact", head: true }).eq("status", "active"),
          db.from("devices").select("id", { count: "exact", head: true }).eq("status", "blocked"),
          db.from("subscriptions").select("id", { count: "exact", head: true }).eq("status", "active"),
          db.from("subscriptions").select("id", { count: "exact", head: true }).or("status.eq.expired,ends_at.lt." + new Date().toISOString()),
          db.from("servers").select("id", { count: "exact", head: true }).eq("is_active", true),
          db.from("audit_logs").select("*").order("created_at", { ascending: false }).limit(8),
        ]);
        for (const result of [devices, activeDevices, blockedDevices, subscriptions, expiredSubscriptions, servers, recentLogs]) {
          if (result.error) return fail("summary_query_failed", 500, result.error.message);
        }
        return reply({ data: {
          devices: devices.count ?? 0, activeDevices: activeDevices.count ?? 0,
          blockedDevices: blockedDevices.count ?? 0, activeSubscriptions: subscriptions.count ?? 0,
          expiredSubscriptions: expiredSubscriptions.count ?? 0, activeServers: servers.count ?? 0,
          recentActivity: recentLogs.data ?? [],
        }});
      }
      case "devices.list": {
        const { data, error } = await db.from("devices").select("*,subscriptions(id,status,starts_at,ends_at,subscription_plans(name,code,duration_days)),device_trials(status,started_at,ends_at),device_server_assignments(server_id,servers(id,name,region,is_active)),device_audio_sources(m3u_url,updated_at)").order("last_seen_at", { ascending: false }).limit(500);
        if (error) return fail("devices_query_failed", 500, error.message);
        return reply({ data });
      }
      case "devices.create": {
        const denied = requireWrite(); if (denied) return denied;
        const device_uid = String(payload.device_uid ?? "").trim();
        if (device_uid.length < 8 || device_uid.length > 128) return fail("invalid_device_uid");
        const row = {
          device_uid,
          device_name: payload.device_name ? String(payload.device_name).slice(0,120) : null,
          platform: ["android","android_tv","other"].includes(String(payload.platform)) ? payload.platform : "android",
          manufacturer: payload.manufacturer ? String(payload.manufacturer).slice(0,120) : null,
          model: payload.model ? String(payload.model).slice(0,120) : null,
          os_version: payload.os_version ? String(payload.os_version).slice(0,80) : null,
          app_version: payload.app_version ? String(payload.app_version).slice(0,80) : null,
          status: "active",
        };
        const { data, error } = await db.from("devices").insert(row).select().single();
        if (error) return fail("device_create_failed", 400, error.message);
        const { data: trialConfig } = await db.from("app_config").select("config_value").eq("config_key", "trial_duration_days").maybeSingle();
        const trialDays = Math.max(1, Math.min(365, Number(trialConfig?.config_value ?? 30) || 30));
        const trialEnds = new Date(Date.now() + trialDays * 86400000).toISOString();
        const { error: trialError } = await db.from("device_trials").insert({
          device_id: data.id, status: "active", started_at: new Date().toISOString(), ends_at: trialEnds,
        });
        if (trialError) {
          await db.from("devices").delete().eq("id", data.id);
          return fail("device_trial_create_failed", 500, trialError.message);
        }
        await audit("device_created_with_trial", "devices", data.id, { device_uid, trial_days: trialDays, trial_ends_at: trialEnds });
        return reply({ data: { ...data, trial: { status: "active", ends_at: trialEnds } } }, 201);
      }
      case "devices.update": {
        const denied = requireWrite(); if (denied) return denied;
        const id = String(payload.id ?? "");
        if (!id) return fail("device_id_required");
        const patch: Record<string, unknown> = {};
        for (const key of ["device_name","platform","manufacturer","model","os_version","app_version","status"]) {
          if (payload[key] !== undefined) patch[key] = payload[key];
        }
        if (patch.status && !["active","blocked","revoked"].includes(String(patch.status))) return fail("invalid_status");
        const { data, error } = await db.from("devices").update(patch).eq("id", id).select().single();
        if (error) return fail("device_update_failed", 400, error.message);
        await audit("device_updated", "devices", id, patch);
        return reply({ data });
      }
      case "devices.reset_token": {
        const denied = requireWrite(); if (denied) return denied;
        const id = String(payload.id ?? "");
        if (!id) return fail("device_id_required");
        const { data, error } = await db
          .from("devices")
          .update({ device_token_hash: null, device_token_issued_at: null })
          .eq("id", id)
          .select("id,device_uid,device_code")
          .maybeSingle();
        if (error) return fail("device_token_reset_failed", 400, error.message);
        if (!data) return fail("device_not_found", 404);
        await audit("device_token_reset", "devices", id, { device_uid: data.device_uid });
        return reply({ data, success: true });
      }
      case "devices.assign_server": {
        const denied = requireWrite(); if (denied) return denied;
        const deviceId = String(payload.device_id ?? "");
        const serverId = String(payload.server_id ?? "");
        if (!deviceId || !serverId) return fail("device_and_server_required");
        const { data, error } = await db.from("device_server_assignments").upsert({
          device_id: deviceId, server_id: serverId, assigned_by: user.id, assigned_at: new Date().toISOString(),
        }, { onConflict: "device_id,server_id", ignoreDuplicates: true }).select().single();
        if (error) return fail("server_assignment_failed", 400, error.message);
        await audit("server_assigned_to_device", "device_server_assignments", data.id, { device_id: deviceId, server_id: serverId });
        return reply({ data });
      }
      case "devices.unassign_server": {
        const denied = requireWrite(); if (denied) return denied;
        const deviceId = String(payload.device_id ?? "");
        const serverId = String(payload.server_id ?? "");
        if (!deviceId || !serverId) return fail("device_and_server_required");
        const { error } = await db.from("device_server_assignments")
          .delete().eq("device_id", deviceId).eq("server_id", serverId);
        if (error) return fail("server_unassignment_failed", 400, error.message);
        await audit("server_unassigned_from_device", "device_server_assignments", deviceId + ":" + serverId, {
          device_id: deviceId, server_id: serverId,
        });
        return reply({ success: true });
      }
      case "audio_sources.set": {
        const denied = requireWrite(); if (denied) return denied;
        const deviceId = String(payload.device_id ?? "");
        const m3uUrl = String(payload.m3u_url ?? "").trim();
        if (!deviceId) return fail("device_id_required");
        if (m3uUrl.length < 10 || m3uUrl.length > 4096 || !/^https?:\/\//i.test(m3uUrl)) {
          return fail("invalid_m3u_url");
        }
        const { data: device, error: deviceError } = await db.from("devices")
          .select("id,device_uid").eq("id", deviceId).maybeSingle();
        if (deviceError) return fail("device_lookup_failed", 500, deviceError.message);
        if (!device) return fail("device_not_found", 404);
        const { data, error } = await db.from("device_audio_sources").upsert({
          device_id: deviceId, m3u_url: m3uUrl, updated_at: new Date().toISOString(), updated_by: user.id,
        }, { onConflict: "device_id" }).select("device_id,updated_at").single();
        if (error) return fail("audio_source_save_failed", 400, error.message);
        await audit("device_audio_m3u_updated", "device_audio_sources", deviceId, {
          device_uid: device.device_uid, url_configured: true,
        });
        return reply({ data });
      }
      case "audio_sources.delete": {
        const denied = requireWrite(); if (denied) return denied;
        const deviceId = String(payload.device_id ?? "");
        if (!deviceId) return fail("device_id_required");
        const { error } = await db.from("device_audio_sources").delete().eq("device_id", deviceId);
        if (error) return fail("audio_source_delete_failed", 400, error.message);
        await audit("device_audio_m3u_removed", "device_audio_sources", deviceId);
        return reply({ success: true });
      }
      case "plans.list": {
        const { data, error } = await db.from("subscription_plans").select("*").order("duration_days");
        if (error) return fail("plans_query_failed", 500, error.message);
        return reply({ data });
      }
      case "plans.create": {
        const denied = requireWrite(); if (denied) return denied;
        const row = {
          code: String(payload.code ?? "").trim().toLowerCase(),
          name: String(payload.name ?? "").trim(),
          duration_days: Number(payload.duration_days),
          price_minor_units: payload.price_minor_units == null ? null : Number(payload.price_minor_units),
          currency_code: String(payload.currency_code ?? "USD").toUpperCase(),
          is_active: payload.is_active !== false,
        };
        const { data, error } = await db.from("subscription_plans").insert(row).select().single();
        if (error) return fail("plan_create_failed", 400, error.message);
        await audit("plan_created", "subscription_plans", data.id, { code: row.code });
        return reply({ data }, 201);
      }
      case "subscriptions.list": {
        const { data, error } = await db.from("subscriptions").select("*,devices(id,device_uid,device_code,device_name,platform),subscription_plans(id,code,name,duration_days)").order("created_at", { ascending: false }).limit(500);
        if (error) return fail("subscriptions_query_failed", 500, error.message);
        return reply({ data });
      }
      case "subscriptions.create": {
        const denied = requireWrite(); if (denied) return denied;
        const deviceId = String(payload.device_id ?? "");
        const planId = String(payload.plan_id ?? "");
        if (!deviceId || !planId) return fail("device_and_plan_required");
        const { data: plan, error: planError } = await db.from("subscription_plans").select("duration_days").eq("id", planId).eq("is_active", true).single();
        if (planError || !plan) return fail("active_plan_not_found", 400, planError?.message);
        const starts = payload.starts_at ? new Date(String(payload.starts_at)) : new Date();
        if (Number.isNaN(starts.getTime())) return fail("invalid_start_date");
        const ends = new Date(starts.getTime() + Number(plan.duration_days) * 86400000);
        const { data, error } = await db.from("subscriptions").insert({
          device_id: deviceId, plan_id: planId, status: "active",
          starts_at: starts.toISOString(), ends_at: ends.toISOString(),
          notes: payload.notes ? String(payload.notes).slice(0,1000) : null,
          created_by: user.id,
        }).select().single();
        if (error) return fail("subscription_create_failed", 400, error.message);
        await audit("subscription_created", "subscriptions", data.id, { device_id: deviceId, ends_at: ends.toISOString() });
        return reply({ data }, 201);
      }
      case "subscriptions.revoke": {
        const denied = requireWrite(); if (denied) return denied;
        const id = String(payload.id ?? "");
        if (!id) return fail("subscription_id_required");
        const { data, error } = await db.from("subscriptions").update({ status: "revoked" }).eq("id", id).select().single();
        if (error) return fail("subscription_revoke_failed", 400, error.message);
        await audit("subscription_revoked", "subscriptions", id);
        return reply({ data });
      }
      case "servers.list": {
        const { data, error } = await db.from("servers").select("id,name,server_url,region,priority,is_active,notes,created_at").order("priority");
        if (error) return fail("servers_query_failed", 500, error.message);
        return reply({ data });
      }
      case "servers.create": {
        const denied = requireWrite(); if (denied) return denied;
        const row = {
          name: String(payload.name ?? "").trim(),
          server_url: String(payload.server_url ?? "").trim(),
          region: payload.region ? String(payload.region).slice(0,80) : null,
          priority: Number(payload.priority ?? 100),
          is_active: payload.is_active !== false,
          notes: payload.notes ? String(payload.notes).slice(0,1000) : null,
          created_by: user.id,
        };
        const { data, error } = await db.from("servers").insert(row).select("id,name,server_url,region,priority,is_active,notes,created_at").single();
        if (error) return fail("server_create_failed", 400, error.message);
        await audit("server_created", "servers", data.id, { name: row.name });
        return reply({ data }, 201);
      }
      case "servers.update": {
        const denied = requireWrite(); if (denied) return denied;
        const id = String(payload.id ?? "");
        if (!id) return fail("server_id_required");
        const patch: Record<string, unknown> = {};
        for (const key of ["name","server_url","region","priority","is_active","notes"]) if (payload[key] !== undefined) patch[key] = payload[key];
        const { data, error } = await db.from("servers").update(patch).eq("id", id).select("id,name,server_url,region,priority,is_active,notes,created_at").single();
        if (error) return fail("server_update_failed", 400, error.message);
        await audit("server_updated", "servers", id, { changed_fields: Object.keys(patch) });
        return reply({ data });
      }
      case "themes.list": {
        const { data, error } = await db.from("app_themes").select("*").order("sort_order").order("created_at");
        if (error) return fail("themes_query_failed", 500, error.message);
        return reply({ data });
      }
      case "themes.create": {
        const denied = requireWrite(); if (denied) return denied;
        const name = String(payload.name ?? "").trim();
        const palette = payload.palette && typeof payload.palette === "object" ? payload.palette : {};
        if (name.length < 2 || name.length > 80) return fail("invalid_theme_name");
        const row = { name, palette, is_active: payload.is_active !== false, is_default: false, sort_order: Number(payload.sort_order ?? 100), created_by: user.id };
        const { data, error } = await db.from("app_themes").insert(row).select().single();
        if (error) return fail("theme_create_failed", 400, error.message);
        await audit("theme_created", "app_themes", data.id, { name });
        return reply({ data }, 201);
      }
      case "themes.update": {
        const denied = requireWrite(); if (denied) return denied;
        const id = String(payload.id ?? "");
        if (!id) return fail("theme_id_required");
        const patch: Record<string, unknown> = {};
        for (const key of ["name","palette","is_active","sort_order"]) if (payload[key] !== undefined) patch[key] = payload[key];
        if (patch.name !== undefined && (String(patch.name).trim().length < 2 || String(patch.name).trim().length > 80)) return fail("invalid_theme_name");
        patch.updated_at = new Date().toISOString();
        const { data, error } = await db.from("app_themes").update(patch).eq("id", id).select().single();
        if (error) return fail("theme_update_failed", 400, error.message);
        await audit("theme_updated", "app_themes", id, { changed_fields: Object.keys(patch) });
        return reply({ data });
      }
      case "themes.set_default": {
        const denied = requireWrite(); if (denied) return denied;
        const id = String(payload.id ?? "");
        if (!id) return fail("theme_id_required");
        const { data: target, error: targetError } = await db.from("app_themes").select("id,is_active").eq("id", id).single();
        if (targetError || !target || !target.is_active) return fail("active_theme_not_found", 400, targetError?.message);
        const { error: clearError } = await db.from("app_themes").update({ is_default: false }).eq("is_default", true);
        if (clearError) return fail("theme_default_clear_failed", 500, clearError.message);
        const { data, error } = await db.from("app_themes").update({ is_default: true, updated_at: new Date().toISOString() }).eq("id", id).select().single();
        if (error) return fail("theme_default_update_failed", 400, error.message);
        await audit("theme_set_default", "app_themes", id);
        return reply({ data });
      }
      case "messages.list": {
        const { data, error } = await db.from("app_messages").select("*,devices(id,device_uid,device_name)").order("created_at", { ascending: false }).limit(300);
        if (error) return fail("messages_query_failed", 500, error.message);
        return reply({ data });
      }
      case "messages.create": {
        const denied = requireWrite(); if (denied) return denied;
        const title = String(payload.title ?? "").trim();
        const messageBody = String(payload.body ?? "").trim();
        const targetType = payload.target_type === "device" ? "device" : "all";
        const targetDeviceId = targetType === "device" ? String(payload.target_device_id ?? "") : null;
        if (!title || title.length > 160 || !messageBody || messageBody.length > 5000) return fail("invalid_message_content");
        if (targetType === "device" && !targetDeviceId) return fail("target_device_required");
        const row = {
          title, body: messageBody,
          message_type: ["info","update","warning","success"].includes(String(payload.message_type)) ? payload.message_type : "info",
          target_type: targetType, target_device_id: targetDeviceId,
          is_published: payload.is_published !== false,
          publish_at: payload.publish_at ? new Date(String(payload.publish_at)).toISOString() : new Date().toISOString(),
          expires_at: payload.expires_at ? new Date(String(payload.expires_at)).toISOString() : null,
          created_by: user.id,
        };
        const { data, error } = await db.from("app_messages").insert(row).select().single();
        if (error) return fail("message_create_failed", 400, error.message);
        await audit("message_created", "app_messages", data.id, { target_type: targetType, target_device_id: targetDeviceId });
        return reply({ data }, 201);
      }
      case "messages.update": {
        const denied = requireWrite(); if (denied) return denied;
        const id = String(payload.id ?? "");
        if (!id) return fail("message_id_required");
        const patch: Record<string, unknown> = {};
        for (const key of ["title","body","message_type","target_type","target_device_id","is_published","publish_at","expires_at"]) {
          if (payload[key] !== undefined) patch[key] = payload[key];
        }
        const { data, error } = await db.from("app_messages").update(patch).eq("id", id).select().single();
        if (error) return fail("message_update_failed", 400, error.message);
        await audit("message_updated", "app_messages", id, { changed_fields: Object.keys(patch) });
        return reply({ data });
      }
      case "messages.delete": {
        const denied = requireWrite(); if (denied) return denied;
        const id = String(payload.id ?? "");
        if (!id) return fail("message_id_required");
        const { error } = await db.from("app_messages").delete().eq("id", id);
        if (error) return fail("message_delete_failed", 400, error.message);
        await audit("message_deleted", "app_messages", id);
        return reply({ success: true });
      }
      case "releases.list": {
        const { data, error } = await db.from("app_releases")
          .select("*,app_release_targets(device_id,devices(device_uid,device_name,model))")
          .order("created_at", { ascending: false }).limit(200);
        if (error) return fail("releases_query_failed", 500, error.message);
        return reply({ data: data ?? [] });
      }
      case "releases.create": {
        if (role !== "owner" && role !== "admin") return fail("release_admin_required", 403);
        const versionName = String(payload.version_name ?? "").trim();
        const versionCode = Number(payload.version_code);
        const channel = String(payload.channel ?? "stable");
        const apkUrl = String(payload.apk_url ?? "").trim();
        const releaseUrl = String(payload.release_url ?? "").trim();
        const sha256 = String(payload.sha256 ?? "").trim().toLowerCase();
        const targetPlatform = String(payload.target_platform ?? "all");
        const updatePolicy = String(payload.update_policy ?? "optional");
        const targetAbis = Array.isArray(payload.target_abis) ? payload.target_abis.map(String) : ["all"];
        const targetDeviceIds = Array.isArray(payload.target_device_ids)
          ? [...new Set(payload.target_device_ids.map(String))] : [];
        if (!versionName || versionName.length > 40 || !Number.isSafeInteger(versionCode) || versionCode <= 0) return fail("invalid_release_version");
        if (!["stable","beta"].includes(channel)) return fail("invalid_release_channel");
        if (!/^https:\/\//i.test(apkUrl) || apkUrl.length > 2048 || !/^https:\/\//i.test(releaseUrl) || releaseUrl.length > 2048) return fail("invalid_release_url");
        if (!/^[0-9a-f]{64}$/.test(sha256)) return fail("invalid_release_sha256");
        if (!["all","android","android_tv"].includes(targetPlatform)) return fail("invalid_target_platform");
        if (!["optional","mandatory"].includes(updatePolicy)) return fail("invalid_update_policy");
        const allowedAbis = ["all","armeabi-v7a","arm64-v8a","x86","x86_64"];
        if (!targetAbis.length || targetAbis.some(a => !allowedAbis.includes(a)) || (targetAbis.includes("all") && targetAbis.length !== 1)) return fail("invalid_target_abis");
        if (targetDeviceIds.length > 500) return fail("too_many_target_devices");
        const row = {
          version_name: versionName, version_code: versionCode, channel,
          apk_url: apkUrl, release_url: releaseUrl, sha256,
          apk_size_bytes: payload.apk_size_bytes == null ? null : Number(payload.apk_size_bytes),
          release_notes: String(payload.release_notes ?? "").slice(0,12000),
          update_policy: updatePolicy, target_platform: targetPlatform, target_abis: targetAbis,
          min_supported_version_code: Math.max(0, Number(payload.min_supported_version_code ?? 0) || 0),
          status: "draft", created_by: user.id,
        };
        if (row.apk_size_bytes !== null && (!Number.isSafeInteger(row.apk_size_bytes) || row.apk_size_bytes <= 0)) return fail("invalid_apk_size");
        const { data, error } = await db.from("app_releases").insert(row).select().single();
        if (error) return fail("release_create_failed", 400, error.message);
        if (targetDeviceIds.length) {
          const { error: targetError } = await db.from("app_release_targets")
            .insert(targetDeviceIds.map(device_id => ({ release_id: data.id, device_id })));
          if (targetError) {
            await db.from("app_releases").delete().eq("id", data.id);
            return fail("release_targets_create_failed", 400, targetError.message);
          }
        }
        await audit("app_release_created", "app_releases", data.id, {
          version_name: versionName, version_code: versionCode, channel,
          target_device_count: targetDeviceIds.length,
        });
        return reply({ data: { ...data, target_device_ids: targetDeviceIds } }, 201);
      }
      case "releases.update": {
        if (role !== "owner" && role !== "admin") return fail("release_admin_required", 403);
        const id = String(payload.id ?? "");
        if (!id) return fail("release_id_required");
        const { data: current, error: currentError } = await db.from("app_releases")
          .select("id,status").eq("id", id).maybeSingle();
        if (currentError) return fail("release_lookup_failed", 500, currentError.message);
        if (!current) return fail("release_not_found", 404);
        if (current.status !== "draft") return fail("only_draft_releases_editable", 409);
        const patch: Record<string, unknown> = {};
        if (payload.version_name !== undefined) patch.version_name = String(payload.version_name).trim();
        if (payload.version_code !== undefined) {
          const code = Number(payload.version_code);
          if (!Number.isSafeInteger(code) || code <= 0) return fail("invalid_release_version_code");
          patch.version_code = code;
        }
        for (const key of ["apk_url","release_url","release_notes","channel","update_policy","target_platform","target_abis","min_supported_version_code","apk_size_bytes"]) {
          if (payload[key] !== undefined) patch[key] = payload[key];
        }
        if (patch.apk_url !== undefined && !/^https:\/\//i.test(String(patch.apk_url))) return fail("invalid_apk_url");
        if (patch.release_url !== undefined && !/^https:\/\//i.test(String(patch.release_url))) return fail("invalid_release_url");
        if (patch.release_notes !== undefined) patch.release_notes = String(patch.release_notes).slice(0,12000);
        patch.updated_at = new Date().toISOString();
        const { data, error } = await db.from("app_releases").update(patch).eq("id", id).select().single();
        if (error) return fail("release_update_failed", 400, error.message);
        if (Array.isArray(payload.target_device_ids)) {
          const ids = [...new Set(payload.target_device_ids.map(String))];
          if (ids.length > 500) return fail("too_many_target_devices");
          const { error: clearError } = await db.from("app_release_targets").delete().eq("release_id", id);
          if (clearError) return fail("release_targets_clear_failed", 500, clearError.message);
          if (ids.length) {
            const { error: targetError } = await db.from("app_release_targets").insert(ids.map(device_id => ({ release_id: id, device_id })));
            if (targetError) return fail("release_targets_update_failed", 400, targetError.message);
          }
        }
        await audit("app_release_updated", "app_releases", id, { changed_fields: Object.keys(patch) });
        return reply({ data });
      }
      case "releases.publish": {
        if (role !== "owner" && role !== "admin") return fail("release_admin_required", 403);
        const id = String(payload.id ?? "");
        if (!id) return fail("release_id_required");
        const { data: current, error: currentError } = await db.from("app_releases")
          .select("id,status,version_name,version_code").eq("id", id).maybeSingle();
        if (currentError) return fail("release_lookup_failed", 500, currentError.message);
        if (!current) return fail("release_not_found", 404);
        if (current.status !== "draft") return fail("only_draft_releases_publishable", 409);
        const now = new Date().toISOString();
        const { data, error } = await db.from("app_releases")
          .update({ status: "published", published_at: now, updated_at: now })
          .eq("id", id).select().single();
        if (error) return fail("release_publish_failed", 400, error.message);
        await audit("app_release_published", "app_releases", id, {
          version_name: current.version_name, version_code: current.version_code,
        });
        return reply({ data });
      }
      case "releases.disable": {
        if (role !== "owner" && role !== "admin") return fail("release_admin_required", 403);
        const id = String(payload.id ?? "");
        if (!id) return fail("release_id_required");
        const { data, error } = await db.from("app_releases")
          .update({ status: "disabled", updated_at: new Date().toISOString() })
          .eq("id", id).neq("status", "disabled").select().maybeSingle();
        if (error) return fail("release_disable_failed", 400, error.message);
        if (!data) return fail("release_not_found_or_already_disabled", 404);
        await audit("app_release_disabled", "app_releases", id, {
          version_name: data.version_name, version_code: data.version_code,
        });
        return reply({ data });
      }
      case "sonix_addons.get": {
        const row = await ensureSonixAddonRow(db);
        return reply({ data: formatSonixAddonRow(row) });
      }
      case "sonix_addons.set_url": {
        const denied = requireWrite(); if (denied) return denied;
        const normalizedUrl = normalizeSonixManifestUrl(payload.manifest_url);
        if (!normalizedUrl) return fail("invalid_sonix_addon_manifest_url");
        const current = await ensureSonixAddonRow(db);
        const nextEnabled = payload.is_enabled !== undefined
          ? Boolean(payload.is_enabled)
          : Boolean(current.is_enabled);
        const { data, error } = await db
          .from("sonix_addon_settings")
          .update({
            manifest_url: normalizedUrl,
            is_enabled: nextEnabled,
            is_cleared: false,
            updated_by: user.id,
          })
          .eq("id", SONIX_ADDON_ROW_ID)
          .select("*")
          .single();
        if (error) return fail("sonix_addons_url_save_failed", 400, error.message);
        await audit("sonix_addons_url_updated", "sonix_addon_settings", SONIX_ADDON_ROW_ID, {
          manifest_url: normalizedUrl,
          is_enabled: nextEnabled,
          revision: data.revision,
        });
        return reply({ data: formatSonixAddonRow(data) });
      }
      case "sonix_addons.set_enabled": {
        const denied = requireWrite(); if (denied) return denied;
        const nextEnabled = Boolean(payload.is_enabled);
        const current = await ensureSonixAddonRow(db);
        if (nextEnabled && (Boolean(current.is_cleared) || !current.manifest_url)) {
          return fail("sonix_addon_url_required", 400, "يجب إدخال رابط Manifest صالح قبل تفعيل الإضافة.");
        }
        const { data, error } = await db
          .from("sonix_addon_settings")
          .update({
            is_enabled: nextEnabled,
            is_cleared: false,
            updated_by: user.id,
          })
          .eq("id", SONIX_ADDON_ROW_ID)
          .select("*")
          .single();
        if (error) return fail("sonix_addons_toggle_failed", 400, error.message);
        await audit(nextEnabled ? "sonix_addons_enabled" : "sonix_addons_disabled", "sonix_addon_settings", SONIX_ADDON_ROW_ID, {
          is_enabled: nextEnabled,
          revision: data.revision,
        });
        return reply({ data: formatSonixAddonRow(data) });
      }
      case "sonix_addons.clear": {
        const denied = requireWrite(); if (denied) return denied;
        await ensureSonixAddonRow(db);
        const { data, error } = await db
          .from("sonix_addon_settings")
          .update({
            manifest_url: null,
            is_enabled: false,
            is_cleared: true,
            updated_by: user.id,
          })
          .eq("id", SONIX_ADDON_ROW_ID)
          .select("*")
          .single();
        if (error) return fail("sonix_addons_clear_failed", 400, error.message);
        await audit("sonix_addons_cleared", "sonix_addon_settings", SONIX_ADDON_ROW_ID, {
          revision: data.revision,
        });
        return reply({ data: formatSonixAddonRow(data) });
      }
      case "sonix_addons.set_channel_order": {
        const denied = requireWrite(); if (denied) return denied;
        const parsedOrder = sanitizeChannelOrderList(payload.channel_order);
        if (!parsedOrder.ok) return fail(parsedOrder.invalid ?? "invalid_channel_order");
        await ensureSonixAddonRow(db);
        const { data, error } = await db
          .from("sonix_addon_settings")
          .update({
            channel_order: parsedOrder.list,
            updated_by: user.id,
          })
          .eq("id", SONIX_ADDON_ROW_ID)
          .select("*")
          .single();
        if (error) return fail("sonix_addons_order_save_failed", 400, error.message);
        await audit("sonix_addons_channel_order_updated", "sonix_addon_settings", SONIX_ADDON_ROW_ID, {
          count: parsedOrder.list.length,
          revision: data.revision,
        });
        return reply({ data: formatSonixAddonRow(data) });
      }
      case "sonix_addons.fetch_channels": {
        const current = await ensureSonixAddonRow(db);
        const targetUrl = payload.manifest_url
          ? normalizeSonixManifestUrl(payload.manifest_url)
          : (current.is_cleared ? null : normalizeSonixManifestUrl(current.manifest_url));
        if (!targetUrl) return fail("sonix_addon_url_required", 400, "لا يوجد رابط Manifest مضبوط لجلب القنوات منه.");
        if (!isSafePublicAddonUrl(targetUrl)) return fail("unsafe_manifest_url");
        const abortCtrl = new AbortController();
        const timer = setTimeout(() => abortCtrl.abort(), 12000);
        try {
          const manifestResp = await fetch(targetUrl, { signal: abortCtrl.signal });
          if (!manifestResp.ok) return fail("manifest_fetch_failed", 502, `HTTP ${manifestResp.status}`);
          const manifestJson = await manifestResp.json();
          const catalogs = Array.isArray(manifestJson?.catalogs) ? manifestJson.catalogs : [];
          const tvCatalogs = catalogs.filter((c: Record<string, unknown>) =>
            String(c?.type ?? "").toLowerCase() === "tv" &&
            !(Array.isArray(c?.extra) && c.extra.some((e: Record<string, unknown>) => e?.name === "search" && e?.isRequired === true))
          );
          // The legacy vavoo_tv_ar catalog may expose a reduced/aliased set of
          // meta names. The app can see the full Arabic channel names in the
          // home catalog, so inspect the Arabic TV catalogs and use the one
          // that actually returns the richest set of supported audio channels.
          const arabicCatalogs = tvCatalogs
            .filter((c: Record<string, unknown>) => {
              const id = String(c?.id ?? "").toLowerCase();
              const name = String(c?.name ?? "");
              return id === "vavoo_tv_home_ar" || id === "vavoo_tv_ar" ||
                id.endsWith("_ar") || /arab|عرب/i.test(name);
            })
            .sort((a: Record<string, unknown>, b: Record<string, unknown>) => {
              const rank = (c: Record<string, unknown>) => {
                const id = String(c?.id ?? "").toLowerCase();
                return id === "vavoo_tv_home_ar" ? 0 : id === "vavoo_tv_ar" ? 1 : 2;
              };
              return rank(a) - rank(b);
            })
            .slice(0, 5);
          if (!arabicCatalogs.length) return fail("arabia_catalog_not_found", 404);
          const baseUrl = targetUrl.replace(/\\/manifest\\.json(?:\\?.*)?$/i, "").replace(/\\/+$/, "");
          const catalogResults = await Promise.all(arabicCatalogs.map(async (catalog: Record<string, unknown>) => {
            const catalogId = String(catalog.id ?? "");
            const catUrl = `${baseUrl}/catalog/${encodeURIComponent(String(catalog.type || "tv"))}/${encodeURIComponent(catalogId)}.json`;
            if (!isSafePublicAddonUrl(catUrl)) return null;
            try {
              const catResp = await fetch(catUrl, { signal: abortCtrl.signal });
              if (!catResp.ok) return null;
              const catJson = await catResp.json();
              const metas = Array.isArray(catJson?.metas) ? catJson.metas : [];
              const seenNames = new Set<string>();
              const channels: Array<{ id: string; name: string; brand: "bein_sports" | "alwan" }> = [];
              for (const meta of metas) {
                // Keep the addon's original meta.name verbatim. Do not replace
                // it with a brand label, category, generated title, or index.
                const name = String(meta?.name ?? "").trim();
                if (!name) continue;
                const genres = Array.isArray(meta?.genres)
                  ? meta.genres.map(String)
                  : (Array.isArray(meta?.genre) ? meta.genre.map(String) : []);
                const brand = classifySonixAddonAudioBrand(name, genres);
                if (!brand) continue;
                const key = normalizeAddonText(name);
                if (seenNames.has(key)) continue;
                seenNames.add(key);
                channels.push({ id: String(meta?.id ?? name), name, brand });
              }
              return {
                catalog_id: catalogId,
                catalog_name: String(catalog.name ?? catalogId),
                channels
              };
            } catch {
              return null;
            }
          }));
          const usableResults = catalogResults.filter((x): x is NonNullable<typeof x> => x !== null);
          if (!usableResults.length) return fail("catalog_fetch_failed", 502);
          usableResults.sort((a, b) => b.channels.length - a.channels.length);
          const selectedCatalog = usableResults[0];
          if (!selectedCatalog.channels.length) return fail("audio_channels_not_found", 404);
          return reply({
            data: {
              channels: selectedCatalog.channels,
              catalog_name: selectedCatalog.catalog_name,
              catalog_id: selectedCatalog.catalog_id
            }
          });
        } finally {
          clearTimeout(timer);
        }
      }
      case "activity.list": {
        const { data, error } = await db.from("audit_logs").select("*").order("created_at", { ascending: false }).limit(100);
        if (error) return fail("activity_query_failed", 500, error.message);
        return reply({ data });
      }
      default: return fail("unknown_action", 404);
    }
  } catch (error) {
    console.error("admin_api_error", error);
    return fail("internal_error", 500, error instanceof Error ? error.message : "unknown");
  }
});
