/**
 * Label Flow — Cloudflare R2 History Broker Worker
 *
 * Security model:
 * - Zero R2 access keys exist in React frontend or local office Python backends.
 * - Worker talks to R2 exclusively through the native `LABEL_BUCKET` binding.
 * - Users authenticate once with `POST /auth/session` (verified against Supabase
 *   `auth_users`) and receive a stateless HMAC-SHA256 session token bound to
 *   their allowed `gudang_id` list.
 * - File downloads issue short-lived (5-minute) single-object signed URLs so the
 *   session token never appears in browser URLs or history logs.
 */

type FileKind = "excel" | "pdf_original" | "pdf_result" | "packing_list";

interface SessionClaims {
  sub: string;
  role: string;
  tenant_id: string;
  allowed_warehouses: string[];
  iat: number;
  exp: number;
}

interface ManifestFile {
  kind: FileKind;
  key: string;
  filename: string;
  content_type: string;
  size: number;
}

interface BatchManifest {
  history_id: string;
  gudang_id: string;
  batch_date: string;
  uploaded_by: string;
  tenant_id: string;
  created_at: string;
  files: ManifestFile[];
}

interface WorkerSecrets {
  AUTH_TOKEN_SECRET?: string;
  SUPABASE_KEY?: string;
}

type BrokerEnv = Env & WorkerSecrets;

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DOWNLOAD_URL_TTL_MS = 5 * 60 * 1000; // 5 minutes
const RETENTION_DAYS = 90;
const MAX_UPLOAD_BYTES = 99 * 1024 * 1024; // 99 MB safety cap under 100 MB Worker body limit

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function isOriginAllowed(origin: string | null, allowedCsv: string): boolean {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (
      (u.protocol === "http:" || u.protocol === "https:") &&
      (u.hostname === "localhost" || u.hostname === "127.0.0.1")
    ) {
      return true;
    }
    if (
      u.protocol === "https:" &&
      (u.hostname === "labelflow.my.id" ||
        u.hostname.endsWith(".labelflow.my.id") ||
        u.hostname.endsWith(".web.app") ||
        u.hostname.endsWith(".firebaseapp.com") ||
        u.hostname.endsWith(".pages.dev"))
    ) {
      return true;
    }
  } catch {
    return false;
  }
  const allowed = allowedCsv
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return allowed.includes(origin);
}

function corsHeaders(request: Request, env: BrokerEnv): Record<string, string> {
  const origin = request.headers.get("Origin");
  const allowed = isOriginAllowed(origin, env.ALLOWED_ORIGINS || "");
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-History-Id, X-Gudang-Id, X-Batch-Date, X-File-Kind, X-Filename, X-File-Index",
    "Access-Control-Expose-Headers": "Content-Disposition, Content-Length",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  // Hanya kirim ACAO untuk origin yang benar-benar diizinkan. Mengirim origin
  // asing sebagai fallback membuat browser menolak dengan pesan yang menyesatkan
  // ("header has a value that is not equal to the supplied origin") padahal
  // masalah sebenarnya origin tidak terdaftar di ALLOWED_ORIGINS.
  if (allowed && origin) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function jsonResponse(
  data: unknown,
  status: number,
  request: Request,
  env: BrokerEnv
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(request, env),
    },
  });
}

function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < arr.length; i++) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

async function signString(value: string, secret: string): Promise<string> {
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return toBase64Url(sig);
}

async function timingSafeStringMatch(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(hashA, hashB);
}

async function verifySignedToken<T>(token: string, secret: string): Promise<T | null> {
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  try {
    const expectedSig = await signString(payloadB64, secret);
    const matches = await timingSafeStringMatch(sigB64, expectedSig);
    if (!matches) return null;
    const payloadJson = decoder.decode(fromBase64Url(payloadB64));
    return JSON.parse(payloadJson) as T;
  } catch {
    return null;
  }
}

async function createSessionToken(claims: SessionClaims, secret: string): Promise<string> {
  const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(claims)));
  const sigB64 = await signString(payloadB64, secret);
  return `${payloadB64}.${sigB64}`;
}

