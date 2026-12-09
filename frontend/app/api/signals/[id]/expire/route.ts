import { forwardToBackend } from "@/lib/backend";

export async function POST(request: Request, context: RouteContext<"/api/signals/[id]/expire">) {
  const { id } = await context.params;
  return forwardToBackend(request, `signals/${encodeURIComponent(id)}/expire`);
}
