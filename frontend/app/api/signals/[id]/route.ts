import { forwardToBackend } from "@/lib/backend";

export async function DELETE(request: Request, context: RouteContext<"/api/signals/[id]">) {
  const { id } = await context.params;
  return forwardToBackend(request, `signals/${encodeURIComponent(id)}`);
}