function sanitizeSegment(input: string, fallback = "file"): string {
  const cleaned = input
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
    .replace(/\.\.+/g, "_")
    .trim();
  return cleaned || fallback;
}

function sanitizeUuid(input: string | null | undefined): string | null {
  if (!input) return null;
  const trimmed = input.trim().toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(trimmed)
    ? trimmed
    : null;
}

function formatJakartaDate(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function sanitizeDate(input: string | null | undefined): string {
  if (input) {
    const trimmed = input.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return formatJakartaDate(parsed);
    }
  }
  return formatJakartaDate(new Date());
}

function getCandidateDates(primaryDate: string): string[] {
  const candidates = [primaryDate];
  const parsed = new Date(`${primaryDate}T00:00:00Z`);
  if (!Number.isNaN(parsed.getTime())) {
    const prevDate = new Date(parsed.getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    if (prevDate !== primaryDate) {
      candidates.push(prevDate);
    }
  }
  return candidates;
}

function assertWarehouseAllowed(claims: SessionClaims, gudangId: string): boolean {
  if (claims.role === "developer" || claims.sub.toLowerCase() === "developer") {
    return true;
  }
  const target = gudangId.toLowerCase();
  return claims.allowed_warehouses.some((w) => w.toLowerCase() === target);
}

function buildObjectKey(
  gudangId: string,
  batchDate: string,
  historyId: string,
  kind: FileKind,
  filename: string,
  fileIndex = 0
): string {
  const safeName = sanitizeSegment(filename, "file");
  const base = `${gudangId}/${batchDate}/${historyId}`;
  switch (kind) {
    case "excel":
      return `${base}/excel_original/${safeName}`;
    case "pdf_original":
      return `${base}/pdf_original/${fileIndex}_${safeName}`;
    case "pdf_result":
      return `${base}/pdf_hasil/${safeName}`;
    case "packing_list":
      return `${base}/packing_list/${safeName}`;
  }
}

function getSupabaseHeaders(env: BrokerEnv): Record<string, string> {
  const key = env.SUPABASE_KEY || "";
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
}

async function authenticateRequest(
  request: Request,
  env: BrokerEnv
): Promise<SessionClaims | null> {
  const secret = env.AUTH_TOKEN_SECRET;
  if (!secret) return null;
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  const token = auth.slice(7).trim();
  const claims = await verifySignedToken<SessionClaims>(token, secret);
  if (!claims || typeof claims.exp !== "number" || Date.now() > claims.exp) {
    return null;
  }
  return claims;
}

async function handleAuthSession(request: Request, env: BrokerEnv): Promise<Response> {
  if (!env.AUTH_TOKEN_SECRET || !env.SUPABASE_KEY) {
    console.error(JSON.stringify({ message: "worker_secrets_missing" }));
    return jsonResponse({ error: "Server configuration incomplete" }, 500, request, env);
  }

  let body: { username?: string; password?: string };
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400, request, env);
  }

  const rawUsername = (body.username || "").trim().toLowerCase();
  const password = body.password || "";
  if (!rawUsername || !password) {
    return jsonResponse({ error: "Username dan kata sandi wajib diisi" }, 400, request, env);
  }

  const withDomain = rawUsername.includes("@") ? rawUsername : `${rawUsername}@labelflow.com`;
  const withoutDomain = rawUsername.replace("@labelflow.com", "");
  const filterOr = `or=(username.eq.${encodeURIComponent(rawUsername)},username.eq.${encodeURIComponent(withDomain)},username.eq.${encodeURIComponent(withoutDomain)})`;

  const userRes = await fetch(
    `${env.SUPABASE_URL}/rest/v1/auth_users?${filterOr}&select=username,password,role,status,parent_account,assigned_warehouses`,
    { headers: getSupabaseHeaders(env) }
  );
  if (!userRes.ok) {
    console.error(JSON.stringify({ message: "supabase_auth_lookup_failed", status: userRes.status }));
    return jsonResponse({ error: "Gagal memverifikasi akun" }, 502, request, env);
  }

  const users = (await userRes.json()) as Array<{
    username: string;
    password: string;
    role?: string;
    status?: string;
    parent_account?: string | null;
    assigned_warehouses?: string[] | null;
  }>;

  const userRow = users[0];
  if (!userRow || !(await timingSafeStringMatch(password, String(userRow.password || "")))) {
    return jsonResponse({ error: "Username atau kata sandi tidak valid" }, 401, request, env);
  }

  if (userRow.status && userRow.status.toLowerCase() === "nonaktif") {
    return jsonResponse({ error: "Akun dinonaktifkan" }, 403, request, env);
  }

  const role = (userRow.role || "staff").toLowerCase();
  let allowedWarehouses = Array.isArray(userRow.assigned_warehouses)
    ? userRow.assigned_warehouses.filter((w): w is string => typeof w === "string" && w.length > 0)
    : [];

  if (allowedWarehouses.length === 0 && userRow.parent_account) {
    const parentRes = await fetch(
      `${env.SUPABASE_URL}/rest/v1/auth_users?username=eq.${encodeURIComponent(userRow.parent_account.toLowerCase())}&select=assigned_warehouses`,
      { headers: getSupabaseHeaders(env) }
    );
    if (parentRes.ok) {
      const parents = (await parentRes.json()) as Array<{ assigned_warehouses?: string[] | null }>;
      if (parents[0] && Array.isArray(parents[0].assigned_warehouses)) {
        allowedWarehouses = parents[0].assigned_warehouses.filter(
          (w): w is string => typeof w === "string" && w.length > 0
        );
      }
    }
  }

  const tenantId =
    role === "staff" && userRow.parent_account ? userRow.parent_account : userRow.username;
  const now = Date.now();
  const claims: SessionClaims = {
    sub: userRow.username,
    role,
    tenant_id: tenantId,
    allowed_warehouses: allowedWarehouses,
    iat: now,
    exp: now + SESSION_TTL_MS,
  };

  const token = await createSessionToken(claims, env.AUTH_TOKEN_SECRET);
  return jsonResponse(
    {
      token,
      expires_at: new Date(claims.exp).toISOString(),
      user: {
        username: userRow.username,
        role,
        tenant_id: tenantId,
        allowed_warehouses: allowedWarehouses,
      },
    },
    200,
    request,
    env
  );
}

