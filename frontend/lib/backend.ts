const LOCAL_BACKEND = "http://localhost:4000";

export function backendUrl(path: string) {
  const configured = process.env["BACKEND_URL"];
  const base = configured && configured.length > 0 ? configured : LOCAL_BACKEND;
  const normalized = base.endsWith("/") ? base : `${base}/`;
  return new URL(path.replace(/^\//, ""), normalized);
}

export async function forwardToBackend(request: Request, path: string) {
  try {
    const headers = new Headers();
    const contentType = request.headers.get("content-type");
    if (contentType) headers.set("Content-Type", contentType);

    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    const response = await fetch(backendUrl(path), {
      method: request.method,
      headers,
      body: hasBody ? await request.text() : undefined,
      cache: "no-store",
    });

    return new Response(response.body, {
      status: response.status,
      headers: {
        "Content-Type": response.headers.get("content-type") ?? "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return Response.json(
      { error: "The signal could not be saved." },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
