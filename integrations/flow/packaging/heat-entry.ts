/** Host destination: app/heat/route.ts. Next serves files, not directory indexes. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: Request): Response {
  const url = new URL(request.url);
  return new Response(null, {
    status: 307,
    headers: { Location: `/heat/index.html${url.search}`, "Cache-Control": "no-store" },
  });
}

export const HEAD = GET;