async function handleUpload(request: Request, env: BrokerEnv): Promise<Response> {
  const claims = await authenticateRequest(request, env);
  if (!claims) {
    return jsonResponse({ error: "Unauthorized" }, 401, request, env);
  }

  const url = new URL(request.url);
  const historyId = sanitizeUuid(
    request.headers.get("X-History-Id") || url.searchParams.get("history_id")
  );
  const gudangId = sanitizeUuid(
    request.headers.get("X-Gudang-Id") || url.searchParams.get("gudang_id")
  );
  const batchDate = sanitizeDate(
    request.headers.get("X-Batch-Date") || url.searchParams.get("batch_date")
  );
  const kind = (request.headers.get("X-File-Kind") || url.searchParams.get("kind") || "") as FileKind;
  const rawFilename = decodeURIComponent(
    request.headers.get("X-Filename") || url.searchParams.get("filename") || "file"
  );
  const fileIndex = Number.parseInt(
    request.headers.get("X-File-Index") || url.searchParams.get("file_index") || "0",
    10
  ) || 0;

  if (!historyId || !gudangId) {
    return jsonResponse({ error: "history_id dan gudang_id valid wajib disertakan" }, 400, request, env);
  }
  if (!["excel", "pdf_original", "pdf_result", "packing_list"].includes(kind)) {
    return jsonResponse({ error: "kind file tidak valid" }, 400, request, env);
  }
  if (!assertWarehouseAllowed(claims, gudangId)) {
    return jsonResponse({ error: "Akses gudang ditolak" }, 403, request, env);
  }
  if (!request.body) {
    return jsonResponse({ error: "Request body kosong" }, 400, request, env);
  }

  const contentLengthHeader = request.headers.get("Content-Length");
  const contentLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : 0;
  if (!Number.isFinite(contentLength) || contentLength <= 0 || contentLength > MAX_UPLOAD_BYTES) {
    return jsonResponse(
      { error: "Content-Length tidak valid atau melebihi batas 99 MB" },
      400,
      request,
      env
    );
  }

  const safeFilename = sanitizeSegment(rawFilename, "file");
  const objectKey = buildObjectKey(gudangId, batchDate, historyId, kind, safeFilename, fileIndex);
  const contentType = request.headers.get("Content-Type") || "application/octet-stream";

  // Stream directly through FixedLengthStream so large PDFs never buffer in Worker memory
  const bodyStream = request.body.pipeThrough(new FixedLengthStream(contentLength));
  await env.LABEL_BUCKET.put(objectKey, bodyStream, {
    httpMetadata: {
      contentType,
      contentDisposition:
        contentType === "application/pdf"
          ? `inline; filename="${safeFilename}"`
          : `attachment; filename="${safeFilename}"`,
    },
    customMetadata: {
      history_id: historyId,
      gudang_id: gudangId,
      tenant_id: claims.tenant_id,
      uploaded_by: claims.sub,
      kind,
      original_filename: safeFilename,
    },
  });

  return jsonResponse(
    {
      ok: true,
      key: objectKey,
      kind,
      filename: safeFilename,
      content_type: contentType,
      size: contentLength,
    },
    200,
    request,
    env
  );
}

