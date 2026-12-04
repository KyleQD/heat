/** Host destination: app/api/heat/[...path]/route.ts */
import { heatHostAPI } from "@/integrations/flow/next-host/binding";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const GET = heatHostAPI;
export const POST = heatHostAPI;
export const PUT = heatHostAPI;
export const DELETE = heatHostAPI;
