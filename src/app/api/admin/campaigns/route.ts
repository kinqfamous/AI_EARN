import { campaignGet, campaignPost } from "@/lib/campaigns/server";
export const dynamic = "force-dynamic";
export const GET = (request: Request) => campaignGet(request, true);
export const POST = (request: Request) => campaignPost(request, true);