async function handleFinalizeBatch(
  request: Request,
  env: BrokerEnv,
  ctx: ExecutionContext
): Promise<Response> {
  const claims = await authenticateRequest(request, env);
  if (!claims) {
    return jsonResponse({ error: "Unauthorized" }, 401, request, env);
  }

  let body: {
    history_id?: string;
    gudang_id?: string;
    batch_date?: string;
    files?: ManifestFile[];
  };
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400, request, env);
  }

  const historyId = sanitizeUuid(body.history_id);
  const gudangId = sanitizeUuid(body.gudang_id);
  const batchDate = sanitizeDate(body.batch_date);
  const files = Array.isArray(body.files) ? body.files : [];

  if (!historyId || !gudangId) {
    return jsonResponse({ error: "history_id dan gudang_id valid wajib diisi" }, 400, request, env);
  }
  if (!assertWarehouseAllowed(claims, gudangId)) {
    return jsonResponse({ error: "Akses gudang ditolak" }, 403, request, env);
  }

  const expectedPrefix = `${gudangId}/${batchDate}/${historyId}/`;
  const validFiles = files.filter(
    (f) => typeof f.key === "string" && f.key.startsWith(expectedPrefix)
  );

  const manifest: BatchManifest = {
    history_id: historyId,
    gudang_id: gudangId,
    batch_date: batchDate,
    uploaded_by: claims.sub,
    tenant_id: claims.tenant_id,
    created_at: new Date().toISOString(),
    files: validFiles,
  };

  const manifestKey = `${expectedPrefix}manifest.json`;
  await env.LABEL_BUCKET.put(manifestKey, JSON.stringify(manifest), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });

  // Optionally sync r2_files metadata to Supabase if columns exist (non-blocking)
  if (env.SUPABASE_KEY) {
    ctx.waitUntil(
      fetch(
        `${env.SUPABASE_URL}/rest/v1/label_process_history?id=eq.${encodeURIComponent(historyId)}`,
        {
          method: "PATCH",
          headers: {
            ...getSupabaseHeaders(env),
            Prefer: "return=minimal",
          },
          body: JSON.stringify({
            r2_files: {
              manifest_key: manifestKey,
              gudang_id: gudangId,
              batch_date: batchDate,
              files: validFiles,
            },
            r2_status: validFiles.length >= 4 ? "ready" : "partial",
          }),
        }
      )
        .then(async (res) => {
          if (!res.ok) {
            const detail = await res.text().catch(() => "");
            console.error(
              `[finalize] PATCH label_process_history ${historyId} gagal: HTTP ${res.status} ${detail.slice(0, 300)}`
            );
          }
        })
        .catch((err) => {
          console.error(`[finalize] PATCH label_process_history ${historyId} error jaringan:`, err);
        })
    );
  } else {
    console.error("[finalize] SUPABASE_KEY tidak terpasang, r2_files/r2_status tidak disimpan");
  }

  return jsonResponse(
    {
      ok: true,
      manifest_key: manifestKey,
      count: validFiles.length,
    },
    200,
    request,
    env
  );
}

