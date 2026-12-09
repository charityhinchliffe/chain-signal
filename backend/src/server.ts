import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const PORT = Number(process.env.PORT ?? 4000);
const ALLOWED_ORIGIN = process.env.CORS_ORIGIN ?? "http://localhost:3000";
const MAX_LENGTH = 2000;
const ID_PATTERN = /^[A-Za-z0-9_-]{12}$/;

const TTL_OPTIONS = {
  "15s": 15_000,
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  open: null,
} as const;

type TtlChoice = keyof typeof TTL_OPTIONS;

type ActiveSignal = {
  body: string;
  createdAt: number;
  expiresAt: number | null;
};

type Tombstone = {
  reason: "opened" | "expired" | "deleted";
  at: number;
};

const active = new Map<string, ActiveSignal>();
const closed = new Map<string, Tombstone>();

function isTtlChoice(value: unknown): value is TtlChoice {
  return value === "15s" || value === "1h" || value === "24h" || value === "open";
}

function sweep(now: number) {
  for (const [id, signal] of active) {
    if (signal.expiresAt !== null && now >= signal.expiresAt) {
      active.delete(id);
      closed.set(id, { reason: "expired", at: now });
    }
  }
}

function createSignal(body: string, ttl: TtlChoice) {
  const message = body.trim();
  if (!message) {
    return { error: "Write a message before creating a link.", status: 400 as const };
  }
  if (message.length > MAX_LENGTH) {
    return { error: "Messages can be up to 2000 characters.", status: 400 as const };
  }

  const now = Date.now();
  sweep(now);
  const id = randomBytes(9).toString("base64url");
  const duration = TTL_OPTIONS[ttl];
  const expiresAt = duration === null ? null : now + duration;
  active.set(id, { body: message, createdAt: now, expiresAt });
  return { id, expiresAt, status: 201 as const };
}

function openSignal(id: string) {
  if (!ID_PATTERN.test(id)) return { status: "missing" as const };
  const now = Date.now();
  sweep(now);

  const tombstone = closed.get(id);
  if (tombstone) {
    return { status: tombstone.reason === "expired" ? ("expired" as const) : ("gone" as const) };
  }

  const signal = active.get(id);
  if (!signal) return { status: "missing" as const };

  const body = signal.body;
  active.delete(id);
  closed.set(id, { reason: "opened", at: now });
  return { status: "opened" as const, body };
}

function expireSignal(id: string) {
  if (!ID_PATTERN.test(id)) return { status: "missing" as const };
  const now = Date.now();
  sweep(now);

  const tombstone = closed.get(id);
  if (tombstone) {
    return { status: tombstone.reason === "expired" ? ("expired" as const) : ("gone" as const) };
  }
  if (!active.has(id)) return { status: "missing" as const };
  return { status: "pending" as const };
}

function deleteSignal(id: string) {
  if (!ID_PATTERN.test(id)) return { status: "missing" as const };
  const now = Date.now();
  sweep(now);

  if (active.delete(id)) {
    closed.set(id, { reason: "deleted", at: now });
    return { status: "deleted" as const };
  }

  const tombstone = closed.get(id);
  if (!tombstone) return { status: "missing" as const };
  return { status: tombstone.reason === "expired" ? ("expired" as const) : ("gone" as const) };
}

function readBody(request: IncomingMessage) {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 16_384) {
        reject(new Error("too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function send(response: ServerResponse, status: number, payload: unknown) {
  const origin = response.getHeader("Access-Control-Allow-Origin");
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": typeof origin === "string" ? origin : ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  });
  response.end(JSON.stringify(payload));
}

function applyCors(request: IncomingMessage, response: ServerResponse) {
  const origin = request.headers.origin;
  const allowed = !origin || origin === ALLOWED_ORIGIN ? origin ?? ALLOWED_ORIGIN : "";
  if (allowed) {
    response.setHeader("Access-Control-Allow-Origin", allowed);
  }
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  response.setHeader("Vary", "Origin");
  return Boolean(allowed || !origin);
}

const server = createServer(async (request, response) => {
  applyCors(request, response);

  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return;
  }

  const url = new URL(request.url ?? "/", "http://localhost");
  const requestPath = url.pathname.replace(/\/$/, "") || "/";
  const path = requestPath.startsWith("/api/") ? requestPath.slice(4) : requestPath;
  const parts = path.split("/").filter(Boolean);

  try {
    if (request.method === "GET" && path === "/health") {
      send(response, 200, { ok: true, active: active.size });
      return;
    }

    if (request.method === "POST" && path === "/signals") {
      const raw = await readBody(request);
      let payload: unknown;
      try {
        payload = raw ? JSON.parse(raw) : {};
      } catch {
        send(response, 400, { error: "Write a message before creating a link." });
        return;
      }
      const body =
        typeof payload === "object" && payload !== null && "body" in payload ? payload.body : "";
      const ttl =
        typeof payload === "object" && payload !== null && "ttl" in payload ? payload.ttl : undefined;
      if (typeof body !== "string" || !isTtlChoice(ttl)) {
        send(response, 400, { error: "Choose how long the signal should last." });
        return;
      }
      const created = createSignal(body, ttl);
      if ("error" in created) {
        send(response, created.status, { error: created.error });
        return;
      }
      send(response, created.status, { id: created.id, expiresAt: created.expiresAt });
      return;
    }

    if (parts[0] === "signals" && parts.length === 2) {
      const id = parts[1] ?? "";
      if (request.method === "DELETE") {
        send(response, 200, deleteSignal(id));
        return;
      }
    }

    if (parts[0] === "signals" && parts.length === 3 && request.method === "POST") {
      const id = parts[1] ?? "";
      const action = parts[2];
      if (action === "open") {
        send(response, 200, openSignal(id));
        return;
      }
      if (action === "expire") {
        send(response, 200, expireSignal(id));
        return;
      }
    }

    send(response, 404, { error: "Not found." });
  } catch (error) {
    const tooLarge = error instanceof Error && error.message === "too large";
    send(response, tooLarge ? 413 : 500, {
      error: tooLarge ? "That message is too large." : "The signal could not be saved.",
    });
  }
});

server.listen(PORT, () => {
  console.log(`Chain Signal API listening on http://localhost:${PORT}`);
});