async function createSignedFileUrl(
  origin: string,
  key: string,
  filename: string,
  inline: boolean,
  secret: string
): Promise<string> {
  const exp = Date.now() + DOWNLOAD_URL_TTL_MS;
  const inlineFlag = inline ? "1" : "0";
  const payload = `${key}|${filename}|${inlineFlag}|${exp}`;
  const sig = await signString(payload, secret);
  const params = new URLSearchParams({
    key,
    name: filename,
    inline: inlineFlag,
    exp: String(exp),
    sig,
  });
  return `${origin}/file?${params.toString()}`;
}

async function handleDownloadLink(request: Request, env: BrokerEnv): Promise<Response> {
  const claims = await authenticateRequest(request, env);
  if (!claims || !env.AUTH_TOKEN_SECRET) {
    return jsonResponse({ error: "Unauthorized" }, 401, request, env);
  }

  let body: {
    history_id?: string;
    gudang_id?: string;
    batch_date?: string;
    type?: "excel" | "pdf-original" | "pdf-result" | "packing-list";
    excel_filename?: string;
    pdf_filenames?: string[];
  };
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400, request, env);
  }

  const historyId = sanitizeUuid(body.history_id);
  const batchDate = sanitizeDate(body.batch_date);
  const reqType = body.type;
  if (!historyId || !reqType) {
    return jsonResponse({ error: "history_id dan type wajib diisi" }, 400, request, env);
  }

  const candidateWarehouses: string[] = [];
  const requestedGid = sanitizeUuid(body.gudang_id);
  if (requestedGid) {
    if (!assertWarehouseAllowed(claims, requestedGid)) {
      return jsonResponse({ error: "Akses gudang ditolak" }, 403, request, env);
    }
    candidateWarehouses.push(requestedGid);
  } else {
    candidateWarehouses.push(...claims.allowed_warehouses);
  }

  if (candidateWarehouses.length === 0) {
    return jsonResponse({ error: "gudang_id tidak ditemukan" }, 400, request, env);
  }

  const origin = new URL(request.url).origin;
  const kindMap: Record<NonNullable<typeof body.type>, FileKind> = {
    excel: "excel",
    "pdf-original": "pdf_original",
    "pdf-result": "pdf_result",
    "packing-list": "packing_list",
  };
  const targetKind = kindMap[reqType];

  const candidateDates = getCandidateDates(batchDate);
  for (const dateFolder of candidateDates) {
    for (const gid of candidateWarehouses) {
      const prefix = `${gid}/${dateFolder}/${historyId}/`;
      const manifestObj = await env.LABEL_BUCKET.get(`${prefix}manifest.json`);

      if (manifestObj) {
        const manifest = (await manifestObj.json()) as BatchManifest;
        const matched = manifest.files.filter((f) => f.kind === targetKind);
        if (matched.length > 0) {
          const urls = await Promise.all(
            matched.map(async (f) => ({
              key: f.key,
              filename: f.filename,
              url: await createSignedFileUrl(
                origin,
                f.key,
                f.filename,
                f.content_type === "application/pdf",
                env.AUTH_TOKEN_SECRET!
              ),
            }))
          );
          return jsonResponse({ ok: true, urls }, 200, request, env);
        }
      }

      // Fallback direct key head checks if manifest wasn't finalized
      const fallbackCandidates: Array<{ key: string; filename: string; inline: boolean }> = [];
      if (reqType === "excel" && body.excel_filename) {
        const name = sanitizeSegment(body.excel_filename, "data.xlsx");
        fallbackCandidates.push({ key: `${prefix}excel_original/${name}`, filename: name, inline: false });
      } else if (reqType === "pdf-original" && Array.isArray(body.pdf_filenames)) {
        body.pdf_filenames.forEach((p, idx) => {
          const name = sanitizeSegment(p, "original.pdf");
          fallbackCandidates.push({ key: `${prefix}pdf_original/${idx}_${name}`, filename: name, inline: true });
        });
      } else if (reqType === "pdf-result") {
        fallbackCandidates.push({
          key: `${prefix}pdf_hasil/Labels_Custom_Gabungan.pdf`,
          filename: "Labels_Custom_Gabungan.pdf",
          inline: true,
        });
      } else if (reqType === "packing-list") {
        const excelBase = body.excel_filename
          ? sanitizeSegment(body.excel_filename.replace(/\.xlsx?$/i, ""), "Packing_List")
          : "Packing_List";
        fallbackCandidates.push({
          key: `${prefix}packing_list/Packing_List_${excelBase}.xlsx`,
          filename: `Packing_List_${excelBase}.xlsx`,
          inline: false,
        });
        fallbackCandidates.push({
          key: `${prefix}packing_list/packing_list.csv`,
          filename: "packing_list.csv",
          inline: false,
        });
      }

      const foundUrls: Array<{ key: string; filename: string; url: string }> = [];
      for (const cand of fallbackCandidates) {
        const head = await env.LABEL_BUCKET.head(cand.key);
        if (head) {
          foundUrls.push({
            key: cand.key,
            filename: cand.filename,
            url: await createSignedFileUrl(
              origin,
              cand.key,
              cand.filename,
              cand.inline,
              env.AUTH_TOKEN_SECRET!
            ),
          });
        }
      }
      if (foundUrls.length > 0) {
        return jsonResponse({ ok: true, urls: foundUrls }, 200, request, env);
      }
    }
  }

  return jsonResponse({ ok: false, urls: [], error: "File tidak ditemukan di R2" }, 404, request, env);
}

async function handleBatchLinks(request: Request, env: BrokerEnv): Promise<Response> {
  const claims = await authenticateRequest(request, env);
  if (!claims || !env.AUTH_TOKEN_SECRET) {
    return jsonResponse({ error: "Unauthorized" }, 401, request, env);
  }

  let body: {
    history_id?: string;
    gudang_id?: string;
    batch_date?: string;
    excel_filename?: string;
    pdf_filenames?: string[];
  };
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400, request, env);
  }

  const historyId = sanitizeUuid(body.history_id);
  const batchDate = sanitizeDate(body.batch_date);
  if (!historyId) {
    return jsonResponse({ error: "history_id wajib diisi" }, 400, request, env);
  }

  const candidateWarehouses: string[] = [];
  const requestedGid = sanitizeUuid(body.gudang_id);
  if (requestedGid) {
    if (!assertWarehouseAllowed(claims, requestedGid)) {
      return jsonResponse({ error: "Akses gudang ditolak" }, 403, request, env);
    }
    candidateWarehouses.push(requestedGid);
  } else {
    candidateWarehouses.push(...claims.allowed_warehouses);
  }

  const origin = new URL(request.url).origin;
  const links: Record<
    "excel" | "pdf-original" | "pdf-result" | "packing-list",
    Array<{ key: string; filename: string; url: string }>
  > = {
    excel: [],
    "pdf-original": [],
    "pdf-result": [],
    "packing-list": [],
  };

  const candidateDates = getCandidateDates(batchDate);
  for (const dateFolder of candidateDates) {
    for (const gid of candidateWarehouses) {
      const prefix = `${gid}/${dateFolder}/${historyId}/`;
      const manifestObj = await env.LABEL_BUCKET.get(`${prefix}manifest.json`);
      if (manifestObj) {
        const manifest = (await manifestObj.json()) as BatchManifest;
        for (const f of manifest.files) {
          const signedUrl = await createSignedFileUrl(
            origin,
            f.key,
            f.filename,
            f.content_type === "application/pdf",
            env.AUTH_TOKEN_SECRET
          );
          const entry = { key: f.key, filename: f.filename, url: signedUrl };
          if (f.kind === "excel") links.excel.push(entry);
          else if (f.kind === "pdf_original") links["pdf-original"].push(entry);
          else if (f.kind === "pdf_result") links["pdf-result"].push(entry);
          else if (f.kind === "packing_list") links["packing-list"].push(entry);
        }
        return jsonResponse({ ok: true, links }, 200, request, env);
      }
    }
  }

  return jsonResponse({ ok: false, links }, 200, request, env);
}

async function handleServeSignedFile(request: Request, env: BrokerEnv): Promise<Response> {
  if (!env.AUTH_TOKEN_SECRET) {
    return new Response("Server configuration error", { status: 500 });
  }

  const url = new URL(request.url);
  const key = url.searchParams.get("key") || "";
  const filename = sanitizeSegment(url.searchParams.get("name") || "download", "download");
  const inline = url.searchParams.get("inline") === "1";
  const expStr = url.searchParams.get("exp") || "";
  const sig = url.searchParams.get("sig") || "";

  const exp = Number.parseInt(expStr, 10);
  if (!key || !sig || !Number.isFinite(exp) || Date.now() > exp) {
    return new Response("Link unduhan kedaluwarsa atau tidak valid", { status: 403 });
  }

  const expectedSig = await signString(`${key}|${filename}|${inline ? "1" : "0"}|${exp}`, env.AUTH_TOKEN_SECRET);
  if (!(await timingSafeStringMatch(sig, expectedSig))) {
    return new Response("Signature tidak valid", { status: 403 });
  }

  const object = await env.LABEL_BUCKET.get(key);
  if (!object) {
    return new Response("File tidak ditemukan atau sudah melewati retensi 90 hari", { status: 404 });
  }

  const headers = new Headers(corsHeaders(request, env));
  object.writeHttpMetadata(headers);
  if (!headers.get("Content-Type")) {
    headers.set("Content-Type", inline ? "application/pdf" : "application/octet-stream");
  }
  headers.set(
    "Content-Disposition",
    `${inline ? "inline" : "attachment"}; filename="${filename}"`
  );
  headers.set("Content-Length", String(object.size));
  headers.set("Cache-Control", "private, max-age=300");

  return new Response(object.body, { headers });
}

async function handleDeleteBatch(request: Request, env: BrokerEnv): Promise<Response> {
  const claims = await authenticateRequest(request, env);
  if (!claims) {
    return jsonResponse({ error: "Unauthorized" }, 401, request, env);
  }

  let body: {
    history_id?: string;
    gudang_id?: string;
    batch_date?: string;
    excel_filename?: string;
    pdf_filenames?: string[];
  } = {};
  try {
    body = await request.json();
  } catch {
    const url = new URL(request.url);
    body = {
      history_id: url.searchParams.get("history_id") || undefined,
      gudang_id: url.searchParams.get("gudang_id") || undefined,
      batch_date: url.searchParams.get("batch_date") || undefined,
    };
  }

  const historyId = sanitizeUuid(body.history_id);
  const batchDate = sanitizeDate(body.batch_date);
  if (!historyId) {
    return jsonResponse({ error: "history_id valid wajib diisi" }, 400, request, env);
  }

  const candidateWarehouses: string[] = [];
  const requestedGid = sanitizeUuid(body.gudang_id);
  if (requestedGid) {
    if (!assertWarehouseAllowed(claims, requestedGid)) {
      return jsonResponse({ error: "Akses gudang ditolak" }, 403, request, env);
    }
    candidateWarehouses.push(requestedGid);
  } else {
    candidateWarehouses.push(...claims.allowed_warehouses);
  }

  const candidateDates = getCandidateDates(batchDate);
  const keysToDelete = new Set<string>();
  for (const dateFolder of candidateDates) {
    for (const gid of candidateWarehouses) {
      const prefix = `${gid}/${dateFolder}/${historyId}/`;
      const manifestKey = `${prefix}manifest.json`;
      const manifestObj = await env.LABEL_BUCKET.get(manifestKey);
      if (manifestObj) {
        keysToDelete.add(manifestKey);
        const manifest = (await manifestObj.json()) as BatchManifest;
        for (const f of manifest.files) {
          if (f.key.startsWith(prefix)) keysToDelete.add(f.key);
        }
      }
      if (body.excel_filename) {
        keysToDelete.add(`${prefix}excel_original/${sanitizeSegment(body.excel_filename)}`);
      }
      if (Array.isArray(body.pdf_filenames)) {
        body.pdf_filenames.forEach((p, idx) => {
          keysToDelete.add(`${prefix}pdf_original/${idx}_${sanitizeSegment(p)}`);
        });
      }
      keysToDelete.add(`${prefix}pdf_hasil/Labels_Custom_Gabungan.pdf`);
      keysToDelete.add(`${prefix}packing_list/packing_list.csv`);
    }
  }

  const keysArray = Array.from(keysToDelete);
  if (keysArray.length > 0) {
    await env.LABEL_BUCKET.delete(keysArray);
  }

  return jsonResponse({ ok: true, deleted: keysArray.length }, 200, request, env);
}

export default {
  async fetch(request: Request, env: BrokerEnv, ctx: ExecutionContext): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    const url = new URL(request.url);
    try {
      if (url.pathname === "/health" && request.method === "GET") {
        return jsonResponse(
          { ok: true, service: "labelflow-r2-broker", retention_days: RETENTION_DAYS },
          200,
          request,
          env
        );
      }
      if (url.pathname === "/auth/session" && request.method === "POST") {
        return await handleAuthSession(request, env);
      }
      if (url.pathname === "/upload" && request.method === "PUT") {
        return await handleUpload(request, env);
      }
      if (url.pathname === "/batch/finalize" && request.method === "POST") {
        return await handleFinalizeBatch(request, env, ctx);
      }
      if (url.pathname === "/download-link" && request.method === "POST") {
        return await handleDownloadLink(request, env);
      }
      if (url.pathname === "/batch-links" && request.method === "POST") {
        return await handleBatchLinks(request, env);
      }
      if (url.pathname === "/file" && request.method === "GET") {
        return await handleServeSignedFile(request, env);
      }
      if (url.pathname === "/batch" && request.method === "DELETE") {
        return await handleDeleteBatch(request, env);
      }
      return jsonResponse({ error: "Not Found" }, 404, request, env);
    } catch (err) {
      console.error(
        JSON.stringify({
          message: "unhandled_worker_error",
          path: url.pathname,
          method: request.method,
          error: err instanceof Error ? err.message : String(err),
        })
      );
      return jsonResponse({ error: "Internal Server Error" }, 500, request, env);
    }
  },

  async scheduled(_controller: ScheduledController, env: BrokerEnv): Promise<void> {
    if (!env.SUPABASE_KEY) {
      console.error(JSON.stringify({ message: "retention_cron_skipped_no_supabase_key" }));
      return;
    }

    const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
    try {
      const res = await fetch(
        `${env.SUPABASE_URL}/rest/v1/label_process_history?created_at=lt.${encodeURIComponent(cutoff)}`,
        {
          method: "DELETE",
          headers: {
            ...getSupabaseHeaders(env),
            Prefer: "return=minimal",
          },
        }
      );
      console.log(
        JSON.stringify({
          message: "retention_cleanup_complete",
          cutoff,
          status: res.status,
          ok: res.ok,
        })
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          message: "retention_cleanup_failed",
          cutoff,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  },
} satisfies ExportedHandler<BrokerEnv>;
